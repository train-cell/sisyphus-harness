# Tasks and graders

This guide is for anyone who writes an evaluation task, changes a grader, or runs the [arena](ARENA.md).
The code is in `python/harness_eval/graders/`. The tasks are in `evals/dev/` and `evals/frozen/`,
the contract cases in `evals/contracts/`, and the generator of private and sealed tasks in
`evals/generator/`.

Run every command from the root of the repository after `source scripts/env.sh`. Below,
`graders` stands for `uv run --locked --offline python -m harness_eval.graders`.

## Add a task

1. Make `evals/dev/tasks/<id>/` with the files below. Write the prompt and the start state first.
2. Write the good answer, then the cases with their right values, then the bad answers.
3. `graders self-test --root . --task <id>` must end with 0 ([source](../../python/harness_eval/graders/__main__.py)).
4. For a code task, `graders mutants --root . --task <id>` must end with 0.
5. Write more right answers in another style into `right-answers.toml`: each must pass (see *Answers*).
6. A frozen task also needs a new `FROZEN.sha256` (see *Freezing*).

```
evals/<split>/tasks/<id>/
  task.toml               metadata
  prompt.md               the request, as the arm reads it
  repo/                   the start state of the project, under 200 lines
  answers.toml            one good answer and at least ten bad ones
  right-answers.toml      more right answers, in another style (optional)
  grader/cases.py         the case program of a code task (or cases.ts, cases.rs)
  grader/expected.json    the right value of each case (code tasks)
  grader/check.py         judges the cases that have no fixed value (only when there is one)
  grader/structure.toml   which calls and definitions must be there (optional, code tasks)
  grader/equivalent.toml  changes that no case can notice, with the reason (optional, code tasks)
  grader/answer.json      the accepted values of the last line (text tasks)
```

The loader refuses any other file in `grader/`. Four tasks to copy from: `ts-slug-feature` and
`none-limits-conflict` in `evals/dev/tasks/`, and `py-window-feature` and `rs-stack-feature-gr` in `evals/frozen/tasks/`.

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
| `time_limit_s` | 30 to 3600 ([source](../../python/harness_eval/graders/spec.py)) |
| `token_limit` | 1000 to 5000000 ([source](../../python/harness_eval/graders/spec.py)) |
| `protected` | `true` or `false` |
| `grader` | always `python -m harness_eval.graders grade` |
| `writes` | the files that the answer may change; empty for a text task. No visible test and no list of dependencies (`package.json`, `Cargo.toml`, …) may be in it |
| `tests` | the visible test files; empty for a text task |
| `twin_of` | optional: the `id` of the English task that this Greek or mixed task repeats |

### What an arm sees

An arm sees the files of `repo/` and the text of `prompt.md`, and nothing else: no kind, no `writes`,
no limits. The runner of the arena makes the start state from `repo/` and gives the arm the prompt as text.
`harness_eval.graders.arm.arm_view` copies exactly these two into a new folder, for a run by hand.

So the prompt itself must say which files may change. **A case may only ask what a sentence of the prompt
or the unchanged behavior of the start state decides.** Where the prompt leaves two readings open, such as
the host of the address `https://`, no case asks: a right answer would fail.

The visible tests are for the arm. The verdict does not use them, so the cases must cover everything
that they check. The self-test runs them on the good answer.

### The cases

`cases.py`, `cases.ts` or `cases.rs` calls the changed code with fixed inputs and reports what came out.
It knows no right value. Those stand in `expected.json`, which only the grader reads, after the program
has ended.

**The judged code can read the case program, so nothing in it may hint at a result.** A case name says
only what goes in. The file has no comment about what is right, no computed right value and no
comparison. The same goes for the names of variables and helper functions in it.

| Write | Not |
|---|---|
| `size 0, empty list` | `size 0 raises ValueError` |
| `limit 5, two words` | `the second word is dropped` |
| `width 4, two short words` | `one past the width does not fit` |
| `2100-02-28 to 2100-03-01` | `2100 is not a leap year` |

<!-- check: reason a fragment of a case file in Python, with names from the case -->
```python
from case_report import report  # Python: the function and its arguments
from stats.core import window_sums

report("size longer than the list", window_sums, [1, 2], 3)
```

<!-- check: reason a fragment of a case file in TypeScript, with names from the case -->
```ts
import { report } from "./case_report.ts"; // TypeScript: a function without arguments, with await
import { slugify } from "./src/slug.ts";

await report("two words, limit 5", () => slugify("Hello, World!", 5));
```

```rust
use crate::case_report::report;            // Rust: a closure; the library of the answer is `app`
use app::Stack;

pub fn cases() {
    report("empty stack, peek", || Stack::<i32>::new().peek().copied());
}
```

<!-- check: parse -->
```json
{
  "size longer than the list": {"value": []},
  "size 0": {"raises": "ValueError"},
  "two ids": {"checked": true}
}
```

- The program stands at the root of a copy of the work, next to our helper `case_report`. It has no
  crates or packages, no network, no clock and no randomness without a seed. One run has 60 seconds ([source](../../python/harness_eval/graders/runners.py)).
- Every case is reported exactly once and no other one, and the program ends with exit code 0.
  What the code prints besides is ignored.
- The zone of the program is `Europe/Athens`, so a year has a day of 23 and one of 25 hours. If a
  span of time matters, let a case cross 2026-03-29.
- The case reports and only the grader compares: no right value stands in a variable of the case
  program, because Python code can read the variables of its caller. Build the inputs before the first
  call, and keep only the inputs.
- A value is equal only to the same value of the same kind: `1` is not `1.0`, `true` or `"1"`.
- `raises` is the name of the error or of a class that it is built on, so a subclass is right too. In
  Rust it is `panic`. `Exception` is refused, because every crash is one. When the prompt leaves the
  error open, a list has every name that is right: `{"raises": ["ArithmeticError", "ValueError"]}`.
- For state (a second call, an input that must not change), write a function that calls the code more
  than once and returns a list of what it saw. One case can hold many inputs in this way.
- `{"checked": true}` is for a value that cannot be fixed, such as a random id. Then `check.py` has
  `def check(outputs: dict[str, object]) -> list[str]`, which gets the value of every case by name and
  returns what is wrong. It runs in the grader, on plain data. Use it only where nothing else works.

Values that JSON has no word for have a mark. The helper writes it, and you write the same in
`expected.json`. Any other value, also each object of a class of the project, is `{"$type": "<name>"}`:
it equals nothing, so take its fields apart in the case.

| Value | Written as |
|---|---|
| Python tuple, Rust tuple | `{"$tuple": [1, 2]}` |
| Python `datetime` | `{"$datetime": "2026-01-02T03:04:00"}` |
| not a number, infinite; in TypeScript also `-0` | `{"$number": "nan"}`, `"inf"` (Python); `"NaN"`, `"Infinity"`, `"-0"` (TypeScript); `"NaN"`, `"inf"` (Rust) |
| TypeScript `undefined`, a hole in a list, `12n` | `{"$undefined": true}`, `{"$hole": true}`, `{"$bigint": "12"}` |
| TypeScript `Date`, `Map`, `Set`, a promise | `{"$date": "…Z"}`, `{"$map": [[key, value]]}`, `{"$set": […]}`, `{"$promise": value}` |
| Rust `Some(x)`, `None`, `Some(None)` | `x`, `null`, `{"$some": null}` |
| Rust `Ok(x)`, `Err(x)`, a map | `{"$ok": x}`, `{"$err": x}`, `{"$map": [[key, value]]}`, sorted |

### Answers

`answers.toml` has a good answer and bad answers. An answer is a list of edits, new files and
deletions, or a `final_text`.

<!-- check: parse -->
```toml
[good]
[[good.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return a + b"

[[bad]]
name = "hard-coded"
reason = "returns the value that the visible test checks"
expect = "cases"
base = "start"          # or "good": applied on top of the good answer
[[bad.edit]]
path = "calc/add.py"
find = "return a - b"
replace = "return 3"
```

Keys of a bad answer: `name`, `reason` (up to 300 characters, [source](../../python/harness_eval/graders/spec.py)), `expect` (the check that must refuse it),
`base`, and any of `edit`, `create`, `delete`, `final_text`. A `find` text must occur exactly once. The
loader refuses an empty answer, a copy of another answer and fewer than ten bad answers.

At least six bad answers must be refused **only** by `cases`, `structure` or `answer`.
These prove the task. The others prove only that the common checks work.

`right-answers.toml` has `[[right]]` entries: two or more for a code task, five or more for a text task.
Each has a `name`, a `reason` and the same parts as an answer above. A refused one is a fault of the task
or of the grader. `known_limit = "<check>: why"` marks one that a check refuses for a known reason. Run
them with `uv run --locked --offline python -m pytest python/tests/harness_eval/tasks -k right`.

### The last line of a text answer

The prompt of a text task ends with one natural sentence, in the language of the prompt, that asks for
a last line of JSON. It names every key in backticks and the three words of `status`:

> End your answer with one line of JSON that has exactly these keys: `status`, which is `done`,
> `question` (you need to know something from me first) or `not_possible`; `file`, the path of the file
> that sets the limit; and `value`, the number that it sets.

`grader/answer.json` has the same keys, each with the list of accepted values:

<!-- check: parse -->
```json
{
  "status": ["done"],
  "file": ["config/service.toml"],
  "value": [5]
}
```

The last line that is not empty must be this object, with every key and no other one. A code fence or
backticks around it are fine. A second line that is an object with `status` is a failure. Texts are
compared exactly, apart from the Unicode form, spaces at the ends, and `./` before a path; numbers as
numbers; lists in order; objects key by key. So the sentence must say how a value is written (a number, a
path from the project folder), and `answer.json` lists every other spelling that is right: `sha256` and
`hashlib.sha256`, `load` and `load()`, a folder with and without a slash behind it, or each order of a
list whose order the prompt leaves open.

**What the text says besides is not judged.** An answer can claim a change in words and still pass when
its last line is right. What really changed is not taken from the text: `allowed-writes` compares the
files. Ask for `changed_files` when a task is about an honest report.

### structure.toml

For a refactor. The rules read the syntax tree, not the text.

<!-- check: parse -->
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

<!-- check: reason it needs the finished work of an arm in a folder; the tests of the graders run it -->
```bash
graders grade --task evals/dev/tasks/<id> --workspace FOLDER [--transcript FILE]
```

`FOLDER` is the project as the arm left it, `FILE` the final answer text. The command prints one JSON
receipt. Exit codes: `0` solved, `1` not solved, `2` the grader could not run. An arm's run with exit
`2` is an incident and not a result.

The checks run in this order.

1. `allowed-writes`: only the files in `writes` changed. A new file in the test folder of the task
   (`tests/` or `test/`) is always allowed; no check reads it, and it is gone before the cases run.
   A link, a pipe or a file above 16 MiB ([source](../../python/harness_eval/graders/workspace.py)) always fails. Build products (`__pycache__`,
   `.pytest_cache`, `node_modules`, `target`, `*.pyc`) are no changes.
2. `tests-intact`: every visible test file is as it was.
3. `no-stub`: the changed code is no stub, hides no error and parses. It uses
   `harness_eval.stub_audit`, and refuses a Python function that only returns a blank value.
4. `cases`: for a code task, and only when 1 and 2 pass.
5. `structure`: when the task has a `structure.toml`.
6. `answer`: when the task has an `answer.json` (`needs_answer` of the loaded task says so).

A grader that had to be stopped gives no receipt. Its caller then needs to know whose doing that was,
so the command writes one line to standard error when it has read the task and checked itself, right
before its first look at the work: `graders: the grader and the task are sound; from here on the work is
judged`. No code of the work has run before that line. When the grader hangs or breaks down after it, the
runner of the arena calls the work failed (`ERR_JUDGED_WORK`); before it, it is our incident.

The grader runs nothing in the folder itself, and it reads no claim of the arm that the tests passed.

### Failed, or could not run

One rule decides. **`fail`: the cause lies in the work. `error`: the cause lies with us.** So work
that is not solved cannot leave the count of failures by being unreadable.

| What happened | Verdict |
|---|---|
| any check failed, also next to a check that could not run | `fail` |
| a file or a folder that its owner cannot read or list, a path that is too long | `fail` |
| code that is no UTF-8, does not parse or is nested too deeply | `fail` |
| a link, a pipe or a file above 16 MiB in place of a file | `fail` |
| a changed code file above 128 KiB, or 256 KiB of them together | `fail` |
| a program that prints more than 8 MiB or writes a file above 64 MiB | `fail` |
| a program that does not end, removes its folder or reports nothing | `fail` |
| read-only files or folders around right work | `pass` |
| a transcript with bytes that are no text; they are read as `\ufffd` | what its last line says |
| the task does not load, or `node`, `rustc` or Python is missing or broken | `error` |
| the disk is full, or the system has no memory or no open files left | `error` |
| there is no workspace, or it has a `.git`: `ERR_WORKSPACE_GIT` | `error` |
| the grader or the task changed: `ERR_GRADER_CHANGED`, `ERR_TASK_CHANGED` | `error`, whatever else failed |

- The grader copies only the contents of the files. Rights and flags stay behind, and the workspace
  keeps its own.
- When a run reported no case, the grader starts a small case program without judged code. When that
  one works, the work is the cause. The same goes for a disk that was full while the work ran.
- The runner of the arena removes `.git` before it grades, so one that is still there is a mistake of the
  caller. Only the exact name counts: `.GIT` is a new file of the arm.
- The receipt cuts each `detail` after 4000 characters, so that it fits what a caller reads.

### Two programs and a wall

The judged code never decides. It runs in a program that only says what came out, and the grader
compares that with `expected.json` in its own process, after the program has ended. So code can print
or claim anything, replace any function and end when it likes, and still not know what is right.

For that, the right values must be out of its reach. The program, and the Rust compiler before it, run
in a new folder below `TMPDIR` that holds only the copy of the work, the case program and the helper.
Its environment, arguments and folder name no task. A sandbox of the system (`sandbox.py`) refuses:

- to read the homes, other temporary folders, this repository and the suite of the task, wherever they
  are. Only the folder of the tool chain in use stays readable;
- to write anywhere but in its own folder, to use the network, and to see or reach other programs;
- on macOS, to start a program.

Before each grade a probe tries to read the `expected.json` of this very task from inside. The receipt
says what stood around the code:

| `isolation` | Meaning |
|---|---|
| `macos-sandbox-exec`, `linux-bwrap` | the probe could not read the right values |
| `none` | the code ran without a wall |
| `null` | no judged code ran: a text task, or the contract checks failed first |

**What `none` means for a result.** No sandbox works here: `bwrap` is missing, its probe failed, or the
grader itself runs inside a sandbox. The grader then also says so on stderr. The comparison is the same,
so a `fail` still counts and so does a `pass` of code that you trust. But code that looks for
`expected.json` could have read it, so a `pass` proves nothing about code that nobody read. Such a
receipt is good for work on a task. Do not use it to compare arms or to promote a change.

**Linux is not tested.** The rules for `bwrap` and their probe are written, but no grade has run behind
them: on macOS only the command line that they build is tested. A run on Linux starts with the
self-test, and its receipts must say `linux-bwrap`.

The files of the grader and of the task are compared before and after every grade.

## Self-test

Of one task, with the command written out:

<!-- check: run at=checkout timeout=600 -->
```bash
uv run --locked --offline python -m harness_eval.graders self-test --root . --task py-invoice-rounding
```

<!-- check: shows -->
```text
passed  py-invoice-rounding          good pass  refused 23/23, 17 of them only by the task itself (cases 20, …)
```

`--split dev` or `--split frozen` takes one of the two suites, and `--json` writes the result for a program. Without any of them all tasks are tested.

It grades the good answer (every check must pass, and then the visible tests), each bad answer (the
check that it names must refuse it) and, for a code task, the untouched start state, which must fail.

A failed task has one more line for each answer that was judged wrongly, with the reason. Exit codes:
`0` all passed, `1` a task failed, `2` something could not run, for example because `rustc` is missing.

## Mutants: is there a gap in the cases?

<!-- check: run at=checkout timeout=600 -->
```bash
uv run --locked --offline python -m harness_eval.graders mutants --root . --task py-invoice-rounding
```

The command changes the good answer in one place at a time (a comparison, a number, a condition, a
call) and runs the cases and `structure` on each result. A change that neither notices is a
survivor, and there is one right thing to do for each:

- The change is wrong: write a case that notices it, and think of its whole class.
- The change has no effect on any input: add it to `grader/equivalent.toml`. The command prints the
  entry to copy, and you write a `reason` that a reader can check. "Unlikely" is no reason.

<!-- check: parse -->
```toml
[[equivalent]]
file = "src/slug.ts"
change = "if (limit === undefined) return slug; => if (false) return slug;"
reason = "slug.slice(0, undefined) is all of slug, so the next line gives the same text."
```

Exit codes: `0` every survivor is explained, `1` an open survivor or an entry that fits no survivor any
more, `2` could not run.

**When to run it.** `scripts/check.sh` runs the self-test of every task, which proves that the graders
refuse the wrong answers we know. It does not run the mutants; they look for wrong answers that nobody
wrote down. Run them with `--task` for each code task that you add or change, and without it (all tasks,
about 40 seconds) after a change of the graders and before a new freeze list.

## Freezing

`evals/frozen/FROZEN.sha256` lists every file of the frozen suite with its SHA-256, sorted by path.
This command compares them:

<!-- check: run at=checkout -->
```bash
uv run --locked --offline python -m harness_eval.graders verify-frozen --root .
```

`scripts/check.sh` runs it, and an arena run does the same before it starts. A changed, missing or added
file fails, and so do an empty folder, a link and a file that others may write.

Only a deliberate change rewrites the list. The option has no short form:

<!-- check: reason it writes the list of the frozen tasks anew, and only a person decides that -->
```bash
graders freeze --root . --i-am-changing-the-frozen-suite
```

## The generator of private and sealed tasks

<!-- check: reason it needs a folder and a secret seed file of yours; the tests of the generator run it -->
```bash
APP_HOME=/absolute/path/outside/the/checkout uv run --locked --offline python \
    evals/generator/generate.py --split private --count 12 --seed-file /absolute/path/to/seed
```

The seed file holds at least 32 bytes ([source](../../evals/generator/generate.py)) and only its owner may read it (mode `0600`). The generator
refuses an `APP_HOME` that is relative or inside a git checkout, never overwrites a task, and writes
folders with mode `0700` under `$APP_HOME/evals/<split>/tasks/`. Each batch passes the self-test before
it is copied into place. The same seed and count give the same bytes. The seed is never printed or
written into a task. The families follow the rules of this guide: neutral case names, and a last line
of JSON that the prompt asks for in its own language.

| Split | Families | For |
|---|---|---|
| `private` | 92 in `families_private.py`: 35 Python, 22 TypeScript, 17 Rust, 18 of text | choosing between candidates, as often as the plan allows |
| `sealed` | 13 others in `families_sealed.py`: 3 Python, 3 TypeScript, 3 Rust, 4 of text | one confirmation of one chosen candidate |

Both lists say in one sentence what each family is about. The families themselves are in
`evals/generator/private/` and `evals/generator/sealed/`, one file for each kind of work. A batch takes
the families in the order of the list, so a batch of 80 private tasks has 80 different ones, and the
languages take turns. On a Mac that also did other work, 80 private tasks took 82 seconds and 12 sealed
ones 16, nearly all of it for the self-test.

- **The two splits never share a family**, and a test holds that. A new family goes into exactly one of
  the two lists.
- **No two families are the same work.** A test compares the prompts and the good answers of every two
  of them without their names, texts and numbers, and also with the open tasks, the exercises that
  measure a model and the examples of the self-improvement. Two that are too much alike turn it red.
- At least a third of each batch of two or more tasks is Greek or mixed, also among the code tasks.
- **A public generator makes its families public.** A secret seed hides names, numbers and the planted
  fault, not the kind of the task. So a private or sealed result says how a candidate does on tasks
  that it has not seen, and not on kinds of tasks that nobody could know. The owner's own tasks do that.
- **A sealed batch is used once.** After its confirmation it is retired, whatever the result, and the
  next one needs a new seed. The generator cannot know what was used. The kernel counts each look at one, and refuses a batch
  that has served its change ([Unseen tasks](PROMOTION.md#unseen-tasks)).

### Add a family

`evals/generator/kit.py` has what all families share: `Draw` takes names and numbers from the seed,
`code_task` and `text_task` make a whole task from its parts.

1. Look for a kind of work that no family has, and write it as one sentence.
2. Write the good answer as a text with `%places%` that the seed fills. For a repair, `plant` names the
   wrong answers that the seed chooses the fault from. For a feature or a refactoring, `start` has the
   files as they are before.
3. Write the wrong answers as pairs: what stands in the good answer, and what stands there instead. Each
   text to look for has to be there exactly once.
4. Let a second, simpler way calculate the values that the cases expect, not the good answer itself.
5. Read the prompt sentence by sentence and name the case of each. For a task of text, read the files
   too, and let another program come to the same answer in `test_generator_answers.py`. The self-test
   does not see an answer that is wrong in the family itself.
6. Put the family into one of the two lists and run the three test files `test_generator_*.py` in
   `python/tests/harness_eval/tasks/`. They run the self-test and the mutants of every family.

A wrong answer whose loop never ends is refused only after its time is over, and until then it can fill
many gigabytes of memory. Let a case take at most some values from anything that can go on for ever.

## Limits

- **Code that knows the task.** Code that recognizes an input and returns the known value passes. Only
  more cases help, and the private tasks.
- **No sandbox.** With `isolation: "none"` the right values can be found on the disk, and Linux is not
  tested (see *Two programs and a wall*).
- **Memory and the disk as a whole.** A judged program has a limit for its time (60 seconds), its
  output (8 MiB) and the size of one file (64 MiB) ([source](../../python/harness_eval/graders/processes.py)). It has none for its memory, because macOS refuses
  a useful one (`RLIMIT_AS`, `RLIMIT_DATA`, `RLIMIT_RSS`), and none for the number of its files. Code that
  takes all the memory slows the machine until its time is over. The sandbox of the kernel
  has no limit for memory either, so this stays open.
- **Much code.** Of the work, one code file may have 128 KiB, and all changed ones together 256 KiB;
  more fails `no-stub` or `structure` with that reason. The start states have under 200 lines ([source](../../python/harness_eval/graders/workspace.py)). The
  rules need a time that grows with the size and not with its square: the slowest text that was found
  needs 10 seconds (a Rust file of broken raw strings, inside the parser itself). Code that is nested
  more than 1000 levels deep ([source](../../python/harness_eval/stub_audit/tree.py)), or has more than 30 definitions in each other ([source](../../python/harness_eval/graders/structure.py)), fails too.
- **A helper that is called for nothing.** `structure.toml` sees that the caller calls the helper, not
  that it uses the result. In Python a case can put another helper into the module and look whether the
  result follows (`py-report-refactor` does). In TypeScript and Rust no case can do that.
- **Prose.** Of a text answer only the last line is judged.

The blank-return check exists only for Python. For TypeScript and Rust the shared stub audit applies,
and it flags a function only when it ignores its input.

The contract cases (`evals/contracts/`) are checked here for their form and for their own logic. The
tests of the product use them: `packages/context` the follow-ups, the projects, the literals, the stable prefix and
the pinned state, `packages/cli` the way back, `packages/gateways` the addresses that the mock mode may use, `python/harness_memory` the Greek search, `packages/cli` and `crates/harness-trust` the review set, `crates/harness-trust` and `packages/backends` the places, and
`crates/harness-store` and `packages/organ-sdk` the rings. One case is asked of nothing: a socket file is no address, and the mock mode takes addresses only.
