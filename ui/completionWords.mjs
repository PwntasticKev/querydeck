// Words the SQL editor can suggest, and the names that must be quoted.
const words = (text) => text.trim().split(/\s+/);
const phrases = (text) => text.split(",").map((part) => part.trim());

// Clause words. A bare word outside this set can be a table, alias or column,
// even when an engine also lists it as a keyword (name, status, type).
export const structural = new Set(
  words(`
    all and any as asc between by case cross delete desc distinct do else end
    except exists fetch for force from full group having if ignore ilike in
    inner insert intersect into is isnull join lateral left like limit natural
    not notnull offset on only or order outer over partition recursive regexp
    returning right rlike select set similar straight_join then union update
    use using values when where window with
  `),
);

const common = `
  all alter and as asc between by case check collate constraint create cross
  default delete desc distinct drop else end except exists false for foreign
  from full grant group having in index inner insert intersect into is join
  left like limit natural not null offset on or order outer primary references
  right select set table then to true union unique update using values when
  where with current_date current_time current_timestamp`;
const reserved = {
  SQLite: `add autoincrement begin by cast commit deferrable escape glob if
    indexed isnull nothing notnull returning rollback transaction trigger view
    recursive over filter window`,
  PostgreSQL: `analyse analyze any array asymmetric authorization binary both
    cast collation column concurrently current_catalog current_role
    current_schema current_user deferrable do fetch freeze ilike initially
    isnull lateral leading localtime localtimestamp notnull only overlaps
    placing returning session_user similar some symmetric system_user
    tablesample trailing user variadic verbose window`,
  MySQL: `accessible add analyze asensitive before bigint binary blob both call
    cascade change char character column condition continue convert cube
    cume_dist current_user cursor database databases day_hour day_microsecond
    day_minute day_second dec decimal declare delayed dense_rank describe
    deterministic distinctrow div double dual each elseif empty enclosed
    escaped exit explain fetch first_value float float4 float8 force fulltext
    function generated get grouping groups high_priority hour_microsecond
    hour_minute hour_second if ignore infile inout insensitive int int1 int2
    int3 int4 int8 integer interval io_after_gtids io_before_gtids iterate
    json_table key keys kill lag last_value lateral lead leading leave linear
    lines load localtime localtimestamp lock long longblob longtext loop
    low_priority manual match maxvalue mediumblob mediumint mediumtext
    middleint minute_microsecond minute_second mod modifies no_write_to_binlog
    nth_value ntile numeric of optimize optimizer_costs option optionally out
    outfile over parallel partition percent_rank precision procedure purge
    qualify range rank read reads read_write real recursive regexp release
    rename repeat replace require resignal restrict return returning revoke
    rlike row rows row_number schema schemas second_microsecond sensitive
    separator show signal smallint spatial specific sql sqlexception sqlstate
    sqlwarning sql_big_result sql_calc_found_rows sql_small_result ssl
    starting stored straight_join system tablesample terminated tinyblob
    tinyint tinytext trailing trigger undo unlock unsigned usage use utc_date
    utc_time utc_timestamp varbinary varchar varcharacter varying virtual
    while window write xor year_month zerofill`,
};
export const reservedNames = Object.fromEntries(
  Object.entries(reserved).map(([engine, text]) => [
    engine,
    new Set([...words(common), ...words(text)]),
  ]),
);

// Offered only where each kind of word can continue the statement.
export const keywords = {
  start: phrases(
    "select, with, insert into, update, delete from, explain, create table, create view, create index, alter table, drop table, truncate table, begin, commit, rollback",
  ),
  query: phrases("select, with, values"),
  operand: phrases("case, not, exists, null, cast, true, false"),
  first: phrases("distinct, all"),
  select: phrases("from, as, union, union all, intersect, except"),
  operator: phrases(
    "and, or, in, not in, is null, is not null, like, not like, between, when, then, else, end, where, group by, having, order by, limit, offset, asc, desc, over, collate, union, union all, intersect, except, returning",
  ),
  table: phrases(
    "where, join, inner join, left join, right join, full join, cross join, on, using, as, set, values, select, group by, having, order by, limit, union, union all, intersect, except, returning",
  ),
  is: phrases("null, not null, true, false, distinct from, not distinct from"),
  window: phrases("partition by, order by, rows between, range between"),
  by: phrases("by"),
  conflict: phrases("do nothing, do update set, key update"),
  values: phrases("default, null, true, false, cast, case"),
};

const everywhere = `abs avg coalesce concat count lower max min nullif replace
  round sum trim upper dense_rank first_value lag last_value lead ntile rank
  row_number cume_dist percent_rank`;
const functions = {
  SQLite: `changes char date datetime group_concat hex ifnull iif instr
    json_array json_each json_extract json_group_array json_group_object
    json_object julianday last_insert_rowid length ltrim printf quote random
    rtrim strftime substr time total typeof unixepoch`,
  PostgreSQL: `age array_agg array_length bool_and bool_or btrim ceil
    char_length date_part date_trunc extract floor gen_random_uuid
    generate_series greatest initcap json_agg json_build_object jsonb_agg
    jsonb_array_elements jsonb_build_object jsonb_set least left length lpad
    ltrim make_date md5 mod now percentile_cont position power random
    regexp_match regexp_replace right rpad rtrim split_part sqrt string_agg
    strpos substring to_char to_date to_jsonb to_timestamp unnest`,
  MySQL: `ceil char_length concat_ws convert curdate curtime date date_add
    date_format date_sub datediff day dayofweek find_in_set floor format
    from_unixtime greatest group_concat hour if ifnull instr json_array
    json_arrayagg json_extract json_object json_objectagg json_unquote
    last_insert_id least left length locate lpad ltrim md5 minute mod month
    now power rand regexp_replace right rpad rtrim second sqrt str_to_date
    substring substring_index timestampdiff unix_timestamp uuid week year`,
};
export const functionNames = Object.fromEntries(
  Object.entries(functions).map(([engine, text]) => [
    engine,
    [...words(everywhere), ...words(text)].sort(),
  ]),
);
// Called without arguments, so the cursor belongs after the parentheses.
export const noArguments = new Set(
  words(
    "changes cume_dist curdate curtime dense_rank gen_random_uuid last_insert_id last_insert_rowid now percent_rank random rank row_number uuid",
  ),
);
