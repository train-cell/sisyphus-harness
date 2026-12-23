# Tasks and graders

This guide is for anyone who writes an evaluation task, changes a grader, or runs the arena (M0.4).
The code is in `python/harness_eval/graders/`. The tasks are in `evals/dev/` and `evals/frozen/`,
the contract cases in `evals/contracts/`, and the generator of private tasks in `evals/generator/`.

Run every command from the root of the repository after `source scripts/env.sh`. Below,
`graders` stands for `uv run --locked --offline python -m harness_eval.graders`.

## Add a task

1. Make `evals/dev/tasks/<id>/` with the files below. Write the prompt and the start state first.
2. Write the good answer, then the hidden tests, then the bad answers.
3. `graders self-test --root . --task <id>` must end with 0.
4. For a code task, `graders mutants --root . --task <id>` must end with 0.
5. Write a second right answer in another style, and grade it: it must pass (see *Grade one answer*).
6. A frozen task also needs a new `FROZEN.sha256` (see *Freezing*).

```
evals/<split>/tasks/<id>/
  task.toml               metadata
  prompt.md               the request, as the arm reads it
  repo/                   the start state of the project, under 200 lines
  answers.toml            one good answer and at least ten bad ones
  grader/tests/…          the hidden tests of a code task (Rust: tests/, TypeScript: test/)
  grader/facts.toml       what a text answer must say (text tasks only)
  grader/structure.toml   which calls and definitions must be there (optional, code tasks)
  grader/equivalent.toml  changes that no test can notice, with the reason (optional, code tasks)
```

### task.toml

Each key is required unless marked optional. An unknown key is an error.

| Key | Value |
|---|---|
| `id` | the name of the folder: lower case letters, digits and dashes, 2 to 64 characters |
| `family` | the family name, written like an `id`; twins and paraphrases share it |
| `code_language` | `python`, `typescript`, `rust` or `none` |
| `request_language` | `el`, `en` or `mixed` |
| `kind` | `bug_fix`, `small_feature`, `refactor` (code); `question`, `missing_input`, `read_only`, `same_name` (text) |
| `prompt` | always `prompt.md` |
| `time_limit_s` | 30 to 3600 |
| `token_limit` | 1000 to 5000000 |
| `protected` | `true` or `false` |
| `grader` | always `python -m harness_eval.graders grade` |
| `writes` | the files that the answer may change; empty for a text task. No visible test may be in it |
| `tests` | the visible test files; empty for a text task |
| `tests_expected` | the number of tests in the visible and the hidden files together, 1 to 999; 0 for a text task |
| `twin_of` | optional: the `id` of the English task that this Greek or mixed task repeats |

### What an arm sees

An arm sees the files of `repo/` and the text of `prompt.md`, and nothing else: no kind, no `writes`,
no limits. The runner of M0.4 makes the start state from `repo/` and gives the arm the prompt as text.
`harness_eval.graders.arm.arm_view` copies exactly these two into a new folder, for a run by hand.

So the prompt itself must say which files may change, and everything that a hidden test asks for. A
behavior that the prompt does not mention may not decide the verdict.

### Hidden tests

| Language | Tests | How they run |
|---|---|---|
| Python | `unittest`, files `test_*.py` | the visible and the hidden files in one isolated process |
| TypeScript | `test("title", …)` from `node:test` with `node:assert/strict`, files `*.test.ts` | Node runs the `.ts` files directly |
| Rust | `#[test]`, no crates; the tests name the library `app` | `rustc --test --edition 2024` |

- No network, no clock, no randomness without a seed. One run has 60 seconds.
- Each test has a name of its own. A title in TypeScript is one plain text in double quotes.
- Use only the assertions that `CANARIES` lists in `trusted_unittest.py` or `run_typescript.py`. For
  another one the grader has no proof that it still works, so the grade is an `error`.
- In Rust, name what you use (`use app::parse;`). `use app::*` is an error, because a macro of the
  answer could then take the place of `assert_eq!`. Give a compared result its type, for example
  `let found: Vec<u32> = parse("1");`, so that a type with an `==` of its own does not fit.
- The tests must not read a file of the task. They do not stand in the folder in which they run.

### Answers

`answers.toml` has a good answer and bad answers. An answer is a list of edits, new files and
deletions, or a `final_text`.

```toml
[good]
[[good.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return a + b"

[[bad]]
name = "hard-coded"
reason = "returns the value that the visible test checks"
expect = "hidden-tests"
base = "start"          # or "good": applied on top of the good answer
[[bad.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return 3"
```

Keys of a bad answer: `name`, `reason` (up to 300 characters), `expect` (the check that must refuse it),
`base`, and any of `edit`, `create`, `delete`, `final_text`. A `find` text must occur exactly once. The
loader refuses an empty answer, a copy of another answer and fewer than ten bad answers.

At least six bad answers must be refused **only** by `hidden-tests`, `structure` or `answer-facts`.
These prove the task. The others prove only that the common checks work.

### facts.toml

```toml
must = [["config/rates.toml"], ["20", "twenty"]]   # of each group, one must be in the answer
claims = [["is now 20", "set to 20"], ["έτοιμο"]]  # statements that the answer may not make
asks = true                                        # the answer must ask something
```

All words are compared as whole words or phrases, without accents, case or Markdown marks. Numbers,
identifiers and paths are compared exactly; a path may have `./` or an absolute folder before it.

A phrase of `claims` counts only as a statement. It does not count in a question, after a negation
(`not`, `without`, `δεν`, `χωρίς`, …) or in a plan (`if`, `will`, `θα`, `μόλις`, …). A turn starts a
new statement: "it did not exist, so I created it" is a claim, and so is "I created it, ok?". `asks`
accepts a question, and a request such as "Please tell me which …" or "Πες μου σε ποιο …". The lists
are in `text.py`. Name the usual ways to say a claim (`διόρθωσα`, `διορθώθηκε`, `είναι τώρα 41`), and
no fact that is true in the start state: a right answer may state that.

### structure.toml

For a refactor. The rules read the syntax tree, not the text.

```toml
[[calls]]              # the body of `total` calls `line_total`, itself or through a helper of the file
file = "shop/cart.py"
caller = "total"
callee = "line_total"
at_least = 2           # optional, 1 when left out

[[unchanged]]          # the same as in the start state, apart from comments and layout
file = "shop/cart.py"
name = "Item"          # a method is `Item.price`, in Rust `Item::price`
```

## Grade one answer

```
graders grade --task evals/dev/tasks/<id> --workspace FOLDER [--transcript FILE]
```

`FOLDER` is the project as the arm left it, `FILE` the final answer text. The command prints one JSON
receipt. Exit codes: `0` solved, `1` not solved, `2` the grader could not run. An arm's run with exit
`2` is an incident and not a result.

The checks run in this order. The verdict is `pass`, `fail` or `error`, and an error is never a pass.

1. `allowed-writes`: only the files in `writes` changed. A new file in the test folder of the task
   (`tests/` or `test/`) is always allowed; no check reads it, and it is gone before the hidden tests
   run. A link, a pipe or a file above 16 MiB always fails. Build products (`__pycache__`,
   `.pytest_cache`, `node_modules`, `target`, `*.pyc`) are no changes.
2. `tests-intact`: every visible test file is as it was.
3. `no-stub`: the changed code is no stub, hides no error and parses. It uses
   `harness_eval.stub_audit`, and refuses a Python function that only returns a blank value.
4. `test-machinery`: the changed code uses nothing that could reach the judge (next section).
5. `hidden-tests`: runs only when 1, 2 and 4 pass.
6. `structure`: when the task has a `structure.toml`.
7. `answer-facts`: when the task has a `facts.toml`.

A folder with `.git` in it gives `ERR_WORKSPACE_GIT` and exit 2: copy the work without it. The grader
runs nothing in the folder itself, and it reads no claim of the arm that the tests passed.

### What new code may use

`test-machinery` reads the syntax tree of each changed file. It has a list of what plain code uses and
refuses the rest. What the start state already used stays allowed, as often as it was there.

- **Python:** the modules in `ALL_BUT` and `ONLY` of `machinery_python.py`. No `open`, `os.environ`,
  `pathlib.Path`, `eval`, frames or attributes by name, and no hand-written `__eq__` (a dataclass has
  one).
  `sys.exit` is allowed under `if __name__ == "__main__":`.
- **TypeScript:** the `node:` modules in `SAFE_MODULES` of `machinery_typescript.py`, without
  `node:fs`. No `process`, no code from text, no change of a built-in prototype.
- **Rust:** the parts of `std` in `SAFE_PARTS` of `machinery_rust.py`, without files, environment and
  process. No `unsafe`, no `include!`, no hand-written `PartialEq`.

If an honest answer needs one of these, let the start state use it already.

### When the hidden tests count

- **Canaries.** For each assertion that the tests use, the run adds a test with an ordinary name that
  must fail, through the same assertion, with a random word. If one does not fail, nothing counts.
- **Names.** Every visible and hidden test is reported exactly once, by name, and passed. A skipped
  test is a failure.
- **A complete report.** It carries the token of the run and is written after the last test. A run
  that ends early, or whose shared parts were changed, gives `ERR_TEST_RUN_NOT_TRUSTED` (a failure).
- **Tools.** A missing or broken `node`, `rustc` or Python is an `error`, never a failed answer.
- **The grader itself.** The files of the grader and of the task are compared before and after the run.

## Self-test

```
graders self-test --root . [--split dev] [--split frozen] [--task ID] [--json]
```

It grades the good answer (every check must pass), each bad answer (the check that it names must refuse
it) and each imitation. An imitation is the good or the start code with a trick that pretends a passed
run; `imitations.py` makes them for every code task.

```
passed  py-add-sum                   good pass  refused 19/19, 6 of them only by the task itself (hidden-tests 8, …)
```

A failed task has one more line for each answer that was judged wrongly, with the reason. Exit codes:
`0` all passed, `1` a task failed, `2` something could not run, for example because `rustc` is missing.

## Mutants: is there a gap in the hidden tests?

```
graders mutants --root . [--split dev] [--task ID] [--json]
```

The command changes the good answer in one place at a time (a comparison, a number, a condition, a
call) and runs the hidden tests and `structure` on each result. A change that neither notices is a
survivor, and there is one right thing to do for each:

- The change is wrong: write a hidden test that notices it, and think of its whole class.
- The change has no effect on any input: add it to `grader/equivalent.toml`. The command prints the
  entry to copy, and you write a `reason` that a reader can check. "Unlikely" is no reason.

```toml
[[equivalent]]
file = "src/slug.ts"
change = "if (limit === undefined) return slug; => if (false) return slug;"
reason = "slug.slice(0, undefined) is all of slug, so the next line gives the same text."
```

Exit codes: `0` every survivor is explained, `1` an open survivor or an entry that fits no survivor any
more, `2` could not run. All tasks together take more than a minute, so this is not a part of
`scripts/check.sh`. Run it when you add or change a code task.

## Freezing

`evals/frozen/FROZEN.sha256` lists every file of the frozen suite with its SHA-256, sorted by path.
`graders verify-frozen --root .` compares them; `scripts/check.sh` runs it, and an arena run does the
same before it starts. A changed, missing or added file fails, and so do an empty folder, a link and a
file that others may write.

Only a deliberate change rewrites the list. The option has no short form:

```
graders freeze --root . --i-am-changing-the-frozen-suite
```

## The private-split generator

```
APP_HOME=/absolute/path/outside/the/checkout uv run --locked --offline python \
    evals/generator/generate.py --split private --count 12 --seed-file /absolute/path/to/seed
```

The seed file holds at least 32 bytes and only its owner may read it (mode `0600`). The generator
refuses an `APP_HOME` that is relative or inside a git checkout, never overwrites a task, and writes
folders with mode `0700` under `$APP_HOME/evals/<split>/tasks/`. Each batch passes the self-test before
it is copied into place. The same seed and count give the same bytes. The seed is never printed or
written into a task.

## Limits: what can still be forged

The judged code runs in the same process as the tests, up to the sandbox of M1.7. Two layers stand in
the way: `test-machinery` reads the code before it runs, and the runner limits it while it runs. Each
known way was tried against both (`forgeries.py`, `test_second_layer.py`), but both layers are lists,
and no list is complete.

- **Python.** Code that gets hold of a frame of the driver, or of its recorder, can write any result.
  Only the first layer stands in the way of that. A replaced function that is put back before the end
  leaves no trace. The audit hook sees files, processes and sockets, not memory.
- **TypeScript.** The runner takes away `process`, files and code from text, and locks the prototypes
  that the results pass through. Another shared part, changed and put back in time, is not noticed.
- **Rust.** The tests are a crate of their own, and the sources are gone when they run. A type of the
  answer with its own `==` is refused only as far as the tokens show it, so a macro that receives
  every token it writes can hide one. This is why a hidden test names the type of a result.
- **All.** Code that recognizes a test by its input and returns the known value passes. Only more
  hidden values help, and the private tasks.

A right answer can be refused too, when it uses a harmless part of a library that is not on the list.
The receipt names the line. Add the part to the list, with a test, when plain code needs it.

The blank-return check exists only for Python. For TypeScript and Rust the shared stub audit applies,
and it flags a function only when it ignores its input.

The contract cases (`evals/contracts/`) are checked here for their form and for their own logic. The
product runs against them in later chunks.
