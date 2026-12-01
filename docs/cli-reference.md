# CLI Reference

The binary is `sstr`. It can be used as a global command (`npm install -g sql-server-test-runner`) or via `npx`.

```text
sstr [command] [options]
```

Every command has an in-terminal help page: `sstr help <command>`, for
example `sstr help run` or `sstr help server db`.

## Synopsis

```text
sstr
    [-v | --version]
    [-? | -h | --help]

sstr run [options]
sstr init [options]
sstr list [options]
sstr config [options]
sstr connect [options]
sstr clean [options]
```

> Running `sstr` with **no arguments** prints the tool name and version, then exits with code `0`. Tests are only executed by the explicit `sstr run` command.

## Commands

### `sstr run`

Executes all discovered test files against a temporary test database and prints a report. This is the only command that executes tests.

Behavior:

1. Loads and validates the merged config.
2. Verifies the connection.
3. Creates (or backs up and restores) the test database.
4. Deploys assertion procedures.
5. Runs `warmUp`, then each test file with its `preScript`/`postScript`, then `coolDown`.
6. Prints the report and drops the test database (unless `--keep-db`).

Exit codes: `0` all passed, `1` fatal error, `2` at least one test failed.

```bash
sstr run
sstr run --env development
sstr run --report-type junit --no-color --bail > report.xml
```

`--file <regex>` narrows which test files are discovered, by matching against
each file's relative path (forward-slash normalized, case-insensitive). It
runs before any file is executed, so non-matching files cost nothing.

`--filter <regex>` narrows which test procedures run, by matching against
`schema.procedure` after each file's DDL executes. The file still runs (its
procedures must be created to be discovered), but only matching procedures
are executed.

The two compose: `--file` selects files, `--filter` selects procedures within
those files.

```bash
sstr run --file "column_api"
sstr run --file "tests/functions/" --filter "nullable"
sstr run --test-regex "tests/procedures/.*" --file "create_column"
```

`--file` and `--filter` both override the file-level `skip` in
`tests/sstr.json`: a file the user asked for explicitly is not skipped.
Per-SP `skip` in `tests/<name>.test.json` still applies.

`--test-regex` replaces the discovery regex. `--file` is an additional filter
applied after discovery. Use `--test-regex` when you want to change what counts
as a test file; use `--file` when you want to narrow an existing set.

### `sstr init`

Creates a starter `sstr.config.json` in the current directory. Fails if the file already exists.

The generated config sets `testSchema` to `"sstr"`. The assertion script creates the `sstr` schema in the test database, so you can put test procedures there without a `test_` prefix.

```bash
sstr init
```

### `sstr list [active|skipped|all]`

Lists test files discovered by `testRegex` and exits without connecting to the
database. The optional sub-command selects which files to show:

| Sub-command | Output |
|---|---|
| `active` (default) | Files that are not skipped |
| `skipped` | Files skipped by `tests/sstr.json` |
| `all` | Every discovered file; skipped ones are shown in yellow with a `(skipped)` marker |

```bash
sstr list
sstr list active
sstr list skipped
sstr list all
sstr list all --env development
sstr list --test-regex "tests/.*\\.sql$"
```

### `sstr config [full]`

Prints the final merged config as JSON and exits. May contain credentials — do not save or share it unredacted.

With the optional `full` sub-command, prints the **effective** config: every
key the tool actually uses, including built-in defaults. Keys that came from
your `sstr.config.json` (or env file, or CLI overrides) are printed normally;
keys filled in by built-in defaults are dimmed (on a TTY). This is useful to
see exactly what the tool is using, not just what you wrote.

```bash
sstr config
sstr config full
sstr config --env development
sstr config full --env development
```

On a non-TTY (CI, redirected output), `config full` prints plain JSON with no
colors, so `sstr config full > effective.json` produces a valid JSON file.

### `sstr connect`

Verifies that the connection succeeds and prints basic server info. Does not create, back up, restore, or drop anything.

```bash
sstr connect
sstr connect --env development --detailed-report
```

Sample output:

```text
Connecting to "localhost" (master)...
  server:        Microsoft SQL Server 2022 (RTM-CU13) ...
  default db:    master
  connected in:  18 ms
OK
```

Exit codes: `0` connection succeeded, `1` connection failed or config invalid.

`connect` only supports `--report-type console`. `--bail` and `--keep-db` are rejected.

### `sstr server info`

Prints server identity and capability properties: server name, host (from your
config), machine, instance, version, product level, edition, engine edition,
collation, LCID, authentication mode, and flags for clustering, HADR, and
full-text. Read-only.

```bash
sstr server info
sstr server info --env ci --detailed-report
```

Sample output:

```text
server:           DESKTOP-TJRLNL8\I2K22
host (config):    .\i2k22
machine:          DESKTOP-TJRLNL8
instance:         I2K22
version:          16.0.1000.6 (RTM)
edition:          Developer Edition (64-bit)
engine edition:   3 (Enterprise)
collation:        SQL_Latin1_General_CP1_CI_AS
LCID:             1033 (1252, SQL_Latin1_General_CP1_CI_AS)
auth (config):    Windows (trusted)
test database:    sstr_testdb
```

`server info` only supports `--report-type console`.

### `sstr server paths`

Prints the SQL Server instance's default data, log, and backup paths, as
reported by `SERVERPROPERTY('InstanceDefaultDataPath')`,
`SERVERPROPERTY('InstanceDefaultLogPath')`, and
`SERVERPROPERTY('InstanceDefaultBackupPath')`. These are the values `sstr`
uses to resolve `backupPath` when it is empty in `sstr.config.json`.

Read-only. Does not create, back up, restore, or drop anything.

```bash
sstr server paths
sstr server paths --env development --detailed-report
```

Sample output:

```text
data:     C:\Program Files\Microsoft SQL Server\MSSQL16.MSSQLSERVER\MSSQL\DATA\
log:      C:\Program Files\Microsoft SQL Server\MSSQL16.MSSQLSERVER\MSSQL\DATA\
backup:   C:\Program Files\Microsoft SQL Server\MSSQL16.MSSQLSERVER\MSSQL\Backup\
```

A property that is not configured on the instance prints `(not configured)`.

`server paths` only supports `--report-type console`.

### `sstr server db`

Lists databases on the server, with state, recovery model, and size.
Names matching `sstr_*` are marked with `(sstr)`, so you can see what
`sstr clean` would target. Read-only.

```bash
sstr server db
sstr server db --pattern sstr
sstr server db --env ci
```

Sample output:

```text
name                  state     recovery    size_mb
--------------------  --------  ----------  ----------
Book_db               ONLINE    SIMPLE          12.50
master                ONLINE    SIMPLE           4.50
sstr_testdb (sstr)    ONLINE    SIMPLE           8.00
tempdb                ONLINE    SIMPLE          16.00
```

`--pattern <text>` filters by name substring (`LIKE '%text%'`).

`server db` only supports `--report-type console`.

### `sstr server features`

Prints capability flags that affect how tests run and what they can assert:
clustered, HADR, full-text, PolyBase, in-memory OLTP, tempdb metadata
memory-optimization, CLR, and FILESTREAM status for the test database and
`master`. Read-only.

```bash
sstr server features
sstr server features --env ci
```

Sample output:

```text
clustered:            no
hadr enabled:         no
full-text:            no
polybase:             no
in-memory OLTP:       yes
tempdb metadata MO:   no
CLR enabled:          no
integrated-only:      yes
FILESTREAM (test):    no
FILESTREAM (master):  no
```

A flag that the server does not report (for example, `IsXTPSupported` on
SQL Server 2014) prints `(unknown)`.

`server features` only supports `--report-type console`.

### `sstr sessions list`

Lists active user sessions, with login, host, program, database, status, and
open transaction count. Without `--db`, shows all user sessions except the
`sqlcmd` process that runs the query. With `--db <name>`, shows only sessions
on that database; the database column is highlighted. Read-only.

```bash
sstr sessions list
sstr sessions list --db sstr_testdb
sstr sessions list --env ci
```

Sample output:

```text
id   login          host           program                   database      status   tx
---  -------------  -------------  ------------------------  ------------  -------  --
 52  sa             DESKTOP-ABC    Microsoft SQL Server Mgmt  sstr_testdb   sleeping  0
 57  DOMAIN\alice   WORKSTATION-1  ssms.exe                  sstr_testdb   running   1
```

`sessions list` only supports `--report-type console`.

By default, background and system sessions (service accounts, SQL Server
internal programs), service logins (`NT SERVICE\...`, `NT AUTHORITY\...`) and
sessions whose current database is `master` are hidden. Use `--all` to show
every session. `--db <name>` shows only sessions on that database and ignores
the default filters.

### `sstr sessions drop <db>`

Drops active sessions on `<db>` so the database can be dropped or altered.
Runs `ALTER DATABASE ... SET SINGLE_USER WITH ROLLBACK IMMEDIATE`, then
restores `MULTI_USER`. The database itself is not dropped.

```bash
sstr sessions drop sstr_testdb
sstr sessions drop sstr_testdb --yes
```

Behavior:

- If the database does not exist, prints `Database "<db>" not found.` and exits `1`.
- If there are no sessions, prints `No active sessions on "<db>".` and exits `0`.
- Otherwise, lists the sessions and asks for confirmation (unless `--yes`).
- In a non-TTY, requires `--yes` (same rule as `sstr clean`).

Safety:

- Refuses system databases (`master`, `model`, `msdb`, `tempdb`).
- Refuses database names that do not start with `sstr_` unless `--force` is given.

`sessions drop` only supports `--report-type console`.

### `sstr clean`

Removes leftover artifacts from previous runs:

- the test database (`testDb`, default `sstr_testdb`) if it exists,
- restored copies matching `{testDb}_sstr_*`,
- `.bak` files named `sstr_*.bak` inside `backupPath` (unless `--keep-backups`).

Never touches source databases, unrelated user databases, or files outside `backupPath`. The config file is never deleted.

```bash
sstr clean --dry-run
sstr clean
sstr clean --yes
sstr clean --yes --keep-backups
```

In non-TTY environments, `sstr clean` aborts unless `--yes` is given.

### `sstr skip <all|target>`

Adds or updates a `"skip": true` entry in `tests/sstr.json` for the given
target. `all` applies to every discovered test file. `tests/sstr.json` is
created (with `{ "files": {} }`) if it does not exist.

`<target>` is resolved against the discovered test files by basename, by
basename without `.test`, or by relative path (with or without `.sql`). If
more than one file matches, the command fails and lists the candidates; use
the relative path to disambiguate.

```bash
sstr skip all
sstr skip column_api
sstr skip tests/functions/column_api.test.sql
```

Other options on the same entry (`logExecution`, `preScript`, `postScript`,
...) are preserved; only `skip` is changed. The file is rewritten with 2-space
indentation.

`sstr skip` only supports `--report-type console`.

### `sstr unskip <all|target>`

Sets `"skip": false` for the given target. Same resolution rules as
`sstr skip`. Does not remove the entry; it writes `skip: false`, so other
options on the entry stay intact.

```bash
sstr unskip all
sstr unskip column_api
```

### `sstr options`

Prints a sample per-SP options JSON file. Redirect it next to a test file:

```bash
sstr options > tests/sum.test.json
```

For file-level options, create `tests/sstr.json` manually:

```json
{
  "files": {
    "sum": { "skip": true }
  }
}
```

See [Writing Tests](https://github.com/ironcodev/sql-server-test-runner/blob/main/docs/writing-tests.md) for the full reference,
or run `sstr help options`.

### `sstr help [command|all]`

Prints help.

- With no argument: a short menu of all commands.
- With a command name: that command's help. Sub-commands are supported
  (`sstr help server db`, `sstr help sessions drop`).
- With `all`: the full help page, identical to `sstr --help`.

```bash
sstr help
sstr help run
sstr help server db
sstr help all
```

## General options

### `-v`, `--version`

Prints the version and exits.

### `-?`, `-h`, `--help`

Prints the help banner (including the version) and exits.

> On Windows `cmd.exe`, `?` is a wildcard. Use `sstr -h` or `sstr ^?`.

## Config and directory options

Accepted by every command except `init`.

### `-c`, `--config <path>`

Uses `<path>` as the base config file instead of `sstr.config.json`.

### `-e`, `--env <name>`

Merges `sstr.config.{name}.json` on top of the base config.

### `-d`, `--cwd <path>`

Changes the working directory. All relative paths in the config and test discovery are resolved from here.

## Test selection

### `-tr`, `--test-regex <regex>`

Overrides `testRegex` from the config. Matched against the relative path of each `.sql` file. Accepted by `run` and `list`.

## Output options

### `--color` / `--no-color`

Force colored output on or off. When neither is given, color is enabled only if `stdout` is a TTY. `json` and `junit` reports never use color.

### `-rt`, `--report-type <console|json|junit>`

Selects the report format written to `stdout`. `connect` and `clean` only support `console`.

| Value | Format |
|---|---|
| `console` (default) | Human-readable, colored |
| `json` | Machine-readable JSON |
| `junit` | JUnit XML |

### `-dr`, `--detailed-report`

Prints every `sqlcmd` command, its exit code, and its raw `stdout`/`stderr` to `stderr`. Accepted by `run`, `connect`, and `clean`.

## Execution control

### `-b`, `--bail`

Stops at the first failing test. Remaining test procedures are skipped. `postScript` and `coolDown` still run so cleanup happens. Accepted by `run` only.

### `-kd`, `--keep-db`

Skips the final `DROP DATABASE`. The test database name is printed at the end. The backup file, if any, is also preserved. Accepted by `run` only.

### `-qt`, `--query-timeout <seconds>`

Overrides `queryTimeout` from the config. Non-negative integer; passed to `sqlcmd` as `-t`. Accepted by `run`, `connect`, and `clean`.

### `-nt`, `--no-transaction`

`--no-transaction` overrides the per-test `transaction` option for every test, including those set in per-file JSON files. Accepted by `run` only.

By default, each test procedure is executed inside a `BEGIN TRANSACTION` … `ROLLBACK` block, so any data changes it makes are discarded when the procedure finishes, and tests cannot leak state into each other. Use this flag only when a test procedure (or a procedure under test) issues its own `COMMIT`; in that case the wrapper cannot roll the changes back and the test would otherwise fail with a misleading error about a missing transaction.

```bash
sstr run
sstr run --no-transaction
```

> ⚠️ With `--no-transaction`, data changes made by one test remain in the test database and may affect subsequent tests. Use it only when you know the test procedures commit internally, and prefer resetting state via `warmUp` / `preScript` in that case.

## Clean options

### `--dry-run`

Lists what would be dropped and deleted, then exits without changing anything. Accepted by `clean` only.

### `--keep-backups`

Drops databases but leaves `.bak` files untouched. Accepted by `clean` only.

### `-y`, `--yes`

Skips the interactive confirmation prompt. Required when `stdin` is not a TTY. Accepted by `clean` only.

## Command–option matrix

| Option | `run` | `init` | `list` | `config` | `connect` | `server` | `clean` |
|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| `-v, --version` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `-?, -h, --help` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `-c, --config` | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `-e, --env` | ✓ | — | ✓ | ✓ | ✓ | ✓ | ✓ |
| `-d, --cwd` | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| `-tr, --test-regex` | ✓ | — | ✓ | — | — | — | — |
| `-f, --filter` | ✓ | — | — | — | — | — |
| `--color` / `--no-color` | ✓ | — | — | — | ✓ | ✓ | — |
| `-rt, --report-type` | ✓ | — | — | — | ✓ (console only) | ✓ (console only) | ✓ (console only) |
| `-b, --bail` | ✓ | — | — | — | — | — | — |
| `-kd, --keep-db` | ✓ | — | — | — | — | — | — |
| `-qt, --query-timeout` | ✓ | — | — | — | ✓ | ✓ | ✓ |
| `-dr, --detailed-report` | ✓ | — | — | — | ✓ | ✓ | ✓ |
| `-nt, --no-transaction` | ✓ | — | — | — | — | — | — |
| `--dry-run` | — | — | — | — | — | — | ✓ |
| `--keep-backups` | — | — | — | — | — | — | ✓ |
| `-y, --yes` | — | — | — | — | — | — | ✓ |

## Exit codes

| Code | Meaning |
|---|---|
| `0` | All tests passed / connection succeeded / nothing to clean. |
| `1` | A fatal error (config, connection, deployment, missing script, cleanup failure, etc.). |
| `2` | At least one test failed. |

## Recipes

```bash
# Bootstrap
sstr init

# Verify connection
sstr connect --env development

# Preview
sstr list
sstr config --env development

# Local run
sstr run --env development

# CI run
sstr run --env ci --report-type junit --no-color --bail > report.xml

# Debug one file
sstr run --test-regex "tests/sum\\.test\\.sql$" --detailed-report --keep-db --no-color

# Clean leftovers
sstr clean --dry-run
sstr clean --yes
```