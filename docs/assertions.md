# Assertion Procedures

All assertion procedures are defined in an `Assert` schema.

Before running any test, `sstr` deploys assertion stored procedures.

If an assertion fails, it raises an error with severity 16. `sqlcmd -b` turns that into a non-zero exit code, and `sstr` marks the test as failed.

> **Note:** `sstr` only ships **test assertions**. If you need 
> helpers like `table_exists`, `column_exists`, `default_exists`, or `record_exists`,
> you can install [DbMold](https://github.com/ironcodev/dbmold), a suite of sp/udf helpers such as
> (`m.table_exists`, `m.column_exists`, ...) for `SQL Server` databases that you can
> use in your own procedures and functions.

## Available assertions

All parameters are `sql_variant` so you can pass native values (`int`, `decimal`, `datetime`, `varchar`, …) without explicit casts. Casts are performed inside the procedures.

All assertion procedures accept an optional `@label` parameter. When provided,
it is included in the failure message, which helps when a single test
procedure calls several assertions and you need to know which one failed.

### Boolean / null / numeric / empty

| Procedure | Signature | Fails when |
|---|---|---|
| `IsTrue` | `@a` | `@a` is null or false. |
| `IsFalse` | `@a` | `@a` is null or true. |
| `IsNull` | `@a` | `@a` is not null. |
| `IsNotNull` | `@a` | `@a` is null. |
| `IsNumeric` | `@a` | `@a` is null or cannot be cast to `float`. |
| `IsEmpty` | `@a` | `@a` is not `NULL` and, after trimming, is not an empty string. Whitespace-only strings pass. |
| `IsNullOrEmpty` | `@a` | `@a` is not `NULL` and is not a zero-length string. Whitespace-only strings fail. |
| `IsMaxEmpty` | `@a nvarchar(max)` | `@a` is not `NULL` and, after trimming, is not an empty string. Whitespace-only strings pass. Use for values longer than 4000 characters. |
| `IsMaxNullOrEmpty` | `@a nvarchar(max)` | `@a` is not `NULL` and is not a zero-length string. Whitespace-only strings fail. Use for values longer than 4000 characters. |
| `IsMaxNull` | `@a nvarchar(max)` | `@a` is not `NULL`. Use for values longer than 4000 characters. |
| `IsMaxNotNull` | `@a nvarchar(max)` | `@a` is `NULL`. Use for values longer than 4000 characters. |
| `IsMaxNumeric` | `@a nvarchar(max)` | `@a` is not `NULL` and cannot be cast to `float`. Use for values longer than 4000 characters. |

> `IsEmpty` and `IsNullOrEmpty` differ on whitespace: `IsEmpty` treats a
> whitespace-only string (after trimming) as empty, while `IsNullOrEmpty` only
> accepts a zero-length string. Use `IsEmpty` when whitespace should count as
> "no value," and `IsNullOrEmpty` when only a true empty string (or `NULL`)
> should pass.

### comparison

| Procedure | Signature | Fails when |
|---|---|---|
| `IsGT` | `@a, @b` | `@a` is not greater than `@b`. |
| `IsGTE` | `@a, @b` | `@a` is not greater than or equal to `@b`. |
| `IsLT` | `@a, @b` | `@a` is not less than `@b`. |
| `IsLTE` | `@a, @b` | `@a` is not less than or equal to `@b`. |
| `IsBetween` | `@a, @from, @to` | `@a` is not between `@from` and `@to`. |
| `NotBetween` | `@a, @from, @to` | `@a` is between `@from` and `@to`. |

These comparisons cast to `float`.

### Equality

| Procedure | Signature | Fails when |
|---|---|---|
| `Equals` | `@a, @b sql_variant` | the two values are **not** equal. Two `NULL`s are considered equal. **Limited to values up to 4000 characters** (a `sql_variant` restriction); use `MaxEquals` for longer strings. |
| `NotEquals` | `@a, @b sql_variant` | the two values **are** equal. Two `NULL`s fail. **Limited to values up to 4000 characters**; use `MaxNotEquals` for longer strings. |
| `MaxEquals` | `@a, @b nvarchar(max)` | the two values are **not** equal. Two `NULL`s are considered equal. Use this for values longer than 4000 characters. |
| `MaxNotEquals` | `@a, @b nvarchar(max)` | the two values **are** equal. Two `NULL`s fail. Use this for values longer than 4000 characters. |
| `CollateEquals` | `@a, @b sql_variant, @collation sysname` | the two values are **not** equal under the given collation. Two `NULL`s are considered equal. The collation name must exist on the server; an invalid name fails the assertion. Limited to 4000 characters; use `CollateMaxEquals` for longer strings. |
| `CollateNotEquals` | `@a, @b sql_variant, @collation sysname` | the two values **are** equal under the given collation. Two `NULL`s fail. Same collation and length caveats. |
| `CollateMaxEquals` | `@a, @b nvarchar(max), @collation sysname` | the two values are **not** equal under the given collation. Two `NULL`s are considered equal. Use this for values longer than 4000 characters. |
| `CollateMaxNotEquals` | `@a, @b nvarchar(max), @collation sysname` | the two values **are** equal under the given collation. Two `NULL`s fail. Use this for values longer than 4000 characters. |
| `EqualsOrdinal` | `@a, @b sql_variant` | the two values are **not** equal under `Latin1_General_100_BIN2`. Case-sensitive and accent-sensitive. **Trailing spaces are ignored** (ANSI padding). Two `NULL`s are considered equal. Limited to 4000 characters; use `MaxEqualsOrdinal` for longer strings. |
| `NotEqualsOrdinal` | `@a, @b sql_variant` | the two values **are** equal under `Latin1_General_100_BIN2`. Same case, accent, and padding behaviour. Two `NULL`s fail. Limited to 4000 characters; use `MaxNotEqualsOrdinal` for longer strings. |
| `MaxEqualsOrdinal` | `@a, @b nvarchar(max)` | the two values are **not** equal under `Latin1_General_100_BIN2`. Case-sensitive, accent-sensitive, trailing spaces ignored. Two `NULL`s are considered equal. Use this for values longer than 4000 characters. |
| `MaxNotEqualsOrdinal` | `@a, @b nvarchar(max)` | the two values **are** equal under `Latin1_General_100_BIN2`. Same behaviour. Two `NULL`s fail. Use this for values longer than 4000 characters. |
| `BinaryEquals` | `@a, @b nvarchar(max)` | the two values are **not** **byte-identical** (`varbinary` comparison). Case-sensitive, accent-sensitive, and **trailing spaces are significant**. Two `NULL`s are considered equal. No `sql_variant` variant: byte identity is undefined for non-string types. |
| `BinaryNotEquals` | `@a, @b nvarchar(max)` | the two values **are** **byte-identical**. Same behaviour. Two `NULL`s fail. No `sql_variant` variant. |

`Equals` and `NotEquals` compare values as strings.

## Choosing a comparison

The assertions differ on three axes: whether trailing spaces matter, whether the comparison is collation-driven, and whether the operands are limited to 4000 characters.

|  | Trailing space significant? | Collation-driven? | Max length |
|---|---|---|---|
| `Equals` / `NotEquals` | no (padding) | database default | 4000 |
| `EqualsOrdinal` / `NotEqualsOrdinal` | no (padding) | `BIN2` (binary) | 4000 |
| `MaxEquals` / `MaxNotEquals` | no (padding) | database default | any |
| `MaxEqualsOrdinal` / `MaxNotEqualsOrdinal` | no (padding) | `BIN2` (binary) | any |
| `CollateEquals` / `CollateNotEquals` | no (padding) | caller-supplied | 4000 |
| `CollateMaxEquals` / `CollateMaxNotEquals` | no (padding) | caller-supplied | any |
| `BinaryEquals` / `BinaryNotEquals` | **yes** | none (byte-level) | any |

Use `*Ordinal` when you need case- or accent-sensitive comparison but do not care about trailing spaces. Use `Binary*` when the exact byte sequence matters, including trailing spaces. Use `Collate*` when the comparison must follow a specific collation's rules (e.g. testing application logic that depends on a language-specific sort order).

## `sql_variant` and the 4000-character limit

`Equals` and `NotEquals`, and the `Is*` assertions accept `sql_variant`, which can hold any SQL Server type but caps `nvarchar`/`varchar` values at 4000 characters and fail with a truncation error for large strings. If your value may be longer, use the `Max*` variant of the same assertion (`MaxEquals`, `IsMaxNull`, `IsMaxEmpty`, `IsMaxNumeric`, ...), which accepts `nvarchar(max)` directly. Most types (integers, decimals, dates, strings) convert to `nvarchar(max)` implicitly; types that do not (e.g. `varbinary`, `xml`, `sql_variant`) must be cast explicitly:

```sql
declare @a nvarchar(max) = cast(@first_value as nvarchar(max))
declare @b nvarchar(max) = cast(@second_value as nvarchar(max))

exec Assert.MaxEquals @a, @b;
```

### Control flow

| Procedure | Signature | Fails when |
|---|---|---|
| `Raises` | `@proc sysname, @err_number int = null, @label` | the procedure does **not** raise an error, or (when `@err_number` is provided) it raises an error with a different number. `@proc` may be schema-qualified (`'dbo.test_x'`) or unqualified (`'test_x'`). The procedure must be callable with no arguments. |

### Helpers

The `Assert` schema also contains helpers that are not assertions. They are
excluded from test discovery, like the assertion procedures themselves.

| Procedure | Signature | Purpose |
|---|---|---|
| `_drop_helpers` | `@schema sysname` | Drops procedures in `@schema` whose names end with `_warmup`, `_setup`, `_teardown`, `_cooldown`, or `_internal`. Intended for use in a `coolDown` script to remove setup/teardown procedures a test file created. |

Example:

```sql
-- in a coolDown script
exec sstr._drop_helpers 'dbo';
```

`_drop_helpers` does not delete data; it only drops procedures that match the
naming convention. If `@schema` is `NULL` or does not exist, it prints a
message and returns without touching anything.

## Examples

```sql
-- Equality
exec Assert.Equals @result, 30;
exec Assert.NotEquals @result, 0;

-- Comparison
exec Assert.IsGT @result, 10;
exec Assert.IsBetween @result, 10, 20;

-- Null
exec Assert.IsNull @maybeNull;
exec Assert.IsNotNull @result;

-- ✅ Works (int, implicit conversion)
exec Assert.MaxEquals 42, 42;

-- ✅ Works (decimal, implicit conversion)
exec Assert.MaxEquals 3.14, 3.14;

-- ✅ Works (datetime, implicit conversion)
exec Assert.MaxEquals '2025-01-01', '2025-01-01';

-- ✅ Works (large strings, the main use case)
declare @a nvarchar(max) = replicate(cast(N'x' as nvarchar(max)), 5000)
declare @b nvarchar(max) = replicate(cast(N'x' as nvarchar(max)), 5000)

exec Assert.MaxEquals @a, @b;

-- ❌ Fails (varbinary needs explicit cast)
declare @v1 varbinary(max) = 0x0102;

exec Assert.MaxEquals @v1, @v1;   -- error: implicit conversion not allowed
exec Assert.MaxEquals cast(@v1 as nvarchar(max)), cast(@v1 as nvarchar(max));  -- works

-- ❌ Fails (xml needs explicit cast)
declare @x xml = '<a/>';

exec Assert.MaxEquals @x, @x;   -- error
exec Assert.MaxEquals cast(@x as nvarchar(max)), cast(@x as nvarchar(max));  -- works

-- Choosing a comparison
-- Same values, four different questions:
exec Assert.Equals         'Hello', 'hello';   -- pass under a CI collation
exec Assert.EqualsOrdinal  'Hello', 'hello';   -- fail (case differs)
exec Assert.BinaryEquals   'Hello', 'hello';   -- fail (bytes differ)
exec Assert.BinaryEquals   'Hello', 'Hello ';  -- fail (trailing space is significant)
exec Assert.EqualsOrdinal  'Hello', 'Hello ';  -- pass  (ANSI padding ignores trailing space)

-- Any error is acceptable
exec Assert.Raises 'dbo.test_should_throw';

-- Only error 50001 is acceptable
exec Assert.Raises 'dbo.test_should_throw', 50001;
exec Assert.Raises 'dbo.test_should_raise', 50001, 'after insert';
```

Raises practical example:

```sql
-- The helper lives in dbo (not sstr), so sstr does not treat it as a test.
-- The _internal suffix means sstr._drop_helpers 'dbo' will drop it in a custom cooldown.sql.
-- cooldown.sql
--    exec sstr._drop_helpers 'dbo'
--
create or alter proc dbo.div_by_zero_fails_internal
as
begin
  declare @a int = 10;
  declare @b int = 0;

  select @a / @b;
end
go

-- Asserts that the helper raises any error.
create or alter proc sstr.div_by_zero_fails
as
begin
  exec Assert.Raises 'dbo.div_by_zero_fails_internal';
end
go

-- Asserts that the helper raises error 8134 specifically.
create or alter proc sstr.div_by_zero_fails_with_8134
as
begin
  exec Assert.Raises 'dbo.div_by_zero_fails_internal', 8134;
end
go
```

## Limitations

- `Equals`/`NotEquals` compare as strings; `1.0` (decimal) and `1.00` (decimal) may compare as different strings. For strict numeric equality, cast explicitly in the test:
  ```sql
  declare @a decimal(18, 2) = cast(@first_value as decimal(18,2))
  declare @b decimal(18, 2) = cast(@second_value as decimal(18,2))
  
  exec Assert.Equals @a, @b;
  ```
- Numeric comparisons cast to `float`. For `datetime` comparisons, cast explicitly:
  ```sql
  declare @a float = cast(@first_value as float)
  declare @b float = cast(@second_value as float)
  
  exec Assert.IsGT @a, @b;
  ```
  (Date-specific assertions may be added in future versions.)

## Customizing the schema

Using `assertSchema` in `sstr.config.json` you can customize the schema of assertion procedures if you need.

Change `assertSchema` in the config:

```json
{
  "assertSchema": "MyAssert"
}
```

Then, you can call assertions as `exec MyAssert.Equals @a, @b`.

If the schema does not exist, `sstr` creates it. The assertion procedures are replaced by `sstr`'s deployment.

> Procedures in `assertSchema` are **excluded from test discovery**, so they are never run as tests.

## Related projects

- [DbMold](https://github.com/ironcodev/dbmold) — idempotent, forward-only schema
  manipulation for SQL Server. Provides `m.table_exists`, `m.column_exists`,
  `m.default_exists`, `m.get_default`, `m.column_info`, and idempotent
  `create_*` / `drop_*` procedures. If you need general-purpose SQL helpers,
  install DbMold alongside `sstr`.
