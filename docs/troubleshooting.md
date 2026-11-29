# Troubleshooting

## `sqlcmd: command not found`

`sqlcmd` must be on `PATH`. Install it:

```bash
# Windows
winget install sqlcmd

# macOS
brew install sqlcmd

# Ubuntu / Debian
apt-get install sqlcmd
```

Verify with `sqlcmd -?`. On Windows, `where sqlcmd` should print a path.

### `spawn sqlcmd ENOENT` on Windows

If `where sqlcmd` (or `where.exe sqlcmd`) finds `sqlcmd` but Node.js still
reports `ENOENT`, the terminal (or `vscode`) was likely opened before `sqlcmd`
was installed or before `PATH` was updated. Close and reopen the terminal
(or `vscode`) so the new `PATH` is picked up.

You can also use the following environment variable in `.env.sstr` file to manually set `sqlcmd` path.

If `sqlcmd` is installed but not on `PATH`
(e.g. on locked-down servers or CI runners), or if you have multiple `sqlcmd`
versions installed and want to use a specific one, set `SSTR_SQLCMD_PATH`:

```powershell
$env:SSTR_SQLCMD_PATH = "C:\Program Files\SqlCmd\sqlcmd.exe"
sstr run
```

## `Login failed for user ...`

- Check `connection.server`, `connection.username`, `connection.password`.
- If using Windows authentication (`trustedConnection: true`), the SQL Server must allow Windows logins.
- If using SQL authentication, ensure the login exists and is enabled.
- Increase `loginTimeout` if the server is slow to respond.

Test the connection independently:

```bash
sstr connect --env development --detailed-report
```

The `--detailed-report` flag prints the exact `sqlcmd` command and its raw output.

## `Database "sstr_testdb" already exists`

The default test database `sstr_testdb` must not pre-exist. Either:

- Drop it:
  ```sql
  alter database [sstr_testdb] set single_user with rollback immediate;
  drop database [sstr_testdb];
  ```
- Or set `testDb` to a different name in `sstr.config.json`.

If a previous run crashed and left `sstr_testdb` behind, run:

```bash
sstr clean --yes
```

## `Cannot open backup device ...`

The SQL Server service account cannot write to `backupPath`. Choose a directory that the service account can write to.

- On Windows: `C:\Program Files\Microsoft SQL Server\MSSQL16.MSSQLSERVER\MSSQL\Backup` or `...\DATA`.
- On Linux: `/var/opt/mssql/backups`.

If `backupPath` is empty, `sstr` asks SQL Server for its default paths. If those are also inaccessible, set `backupPath` explicitly.

If the error shows a path like `...\Backup\NULL\...`, the server returned
`NULL` for `InstanceDefaultBackupPath` and the tool previously treated it as
a directory. This is fixed in version `2.2.2`; set `backupPath` explicitly if you are on an older version, or upgrade.

Run `sstr server paths` to see the paths the server reports. These are the
paths `sstr` uses when `backupPath` is empty.

## `Cannot drop database ... because it is currently in use`

Active sessions are holding the database. Run:

```bash
sstr server db
sstr sessions list --db sstr_testdb
```

to see who is connected, then:

```bash
sstr sessions drop sstr_testdb --yes
```

to release it. `sstr clean --yes` also drops `sstr_*` databases and will fail
with the same error if sessions are active.

## `A file activation error occurred` (Msg 5105) during RESTORE

This means SQL Server cannot create the restored `.mdf`/`.ldf` files at the target path. The directory in `backupPath` must be writable by the service account **for data files**, not just for `.bak` files.

- Prefer the `DATA` directory over the `Backup` directory.
- On Windows, the path uses backslashes; `sstr` builds the `MOVE` clause with the correct separator for the platform.

## Tests are discovered but never executed

- Check `testMatch` against the **bare procedure name** (without schema), e.g. `test_sum_should_return_sum`.
- Or put procedures in any schema specified in `testSchema`; those are always treated as tests.
- Procedures in `assertSchema` (default `Assert`) are **always excluded**.

Use `sstr list` to see which files are discovered:

```bash
sstr list
sstr list --test-regex "tests/.*\\.sql$"
```

## A test file fails but no procedures are run

This is expected. If the file itself fails during execution (syntax error, missing object), `sstr` reports it as `(entire script)` and skips its procedures. Fix the file's top-level statements first.

The report shows:

```text
Skipped files (script execution failed):
  ! C:/project/tests/broken.test.sql
      reason: ...
```

## Assertion fails with "Implicit conversion from data type sql_variant ..."

`sstr`'s assertions accept `sql_variant` and cast internally. If you see this error, it likely comes from **your own** stored procedure, not from `sstr`. For example, `@a + @b` where both are `sql_variant` fails; cast explicitly:

```sql
set @result = cast(@a as int) + cast(@b as int);
```

## `--no-transaction` and leaked data

With `--no-transaction`, data changes made by one test remain in the test database and may affect subsequent tests. Use it only when test procedures commit internally. In that case, reset state via `warmUp` or `preScript`.

## `sstr clean` aborts in CI

`sstr clean` requires `--yes` in non-TTY environments. Add it:

```bash
sstr clean --yes
```

Preview first with:

```bash
sstr clean --dry-run
```

## Node.js `Assertion failed: !(handle->flags & UV_HANDLE_CLOSING)`

This is a known Node.js bug on Windows (versions 23–25) that can appear when a process exits while async work is still pending. It is unrelated to `sstr`. Use a Node.js LTS release (20 or 22) to avoid it.

## Getting more detail

- `sstr connect --detailed-report` — connection diagnostics.
- `sstr run --detailed-report` — every `sqlcmd` command and its raw output.
- `sstr config --env development` — the final merged config.
- `sstr run --keep-db` — inspect the test database after the run. Clean up with `sstr clean --yes`.

## Invalid JSON in per-test options

If `sstr` aborts with:

```text
Invalid JSON in "tests/sum.test.json": ...
```

fix the JSON syntax. You can validate it with:

```bash
node -e "JSON.parse(require('fs').readFileSync('tests/sum.test.json','utf8'))"
```

## Unknown option warning

```text
[sstr] Warning: Unknown option "timer" in "options" of "tests/sum.test.json".
```

The warning does not stop the run. Check the spelling against the list in
[Writing Tests](writing-tests.md#options).

### UTF-16 or UTF-8 BOM files

`sstr` reads all text files (test scripts, config files, per-test options,
and its own assertion script) and converts them to UTF-8 internally. The
following encodings are supported:

- UTF-8 without BOM
- UTF-8 with BOM
- UTF-16 LE with BOM
- UTF-16 BE with BOM

If you still see garbled output, ensure the file is saved with one of these
encodings and does not mix encodings. On Windows, Notepad sometimes saves
files as UTF-16 LE with BOM; `sstr` handles this automatically.
