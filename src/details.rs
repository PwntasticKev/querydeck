//! Read-only structure details for one table or view in the current
//! database or schema: indexes, constraints and its DDL.
use crate::{Database, Result, paging::hex, quote};
use serde::Serialize;

type Rows = Vec<Vec<Option<String>>>;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Details {
    /// `[name, unique, columns]`
    indexes: Rows,
    /// `[name, kind, definition]`
    constraints: Rows,
    ddl: Option<String>,
    /// PostgreSQL has no native CREATE TABLE output.
    reconstructed: bool,
    ddl_error: Option<String>,
}

impl Database {
    pub fn details(&mut self, table: &str) -> Result<Details> {
        let (indexes, constraints) = match self {
            Self::Local(_) => self.sqlite_keys(table)?,
            Self::Remote(_, true) => self.mysql_keys(table)?,
            Self::Remote(_, false) => self.pg_keys(table)?,
        };
        let (ddl, ddl_error) = match self.ddl(table) {
            Ok(ddl) => (Some(ddl), None),
            Err(e) => (None, Some(e)),
        };
        Ok(Details {
            indexes,
            constraints,
            ddl,
            reconstructed: matches!(self, Self::Remote(_, false)),
            ddl_error,
        })
    }

    fn rows(&mut self, sql: &str) -> Result<Rows> {
        Ok(self.query(sql)?.rows)
    }

    pub(crate) fn ddl(&mut self, table: &str) -> Result<String> {
        match self {
            Self::Local(_) => self.sqlite_ddl(table),
            Self::Remote(_, true) => {
                let sql = format!("SHOW CREATE TABLE {}", self.qualified_table(table)?);
                let grid = self.query(&sql)?;
                grid.rows
                    .first()
                    .and_then(|row| row.get(1).cloned().flatten())
                    .map(|ddl| ddl + ";")
                    .ok_or_else(|| "The server returned no DDL.".into())
            }
            Self::Remote(_, false) => self.pg_ddl(table),
        }
    }

    fn sqlite_keys(&mut self, table: &str) -> Result<(Rows, Rows)> {
        let t = quote(table, '\'');
        let indexes = self.rows(&format!(
            "SELECT l.name, CASE WHEN l.\"unique\" THEN 'yes' ELSE 'no' END,
               (SELECT group_concat(coalesce(name, 'expression'), ', ')
                FROM (SELECT name FROM pragma_index_xinfo(l.name, 'main') WHERE key ORDER BY seqno))
             FROM pragma_index_list({t}, 'main') l ORDER BY l.origin <> 'pk', l.name"
        ))?;
        let mut constraints = self.rows(&format!(
            "SELECT 'primary key', 'primary key', '(' || group_concat(name, ', ') || ')'
             FROM (SELECT name FROM pragma_table_xinfo({t}, 'main') WHERE pk > 0 ORDER BY pk)"
        ))?;
        // An aggregate over no key columns still returns one empty row.
        constraints.retain(|row| row[2].is_some());
        constraints.extend(self.rows(&format!(
            "SELECT 'foreign key ' || (id + 1), 'foreign key',
               '(' || group_concat(\"from\", ', ') || ') references ' || \"table\"
               || coalesce(' (' || group_concat(\"to\", ', ') || ')', '')
               || CASE WHEN on_update <> 'NO ACTION' THEN ' on update ' || lower(on_update) ELSE '' END
               || CASE WHEN on_delete <> 'NO ACTION' THEN ' on delete ' || lower(on_delete) ELSE '' END
             FROM (SELECT * FROM pragma_foreign_key_list({t}, 'main') ORDER BY id, seq)
             GROUP BY id ORDER BY id"
        ))?);
        Ok((indexes, constraints))
    }

    fn sqlite_ddl(&mut self, table: &str) -> Result<String> {
        let t = quote(table, '\'');
        let rows = self.rows(&format!(
            "SELECT sql FROM main.sqlite_schema WHERE tbl_name = {t} AND sql IS NOT NULL
             ORDER BY type NOT IN ('table', 'view'), type, name"
        ))?;
        let parts: Vec<String> = rows
            .into_iter()
            .filter_map(|row| row.into_iter().next().flatten())
            .map(|sql| sql + ";")
            .collect();
        if parts.is_empty() {
            return Err("No DDL found. Refresh the schema if it changed.".into());
        }
        Ok(parts.join("\n\n"))
    }

    fn mysql_keys(&mut self, table: &str) -> Result<(Rows, Rows)> {
        let where_table = format!(
            "BINARY table_schema = BINARY database() AND BINARY table_name = X'{}'",
            hex(table)
        );
        let indexes = self.rows(&format!(
            "SELECT index_name, IF(MIN(non_unique) = 0, 'yes', 'no'),
               GROUP_CONCAT(COALESCE(column_name, 'expression') ORDER BY seq_in_index SEPARATOR ', ')
             FROM information_schema.statistics WHERE {where_table}
             GROUP BY index_name ORDER BY index_name <> 'PRIMARY', index_name"
        ))?;
        let mut constraints = self.rows(&format!(
            "SELECT k.constraint_name, LOWER(t.constraint_type),
               CONCAT('(', GROUP_CONCAT(k.column_name ORDER BY k.ordinal_position SEPARATOR ', '), ')',
                 IF(MAX(k.referenced_table_name) IS NULL, '',
                   CONCAT(' references ', MAX(k.referenced_table_schema), '.', MAX(k.referenced_table_name), ' (',
                     GROUP_CONCAT(k.referenced_column_name ORDER BY k.ordinal_position SEPARATOR ', '), ')')))
             FROM information_schema.key_column_usage k
             JOIN information_schema.table_constraints t ON t.constraint_schema = k.constraint_schema
               AND t.table_name = k.table_name AND t.constraint_name = k.constraint_name
             WHERE BINARY k.table_schema = BINARY database() AND BINARY k.table_name = X'{}'
             GROUP BY k.constraint_name, t.constraint_type
             ORDER BY t.constraint_type <> 'PRIMARY KEY', k.constraint_name",
            hex(table)
        ))?;
        // Check constraints need MySQL 8.0.16 or MariaDB 10.2. Older servers
        // still show them in the DDL.
        if let Ok(checks) = self.rows(&format!(
            "SELECT c.constraint_name, 'check', c.check_clause
             FROM information_schema.check_constraints c
             JOIN information_schema.table_constraints t ON t.constraint_schema = c.constraint_schema
               AND t.constraint_name = c.constraint_name AND t.constraint_type = 'CHECK'
             WHERE BINARY t.table_schema = BINARY database() AND BINARY t.table_name = X'{}'
             ORDER BY c.constraint_name",
            hex(table)
        )) {
            constraints.extend(checks);
        }
        Ok((indexes, constraints))
    }

    fn pg_keys(&mut self, table: &str) -> Result<(Rows, Rows)> {
        let rel = pg_relation(table);
        let indexes = self.rows(&format!(
            "SELECT i.relname, CASE WHEN x.indisunique THEN 'yes' ELSE 'no' END,
               array_to_string(array(SELECT pg_get_indexdef(x.indexrelid, k, true)
                 FROM generate_series(1, x.indnatts) k ORDER BY k), ', ')
             FROM pg_index x JOIN pg_class i ON i.oid = x.indexrelid
             WHERE x.indrelid = {rel} ORDER BY x.indisprimary DESC, i.relname"
        ))?;
        let constraints = self.rows(&format!(
            "SELECT conname, CASE contype WHEN 'p' THEN 'primary key' WHEN 'u' THEN 'unique'
               WHEN 'f' THEN 'foreign key' WHEN 'c' THEN 'check' WHEN 'x' THEN 'exclusion'
               WHEN 'n' THEN 'not null'
               ELSE contype::text END, pg_get_constraintdef(oid, true)
             FROM pg_constraint WHERE conrelid = {rel} ORDER BY contype <> 'p', conname"
        ))?;
        Ok((indexes, constraints))
    }

    fn pg_ddl(&mut self, table: &str) -> Result<String> {
        let rel = pg_relation(table);
        let name = self.qualified_table(table)?;
        let kind = self.rows(&format!(
            "SELECT relkind::text, CASE WHEN relkind IN ('v', 'm') THEN pg_get_viewdef(oid, true) END
             FROM pg_class WHERE oid = {rel}"
        ))?;
        let Some([Some(kind), view]) = kind.first().map(|r| [r[0].clone(), r[1].clone()]) else {
            return Err("No DDL found. Refresh the schema if it changed.".into());
        };
        if kind == "v" || kind == "m" {
            let create = if kind == "m" {
                "MATERIALIZED VIEW"
            } else {
                "VIEW"
            };
            let body = view.unwrap_or_default();
            return Ok(format!("CREATE {create} {name} AS\n{}", body.trim_end()));
        }
        // attidentity needs PostgreSQL 10 and attgenerated needs 12.
        let columns = self.rows(&format!(
            "SELECT quote_ident(a.attname) || ' ' || format_type(a.atttypid, a.atttypmod)
               || CASE WHEN a.attgenerated = 's' THEN ' GENERATED ALWAYS AS (' || pg_get_expr(d.adbin, d.adrelid) || ') STORED'
                       WHEN a.attidentity = 'a' THEN ' GENERATED ALWAYS AS IDENTITY'
                       WHEN a.attidentity = 'd' THEN ' GENERATED BY DEFAULT AS IDENTITY'
                       WHEN d.adbin IS NOT NULL THEN ' DEFAULT ' || pg_get_expr(d.adbin, d.adrelid)
                       ELSE '' END
               || CASE WHEN a.attnotnull THEN ' NOT NULL' ELSE '' END
             FROM pg_attribute a LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
             WHERE a.attrelid = {rel} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum"
        ))?;
        let constraints = self.rows(&format!(
            "SELECT 'CONSTRAINT ' || quote_ident(conname) || ' ' || pg_get_constraintdef(oid, true)
             FROM pg_constraint WHERE conrelid = {rel} AND contype IN ('p', 'u', 'f', 'c', 'x')
             ORDER BY contype <> 'p', conname"
        ))?;
        let indexes = self.rows(&format!(
            "SELECT pg_get_indexdef(x.indexrelid) || ';' FROM pg_index x
             WHERE x.indrelid = {rel}
               AND NOT EXISTS (SELECT 1 FROM pg_constraint c WHERE c.conindid = x.indexrelid AND c.conrelid = x.indrelid)
             ORDER BY 1"
        ))?;
        let text = |rows: Rows| -> Vec<String> {
            rows.into_iter()
                .filter_map(|row| row.into_iter().next().flatten())
                .collect()
        };
        let body = text(columns)
            .into_iter()
            .chain(text(constraints))
            .map(|line| "  ".to_owned() + &line)
            .collect::<Vec<_>>()
            .join(",\n");
        let mut ddl = format!("CREATE TABLE {name} (\n{body}\n);");
        for index in text(indexes) {
            ddl.push_str("\n\n");
            ddl.push_str(&index);
        }
        Ok(ddl)
    }
}

// The relation's oid in the current schema, or NULL when it is missing.
pub(crate) fn pg_relation(table: &str) -> String {
    let literal = quote(table, '\'').replace('\\', "\\\\");
    format!(
        "(SELECT c.oid FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
          WHERE n.nspname = current_schema() AND c.relname = E{literal})"
    )
}
