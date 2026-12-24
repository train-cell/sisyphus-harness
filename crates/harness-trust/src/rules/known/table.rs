//! The programs that an automatic review may answer for, and the forms of them.

use super::Language::{self, JavaScript, Python, Shell};

#[derive(Clone, Copy)]
pub(super) enum How {
    /// Its options and words say all of it. With an option that has a `+` it changes the files that it names.
    Plain,
    /// It changes the files that it names, unless an option with a `?` says that it only looks.
    Formats,
    /// Each word is a folder that is made.
    Folders,
    /// The same, and it changes files that are there.
    Changes,
    /// At most one word.
    One,
    /// `set`, which shows all variables when it has no option.
    Switches,
    /// The first word is a file that runs, and the words behind it are for that file.
    Runs(Language),
    /// The words are tests of the project. A file that does not look like one is read like a program.
    Tests(Language),
    /// The words are modules with tests.
    Modules,
    /// The first word is a script of `package.json`.
    Script,
    /// The first word is a tool of this table.
    Starts(&'static [Form]),
    /// The first word is a module of Python. A file of the project with its name would run instead.
    Module,
    Copies,
    Moves,
    /// Each word is a file that is made.
    Makes,
    Packs,
    Deletes,
    Branch,
    Mode,
    Sed,
    Awk,
    Jq,
}
use How::{
    Awk, Branch, Changes, Copies, Deletes, Folders, Formats, Jq, Makes, Mode, Module, Modules,
    Moves, One, Packs, Plain, Runs, Script, Sed, Starts, Switches, Tests,
};

/// A program with its subcommand, and the options that it may have: `-x` stands alone, `-x=` has a plain word as its value, `-x=a|b` one of these
/// words and `-x:` any text. The mark `+` or `?` before an option is no part of it (`How::Plain`, `How::Formats`).
/// `!` says that no word but options follows. An option whose value can be the name of a program or of its settings is not here, or it takes only
/// a plain word.
pub(super) type Form = (&'static str, How, &'static str);

pub(super) const SYSTEM: &[Form] = &[
    ("mkdir", Folders, "-p -v"),
    ("touch", Formats, ""),
    ("cp", Copies, "-R -r -a -p -v -n"),
    ("mv", Moves, "-v -n"),
    ("tee", Makes, ""),
    ("rm", Deletes, "-r -R -f -v -i --recursive --force"),
    ("unlink", Deletes, ""),
    ("rmdir", Plain, "-p -v"),
    ("chmod", Mode, ""),
    ("tar", Packs, "-c -z -j -J -v -f: --exclude:"),
    ("uniq", One, "-c -d -u -i"),
    ("seq", Plain, "-w -s:"),
    ("sed", Sed, "-n -E -r -s -u -e: --expression:"),
    ("awk", Awk, "-F: -v:"),
    ("jq", Jq, "-r -c -n -e -s -S -M -C -j -a"),
    ("set", Switches, "-e -u -x -o="),
    ("date", Plain, "-u"),
    ("whoami", Plain, "!"),
    (":", Plain, ""),
    ("exit", Plain, ""),
    ("shellcheck", Plain, "-x -s= -S= -f= -e="),
    ("sh", Runs(Shell), "-e -u -x"),
    ("bash", Runs(Shell), "-e -u -x"),
    ("zsh", Runs(Shell), "-e -u -x"),
    ("dash", Runs(Shell), "-e -u -x"),
    (
        "node",
        Runs(JavaScript),
        "--enable-source-maps --no-warnings",
    ),
    ("node --test", Tests(JavaScript), ""),
    ("npm run", Script, "-s --silent --if-present"),
    ("npm run-script", Script, "-s --silent --if-present"),
    ("pnpm run", Script, "-s --silent --if-present"),
    ("yarn run", Script, "-s --silent"),
    ("bun run", Script, "--silent"),
    ("bun test", Plain, "--coverage --bail -t:"),
    ("npx", Starts(JS), "--no-install --no"),
    ("npm exec", Starts(JS), "--no"),
    ("pnpm exec", Starts(JS), ""),
    ("uv run", Starts(PY), ""),
    ("poetry run", Starts(PY), ""),
    ("cargo fmt", Formats, "! --all ?--check"),
    ("cargo bench", Plain, ""),
    (
        "cargo clippy",
        Plain,
        "+--fix --all-targets --all-features --workspace --allow-dirty -p=",
    ),
    ("go build", Plain, "-v -race"),
    ("go vet", Plain, ""),
    ("go fmt", Formats, ""),
    ("go list", Plain, "-m"),
    ("swift build", Plain, "! -c= --configuration= -v"),
    ("swift test", Plain, "! --filter= --parallel -v"),
    ("git add", Plain, "-A --all -u --update -v -n --dry-run -N"),
    (
        "git commit",
        Plain,
        "-m: --message: -a --all --amend --no-edit -q --quiet -s --signoff --allow-empty",
    ),
    (
        "git switch",
        Changes,
        "-c: --create: -q --quiet -d --detach -t --track",
    ),
    ("git checkout -b", Changes, "-q --quiet -t --track"),
    ("git checkout", Branch, "-q --quiet"),
    ("git restore --staged", Plain, "-q --quiet"),
    (
        "git stash",
        Changes,
        "! -u --include-untracked -k --keep-index -q --quiet",
    ),
    (
        "git stash push",
        Changes,
        "-m: --message: -u --include-untracked -k --keep-index -q --quiet",
    ),
    ("git stash pop", Changes, "--index -q --quiet"),
    ("git stash apply", Changes, "--index -q --quiet"),
    ("git stash list", Plain, "!"),
    ("git stash show", Plain, "-p --stat"),
    (
        "git branch",
        Plain,
        "-a --all -r --remotes -v --list --show-current --sort= --merged --no-merged -m",
    ),
    ("git tag", Plain, "-a -m: --message: -l --list -n"),
    (
        "git merge",
        Changes,
        "--no-ff --ff-only --squash --no-commit --no-edit -m: -q --quiet",
    ),
    ("git revert", Changes, "--no-edit -n --no-commit"),
    ("git cherry-pick", Changes, "-x -n --no-commit"),
    ("git mv", Moves, "-v -n -k"),
    ("git rm --cached", Plain, "-r -q --quiet -n --dry-run"),
    ("git config --get", Plain, ""),
    ("git config --list", Plain, "!"),
];

/// Tools of a project that are written for Node.js.
pub(super) const JS: &[Form] = &[
    (
        "eslint",
        Plain,
        "+--fix --quiet --cache --max-warnings= --ext: --format=stylish|compact|unix|json|html|checkstyle|junit|tap -f=stylish|compact|unix|json|html|checkstyle|junit|tap --no-error-on-unmatched-pattern",
    ),
    (
        "prettier",
        Plain,
        "+--write +-w --check -c --list-different -l --cache --ignore-unknown -u --log-level=",
    ),
    ("stylelint", Plain, "+--fix"),
    (
        "tsc",
        Plain,
        "-b --build -p: --project: --noEmit --pretty --incremental --skipLibCheck --strict --showConfig -v --version",
    ),
    ("vue-tsc", Plain, "--noEmit -b -p:"),
    ("vitest", Plain, VITEST),
    ("vitest run", Plain, VITEST),
    (
        "jest",
        Plain,
        "--coverage -t: --testNamePattern: --runInBand -i --ci --silent --verbose --bail --passWithNoTests +-u --maxWorkers=",
    ),
    (
        "mocha",
        Tests(JavaScript),
        "--reporter=spec|dot|nyan|tap|json|list|min|progress|landing|doc|markdown|xunit -R=spec|dot|nyan|tap|json|list|min|progress|landing|doc|markdown|xunit --grep: -g: --bail -b --recursive --exit",
    ),
    (
        "playwright test",
        Plain,
        "--project= --grep: -g: --reporter=list|line|dot|html|json|junit|github|blob --workers=",
    ),
    ("biome check", Plain, BIOME),
    ("biome lint", Plain, BIOME),
    ("biome format", Plain, BIOME),
    ("biome ci", Plain, BIOME),
    ("vite build", Plain, "--mode= --sourcemap --minify="),
    ("next build", Plain, "!"),
    ("next lint", Plain, "+--fix"),
    ("rollup -c", Plain, "!"),
    ("webpack", Plain, "! --mode="),
    (
        "tsup",
        Plain,
        "--format= --dts --minify --clean --sourcemap",
    ),
    ("rimraf", Deletes, ""),
    ("tsx", Runs(JavaScript), ""),
    ("ts-node", Runs(JavaScript), ""),
];
const VITEST: &str = "--run --coverage --changed --silent --passWithNoTests +-u +--update --reporter=default|verbose|basic|dot|tree|junit|json|html|tap|tap-flat|github-actions --bail= --project= --maxWorkers= -t: --testNamePattern:";
const BIOME: &str = "+--write +--fix --staged --changed --reporter= --error-on-warnings";

/// The same for Python, and Python itself.
pub(super) const PY: &[Form] = &[
    ("python", Runs(Python), "-u -B -I -E -s"),
    ("python -m", Module, ""),
    (
        "pytest",
        Tests(Python),
        "-q -v -x -s -l -r= -k: -m: -n= --lf --ff --tb= --maxfail= --cov --cov: --cov-report=",
    ),
    ("unittest", Modules, "-v -q -f -b -k:"),
    ("coverage run -m", Module, ""),
    ("coverage report", Plain, "-m --show-missing --fail-under="),
    ("coverage html", Plain, "!"),
    ("coverage xml", Plain, "!"),
    (
        "mypy",
        Plain,
        "--strict --ignore-missing-imports --pretty --python-version=",
    ),
    (
        "ruff check",
        Plain,
        "+--fix --diff --select= --ignore= --output-format= --no-cache -q",
    ),
    ("ruff format", Formats, "?--check ?--diff -q"),
    ("black", Formats, "?--check ?--diff -q -l= --line-length="),
    (
        "isort",
        Formats,
        "?--check-only ?--check ?-c ?--diff --profile= -q",
    ),
    (
        "flake8",
        Plain,
        "--max-line-length= --select= --ignore= --count",
    ),
    ("pylint", Plain, "-E --errors-only --disable= --enable= -j="),
    ("pyright", Plain, ""),
    ("json.tool", One, "--indent= --sort-keys --no-ensure-ascii"),
    ("compileall", Plain, "-q"),
    ("py_compile", Plain, ""),
];
