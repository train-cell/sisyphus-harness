# The arena: running arms on a task suite

The arena runs the same tasks through several arms (ways of running an agent) and records every
attempt, so that a claim about one arm can be checked against the others. This guide covers the
runner. How two arms are compared stands in [BENCHMARKS.md](../BENCHMARKS.md) and [PROMOTION.md](PROMOTION.md).

## Run it

<!-- check: reason it runs models with a repeat count and a folder of arms; it costs time and money and is not run here -->
```bash
.venv/bin/python -m harness_eval.arena run \
  --suite evals/dev \
  --arms-file path/to/arms.json \
  --repeat 3 --seed 7 \
  --out path/to/run-folder
```

Start the Python of the environment directly, as above. `uv run python -m …` works too, but the
`uv` process keeps the whole command line, and an arm can read it (see "What an arm can still do").

| Option | Meaning |
|---|---|
| `--suite` | a folder with `tasks/<id>/` |
| `--arms-file`, `--arms a,b` | the arms, and a choice of them (default: all) |
| `--out` | the results; a new folder for each run, outside the suite |
| `--repeat`, `--seed` | attempts for each task and arm, and the seed of the order |
| `--tmp-base` | where attempt folders are made; outside the repository of the suite (default: `harness-arena` in the system's temporary folder) |
| `--grace-s` | seconds between SIGTERM and SIGKILL (default 5) |
| `--output-limit` | bytes that an arm may write to stdout, and to stderr (default 1 MiB) |
| `--prices` | a dated price table; without it every cost is unknown |
| `--limits` | tighter limits for this run, see "Limits" |
| `--purpose`, `--experiment-id`, `--suite-id`, `--cache-state` | labels for the record |
| `--allow-live ARM` | lets one foreign arm start its program; see "Foreign arms" |
| `--stop-when-stdin-closes` | for a program that starts the arena and holds the other end of a pipe: when that program is gone, also after a kill, the run ends as after SIGTERM |

Exit codes:

| Code | Meaning |
|---|---|
| 0 | every attempt was made and the report is valid. Failed attempts are results, not errors |
| 1 | attempts were made, but the report is not valid, or the run stopped before its end |
| 2 | the run was refused; no arm was started. The reason is on standard error |
| 130 | stopped by Ctrl-C, SIGTERM or SIGHUP; the arm was stopped too |

After exit 1 and exit 130 ([`exit.ts`](../../packages/cli/src/exit.ts)) the same command goes on where the run stopped, unless the run is marked invalid
because its judge, its suite or its evidence was changed. Then only a new folder helps.

### Before the first attempt

The runner grades the untouched start state of one task of each language with the real grader, in
the environment of the run. That takes about a second for each language. A tool that is missing,
such as `node`, refuses the run now (`ERR_TOOL_MISSING`) and not after an hour. An arm of this
harness is asked whether it can work here (`ERR_ARM_NOT_READY`), see "This harness as an arm". And
standard error names the wall that stands around the judged code:

```
arena: judged code in python runs behind macos-sandbox-exec
```

When no sandbox works there, it says `ERR_ISOLATION_NONE` and goes on; see "The wall".

**The runner inside a sandbox.** On macOS a sandbox does not start inside another one, so the wall
is then `none`. In most sandboxes the runner does not start at all: `ps` has special rights, and a
sandbox refuses such a program unless its profile lets it out. The runner needs it to find what an
arm left running, so it refuses at once with `ERR_PROCESS_TABLE`. Start it outside.

## A task

`docs/guides/TASKS.md` describes the format, and how to add a task. The arena has no
format of its own: it reads each task with `harness_eval.graders.spec.load_task`, and checks
`evals/frozen` against `FROZEN.sha256` first. In addition it refuses a start state that brings a
`.git` entry at any depth (its history and hooks would reach the arm) or build products, and any
symbolic link in a suite.

The suite digest covers every file below `tasks/`. It is checked before each attempt, after each
arm and after each grading.

## What an arm gets

- A copy of `repo/` as its work folder: every file has the same fixed time, and the folder is one
  git commit with a fixed author and date. Its id is in the journal and is the same for every arm.
- The text of the prompt, as an argument or on standard input.
- Its own new HOME, TMPDIR and APP_HOME, and an environment made of fixed values, the search path
  and the language settings of the host. No other variable of the user reaches it. The search path
  loses its relative entries and the folder of the runner's own environment.

It never gets `task.toml`, `answers.toml` or `grader/`, nor their paths. Going up from its work
folder it finds its own folders, one folder of the run, which holds nothing else, and the temporary
base.

Its output goes into two pipes that the runner reads while the program works. The runner keeps what
it read in its own memory, up to `--output-limit`, and judges and counts only that. An arm, or a
tool that it starts, can add to its output, for example a second usage line, but it cannot change or
take back what was printed. No file of the runner is open in the arm. `evidence/<attempt>/stdout`
grows while the arm works, so that something is left when the runner is killed; it is written again
from the memory when the arm has ended.

## How an attempt is judged

When the arm and everything it started has ended, the runner copies the work folder into the
evidence, without the top `.git` and without `__pycache__`, `.pytest_cache`, `node_modules`,
`target` and `*.pyc`. The grader reads it there and never changes it: it makes the copy that it
judges in a new folder of its own. It runs as `<this Python> -I -X pycache_prefix=<new folder> -m
harness_eval.arena.judge`, and gets the arguments of `harness_eval.graders grade` (`--task`,
`--workspace` and `--transcript`) through its standard input, so that they stand in no list of
processes. Its exit code counts only together with the receipt that says the same.

| Outcome | Meaning |
|---|---|
| `solved` | the arm ended with 0 and the grader passed it |
| `failed` | the grader refused it, the work cannot be judged as it was left, or it used more tokens than `token_limit` |
| `timeout` | the arm ran past `time_limit_s` and was stopped |
| `crashed` | exit code other than 0, an output that the adapter cannot read, a write outside its folder, changed rights of a folder above its own, too much output, processes left behind, an error in its own output, or an interruption |

Every attempt is kept. The reasons are the incidents, in the journal and in
`evidence/<attempt>/incidents.json`; each begins with a stable `ERR_…` code.

**One rule for a failed attempt and an incident.** What the arm left behind is its
own doing. These are failed attempts with a verdict, and never a reason to have none:

- work that cannot be read as it was left (`ERR_WORKSPACE_UNREADABLE`): missing rights, a path that
  is too long, a pipe, or a work folder that is gone or replaced. The runner repairs no rights, so
  the same work gets the same verdict as from the graders by hand;
- more than 256 MiB or 50,000 files and folders (`ERR_WORKSPACE_LIMIT`);
- an answer that fills the disk while it is judged (`ERR_JUDGED_DISK`);
- an answer on which the grader needs more than 15 minutes, says too much or breaks down, or that
  leaves no room for another process (`ERR_JUDGED_WORK`). The grader prints one line when it has
  read everything of ours and begins with the work. Only after that line is it the doing of the
  work; a grader that hangs before it, that somebody kills from outside, or that says itself that it
  could not run, is ours (`ERR_GRADER`);
- no word at the end of a task that asks for an answer.

An incident is only what lies with us or the machine: a broken grader or task, a missing tool, a
full disk. Either way the attempt counts, in the cost and in the number of attempts (plan §11.3).

**What an arm does to the folders above its own** is its doing too. Right after each program the
runner looks at the folder of the run, the temporary base, the results, the suite, the watched
folders, and every folder above them that is yours: their rights, the marks of macOS (`chflags`) and
its access lists. What changed is put back and named (`ERR_FOLDER_CHANGED`), and the attempt is
`crashed`. The folder of the run is made anew for every attempt. When the old one cannot be removed
it is shut, the next one gets the name `run-…-2`, and the report names the old one under
`kept_folders`. So the next arm starts as if nothing had happened.

**An attempt that never started because of us** is no attempt. When the runner cannot prepare it, or
the system has no process, memory or room left for the program, the journal gets a line `unstarted`
with the reason, and nothing counts: no outcome, no cost, no number. It is tried once more. When
that fails too, the cell stays empty, the report is not valid (`ERR_NOT_STARTED`), and the same
command fills it later. `not_started` in the report lists every such try, also when the second one
worked. After three empty cells in a row the run stops with `ERR_NOTHING_RUNS`. A program that is
missing, or that the system refuses to run, is the fault of the arms file: `crashed` with
`ERR_ARM_START`.

When the machine gives up after the arm has started, the attempt is kept as `crashed` and
`interrupted` with `ERR_ATTEMPT_LOST`, and its cell runs again under a new number. What the arm did
itself in that attempt counts first: an arm that left no process for anybody (`ERR_PROCESS_LIMIT`)
or filled the disk (`ERR_DISK_LOW`) does not run again. Then `ps` cannot start either, so the runner
asks the system itself who belongs to the arm, makes all of them stand still, and stops them. It filled the disk when more than 256 MiB
lie in its own folders or become free with its end (files that it removed while they were open; [source](../../python/harness_eval/arena/bounded.py)). A
disk that is full for another reason is not its doing. The same rule tells whether judged code
filled the disk of the grader (`ERR_JUDGED_DISK`).

**A stop between two attempts.** Whoever starts a run from Python can hand in `stops`. It is asked before every attempt, and a reason
ends the run there with `ERR_RUN_STOPPED`. The run stays open, and the same call goes on later. The trials of changes use this for the
kill switch and for the end of their time (`docs/guides/PROMOTION.md`).

**When the grader could not run** (`ERR_GRADER`), the attempt has no verdict. It counts as
`crashed` until then, and the report says `"valid": false`. Repair the cause and grade the kept work
again. The arm does not run again:

<!-- check: reason it rewrites the grades of a run folder that must already exist -->
```bash
.venv/bin/python -m harness_eval.arena regrade --suite evals/dev --out path/to/run-folder
```

### The wall

The grader runs the judged code behind a sandbox of the system and names it in its receipt as
`isolation` (`docs/guides/TASKS.md` says what each name means). The journal keeps it
with each attempt, `evidence/<attempt>/grader-stdout` holds the whole receipt, and `report.json`
counts the names for each arm. `null` means that no judged code ran, for example because the work
broke a rule that is checked first.

Two warnings stand under `warnings` in the report, and the command prints them too:

| Warning | Meaning |
|---|---|
| `ERR_ISOLATION_NONE` | these attempts were judged without a wall, so judged code could read the right values |
| `ERR_ISOLATION_DIFFERS` | the attempts of the run were not all judged behind the same wall |

The report stays valid, because the numbers are what was measured. The gate of a change refuses a
run without a wall (`REJECT_NO_WALL`); each attempt in `arena-runs.json` names its wall (`ArenaAttempt.isolation`).

### Limits

The limits of a task file are wide enough for every arm. A comparison of cost needs more: its bounds
hold only where no attempt uses more than a few times what its task usually takes. A
file for `--limits` names every task of the suite and can only tighten its limits:

<!-- check: parse -->
```json
{"py-window-feature": {"time_limit_s": 30, "token_limit": 9000}}
```

The time is enforced: the runner stops the arm. The tokens are judged after the attempt, see below.
The limits that held stand in the header of the journal and as `budgets` in `arena-runs.json`. A run
that was stopped goes on only with the same file. A task that is in the file twice is refused.

### Tokens

The tokens of an attempt are fresh input, cached input and output together. When the known counts
are above `token_limit`, the attempt is marked `over_budget` and is no success. The limit is
checked after the run: the runner does not see the tokens while a program works.

A record holds counts from 0 to 9007199254740991 and costs from 0 to 100000 dollars ([source](../../python/harness_eval/usage/common.py)). Any other
number that an arm reports, and any sum that comes out larger, is unknown, and an incident names the
field (`ERR_NUMBER_REFUSED`). For the totals of a run it is a warning. An unknown cost does not hide
tokens: an attempt with ten billion of them is still over its limit.

## The results

- `attempts.jsonl`: the journal. A header, then for each attempt a start line, one line for each
  process group and one end line. Each line holds the SHA-256 of the line before it.
- `attempts.head`: the number of lines and the hash of the last one. A changed, removed, doubled or
  cut line is refused (`ERR_JOURNAL_CHANGED`). Somebody who writes the journal and the head anew
  together is not noticed by these files alone: the command prints the last hash; keep it somewhere
  else when it matters.
- `evidence/<attempt>/`: output, final text, work folder, output of the grader, incidents. Its
  digest is in the record of the attempt and is checked on every start.
- `arena-runs.json`: one `ArenaRun` for each arm, in the form of the contract.
- `report.json`: whether the report is valid and why not, warnings, what never started, folders that
  could not be removed, and for each arm the attempts, outcomes, first and final success, tokens,
  cost, cost and tokens for each verified success, and the metrics. An unknown value is `null`,
  never zero. A group without a success has no value for each success, and says why.

Metrics: `wall_ms`, `queue_ms` (from the start of the attempt to the start of the program) and
`peak_memory_bytes` are measured by the runner. The memory is looked at four times a second, over
the program and all its children, so a short peak can be missed. `turns`, `tool_errors`,
`first_token_ms`, `human_corrections` and `false_blocks` are known only when the output of the arm
says them. Each metric shows how many attempts had a value; a median needs 5, a 95th percentile 20 ([source](../../python/harness_eval/stats/summary.py)).

## Resume

Run the same command again. The journal must be whole, and suite, arms (with version, command and
model), settings, limits, labels, prices, computer and the code of the runner and the graders must be the
same; otherwise the run is refused and nothing is written. An attempt that was open is stopped as
far as its processes are proven to be ours, kept as `crashed` with `interrupted`, and its cell runs
again under a new number. One runner at a time works in a folder (`ERR_RUN_BUSY`).

## What is left running

After each program the runner looks for processes that outlived it. One is ours, and is stopped,
when

- it belongs to the program that this run started, or its group has the recorded start time in the
  same start of the system;
- its HOME, TMPDIR or APP_HOME holds the random name of the attempt folder. The judged code gets a
  new environment from the grader, but its HOME and TMPDIR lie below ours, so the name is in there
  too. The name in another variable proves nothing: your shell writes PWD and OLDPWD into every
  program that you start from there;
- it still has the output of our program open: only its children can have that pipe;
- one of these started it.

A number alone never counts: the system gives the number of a program that has ended to another one,
on a busy computer within minutes. So the start time of a process is asked again right before each
signal, and the runner waits for its program only when everything of it is gone: until then the number
of the program, which is that of its group too, belongs to nobody else. Whoever starts the runner so
that nobody tells it how a program ends (`SIGCHLD` ignored) gets `ERR_NOT_STARTED`.

Programs that go on in new ones while they are stopped have to stand still first (`SIGSTOP`), all of
them, and then they end. When some still come, they are named (`ERR_NOT_STOPPED`).

Reported (`ERR_LEFTOVER_NOT_PROVEN`) and left alone is every other process of yours that began
during the attempt and stands in its folder, or that has no parent and has a file below that folder
open or a program from there running. It may be your own shell. When somebody still has the output of
an arm and cannot be found, the attempt says `ERR_OUTPUT_HELD`. The runner compares with the list of
processes from right before the attempt, not with the clock, so setting the clock hides nothing. When
the system gives no list of processes, or names them and hides what they have open, as some
sandboxes do, or answers in a form that we do not know, that is no proof that nothing is left: the
attempt is lost because of the machine (`ERR_PROCESS_TABLE`), and its cell runs again. The runner
asks the system by itself and starts no program for it, so it also sees a program that took every
free place.

**Not seen** is a program that leaves its parents within a quarter of a second, clears its
environment, closes its output and goes to another folder, or to one whose path has more than 1,023
letters. A lost one may also start such a program in the moment when it is told to end. It can live on
into the next attempt. The same holds for a program of macOS itself such as
`/bin/sleep` that left its parents, unless it stands in the folder, because macOS does not show the
environment of those. On Linux a start time comes from the clock, so a clock that is set during a
run can make a process that we started look like another one; then it is reported and not stopped.
Nobody looks at the libraries that a program has loaded. A lost program that goes on in a new process
every few milliseconds is gone before anybody can ask what it has in its environment. An arm gains no
more by it than by a cleared environment, which is easier: a program that lives on beside the next
arms. And a sandbox around the runner that forbids nothing but the open files of others is not
noticed.

## An arms file

<!-- check: parse -->
```json
[
  {"name": "script", "version": "1.0.0", "adapter": "generic",
   "command": ["python3", "/path/to/solve.py"], "stdin": "prompt",
   "usage_dialect": "openai_responses", "model_id": "model-a", "local": false},
  {"name": "ours", "version": "0.4.0", "adapter": "ours", "model_id": "model-a", "settings": "ours"}
]
```

`version` is what you state. The runner does not measure it and says so in the record ("stated,
not measured"); the command that would print it is recorded too. `local: true` marks a model on
this computer: its cost is "not billed", which is not the same as free.

A `generic` arm runs any command; `{prompt}` in it is replaced by the prompt. Without
`usage_dialect` its whole output is its answer and its tokens are unknown. With it, it prints
`{"usage": …}` for each call of a model, exactly as the provider sent it, one per line, and
`{"final_text": "…"}` as the last line. The dialects are `anthropic_messages`, `gemini_generate`,
`local_openai_compatible`, `ollama_native`, `openai_chat`, `openai_responses` and
`openrouter_chat`; `harness_eval/usage/dialects.py` cites the page for each.

### This harness with one version of a part

A trial compares two versions of one part, and the two adapters below have no place for them. For that `evals/arena/ours.ts` is the command of a `generic`
arm: `node evals/arena/ours.ts work --model ID --local --settings DIR --parts {part}`, with `"stdin": "prompt"` and `"usage_dialect": "openai_responses"`. What the
harness has learned is then read from the second folder and from no store. The first one has the same three files as below. It prints one line with
the counts for each answer of the model. The arena does not ask such an arm which program it is, so its `version` has to say it. A part that cannot be read stops the arm before its first attempt, and a skill folder without its `SKILL.md`, or with an `organ.json` that is not JSON, does the same: the arm names the part, and no task is done without it. A tool pack in that folder
goes into the store of the attempt first, as a candidate that nobody proposes, because the kernel starts the program of a part only out of its own store. The run says that it is
measured (`eval_run`), and it has the tools of the pack when `tools.grown` and `tools.deferral` are on in the settings. A look for a skill that the program refuses (its note "no skill was looked for") ends the arm too, so no answer is given without the version that is judged.

### This harness as an arm

Two adapters start this harness itself, with a model that you choose: `ours`, and `ours-all-off`, the baseline of every measurement ([`docs/PLAN.md`](../PLAN.md), §4 rule 6). They are the same program with the same settings. The second one runs with `--all-off`: every switch counts as off, and nothing
that was learned counts.

<!-- check: parse -->
```json
[
  {"name": "ours", "version": "0.4.0", "adapter": "ours",
   "model_id": "my-model", "local": true, "settings": "my-settings"},
  {"name": "all-off", "version": "0.4.0", "adapter": "ours-all-off",
   "model_id": "my-model", "local": true, "settings": "my-settings"}
]
```

`settings` is a folder, seen from the folder of the arms file. Only these files may lie in it. They are read once at the start of the run,
and each attempt gets a copy in an empty home of its own. Nothing of your own app home is read.

| File | What it has |
|---|---|
| `models.json` | as in every home (docs/guides/PROVIDERS.md): one provider with one model, and no routing, so that the numbers belong to one model |
| `limits.json`, needed for a model that costs money | as in every home: what may be spent, and without it nothing. It holds for each attempt alone, because each one has a home of its own that knows nothing of the others: a limit for a day is no limit for the run. What `live` calls the upper limit of a whole run (docs/FINAL-REPORT.md) holds while no attempt goes over the token limit of its task, and the arm stops by itself only at 1,000,000 tokens or one dollar. `{"day": {"max_cost_usd": 1}, "month": {"max_tokens": 200000}}` keeps each attempt below the limit of the tasks of `evals/dev` |
| `flags.json`, if you want | the switches of `ours`: `{"tools.deferral": true}`. What is not named is off. A switch that works after the answer (`evolve.*`, `learning.*`) is refused, because no attempt could show it |

The arm works with `--mode accept-edits`, and nobody is there to ask. So the model changes files and runs the commands of the list of
harmless ones; a command that would ask a person is refused, and the model reads that.

Before the first attempt the runner asks each of these arms, and no model is asked for that. The run is refused with `ERR_ARM_NOT_READY` when

- a file of the settings is wrong, or the entry and `models.json` name different models;
- the model works on this computer and the entry does not say `"local": true`, or the other way round. A server on this computer that hands
  the words on to another one is not local;
- the server of this computer does not answer, or does not have the model;
- a server of this computer needs a key, and its address is a name: the kernel sends a key only to `127.0.0.1` or `[::1]`;
- a far model has no price, its key is not stored, or your limits allow no request.

**The key** never stands in the settings, the arms file, the journal or the record. Store it once as always (`sisyphus key set NAME`), and name
it in `models.json`. On macOS it lies in your login keychain, which the kernel of the attempt finds; the program and the commands of the
model do not get it. Only a release build of the kernel keeps keys there, so make one before you store the key: `source scripts/env.sh` and
`cargo build --locked --release --workspace`. A debug build forgets every key when it ends, and then the run is refused. From then on every
command here takes the release build, so build it again after a change of the code. On Linux the environment of an attempt has no way to the
Secret Service, so a model with a key is refused there. That was not tried.

The record of such an arm has `settings_sha256` and `program_sha256`, a digest over the program with its texts for the model, its kernel,
what lies beside that and is started by it, and the version of Node. A run goes on only with the same ones. The program is asked again
before each attempt and after the last one. When it has changed, the run is invalid (`ERR_ARM_CHANGED`), because its attempts would be of
two versions. So change nothing in the checkout, and build nothing there, while a run works. When the program cannot say which one it is,
for example because its kernel is gone, the run stops, and the same command goes on.

The tokens, the turns and the errors of tools are those of the whole task, with every helper and every part that somebody else did. What the
harness does not know stays unknown: a helper that was stopped with the task has a receipt without numbers, and then nobody knows the tokens of
the whole task. An attempt that runs out of time is stopped before the program can say what it took, so all its numbers are unknown.

To try all of it without a model, start the played one: `node evals/arena/played.ts --script FILE --log FILE`
(`python/tests/harness_eval/arena/test_arena_ours_whole.py` shows a script).

### Prices

A price table:

<!-- check: parse -->
```json
{"source": "https://example.com/pricing", "as_of": "2026-12-01", "prices": {
  "model-a": {"input_per_mtok": 3, "cached_per_mtok": 0.3, "output_per_mtok": 15,
              "cache_write_per_mtok": {"5m": 3.75, "1h": 6}},
  "model-b": {"input_per_mtok": 1, "cached_per_mtok": 0.1, "output_per_mtok": 4,
              "writes_billed_as_input": true}}}
```

A cache write whose price, count or duration is unknown makes the cost unknown, never cheaper.

## Foreign arms

`codex`, `claude_code`, `pi`, `hermes`, `antigravity` and every `generic` command that names one of
these programs, in any argument, are foreign. A foreign arm runs only when its name is given with
`--allow-live` **and** its entry has a route:

<!-- check: reason a fragment of one record, with the dots standing for the rest of it -->
```json
"permitted_route": {"terms_url": "https://…", "read_on": "2026-12-23", "allows": "what they allow"}
```

The gate reads words. A renamed copy of such a program, or a script that starts one, is **not**
recognized: whoever writes the arms file answers for it. The Claude subscription is never assumed
as a route (plan §8.6). The build never started a foreign program; the recorded outputs in the
tests are synthetic and follow the public pages.

Each command has the smallest documented rights with which the agent can edit files and run
commands in its folder. No command uses a flag that switches all protection off. Pages read on
2026-12-23:

| Adapter | Command | Why these rights |
|---|---|---|
| `codex` | `codex exec --json --sandbox workspace-write <prompt>` | the default sandbox only reads: [non-interactive mode](https://learn.chatgpt.com/docs/non-interactive-mode.md) |
| `claude_code` | `claude -p <prompt> --output-format json --bare --permission-mode acceptEdits --allowedTools Bash` | without them a tool that needs a confirmation is denied: [headless](https://code.claude.com/docs/en/headless.md) |
| `pi` | `pi --mode json <prompt>` | it asks for no confirmation: [JSON mode](https://docs.earendil.com/pi/latest/json) |
| `hermes` | `hermes chat --oneshot -q <prompt> --format stream-json` | the page does not say what happens to a confirmation without a person: [commands](https://hermesagent.com/docs/reference/cli-commands) |
| `antigravity` | `agy -p <prompt> --output-format json --mode auto` | `auto` allows edits and safe commands: [headless](https://antigravity.google/docs/cli/headless.md) |

## The experiments

`evals/experiments/` holds five experiments about the harness itself, whose arms are run and judged
here: `evals/experiments/README.md` says how, and `docs/EXPERIMENTS.md` has their last results. Their
models are played, so they say how the harness behaves and nothing about a model. With a budget and a
yes at a terminal the same experiments run with a model of yours.

## What an arm can still do

An attempt folder is not a sandbox. A program runs as you. The kernel has a sandbox for the commands of a run,
but the arena starts no arm in it. So an arm is not held back by the arena:

- it can read everything that you can read. It can search the disk for the tasks and their answers,
  and list processes and open files. The runner keeps the paths out of its own command line and that
  of the grader, and out of the arguments and the environment of the arm, but not out of reach. An arm
  of another arena at the same moment can see the folder of the tasks in the list of processes: for
  a third of a second when `harness_eval.arena run` or `harness_evolve reproduce` starts, and for some
  milliseconds in each grade of a code task (the Python that starts the wall, `sandbox-exec`, and a
  `cat` that tries whether the wall holds). On Linux a program of the same user can also open the
  standard input of the grader;
- it can write everywhere. A write into the suite, the results or the judge is noticed: the first
  two make the attempt `crashed`, and a changed suite, judge or evidence ends the run as invalid.
  The next section says what counts as the judge. A write anywhere else is not noticed;
- it can use the network and the login keychain of the user;
- it can stop the runner, hold it (`SIGSTOP`) or slow it down. The attempt counts, but nothing can
  force a run to its end;
- it can leave something behind that the next arm meets and nobody looks at: a hidden process (see
  "What is left running"), a port or shared memory that is taken, or files elsewhere, also in the
  temporary base beside the folder of the run.

So a run with a foreign or an untrusted arm is a measurement, not a proof against cheating.

## What counts as the judge

Before each attempt, after the arm and after the grader the runner compares with the start of the
run (`ERR_SUITE_CHANGED`, `ERR_JUDGE_CHANGED`). A change ends the run as invalid, and the attempt
that would have come next has no line, so do not edit the runner while one works, not even its
comments. That holds for the tests of the arena too: a test that is red because of it says
`ERR_JUDGE_CHANGED` in its output:

- every file of the suite;
- every file of the runner, the graders and the contract types, also the helpers that the grader
  puts beside the judged code for Node and Rust, and the names in the folder where these packages
  lie;
- the Python that runs and judges: the interpreter with its links, its shared library and
  `pyvenv.cfg`, the standard library, and every installed package. It may lie where you can write,
  for example below `/opt/homebrew`. An update of Python during a run therefore ends the run.

The digest of this Python stands in the header, so a run does not go on with another one. A second
grading may use another one, and writes the digests of the code and of Python beside its verdict.

Not watched, so an arm that changes one of these can still change a verdict unnoticed:

- the other tools of the grader: `node` for TypeScript tasks, `rustc` with its toolchain and the
  linker of the system for Rust tasks, and the sandbox itself (`sandbox-exec` belongs to macOS and
  cannot be changed; `bwrap` on Linux);
- the tool of the runner: `git`;
- shared libraries outside of Python that it loads, for example OpenSSL;
- compiled files (`__pycache__`), because Python writes them itself. The grader does not read them,
  and neither does the start program that stands outside of its wall. The judged Python code reads
  those of the standard library, but behind the wall. The next start of the runner reads those of
  its own code;
- what happens before the first line of a run: the runner trusts what it finds then.

A sandbox around the arm would end all of these, because it could then write only into its own folder. The arena has none yet.

No live run was made, neither of this harness with a real model nor of a foreign program. The arms of this harness were tried with a played
model only.
The runner was tested on macOS; the Linux parts were not run.
