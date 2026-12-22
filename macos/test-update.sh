#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
source ./update.sh
sandbox=$(mktemp -d /tmp/querydeck-check.XXXXXXXX)
trap 'rm -rf "$sandbox"' EXIT

expect_error() {
    local expected=$1 message
    shift
    if message=$("$@" 2>&1); then
        echo "Unexpected success for $*" >&2
        exit 1
    fi
    [[ $message == *"$expected"* ]] || { echo "Expected $expected, received $message" >&2; exit 1; }
}

newer_version 0.9.9 0.10.0
newer_version 1.2.3 1.2.4
newer_version 0.99.99 1.0.0
for bad in 1.2.3 1.2.2 1.2.03 1.2 1.2.4-beta 1.2.4.1 1.2.99999999999999999999; do
    if newer_version 1.2.3 "$bad"; then echo "Accepted $bad" >&2; exit 1; fi
done

current="$sandbox/Installed version.app"
incoming="$sandbox/Next version.app"
mkdir "$current" "$incoming"
ln -s "$incoming" "$sandbox/Link.app"
expect_error "symbolic" /bin/bash ./update.sh "$current" "$sandbox/Link.app" --check
expect_error "Usage" /bin/bash ./update.sh "$current" "$incoming" --unknown
expect_error "signed" /bin/bash ./update.sh "$current" "$incoming" --check
expect_error "signed" /bin/bash ./update.sh "$current" "$incoming" --check-version
expect_error "signed" /bin/bash ./update.sh "$current" "$incoming"
[[ $(ls -A "$sandbox" | wc -l) -eq 3 ]]

# Validate the filesystem transaction separately from signature enforcement.
echo old > "$current/value"
exec 9< "$current/value"
expect_error "quit QueryDeck" /bin/bash -c 'source ./update.sh; ensure_closed "$1"' test "$current/value"
exec 9<&-
ensure_closed "$current/value"
echo new > "$incoming/value"
stage=$(mktemp -d "$sandbox/.querydeck-update.XXXXXXXX")
ditto "$incoming" "$stage/Incoming.app"
replace_staged "$current" "$stage"
[[ $(cat "$current/value") == new && $(cat "$incoming/value") == new ]]
[[ $(cat "$sandbox"/.querydeck-update.*/Previous.app/value) == old ]]

# Only the newest backup is kept. Anything else beside the app is untouched.
older=$(mktemp -d "$sandbox/.querydeck-update.XXXXXXXX")
mkdir "$older/Previous.app"
unrelated=$(mktemp -d "$sandbox/.querydeck-update.XXXXXXXX")
ln -s "$incoming" "$sandbox/.querydeck-update.linked00"
prune_backups "$sandbox" "$stage"
[[ ! -e $older && -d "$stage/Previous.app" && -d $unrelated ]]
[[ -L "$sandbox/.querydeck-update.linked00" && -d $incoming ]]
rm "$sandbox/.querydeck-update.linked00"

# A quiet install reports to a log instead of a dialog.
if HOME="$sandbox/home" /bin/bash ./update.sh "$current" "$incoming" --quiet-after-quit "$(bash -c 'echo $$')"; then
    echo "Quiet install accepted an unsigned app" >&2; exit 1
fi
grep -q "exit=1 .*signed" "$sandbox/home/Library/Logs/QueryDeck/update.log"
[[ $(cat "$current/value") == new ]]

empty=$(mktemp -d "$sandbox/.querydeck-update.XXXXXXXX")
expect_error "restored" /bin/bash -c 'source ./update.sh; replace_staged "$1" "$2"' test "$current" "$empty"
[[ $(cat "$current/value") == new ]]
echo "Offline update policy, invalid signatures, staging, backup and rollback passed."
expect_error "timed out" /bin/bash -c 'source ./update.sh; wait_for_quit "$$" 0' test
expect_error "Invalid" /bin/bash -c 'source ./update.sh; wait_for_quit -1 1' test
/usr/bin/true &
finished=$!
wait "$finished"
wait_for_quit "$finished" 1
echo "Update handoff timeout, invalid PID and normal exit passed."
