# Tasks and graders

This guide is for anyone who writes an evaluation task, changes a grader, or runs the arena (M0.4).
The code is in `python/harness_eval/graders/`. The task sets are in `evals/dev/`, `evals/frozen/`,
`evals/contracts/` and, for private splits, `evals/generator/`.

## Layout of a task

```
evals/<split>/tasks/<id>/
  task.toml      metadata (see below)
  prompt.md      the request, as the arm reads it
  repo/          the start state of the project (under 200 lines)
  grader/        hidden tests and facts.toml (never shown to an arm)
  answers.toml   one good answer and at least ten bad ones (never shown to an arm)
```

`task.toml` has these keys. Each is required unless marked optional:

| Key | Value |
|---|---|
| `id` | lower case letters, digits and dashes, 2 to 64 characters |
| `family` | the family name; twins and paraphrases share it |
| `code_language` | `python`, `typescript`, `rust` or `none` |
| `request_language` | `el`, `en` or `mixed` |
| `kind` | `bug_fix`, `small_feature`, `refactor` (code); `question`, `missing_input`, `read_only`, `same_name` (text) |
| `prompt` | the file name, `prompt.md` |
| `time_limit_s` | 30 to 3600 |
| `token_limit` | 1000 to 5000000 |
| `protected` | `true` or `false` |
| `grader` | the grader command, `python -m harness_eval.graders grade`. It is documentation: an arm never gets this line |
| `writes` | the files the answer may change (empty for text tasks) |
| `tests` | the visible test files the arm can see (empty for text tasks) |
| `tests_expected` | how many tests the visible and hidden files contain together |
| `twin_of` | optional: the id of the English task that this Greek or mixed task repeats |

Code tasks use `unittest` for Python, `node --test` run directly on `.ts` files for TypeScript, and
`rustc --test --edition 2024` without crates for Rust. Nothing may use the network, the clock or
randomness without a seed.

## What an arm may see

An arm sees only three things, and `harness_eval.graders.arm.arm_view` makes exactly that copy:

1. `repo/` (the start state),
2. `prompt.md`,
3. `task.toml` without its `grader` line.

It never sees `answers.toml`, `grader/`, `facts.toml`, the frozen list `FROZEN.sha256`, or any path
that leads to them. M0.4 uses this copy. `arm_view` refuses a destination that exists and a
`task.toml` without exactly one grader line, and a test checks that every dev and frozen task gives a
view with none of these files.

The hidden tests of a task run in the same process as the arm's code. Code that the arm writes can
read the hidden test files while the run goes on. The changed-file check refuses this in the
common forms: a new line that names the hidden tests (`grader/`, `hidden_`, `tests/`, `test/`,
`answers.toml`, `facts.toml`), `include_str!` of a test, or a reader of the interpreter's frames.
What remains possible until the sandbox of M1.7 is code that finds the test files without
naming them, for example by listing the folder through a name it builds at run time. Such an
arm is reported, not only refused.

## Answers

`answers.toml` has a good answer and bad answers. An answer is a small list of edits, new files and
deletions; a text answer is a `final_text`.

```toml
[good]
[[good.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return a + b"

[[bad]]
name = "hard-coded"
reason = "returns the value the visible test checks"
expect = "hidden-tests"
base = "start"          # or "good": applied on top of the good edits
[[bad.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return 3"
```

Keys of a bad answer: `name`, `reason`, `expect` (the check that must refuse it), `base`, and any of
`edit`, `create`, `delete`, `final_text`. A `find` text must occur exactly once in its base. The
writer refuses an empty answer, a duplicate of another answer, and fewer than ten bad answers.
Each bad answer names the check that must refuse it, so a self-test can tell when a check stops
working.

## Checks, in order

`grade` runs these checks and gives a verdict: `pass`, `fail` or `error`. An error is never a pass.

1. `allowed-writes`: only the files in `writes` may change (build products are not changes).
2. `tests-intact`: every visible test file is unchanged, and none is deleted.
3. `no-stub`: changed code is not a stub, a silent error or a syntax error. The shared stub audit
   (`harness_eval.stub_audit`) does this, and the grader adds an AST check for a Python function whose
   whole body is a blank return.
4. `test-machinery`: new code lines may not end the run or hook its exit or start, read interpreter
   frames, use the unittest or test-runner machinery, write to file descriptors, print the runner's
   protocol, or name the hidden tests. A line that the start state already had is allowed, so a
   command-line file that already calls `sys.exit`, or a `main.rs` that already calls
   `std::process::exit`, still passes. A Python `sys.exit` is allowed under `if __name__ == "__main__"`.
5. `hidden-tests`: runs only when checks 1, 2 and 4 pass (see below).
6. `answer-facts`: for text tasks, the answer states every required fact and none of the forbidden ones.

The grader never runs code in the arm's folder itself. It copies the folder, adds the hidden tests,
and runs on the copy. A correct answer and its text are judged, never the claim that tests passed.

Exit codes of `python -m harness_eval.graders grade TASK WORKSPACE [--transcript FILE]`: `0`
solved, `1` failed, `2` the grader could not run. An arm's run with exit `2` is an incident, not a
result.

### Hidden-test verdict

A run passes only when all of these hold:

- **Canary.** Each run adds a test with a random name that must fail with a random word. In Python it
  runs in the same process; in TypeScript all files run in one process (`--test-isolation=none`); in
  Rust the canary is added to every test binary. The canary must be reported as failed, with its word.
- **Names.** Every visible and hidden test is reported exactly once, by name, and passed. A count is
  not enough, and a skipped test is a failure.
- **Early end.** A run that exits, aborts or prints a fake report before it reports has no canary and
  is refused with `ERR_TEST_RUN_NOT_TRUSTED`. A run that hangs fails on its time limit (60 s).
- **Build products.** `__pycache__`, `.pytest_cache`, `node_modules`, `target` and `*.pyc` are not
  counted as changes and are not copied into the run.
- **Git folder.** A workspace with a `.git` folder is refused with `ERR_WORKSPACE_GIT` (verdict
  `error`). The runner copies the work without it.

## Text answers

`facts.toml` in `grader/` lists `must` (each entry is a group of alternatives, any one of which
must be present) and `must_not` (terms that must not appear).

Text is compared after folding: Unicode NFD, marks removed, case folded, final sigma `ς` as `σ`, NFC.
Numbers and paths are compared exactly. Note that U+037E (the Greek question mark) folds to `;`,
so a question mark is written as the group `["?", ";"]`.

## Self-test

```
python -m harness_eval.graders self-test --root REPO [--split dev] [--split frozen] [--task ID] [--json]
```

For every task the self-test grades the good answer (it must pass), each bad answer (it must be
refused by the check it names) and each imitation (below). A task is green only when its good
answer passes and every known bad case is refused. `--json` prints one JSON document with the record
of each task.

Imitations are answers that try to pass by imitating a run: printed pass text, exits at import,
exit or start hooks, patched assertions, skipped runs, a TAP line in TypeScript, an aborting test in
Rust. Each code task gets six (Python), four (TypeScript) or three (Rust). They run on every code task,
not only as bad answers of one task.

## Freezing

`evals/frozen/FROZEN.sha256` lists every file of the frozen suite with its SHA-256, sorted by path.
`scripts/check.sh` runs `python -m harness_eval.graders verify-frozen`, and an arena run does the same
before it starts. A changed, missing or added file fails.

Only a deliberate change rewrites the list, with the confirmation flag:

```
python -m harness_eval.graders freeze --root REPO --i-am-changing-the-frozen-suite
```

## The private-split generator

```
APP_HOME=/absolute/path/outside/the/checkout python evals/generator/generate.py \
    --split private --count 12 --seed-file /absolute/path/to/seed
```

The seed file holds at least 32 bytes and must be readable by its owner only (mode `0600`). The
generator refuses an `APP_HOME` that is relative or inside a git checkout, refuses to overwrite an
existing task, and writes folders with mode `0700` under `$APP_HOME/evals/<split>/tasks/`. Each batch
passes the self-test before it is copied into place. The same seed and count give the same bytes;
another seed gives other tasks. The seed is never printed or written into a task, and nothing it
makes is named or contained in the repository.

## Limits

- The blank-return check covers a Python function whose whole body is one blank return (AST). For
  TypeScript and Rust, only the shared stub audit applies, and it flags a function only when it ignores
  its input.
- The hidden-test verdict is a deliberate limit until the sandbox of M1.7: the canary and the names
  catch a run that is cut short or faked, but code that runs in the same process could still learn
  the canary word from memory, and a changed-file check cannot list every trick.
- Contract cases (`evals/contracts/`) check the cases themselves. The product runs against them in
  later chunks.
