import { writeFile, access, readdir, unlink, mkdir } from "fs/promises";
import { join, dirname, relative } from "path";
import { constants } from "fs";
import { fileURLToPath } from "url";
import { createInterface } from "readline/promises";

import { loadConfig, validateConfig, mergeCliOverrides } from "./config.js";
import { run } from "./runner.js";
import { discoverTestFiles } from "./discover.js";
import { checkConnection, databaseExists, dropDatabase, listSstrDatabases } from "./database.js";
import { runSqlcmd, buildConnectionArgs } from "./sqlcmd.js";
import { loadSstrEnv } from "./env.js";
import { readTextFile } from "./file-utils.js";
import { deepMerge, hasPath, makeColorizer } from "./util.js";
import { getFileOptions, loadProjectOptions } from "./options.js";

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// ============================================================
// Banner and help
// ============================================================

function getName(version) {
  return `sql-server-test-runner (sstr) v${version}`;
}

function printBanner(version) {
  console.log(getName(version));
  console.log("  A test runner for unit testing SQL Server databases, powered by sqlcmd.");
  console.log("");
  console.log('Run "sstr run" to execute tests, or "sstr --help" for usage.');
}

const COMMAND_HELP = {
  run: `
sstr run [options]

Execute test files and print a report.

Options:
  -c, --config <path>           Base config file (default: sstr.config.json)
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  -tr, --test-regex <regex>     Override testRegex (which files are tests)
  -F, --file <regex>            Run only files whose relative path matches
  -f, --filter <regex>          Run only procedures whose schema.name matches
  -rt, --report-type <type>     console | json | junit (default: console)
  --color / --no-color          Force color on or off
  -b, --bail                    Stop at the first failing test
  -kd, --keep-db                Do not drop the test database
  -nt, --no-transaction         Do not wrap each test in a transaction
  -qt, --query-timeout <sec>    Override queryTimeout
  -dr, --detailed-report        Print every sqlcmd command and raw output

Examples:
  sstr run
  sstr run --env development
  sstr run --file column_api --filter nullable
  sstr run --report-type junit --no-color --bail > report.xml
`,
  init: `
sstr init

Create a starter sstr.config.json in the current directory. Fails if the file
already exists.

The generated config sets testSchema to "sstr" and does not set backupPath,
so sstr asks SQL Server for its default backup path at run time.

Example:
  sstr init
`,
  list: `
sstr list [active|skipped|all] [options]

List discovered test files without connecting to the database.

  active (default)   Files that are not skipped
  skipped            Files skipped by tests/sstr.json
  all                Every discovered file; skipped ones in yellow with a
                     "(skipped)" marker

Options:
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  -tr, --test-regex <regex>     Override testRegex
  --color / --no-color          Force color on or off

Examples:
  sstr list
  sstr list active
  sstr list skipped
  sstr list all
  sstr list all --env development
`,
  config: `
sstr config [full] [options]

Print the merged config as JSON. May contain credentials — do not save or
share it unredacted.

  (no argument)   Config as loaded from sstr.config.json, the env file, and
                  CLI overrides.
  full            Effective config with built-in defaults filled in. Keys that
                  came from your config print normally; keys filled in by
                  defaults are dimmed on a TTY. In a non-TTY, prints plain JSON.

Options:
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  --color / --no-color          Force color on or off (affects "full")

Examples:
  sstr config
  sstr config full
  sstr config full --env development > effective.json
`,
  connect: `
sstr connect [options]

Verify that the connection succeeds and print basic server info. Read-only:
does not create, back up, restore, or drop anything.

Options:
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  -qt, --query-timeout <sec>    Override queryTimeout
  -dr, --detailed-report        Print every sqlcmd command and raw output
  --color / --no-color          Force color on or off

Exit codes:
  0   Connection succeeded
  1   Connection failed or config invalid

Examples:
  sstr connect
  sstr connect --env development --detailed-report
`,
  clean: `
sstr clean [options]

Drop leftover sstr_* databases and remove sstr_*.bak files from backupPath.

Targets:
  - Restored copies matching {testDb}_sstr_* (left behind by a crashed or
    interrupted run, or by --keep-db)
  - sstr_testdb, only when testDb is not configured
  - sstr_*.bak in backupPath (unless --keep-backups)

It never drops testDb itself (that is your database), other databases, or
files outside backupPath.

Options:
  --dry-run                     Show what would be removed, change nothing
  --keep-backups                Drop databases, keep .bak files
  -y, --yes                     Skip the confirmation prompt (required in a
                                non-TTY)
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  -qt, --query-timeout <sec>    Override queryTimeout
  -dr, --detailed-report        Print every sqlcmd command and raw output

Examples:
  sstr clean --dry-run
  sstr clean --yes
  sstr clean --yes --keep-backups
`,
  options: `
Per-test options

Two files control test behavior:

1. tests/sstr.json        - file-level options
2. tests/<name>.test.json - per-SP options (flat object)

tests/sstr.json:

  {
    "files": {
      "sum": { "skip": true, "logExecution": true },
      "users.test": { "skip": true },
      "procedures/phase1/sum": { "timeout": 60 }
    }
  }

  Keys are matched against the basename (with or without .test) or the
  path relative to tests/. More specific keys override less specific ones.

tests/sum.test.json:

  {
    "test_sum_should_return_sum": { "timeout": 30 },
    "test_sum_should_return_zero": { "skip": true }
  }

Available options:

  transaction   boolean   Wrap the test in a transaction and roll it back
                          (default: true). Set to false for tests that commit
                          internally.

  logExecution  boolean   Measure and report the execution time of this test
                          (default: false).

  skip          boolean   Skip this test; it is reported as skipped
                          (default: false).

  timeout       number    Query timeout in seconds for this test
                          (default: null, which uses the global queryTimeout).

  preScript     string    Path to a .sql file that runs before this test
                          (relative to --cwd). Default: null.

  postScript    string    Path to a .sql file that runs after this test
                          (relative to --cwd). Default: null.

  throws        boolean   If true, the test must fail with any error.
                | number  If a number, the test must fail with that SQL Server
                          error number (default: false).
                          
  sessionOptions  object    Session-level SET options applied before the
                            test runs. Keys are snake_case (ansi_padding,
                            xact_abort, ...); values are "ON"/"OFF" or
                            true/false. Default: {} (no SET emitted).
Priority (low to high):

  1. sstr defaults
  2. defaultTestOptions in sstr.config.json
  3. files.<name> in tests/sstr.json
  4. <procName> in tests/sum.test.json
  5. CLI switches (e.g. --no-transaction)
`,
  skip: `
sstr skip <all|target> [options]

Add or update a "skip": true entry in tests/sstr.json.

  all          Every discovered test file
  target       A file name, basename (with or without .test), or relative
               path. Resolved against discovered test files. If more than one
               file matches, the command fails and lists the candidates.

tests/sstr.json is created with { "files": {} } if it does not exist. Other
options on the same entry (logExecution, preScript, postScript, ...) are
preserved; only "skip" changes. The file is rewritten with 2-space
indentation. Keys are written in the shortest form that matches only one file.

Options:
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory

Examples:
  sstr skip all
  sstr skip column_api
  sstr skip tests/functions/column_api.test.sql
`,
  unskip: `
sstr unskip <all|target> [options]

Set "skip": false for the given target in tests/sstr.json. Same resolution
rules as "sstr skip".

  all          Every discovered test file
  target       A file name, basename, or relative path

Options:
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory

Examples:
  sstr unskip all
  sstr unskip column_api
`,
  server: `
sstr server <info|paths|db|features> [options]

Read-only sub-commands about the SQL Server instance.

  info       Server identity, version, edition, collation, and client-side
             connection info.
  paths      Default data, log, and backup paths. These are the values sstr
             uses to resolve backupPath when it is empty.
  db         List databases with state, recovery model, and size. Names
             matching sstr_* or *_sstr_* are marked "(sstr)". --pattern <text>
             filters by name substring.
  features   Capability flags: clustered, HADR, full-text, PolyBase, in-memory
             OLTP, tempdb metadata, CLR, FILESTREAM.

Options (all sub-commands):
  -c, --config <path>           Base config file
  -e, --env <name>              Merge sstr.config.<name>.json
  -d, --cwd <path>              Working directory
  -qt, --query-timeout <sec>    Override queryTimeout
  -dr, --detailed-report        Print every sqlcmd command and raw output
  --color / --no-color          Force color on or off
  -rt, --report-type <type>     console only (server sub-commands print text)

Examples:
  sstr server info
  sstr server paths
  sstr server db --pattern sstr
  sstr server features
`,
  "server info": `
sstr server info [options]

Print server identity and client-side connection info. Read-only.

Fields:
  server, host (config), machine, instance, version (product level),
  edition, engine edition, collation, LCID (charset, sort order),
  auth (config), test database

Options:
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Example:
  sstr server info --env ci --detailed-report
`,
  "server paths": `
sstr server paths [options]

Print the server's default data, log, and backup paths. Read-only.

These are the values sstr uses to resolve backupPath when it is empty:
InstanceDefaultDataPath, InstanceDefaultLogPath, InstanceDefaultBackupPath.
A property that is not configured prints "(not configured)".

Options:
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Example:
  sstr server paths --env ci
`,
  "server db": `
sstr server db [options]

List databases on the server with state, recovery model, and size. Read-only.
Names matching sstr_* or *_sstr_* are marked "(sstr)".

Options:
  --pattern <text>              Filter by name substring (LIKE '%text%')
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Examples:
  sstr server db
  sstr server db --pattern sstr
`,
  "server features": `
sstr server features [options]

Print capability flags that affect how tests run and what they can assert.
Read-only.

Fields:
  clustered, hadr enabled, full-text, polybase, in-memory OLTP,
  tempdb metadata MO, CLR enabled, integrated-only,
  FILESTREAM (test), FILESTREAM (master)

A flag the server does not report (for example IsXTPSupported on SQL Server
2014) prints "(unknown)".

Options:
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Example:
  sstr server features --env ci
`,
  sessions: `
sstr sessions <list|drop> [options]

  list                List active sessions. By default, service logins
                      (NT SERVICE\\..., NT AUTHORITY\\...) and sessions whose
                      current database is master are hidden.
  drop <db>           Drop active sessions on <db> so it can be dropped or
                      altered. Runs ALTER DATABASE ... SET SINGLE_USER WITH
                      ROLLBACK IMMEDIATE, then restores MULTI_USER. The
                      database itself is not dropped.

Options (list):
  --db <name>                   Show only sessions on this database
  --all                         Show every session (disables default filters)
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report
  --color / --no-color

Options (drop):
  -y, --yes                     Skip the confirmation prompt (required in a
                                non-TTY)
  --force                       Allow dropping sessions on a database whose
                                name does not start with sstr_
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Safety:
  Refuses system databases (master, model, msdb, tempdb).
  Refuses names not starting with sstr_ unless --force is given.

Examples:
  sstr sessions list
  sstr sessions list --db sstr_testdb
  sstr sessions list --all
  sstr sessions drop sstr_testdb --yes
`,
  "sessions list": `
sstr sessions list [options]

List active sessions. Read-only.

Options:
  --db <name>                   Show only sessions on this database
  --all                         Show every session (disables default filters)
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report
  --color / --no-color

By default, service logins (NT SERVICE\\..., NT AUTHORITY\\...) and sessions
whose current database is master are hidden.

Examples:
  sstr sessions list
  sstr sessions list --db sstr_testdb
  sstr sessions list --all
`,
  "sessions drop": `
sstr sessions drop <db> [options]

Drop active sessions on <db> so it can be dropped or altered. The database is
not dropped. Runs ALTER DATABASE ... SET SINGLE_USER WITH ROLLBACK IMMEDIATE,
then restores MULTI_USER.

Options:
  -y, --yes                     Skip the confirmation prompt (required in a
                                non-TTY)
  --force                       Allow dropping sessions on a database whose
                                name does not start with sstr_
  -c, --config <path>, -e, --env, -d, --cwd
  -qt, --query-timeout <sec>, -dr, --detailed-report

Refuses system databases (master, model, msdb, tempdb).

Examples:
  sstr sessions drop sstr_testdb
  sstr sessions drop sstr_testdb --yes
`,
  help: `
sstr help [command|all]

  (no argument)   Short menu of all commands
  <command>       Help for one command, e.g. "sstr help run"
  <command> <sub> Help for a sub-command, e.g. "sstr help server db"
  all             Full help page with all options and examples

Examples:
  sstr help
  sstr help run
  sstr help server db
  sstr help all
`,
};

const HELP_OPTIONS = `General options:
  -v, --version                 Print the program version and exit.
  -?, -h, --help                Show this help and exit.
                                On Windows cmd.exe, "?" is a wildcard; use -h
                                or escape it as "sstr ^?".

Config and directory (all commands except init):
  -c, --config <path>           Use <path> as the base config file instead of
                                sstr.config.json. Relative paths are resolved
                                against --cwd.
  -e, --env <name>              Merge sstr.config.<name>.json on top of the base
                                config. The env file is looked up next to the
                                base config.
  -d, --cwd <path>              Working directory (default: current directory).

Test selection (run, list):
  -tr, --test-regex <regex>     Override "testRegex" from the config.
  -F, --file <regex>            Run only test files whose relative path matches
                                the regex. Case-insensitive. Composes with
                                --filter and --test-regex.
  -f, --filter <regex>          Run only test procedures whose fully qualified
                                name (schema.procedure) matches the regex.
                                Case-insensitive. Composes with --file.

Output (run, connect):
  --color / --no-color          Force colored output on or off.
  -rt, --report-type <type>     console | json | junit (default: console).
                                For "connect", only console is supported;
                                json/junit are rejected.

Execution control (run, connect, clean):
  -qt, --query-timeout <sec>    Override "queryTimeout" from the config.
  -dr, --detailed-report        Print every sqlcmd command and its raw output.

Execution control (run only):
  -b, --bail                    Stop at the first failing test.
  -kd, --keep-db                Do not drop the test database at the end.
  -nt, --no-transaction         Do not wrap each test procedure in a
                                transaction. Overrides the per-test "transaction"
                                option for every test.

Clean options (clean only):
  --dry-run                     Show what would be removed, change nothing.
  --keep-backups                Only drop databases; do not delete .bak files.
  -y, --yes                     Skip confirmation prompts.

Environment:
  SSTR_SQLCMD_PATH              Path to the sqlcmd executable. If not set,
                                sstr uses "sqlcmd.exe" on Windows and
                                "sqlcmd" elsewhere, resolved via PATH.
                                Can also be set in ".env.sstr" (keys starting with
                                "SSTR_" are loaded automatically).`;

function buildMenu(version) {
  return `
${getName(version)}

Usage:
  sstr <command> [options]
  sstr help <command>                    Help for a specific command
  sstr help all                          Full help with options and examples

Commands:
  run                                    Execute test files and print a report.
  init                                   Create a starter sstr.config.json.
  list [active | skipped | all]          List discovered test files.
  config [full]                          Print the merged or effective config.
  connect                                Verify the connection and print server info.
  clean                                  Drop leftover test databases and .bak files.
  options                                Print a sample per-test options JSON file.
  skip <all|target>                      Add or update a "skip" entry in tests/sstr.json.
  unskip <all | target>                  Set "skip": false in tests/sstr.json.
  server <info | paths | db | features>  Read-only server information.
  sessions <list | drop>                 List active sessions, or drop sessions on a db.
  help [command | all | options]         This menu, a command's help, or the full help.

Run "sstr help <command>" for details, "sstr help all" for the full page
or "sstr help options" to see full list of all CLI switches.
`.trim();
}

function buildHelp(version) {
  return `
${getName(version)}

Description:
  A simple test runner for SQL Server that provides unit-testing
  database objects (sp, udf, etc.) through executing user's
  custom .sql scripts using sqlcmd and reporting failed tests.

Usage:
  sstr                             Print name and version, then exit.
  sstr <command> [options]

Commands:
  run                           Execute tests using the loaded config.
  init                          Create a default sstr.config.json in the current
                                directory. Fails if the file already exists.
  list [active|skipped|all]     List discovered test files and exit without
                                connecting to the database. "active" (default)
                                shows non-skipped files, "skipped" shows only
                                skipped files, "all" shows every file (skipped
                                ones in yellow).
  config [full]                 Print the merged config and exit. With "full",
                                every effective key is printed; keys filled in
                                by built-in defaults are dimmed. WARNING: may
                                contain credentials.
  connect                       Check that the database connection succeeds
                                and print basic server info. Does not create,
                                backup, restore, or drop anything.
  clean                         Remove leftover test databases and .bak files
                                from previous runs. Supports --dry-run,
                                --keep-backups, and --yes.
  options                       Print a sample per-test options JSON file
                                (for redirect: sstr options > tests/x.json).

  server info                   Print server identity, version, edition, collation,
                                and client-side connection info. Read-only.
  server paths                  Print the server's default data, log, and
                                backup paths. Read-only.
  server db                     List databases on the server. Names matching
                                sstr_* are marked. Read-only. Use --pattern
                                to filter by name substring.
  server features               Print capability flags: clustered, HADR,
                                full-text, PolyBase, in-memory OLTP, tempdb
                                metadata, CLR, FILESTREAM. Read-only.

  sessions list                 List active sessions. --db <name> filters to
                                one database. --all shows every session
                                (default hides system logins and master).
  sessions drop <db>            Kill active sessions on <db> so it can be
                                dropped. Requires --yes in non-TTY. Refuses
                                system databases; requires --force for
                                non-sstr_* names.
  skip <all|target>             Add or update a "skip": true entry in
                                tests/sstr.json for all test files or for one
                                file. Creates tests/sstr.json if it does not
                                exist.
  unskip <all|target>           Set "skip": false for all test files or for
                                one file.
  help [topic]                  Print general help, or help for a specific
                                command. Examples: "sstr help run",
                                "sstr help server db".

${HELP_OPTIONS}

Examples:
  sstr
  sstr help
  sstr help run
  sstr help options
  sstr help server db
  sstr help sessions drop
  sstr run
  sstr run --env development
  sstr run --file "column_api"
  sstr run --filter "create_column"
  sstr run --file "tests/functions/" --filter "nullable"
  sstr init
  sstr list
  sstr list active
  sstr list skipped
  sstr list all
  sstr list --env development
  sstr config
  sstr config full
  sstr config --env development
  sstr config full --env development
  sstr connect
  sstr connect --env ci --detailed-report
  sstr clean --dry-run
  sstr clean --yes
  sstr clean --yes --keep-backups
  sstr run --report-type junit --no-color --bail > report.xml
  sstr run --config ./configs/sstr.ci.json --env ci --query-timeout 120
  sstr run --detailed-report --keep-db --no-color 2> sstr.trace.log
  sstr options > tests/my_test.json
  sstr server info
  sstr server paths
  sstr server info --env ci --detailed-report
  sstr server db
  sstr server db --pattern sstr
  sstr server features  
  sstr sessions list
  sstr sessions list --db sstr_testdb
  sstr sessions drop sstr_testdb
  sstr sessions drop sstr_testdb --yes
  sstr skip all
  sstr skip column_api
  sstr skip tests/functions/column_api.test.sql
  sstr unskip all
  sstr unskip column_api  

Exit codes:
  0   Connection succeeded / all tests passed / nothing to clean.
  1   A fatal error (config, connection, deployment, missing script, etc.).
  2   At least one test failed.
`;
}

// ============================================================
// Small helpers
// ============================================================

async function readPackageVersion() {
  const pkgPath = join(__dirname, "..", "package.json");
  try {
    const raw = await readTextFile(pkgPath);
    const pkg = JSON.parse(raw);
    return pkg.version || "0.0.0";
  } catch {
    return "0.0.0";
  }
}

async function fileExists(path) {
  try {
    await access(path, constants.F_OK);
    return true;
  } catch {
    return false;
  }
}

async function confirm(question) {
  if (!process.stdin.isTTY) {
    throw new Error('Refusing to prompt without a TTY. Use "--yes" to proceed non-interactively.');
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = (await rl.question(question)).trim().toLowerCase();
    return answer === "y" || answer === "yes";
  } finally {
    rl.close();
  }
}

// ============================================================
// Shared context: load and validate config once per command
// ============================================================

async function prepareContext(opts) {
  const colorEnabled = opts.color === true ? true : opts.color === false ? false : Boolean(process.stdout.isTTY);

  let cfg = await loadConfig(opts.cwd, opts.env, {
    configPath: opts.configPath,
  });
  cfg = mergeCliOverrides(cfg, {
    testRegex: opts.testRegex,
    queryTimeout: opts.queryTimeout,
  });
  validateConfig(cfg);

  if (cfg.runSqlcmd == null) {
    cfg.runSqlcmd = runSqlcmd;
  }

  return { cfg, colorEnabled };
}

// ============================================================
// Commands
// ============================================================

const SAMPLE_OPTIONS_JSON = `{
  "options": {
    "transaction": true,
    "logExecution": false,
    "skip": false,
    "timeout": null,
    "preScript": null,
    "postScript": null,
    "throws": false,
    "sessionOptions": { "ansi_padding": "ON" }
  },
  "tests": {
    "example_test_name": {
      "transaction": true,
      "logExecution": true,
      "skip": false,
      "timeout": 30,
      "preScript": "tests/pre_test.sql",
      "postScript": "tests/post_test.sql",
      "throws": false
    }
  }
}`;

export async function cmdOptions(opts) {
  process.stdout.write(SAMPLE_OPTIONS_JSON + "\n");
}

const GENERAL_HELP_TOPICS = `
Available help topics:

  run      Execute test files and print a report.
  init     Create a starter sstr.config.json.
  list     List discovered test files.
  config   Print the merged config as JSON.
  connect  Verify the connection and print server info.
  clean    Drop leftover test databases and .bak files.
  options  Print a sample per-test (SP) options JSON file.
  skip     Add or update a skip entry in tests/sstr.json.
  unskip   Set skip to false in tests/sstr.json.
  server   Read-only server info, paths, databases, and features.
  sessions List or drop active sessions.
  help     Print help for a command

Usage:
  sstr help              General help
  sstr help options      Per-test options reference
`;

export async function cmdHelp(opts) {
  const version = await readPackageVersion();
  const topic = opts.helpTopic;
  const sub = opts.helpSub;

  if (!topic) {
    console.log(buildMenu(version));
    return;
  }

  if (topic === "all" && !sub) {
    console.log(buildHelp(version));
    return;
  }

  if (topic === "options" && !sub) {
    console.log(HELP_OPTIONS);
    return;
  }

  const key = sub ? `${topic} ${sub}` : topic;
  const text = COMMAND_HELP[key];

  if (text) {
    console.log(text);
    return;
  }

  throw new Error(`Unknown help topic: ${topic}. ${GENERAL_HELP_TOPICS.trim()}`);
}

const DEFAULT_CONFIG = {
  connection: {
    server: "localhost",
    username: "",
    password: "",
    trustedConnection: true,
    encrypt: false,
    trustServerCertificate: true,
  },
  loginTimeout: 15,
  queryTimeout: 180,
  testDb: "sstr_testdb",
  backupPath: "",
  cleanupBackup: false,
  testRegex: "^tests/.*\\.(test|spec)\\.sql$",
  testMatch: "^test_",
  testSchema: "sstr",
  testSchemaMatch: null,
  testSchemaExclude: null,
  assertSchema: "Assert",
  defaultTestOptions: {},
  scripts: {
    warmUp: "",
    coolDown: "",
    preScript: "",
    postScript: "",
  },
  sqlCmdOptions: {
    enableQuotedIdentifiers: true,
  },
};
const DEFAULT_CONFIG_JSON = JSON.stringify(DEFAULT_CONFIG, null, 2) + "\n";

export async function cmdInit(opts) {
  const target = join(opts.cwd, "sstr.config.json");
  if (await fileExists(target)) {
    throw new Error(`"sstr.config.json" already exists in "${opts.cwd}". Aborting.`);
  }
  await writeFile(target, DEFAULT_CONFIG_JSON, "utf-8");
  console.log(`Created "${target}".`);
}

export async function cmdConnect(opts) {
  if (opts.reportType !== "console") {
    throw new Error(`"connect" only supports --report-type console (got "${opts.reportType}").`);
  }
  if (opts.bail) throw new Error('"--bail" is only supported by "sstr run".');
  if (opts.keepDb) throw new Error('"--keep-db" is only supported by "sstr run".');

  const { cfg } = await prepareContext(opts);

  const server = cfg.connection?.server || "(unknown)";
  if (opts.detailed) {
    console.log(`Connecting to "${server}" (master)...`);
  }
  const t0 = Date.now();
  await checkConnection(cfg, { debug: opts.detailed });
  const elapsed = Date.now() - t0;

  let serverVersion = null;
  let defaultDb = null;
  try {
    const args = buildConnectionArgs(cfg, { database: "master" });
    args.push("-h", "-1", "-W", "-s", "|", "-Q", "set nocount on; select @@version as v, db_name() as d;");
    const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
    const res = await _runSqlcmd(args, {
      debug: opts.detailed,
      label: "getDatabaseInfo",
    });
    if (res.code === 0) {
      const line = res.stdout.trim().split(/\r?\n/)[0] || "";
      const [v, d] = line.split("|");
      if (v) serverVersion = v.trim();
      if (d) defaultDb = d.trim();
    }
  } catch {
    // ignore; connection already succeeded.
  }

  if (opts.detailed) {
    if (serverVersion) console.log(`  server    : ${serverVersion}`);
    if (defaultDb) console.log(`  default db: ${defaultDb}`);
    console.log(`  connected in:  ${elapsed} ms`);
  }

  console.log("Connection is OK.");
}

export async function cmdConfig(opts) {
  const { cfg } = await prepareContext(opts);
  console.log(JSON.stringify(cfg, null, 2));
}

export async function cmdConfigFull(opts) {
  const { cfg: userCfg } = await prepareContext(opts);

  delete userCfg.runSqlcmd;
  // Apply the same CLI overrides that prepareContext applied.
  const userCfgWithCli = mergeCliOverrides(userCfg, {
    testRegex: opts.testRegex,
    queryTimeout: opts.queryTimeout,
  });

  const merged = deepMerge(structuredClone(DEFAULT_CONFIG), userCfgWithCli);

  const useColor = Boolean(process.stdout.isTTY) && opts.color !== false;

  if (!useColor) {
    console.log(JSON.stringify(merged, null, 2));
    return;
  }

  const c = useColor ? (code, s) => `\x1b[${code}m${s}\x1b[0m` : (_, s) => s;

  const lines = [];
  const isFromUser = (path) => hasPath(userCfgWithCli, path);

  function walk(node, path, indent) {
    const isObj = node && typeof node === "object" && !Array.isArray(node);
    if (isObj) {
      lines.push(`${indent}"${path[path.length - 1]}": {`);
      for (const key of Object.keys(node).sort()) {
        walk(node[key], [...path, key], indent + "  ");
      }
      lines.push(`${indent}},`);
      return;
    }
    const value = JSON.stringify(node);
    const fromUser = isFromUser(path);
    const text = `${indent}"${path[path.length - 1]}": ${value}`;
    lines.push(fromUser ? text : c("90", text)); // 90 = bright black (gray)
  }

  // Print top-level keys in sorted order.
  const topKeys = Object.keys(merged).sort();
  for (const key of topKeys) {
    walk(merged[key], [key], "  ");
  }

  // Wrap in { ... } manually to keep the coloring.
  console.log("{");
  for (const line of lines) console.log(line);
  console.log("}");
}

export async function cmdList(opts) {
  const { cfg, colorEnabled } = await prepareContext(opts);
  const projectOptions = await loadProjectOptions(opts.cwd);
  for (const w of projectOptions.warnings) {
    console.error(`[sstr] Warning: ${w}`);
  }

  const files = await discoverTestFiles(opts.cwd, cfg.testRegex);

  if (files.length === 0) {
    console.log("No test files found.");
    return;
  }

  const filter = opts.listFilter || "active";
  const c = colorEnabled ? (code, s) => `\x1b[${code}m${s}\x1b[0m` : (_, s) => s;

  const rows = files.map((file) => ({
    file,
    skipped: Boolean(getFileOptions(projectOptions, file).skip),
  }));

  let shown;
  if (filter === "active") {
    shown = rows.filter((r) => !r.skipped);
  } else if (filter === "skipped") {
    shown = rows.filter((r) => r.skipped);
  } else {
    shown = rows;
  }

  if (shown.length === 0) {
    if (filter === "active") {
      console.log("No active test files found.");
    } else if (filter === "skipped") {
      console.log("No skipped test files found.");
    } else {
      console.log("No test files found.");
    }
    return;
  }

  for (const r of shown) {
    if (filter === "all" && r.skipped) {
      console.log(`${c("33", r.file)} ${c("33", "(skipped)")}`);
    } else {
      console.log(r.file);
    }
  }
}

export async function cmdClean(opts) {
  if (opts.reportType !== "console") {
    throw new Error(`"clean" only supports --report-type console (got "${opts.reportType}").`);
  }
  if (opts.bail) throw new Error('"--bail" is only supported by "sstr run".');
  if (opts.keepDb) throw new Error('"--keep-db" is only supported by "sstr run".');

  const { cfg, colorEnabled } = await prepareContext(opts);
  const c = makeColorizer(colorEnabled);

  const testDb = cfg.testDb || "sstr_testdb";
  const backupPath = cfg.backupPath || null;

  console.log(c("cyan", "Cleaning up test artifacts..."));

  const dbTargets = new Set();

  // Only the default test database is ever created by sstr itself.
  // testDb (when configured) is the user's database and must never be dropped.
  if (!cfg.testDb) {
    if (await databaseExists(cfg, "sstr_testdb", { debug: opts.detailed })) {
      dbTargets.add("sstr_testdb");
    }
  }
  const restored = await listSstrDatabases(cfg, testDb, { debug: opts.detailed });
  for (const d of restored) dbTargets.add(d);

  let backupFiles = [];
  if (backupPath && !opts.keepBackups) {
    try {
      const entries = await readdir(backupPath, { withFileTypes: true });
      for (const e of entries) {
        const isSstrBackup = e.isFile() && e.name.startsWith("sstr_") && e.name.toLowerCase().endsWith(".bak");
        if (isSstrBackup) backupFiles.push(join(backupPath, e.name));
      }
    } catch {
      // backupPath may not exist; ignore.
    }
  }

  if (dbTargets.size === 0 && backupFiles.length === 0) {
    console.log(c("gray", "Nothing to clean."));
    return;
  }

  if (dbTargets.size > 0) {
    console.log(c("cyan", "  Found databases:"));
    for (const d of [...dbTargets].sort()) console.log(`    - ${c("yellow", d)}`);
  } else {
    console.log(c("gray", "  Found databases: (none)"));
  }

  if (opts.keepBackups) {
    console.log(c("gray", "  Skipping backup files (--keep-backups)."));
  } else if (backupFiles.length > 0) {
    console.log(c("cyan", `  Found backup files (${backupFiles.length}):`));
    for (const f of backupFiles) console.log(`    - ${c("yellow", f)}`);
  } else {
    console.log(c("gray", "  Found backup files: (none)"));
  }

  if (opts.dryRun) {
    console.log("");
    console.log(c("gray", "[dry-run] No changes were made."));
    for (const d of [...dbTargets].sort()) {
      console.log(c("gray", `[dry-run] Would drop database "${d}".`));
    }
    for (const f of backupFiles) {
      console.log(c("gray", `[dry-run] Would delete "${f}".`));
    }
    return;
  }

  if (!opts.yes) {
    console.log("");
    const ok = await confirm(`${c("red", "Proceed with cleanup? This cannot be undone. ")}${c("yellow", "[y/N]")} `);
    if (!ok) {
      console.log(c("gray", "Aborted."));
      return;
    }
  }

  console.log("");

  let droppedCount = 0;
  for (const d of [...dbTargets].sort()) {
    try {
      await dropDatabase(cfg, d, { debug: opts.detailed });
      console.log(`  ${c("green", "Dropped")} database ${c("cyan", d)}.`);
      droppedCount++;
    } catch (e) {
      console.error(`  ${c("red", "Failed")} to drop database ${c("cyan", d)}: ${e.message}`);
    }
  }

  let deletedCount = 0;
  for (const f of backupFiles) {
    try {
      await unlink(f);
      console.log(`  ${c("green", "Deleted")} ${c("cyan", f)}.`);
      deletedCount++;
    } catch (e) {
      console.error(`  ${c("red", "Failed")} to delete ${c("cyan", f)}: ${e.message}`);
    }
  }

  console.log("");
  console.log(`Done. Dropped ${droppedCount} database(s), removed ${deletedCount} file(s).`);
}

export async function cmdServerPaths(opts) {
  rejectNonConsoleReport(opts, "server paths");

  const { cfg } = await prepareContext(opts);
  const args = buildConnectionArgs(cfg, { database: "master" });
  args.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    "set nocount on; select " +
      "isnull(cast(serverproperty('InstanceDefaultDataPath')   as nvarchar(4000)), ''), " +
      "isnull(cast(serverproperty('InstanceDefaultLogPath')    as nvarchar(4000)), ''), " +
      "isnull(cast(serverproperty('InstanceDefaultBackupPath') as nvarchar(4000)), '');",
  );

  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const res = await _runSqlcmd(args, { debug: opts.detailed, label: "serverPaths" });
  if (res.code !== 0) {
    throw new Error(`Failed to query server paths:\n${(res.stderr || res.stdout || "").trim()}`);
  }

  const line = res.stdout.trim().split(/\r?\n/)[0] || "";
  const [dataPath, logPath, backupPath] = line.split("|").map((s) => s.trim());
  const show = (v) => (v && v.toUpperCase() !== "NULL" ? v : "(not configured)");

  console.log(`data:     ${show(dataPath)}`);
  console.log(`log:      ${show(logPath)}`);
  console.log(`backup:   ${show(backupPath)}`);
}

export async function cmdServerInfo(opts) {
  rejectNonConsoleReport(opts, "server info");

  const { cfg } = await prepareContext(opts);

  // Single round trip: everything as one |-separated row.
  const args = buildConnectionArgs(cfg, { database: "master" });
  args.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    [
      "set nocount on;",
      "select",
      "  isnull(cast(serverproperty('ServerName')            as nvarchar(4000)), ''),", // 1
      "  isnull(cast(serverproperty('MachineName')           as nvarchar(4000)), ''),", // 2
      "  isnull(cast(serverproperty('InstanceName')          as nvarchar(4000)), ''),", // 3
      "  isnull(cast(serverproperty('ProductVersion')        as nvarchar(4000)), ''),", // 4
      "  isnull(cast(serverproperty('ProductLevel')          as nvarchar(4000)), ''),", // 5
      "  isnull(cast(serverproperty('Edition')               as nvarchar(4000)), ''),", // 6
      "  isnull(cast(serverproperty('EngineEdition')         as nvarchar(4000)), ''),", // 7
      "  isnull(cast(serverproperty('Collation')             as nvarchar(4000)), ''),", // 8
      "  isnull(cast(serverproperty('LCID')                  as nvarchar(4000)), ''),", // 13
      "  isnull(cast(serverproperty('SqlCharSetName')        as nvarchar(4000)), ''),", // 14
      "  isnull(cast(serverproperty('SqlSortOrderName')      as nvarchar(4000)), '');", // 15
    ].join(" "),
  );

  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const res = await _runSqlcmd(args, { debug: opts.detailed, label: "serverInfo" });
  if (res.code !== 0) {
    throw new Error(`Failed to query server info:\n${(res.stderr || res.stdout || "").trim()}`);
  }

  const line = res.stdout.trim().split(/\r?\n/)[0] || "";
  const cols = line.split("|").map((s) => s.trim());

  const [
    serverName,
    machineName,
    instanceName,
    productVersion,
    productLevel,
    edition,
    engineEdition,
    collation,
    lcid,
    charset,
    sortOrder,
  ] = cols;

  const show = (v) => (v && v.toUpperCase() !== "NULL" ? v : "(unknown)");
  const yesNo = (v) => (v === "1" ? "yes" : v === "0" ? "no" : show(v));

  // Engine edition codes (documented by Microsoft).
  const engineMap = {
    1: "Personal / Desktop Engine",
    2: "Standard",
    3: "Enterprise",
    4: "Express",
    5: "Azure SQL Database",
    6: "Azure Synapse Analytics",
    8: "Azure SQL Managed Instance",
    9: "Azure SQL Edge",
    11: "Azure Synapse Analytics (serverless)",
  };

  // Connect string hint: trust the config, not the server.
  const connectHost = cfg.connection?.server || "(unknown)";
  const trusted = cfg.connection?.trustedConnection === true;
  const db = cfg.testDb || "sstr_testdb";

  console.log(`server:           ${show(serverName)}`);
  console.log(`host (config):    ${connectHost}`);
  console.log(`machine:          ${show(machineName)}`);
  console.log(`instance:         ${instanceName ? show(instanceName) : "(default)"}`);
  console.log(`version:          ${show(productVersion)} (${show(productLevel)})`);
  console.log(`edition:          ${show(edition)}`);
  console.log(
    `engine edition:   ${show(engineEdition)}${engineMap[engineEdition] ? ` (${engineMap[engineEdition]})` : ""}`,
  );
  console.log(`collation:        ${show(collation)}`);
  console.log(`LCID:             ${show(lcid)} (${show(charset)}, ${show(sortOrder)})`);
  console.log(`auth (config):    ${trusted ? "Windows (trusted)" : "SQL login"}`);
  console.log(`test database:    ${db}`);
}

export async function cmdServerFeatures(opts) {
  rejectNonConsoleReport(opts, "server features");

  const { cfg } = await prepareContext(opts);

  const testDb = cfg.testDb || "sstr_testdb";
  const testDbEsc = testDb.replace(/'/g, "''");

  const args = buildConnectionArgs(cfg, { database: "master" });
  args.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    `set nocount on;
     select
       isnull(cast(serverproperty('IsIntegratedSecurityOnly') as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsClustered')             as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsHadrEnabled')           as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsFullTextInstalled')     as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsPolyBaseInstalled')     as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsXTPSupported')          as nvarchar(10)), ''),
       isnull(cast(serverproperty('IsTempDbMetadataMemoryOptimized') as nvarchar(10)), ''),
       (select cast(value_in_use as nvarchar(10)) from sys.configurations where name = 'clr enabled'),
       case when db_id('${testDbEsc}') is null then null
          else (select cast(count(*) as nvarchar(10)) from sys.master_files
                where database_id = db_id('${testDbEsc}') and type = 2)
      end,
      (select cast(count(*) as nvarchar(10)) from sys.master_files
      where database_id = db_id('master') and type = 2);`,
  );

  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const res = await _runSqlcmd(args, { debug: opts.detailed, label: "serverFeatures" });
  if (res.code !== 0) {
    throw new Error(`Failed to query server features:\n${(res.stderr || res.stdout || "").trim()}`);
  }

  const line = res.stdout.trim().split(/\r?\n/)[0] || "";
  const [integratedOnly, clustered, hadr, fullText, polybase, xtp, tempdbMo, clr, filestreamTest, filestreamMaster] =
    line.split("|").map((s) => s.trim());

  const yesNo = (v) => (v === "1" ? "yes" : v === "0" ? "no" : "(unknown)");
  const filestreamState = (v) => {
    if (v === "" || v == null || v.toUpperCase() === "NULL") return "(unknown)";
    const n = Number(v);
    return n > 0 ? "yes" : "no";
  };

  console.log(`clustered:            ${yesNo(clustered)}`);
  console.log(`hadr enabled:         ${yesNo(hadr)}`);
  console.log(`full-text:            ${yesNo(fullText)}`);
  console.log(`polybase:             ${yesNo(polybase)}`);
  console.log(`in-memory OLTP:       ${yesNo(xtp)}`);
  console.log(`tempdb metadata MO:   ${yesNo(tempdbMo)}`);
  console.log(`CLR enabled:          ${yesNo(clr)}`);
  console.log(`integrated-only:      ${yesNo(integratedOnly)}`);
  console.log(`FILESTREAM (test):    ${filestreamState(filestreamTest)}`);
  console.log(`FILESTREAM (master):  ${filestreamState(filestreamMaster)}`);
}

export async function cmdServerDb(opts) {
  rejectNonConsoleReport(opts, "server db");

  const { cfg, colorEnabled } = await prepareContext(opts);

  const like = opts.pattern ? String(opts.pattern).replace(/'/g, "''") : null;
  const where = like ? `where name like N'%${like}%'` : "";

  const args = buildConnectionArgs(cfg, { database: "master" });
  args.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    `set nocount on;
     select
       d.name,
       d.state_desc,
       d.recovery_model_desc,
       cast(isnull(sum(mf.size) * 8.0 / 1024.0, 0) as decimal(18, 2)) as size_mb,
       isnull(d.owner_sid, 0)
     from sys.databases d
     left join sys.master_files mf on mf.database_id = d.database_id
     ${where}
     group by d.name, d.state_desc, d.recovery_model_desc, d.owner_sid
     order by d.name;`,
  );

  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const res = await _runSqlcmd(args, { debug: opts.detailed, label: "serverList" });
  if (res.code !== 0) {
    throw new Error(`Failed to list databases:\n${(res.stderr || res.stdout || "").trim()}`);
  }

  const rows = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split("|").map((s) => s.trim()));

  if (rows.length === 0) {
    console.log("No databases found.");
    return;
  }

  const c = colorEnabled ? (code, s) => `\x1b[${code}m${s}\x1b[0m` : (_, s) => s;

  const stateW = Math.max(5, ...rows.map((r) => r[1].length));
  const recW = Math.max(8, ...rows.map((r) => r[2].length));

  console.log(
    `${"name".padEnd(nameW)}  ${"state".padEnd(stateW)}  ${"recovery".padEnd(recW)}  ${"size_mb".padStart(10)}`,
  );
  console.log(`${"-".repeat(nameW)}  ${"-".repeat(stateW)}  ${"-".repeat(recW)}  ${"-".repeat(10)}`);

  const rendered = rows.map(([name]) =>
    name.startsWith("sstr_") || name.includes("_sstr_") ? `${name} (sstr)` : name,
  );
  const nameW = Math.max(4, ...rendered.map((s) => s.length));

  for (let i = 0; i < rows.length; i++) {
    const [name, state, recovery, size] = rows[i];
    const isSstr = name.startsWith("sstr_") || name.includes("_sstr_");
    const label = isSstr ? `${name} ${c("33", "(sstr)")}` : name;

    console.log(`${label.padEnd(nameW)}  ${state.padEnd(stateW)}  ${recovery.padEnd(recW)}  ${size.padStart(10)}`);
  }
}

export async function cmdSessionsList(opts) {
  rejectNonConsoleReport(opts, "sessions list");

  const { cfg, colorEnabled } = await prepareContext(opts);

  const dbEsc = opts.db ? opts.db.replace(/'/g, "''") : null;

  let where;

  if (dbEsc) {
    where = `where s.database_id = db_id(N'${dbEsc}')`;
  } else if (opts.all) {
    where = `where s.session_id <> @@spid`;
  } else {
    where = `where s.session_id <> @@spid
              and s.is_user_process = 1
              and db_name(s.database_id) is not null
              and s.login_name not like N'NT SERVICE\\%'
              and s.login_name not like N'NT AUTHORITY\\%'
              and db_name(s.database_id) <> N'master'`;
  }

  const args = buildConnectionArgs(cfg, { database: "master" });
  args.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    `set nocount on;
     select
       cast(s.session_id as nvarchar(20)),
       isnull(s.login_name, ''),
       isnull(s.host_name, ''),
       isnull(s.program_name, ''),
       isnull(db_name(s.database_id), ''),
       isnull(s.status, ''),
       cast(isnull(s.open_transaction_count, 0) as nvarchar(20))
     from sys.dm_exec_sessions s
     ${where}
     order by s.session_id;`,
  );

  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const res = await _runSqlcmd(args, { debug: opts.detailed, label: "sessionsList" });
  if (res.code !== 0) {
    throw new Error(`Failed to list sessions:\n${(res.stderr || res.stdout || "").trim()}`);
  }

  const rows = res.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split("|").map((s) => s.trim()));

  if (rows.length === 0) {
    console.log(opts.db ? `No active sessions on "${opts.db}".` : "No active user sessions.");
    return;
  }

  const c = colorEnabled ? (code, s) => `\x1b[${code}m${s}\x1b[0m` : (_, s) => s;

  const headers = ["id", "login", "host", "program", "database", "status", "tx"];
  const widths = headers.map((h, i) => Math.max(h.length, ...rows.map((r) => (r[i] ?? "").length)));

  console.log(headers.map((h, i) => h.padEnd(widths[i])).join("  "));
  console.log(widths.map((w) => "-".repeat(w)).join("  "));

  for (const row of rows) {
    const line = row
      .map((v, i) => {
        const cell = (v ?? "").padEnd(widths[i]);
        return opts.db && i === 4 ? c("33", cell) : cell;
      })
      .join("  ");
    console.log(line);
  }
}

const SYSTEM_DBS = new Set(["master", "model", "msdb", "tempdb"]);

export async function cmdSessionsDrop(opts) {
  rejectNonConsoleReport(opts, "sessions drop");

  const db = opts.targetDb;
  if (!db) throw new Error(`"sessions drop" requires a database name.`);

  if (SYSTEM_DBS.has(db.toLowerCase())) {
    throw new Error(`Refusing to drop sessions on system database "${db}".`);
  }
  if (!db.startsWith("sstr_") && !opts.force) {
    throw new Error(
      `Refusing to drop sessions on "${db}": name does not start with "sstr_". ` + `Use --force to override.`,
    );
  }

  const { cfg } = await prepareContext(opts);
  const dbEsc = db.replace(/'/g, "''");

  // 1) Does the database exist?
  const existsArgs = buildConnectionArgs(cfg, { database: "master" });
  existsArgs.push(
    "-h",
    "-1",
    "-W",
    "-Q",
    `set nocount on; select case when db_id(N'${dbEsc}') is null then 0 else 1 end;`,
  );
  const _runSqlcmd = cfg.runSqlcmd || runSqlcmd;
  const existsRes = await _runSqlcmd(existsArgs, {
    debug: opts.detailed,
    label: "sessionsDropCheckDb",
  });
  if (existsRes.code !== 0) {
    throw new Error(`Failed to look up "${db}":\n${(existsRes.stderr || existsRes.stdout || "").trim()}`);
  }
  if (existsRes.stdout.trim() !== "1") {
    throw new Error(`Database "${db}" not found.`);
  }

  // 2) List sessions on that database.
  const listArgs = buildConnectionArgs(cfg, { database: "master" });
  listArgs.push(
    "-h",
    "-1",
    "-W",
    "-s",
    "|",
    "-Q",
    `set nocount on;
     select
       cast(s.session_id as nvarchar(20)),
       isnull(s.login_name, ''),
       isnull(s.host_name, ''),
       isnull(s.program_name, '')
     from sys.dm_exec_sessions s
     where s.database_id = db_id(N'${dbEsc}')
       and s.session_id <> @@spid
     order by s.session_id;`,
  );
  const listRes = await _runSqlcmd(listArgs, {
    debug: opts.detailed,
    label: "sessionsDropList",
  });
  if (listRes.code !== 0) {
    throw new Error(`Failed to list sessions on "${db}":\n${(listRes.stderr || listRes.stdout || "").trim()}`);
  }

  const rows = listRes.stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => l.split("|").map((s) => s.trim()));

  if (rows.length === 0) {
    console.log(`No active sessions on "${db}".`);
    return;
  }

  console.log(`Active sessions on "${db}" (${rows.length}):`);
  for (const [id, login, host, program] of rows) {
    console.log(`  id=${id}  login=${login}  host=${host}  program=${program}`);
  }

  // 3) Confirm.
  if (!opts.yes) {
    const ok = await confirm(`Drop ${rows.length} session(s) on "${db}"? This cannot be undone. [y/N] `);
    if (!ok) {
      console.log("Aborted.");
      return;
    }
  }

  // 4) SINGLE_USER WITH ROLLBACK IMMEDIATE, then MULTI_USER.
  const dropArgs = buildConnectionArgs(cfg, { database: "master" });
  dropArgs.push(
    "-b",
    "-Q",
    `set nocount on;
     alter database [${db.replace(/[\[\]]/g, "")}] set single_user with rollback immediate;
     alter database [${db.replace(/[\[\]]/g, "")}] set multi_user;`,
  );
  const dropRes = await _runSqlcmd(dropArgs, {
    debug: opts.detailed,
    label: "sessionsDropKill",
  });
  if (dropRes.code !== 0) {
    throw new Error(`Failed to drop sessions on "${db}":\n${(dropRes.stderr || dropRes.stdout || "").trim()}`);
  }

  console.log(`Dropped ${rows.length} session(s) on "${db}".`);
}

const PROJECT_OPTIONS_FILE = "tests/sstr.json";

async function loadOrCreateProjectOptions(cwd) {
  const fullPath = join(cwd, PROJECT_OPTIONS_FILE);
  if (!(await fileExists(fullPath))) {
    await mkdir(join(cwd, "tests"), { recursive: true });
    await writeFile(fullPath, JSON.stringify({ files: {} }, null, 2) + "\n", "utf-8");
    return { fullPath, data: { files: {} } };
  }
  const raw = await readTextFile(fullPath);
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    throw new Error(`Invalid JSON in "${fullPath}": ${e.message}`);
  }
  if (data === null || typeof data !== "object" || Array.isArray(data)) {
    throw new Error(`Invalid JSON in "${fullPath}": expected an object.`);
  }
  data.files = data.files && typeof data.files === "object" && !Array.isArray(data.files) ? data.files : {};
  return { fullPath, data };
}

async function saveProjectOptions(fullPath, data) {
  await writeFile(fullPath, JSON.stringify(data, null, 2) + "\n", "utf-8");
}

function normalizeTarget(target) {
  return target.replace(/\.sql$/i, "");
}

function shortestUniqueKey(file, files, cwd) {
  const rel = relative(cwd, file)
    .split("\\")
    .join("/")
    .replace(/\.sql$/i, "");
  const base = rel.split("/").pop(); // "sum.test"
  const baseNoTest = base.replace(/\.test$/i, ""); // "sum"

  const matches = (key) =>
    files.filter((f) => {
      const r = relative(cwd, f)
        .split("\\")
        .join("/")
        .replace(/\.sql$/i, "");
      const b = r.split("/").pop();
      const bNoTest = b.replace(/\.test$/i, "");
      return r === key || b === key || bNoTest === key;
    }).length;

  if (matches(baseNoTest) === 1) return baseNoTest;
  if (matches(base) === 1) return base;
  return rel; // path without .sql, always unique for this file
}

function resolveTargetKey(target, files, cwd) {
  const t = target.replace(/\.sql$/i, "");

  const candidates = files.filter((f) => {
    const r = relative(cwd, f)
      .split("\\")
      .join("/")
      .replace(/\.sql$/i, "");
    const b = r.split("/").pop();
    const bNoTest = b.replace(/\.test$/i, "");
    return r === t || b === t || bNoTest === t;
  });

  if (candidates.length === 0) {
    throw new Error(`No test file matches "${target}". Use "sstr list" to see discovered files.`);
  }
  if (candidates.length > 1) {
    throw new Error(
      `"${target}" matches ${candidates.length} files; use the relative path:\n` +
        candidates
          .map(
            (f) =>
              `  - ${relative(cwd, f)
                .split("\\")
                .join("/")
                .replace(/\.sql$/i, "")}`,
          )
          .join("\n"),
    );
  }
  return shortestUniqueKey(candidates[0], files, cwd);
}

async function cmdSkipOrUnskip(opts, value) {
  const verb = value ? "skip" : "unskip";
  const { cfg } = await prepareContext(opts);

  const files = await discoverTestFiles(opts.cwd, cfg.testRegex);

  const { fullPath, data } = await loadOrCreateProjectOptions(opts.cwd);

  if (opts.skipTarget === "all") {
    if (files.length === 0) {
      console.log("No test files found.");
      return;
    }
    for (const file of files) {
      const key = shortestUniqueKey(file, files, opts.cwd);
      data.files[key] = { ...(data.files[key] || {}), skip: value };
    }
    await saveProjectOptions(fullPath, data);
    console.log(`${value ? "Skipped" : "Unskipped"} ${files.length} file(s) in ${PROJECT_OPTIONS_FILE}.`);
    return;
  }

  const key = resolveTargetKey(opts.skipTarget, files, opts.cwd);
  data.files[key] = { ...(data.files[key] || {}), skip: value };
  await saveProjectOptions(fullPath, data);
  console.log(`${value ? "Skipped" : "Unskipped"} "${key}" in ${PROJECT_OPTIONS_FILE}.`);
}

export async function cmdSkip(opts) {
  return cmdSkipOrUnskip(opts, true);
}

export async function cmdUnskip(opts) {
  return cmdSkipOrUnskip(opts, false);
}

export async function cmdRun(opts) {
  const { cfg, colorEnabled } = await prepareContext(opts);

  const reporter = await run(cfg, {
    cwd: opts.cwd,
    reportType: opts.reportType,
    color: colorEnabled,
    bail: opts.bail,
    keepDb: opts.keepDb,
    detailed: opts.detailed,
    useTransaction: opts.useTransaction,
    filter: opts.filter,
    fileFilter: opts.file,
  });

  if (reporter.hasFailures) {
    process.exitCode = 2;
  }
}

function rejectNonConsoleReport(opts, cmd) {
  if (opts.reportType !== "console") {
    throw new Error(`"${cmd}" only supports --report-type console (got "${opts.reportType}").`);
  }
  if (opts.bail) {
    throw new Error(`"--bail" is only supported by "sstr run".`);
  }
  if (opts.keepDb) {
    throw new Error(`"--keep-db" is only supported by "sstr run".`);
  }
}

// ============================================================
// Argument parsing
// ============================================================

const ALLOWED_COMMANDS = [
  "init",
  "run",
  "list",
  "config",
  "connect",
  "clean",
  "options",
  "server",
  "sessions",
  "help",
  "skip",
  "unskip",
];

function parseCliArgs(argv) {
  const opts = {
    command: null,
    env: null,
    cwd: process.cwd(),
    configPath: null,
    testRegex: null,
    color: null,
    reportType: "console",
    bail: false,
    keepDb: false,
    queryTimeout: null,
    detailed: false,
    useTransaction: true,
    dryRun: false,
    keepBackups: false,
    yes: false,
    listFilter: "active",
    hadAnyArg: argv.length > 0,
    serverSub: null,
    sessionsSub: null,
    targetDb: null,
    pattern: null,
    db: null,
    force: false,
    all: false,
    filter: null,
    file: null,
    skipTarget: null,
    helpSub: null,
  };

  const args = [...argv];

  if (args[0] && !args[0].startsWith("-")) {
    opts.command = args.shift();
    if (!ALLOWED_COMMANDS.includes(opts.command)) {
      throw new Error(`Unknown command: ${opts.command}. Allowed: ${ALLOWED_COMMANDS.join(", ")}.`);
    }
    if (opts.command === "config" && args[0] === "full") {
      opts.configFull = true;
      args.shift();
    }
    if (opts.command === "help") {
      if (args[0] && !args[0].startsWith("-")) {
        opts.helpTopic = args.shift();
      }
      if (args[0] && !args[0].startsWith("-")) {
        opts.helpSub = args.shift();
      }
    }
    if (opts.command === "list" && args[0] && !args[0].startsWith("-")) {
      const sub = args[0];
      if (["active", "skipped", "all"].includes(sub)) {
        opts.listFilter = sub;
        args.shift();
      } else {
        throw new Error(`Unknown list sub-command: ${sub}. Allowed: active, skipped, all.`);
      }
    }
    if (opts.command === "server") {
      const sub = args[0];
      if (!sub || sub.startsWith("-")) {
        throw new Error(`Missing server sub-command. Allowed: info, paths, db, features.`);
      }
      if (!["info", "paths", "db", "features"].includes(sub)) {
        throw new Error(`Unknown server sub-command: ${sub}. Allowed: info, paths, db, features.`);
      }
      opts.serverSub = sub;
      args.shift();
    }
    if (opts.command === "sessions") {
      const sub = args[0];
      if (!sub || sub.startsWith("-")) {
        throw new Error(`Missing sessions sub-command. Allowed: list, drop.`);
      }
      if (!["list", "drop"].includes(sub)) {
        throw new Error(`Unknown sessions sub-command: ${sub}. Allowed: list, drop.`);
      }
      opts.sessionsSub = sub;
      args.shift();

      if (sub === "drop") {
        const db = args.shift();
        if (!db || db.startsWith("-")) {
          throw new Error(`"sessions drop" requires a database name.`);
        }
        opts.targetDb = db;
      }
    }
    if (opts.command === "skip" || opts.command === "unskip") {
      const target = args.shift();
      if (!target) {
        throw new Error(`"${opts.command}" requires a target: "all" or a file name.`);
      }
      opts.skipTarget = target;
    }
  }

  while (args.length > 0) {
    const a = args.shift();

    if (a === "-v" || a === "--version") {
      opts.version = true;
      continue;
    }
    if (a === "-?" || a === "-h" || a === "--help") {
      opts.help = true;
      continue;
    }
    if (a === "-c" || a === "--config") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --config.");
      opts.configPath = v;
      continue;
    }
    if (a === "-e" || a === "--env") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --env.");
      opts.env = v;
      continue;
    }
    if (a === "-d" || a === "--cwd") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --cwd.");
      opts.cwd = v;
      continue;
    }
    if (a === "-tr" || a === "--test-regex") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --test-regex.");
      opts.testRegex = v;
      continue;
    }
    if (a === "--color") {
      opts.color = true;
      continue;
    }
    if (a === "--no-color") {
      opts.color = false;
      continue;
    }
    if (a === "-rt" || a === "--report-type") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --report-type.");
      if (!["console", "json", "junit"].includes(v)) {
        throw new Error(`Invalid --report-type "${v}". Allowed: console, json, junit.`);
      }
      opts.reportType = v;
      continue;
    }
    if (a === "-b" || a === "--bail") {
      opts.bail = true;
      continue;
    }
    if (a === "-kd" || a === "--keep-db") {
      opts.keepDb = true;
      continue;
    }
    if (a === "-qt" || a === "--query-timeout") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --query-timeout.");
      const n = Number(v);
      if (!Number.isFinite(n) || n < 0) throw new Error("--query-timeout must be a non-negative number.");
      opts.queryTimeout = n;
      continue;
    }
    if (a === "-dr" || a === "--detailed-report") {
      opts.detailed = true;
      continue;
    }
    if (a === "-nt" || a === "--no-transaction") {
      opts.useTransaction = false;
      continue;
    }
    if (a === "--dry-run") {
      opts.dryRun = true;
      continue;
    }
    if (a === "--keep-backups") {
      opts.keepBackups = true;
      continue;
    }
    if (a === "-y" || a === "--yes") {
      opts.yes = true;
      continue;
    }
    if (a === "--pattern") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --pattern.");
      opts.pattern = v;
      continue;
    }
    if (a === "--db") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --db.");
      opts.db = v;
      continue;
    }
    if (a === "--force") {
      opts.force = true;
      continue;
    }
    if (a === "--all") {
      opts.all = true;
      continue;
    }
    if (a === "-f" || a === "--filter") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --filter.");
      opts.filter = v;
      continue;
    }
    if (a === "-F" || a === "--file") {
      const v = args.shift();
      if (!v) throw new Error("Missing value for --file.");
      opts.file = v;
      continue;
    }
    throw new Error(`Unknown argument: ${a}`);
  }

  return opts;
}

// ============================================================
// Entry point
// ============================================================

export async function runCLI(argv) {
  const opts = parseCliArgs(argv);
  const version = await readPackageVersion();

  if (!opts.hadAnyArg) {
    printBanner(version);
    return;
  }

  if (opts.help) {
    console.log(buildHelp(version));
    return;
  }
  if (opts.version) {
    console.log(version);
    return;
  }

  await loadSstrEnv(opts.cwd);

  if (opts.command == null) {
    const flags = argv.filter((a) => !a.startsWith("-") || a.startsWith("--")).join(" ");
    const hint = flags ? `sstr run ${flags}` : "sstr run";
    throw new Error(
      `Missing command. Allowed commands: ${ALLOWED_COMMANDS.join(", ")}. ` +
        `To execute tests, use "${hint}". For usage, run "sstr --help".`,
    );
  }

  switch (opts.command) {
    case "init":
      return cmdInit(opts);
    case "connect":
      return cmdConnect(opts);
    case "config":
      return opts.configFull ? cmdConfigFull(opts) : cmdConfig(opts);
    case "list":
      return cmdList(opts);
    case "clean":
      return cmdClean(opts);
    case "run":
      return cmdRun(opts);
    case "options":
      return cmdOptions(opts);
    case "help":
      return cmdHelp(opts);
    case "server":
      switch (opts.serverSub) {
        case "info":
          return cmdServerInfo(opts);
        case "paths":
          return cmdServerPaths(opts);
        case "db":
          return cmdServerDb(opts);
        case "features":
          return cmdServerFeatures(opts);
        default:
          throw new Error(`Unknown server sub-command: ${opts.serverSub}`);
      }
    case "sessions":
      switch (opts.sessionsSub) {
        case "list":
          return cmdSessionsList(opts);
        case "drop":
          return cmdSessionsDrop(opts);
        default:
          throw new Error(`Unknown sessions sub-command: ${opts.sessionsSub}`);
      }
    case "skip":
      return cmdSkip(opts);
    case "unskip":
      return cmdUnskip(opts);
    default:
      throw new Error(`Unknown command: ${opts.command}`);
  }
}
