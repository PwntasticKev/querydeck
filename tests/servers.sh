#!/bin/bash
# Run from the project root. All database state lives in a disposable directory.
set -euo pipefail
umask 077
pg="$(brew --prefix postgresql@17)/bin"
my="$(brew --prefix mysql@8.4)/bin"
work="$(mktemp -d /tmp/strata.XXXXXXXX)"
cleanup() {
    if [[ -n "${mysql_pid:-}" ]]; then
        kill "$mysql_pid" 2>/dev/null || true
        wait "$mysql_pid" || true
    fi
    if [[ -f "$work/pg/postmaster.pid" ]]; then
        "$pg/pg_ctl" -D "$work/pg" -m immediate -w -t 10 stop
    fi
    rm -rf "$work"
}
trap cleanup EXIT
trap 'exit 1' INT TERM

port() {
    perl -MIO::Socket::INET -e 'print IO::Socket::INET->new(LocalAddr=>"127.0.0.1", LocalPort=>0, Listen=>1)->sockport'
}
export STRATA_TEST_CA="$work/root.pem"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 2 -keyout "$work/root.key" \
    -out "$STRATA_TEST_CA" -subj "/CN=Strata disposable test CA" -addext "basicConstraints=critical,CA:TRUE" 2>"$work/root.log"
openssl req -new -newkey rsa:2048 -nodes -keyout "$work/server.key" -out "$work/server.csr" \
    -subj "/CN=localhost" 2>"$work/leaf.log"
printf 'subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\nbasicConstraints=CA:FALSE\nkeyUsage=digitalSignature,keyEncipherment\n' > "$work/ext"
openssl x509 -req -in "$work/server.csr" -CA "$STRATA_TEST_CA" -CAkey "$work/root.key" \
    -CAcreateserial -days 2 -sha256 -extfile "$work/ext" -out "$work/server.pem"
export STRATA_TEST_PASSWORD="$(openssl rand -hex 20)"
export STRATA_postgres_PORT="$(port)"
printf '%s\n' "$STRATA_TEST_PASSWORD" > "$work/password"
"$pg/initdb" -D "$work/pg" -U postgres --auth-local=trust --auth-host=scram-sha-256 \
    --pwfile="$work/password" --no-sync --locale=C -E UTF8 >/dev/null
"$pg/pg_ctl" -D "$work/pg" -l "$work/postgres.log" -w -t 15 \
    -o "-p $STRATA_postgres_PORT -h 127.0.0.1 -k $work -c ssl=on -c ssl_cert_file=$work/server.pem -c ssl_key_file=$work/server.key" start
"$pg/createdb" -h "$work" -p "$STRATA_postgres_PORT" -U postgres strata_test

# As on RDS, the MySQL leaf has no extended key usage. Exercise both direct and SSH connections.
sed '/^extendedKeyUsage=/d' "$work/ext" > "$work/mysql.ext"
openssl x509 -req -in "$work/server.csr" -CA "$STRATA_TEST_CA" -CAkey "$work/root.key" \
    -CAcreateserial -days 2 -sha256 -extfile "$work/mysql.ext" -out "$work/mysql.pem"
export STRATA_mysql_PORT="$(port)"
printf "ALTER USER 'root'@'localhost' IDENTIFIED BY '%s';\nCREATE DATABASE strata_test;\n" \
    "$STRATA_TEST_PASSWORD" > "$work/start.sql"
"$my/mysqld" --no-defaults --datadir="$work/my" --initialize-insecure --log-error="$work/init.log"
"$my/mysqld" --no-defaults --datadir="$work/my" --pid-file="$work/mysql.pid" \
    --socket="$work/mysql.sock" --port="$STRATA_mysql_PORT" --bind-address=127.0.0.1 \
    --ssl-ca="$STRATA_TEST_CA" --ssl-cert="$work/mysql.pem" --ssl-key="$work/server.key" \
    --mysqlx=OFF --log-error="$work/mysql.log" --init-file="$work/start.sql" &
mysql_pid=$!
for ((n=0; n<150; n++)); do
    if [[ -S "$work/mysql.sock" ]] && grep -q 'ready for connections' "$work/mysql.log"; then
        break
    fi
    kill -0 "$mysql_pid" || exit 1
    sleep 0.1
done
grep -q 'ready for connections' "$work/mysql.log"
perl -e 'alarm 75; exec @ARGV' cargo test --offline --locked -j 4 --test servers -- --ignored
perl -e 'alarm 120; exec @ARGV' cargo test --offline --locked -j 4 --test export_servers -- --ignored
# Read only sessions and lost connections, against the same servers.
perl -e 'alarm 75; exec @ARGV' cargo test --offline --locked -j 4 --test connection_servers -- --ignored
# The same databases through a disposable loopback SSH server.
perl -e 'alarm 120; exec @ARGV' cargo test --offline --locked -j 4 --test ssh_tunnel -- --ignored

# Compare previously built local binaries only when explicitly requested.
if [[ "${QUERYDECK_BENCHMARK:-}" == 1 ]]; then
    ./limit node tests/driver-bench.cjs > evidence/drivers.json
fi

if [[ "${QUERYDECK_DEEP:-}" == 1 ]]; then
    ./limit node tests/deep.cjs > evidence/deep.json
fi

if [[ "${QUERYDECK_LATENCY:-}" == 1 ]]; then
    ./limit node tests/latency.cjs > evidence/latency.json
fi

if [[ "${QUERYDECK_CANCEL_BENCH:-}" == 1 ]]; then
    ./limit node tests/cancel-bench.cjs > evidence/cancel-times.json
fi

if [[ "${QUERYDECK_HISTORY_UI:-}" == 1 ]]; then
    ./limit node tests/history-ui.cjs --servers
fi

if [[ "${QUERYDECK_QUERY_LATENCY:-}" == 1 ]]; then
    ./limit node tests/latency.cjs --query > evidence/flow-latency.json
fi
