# The arena: running arms on a task suite

The arena runs the same tasks through several arms (ways of running an agent) and records every
attempt, so that a claim about one arm can be checked against the others. This guide covers the
runner (M0.4). Statistics and comparisons across runs belong to M0.6.

## Run it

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
| `--purpose`, `--experiment-id`, `--suite-id`, `--cache-state` | labels for the record |
| `--allow-live ARM` | lets one foreign arm start its program; see "Foreign arms" |

Exit codes:

| Code | Meaning |
|---|---|
| 0 | every attempt was made and the report is valid. Failed attempts are results, not errors |
| 1 | attempts were made, but the report is not valid, or the run stopped before its end |
| 2 | the run was refused; no arm was started. The reason is on standard error |
| 130 | stopped by Ctrl-C, SIGTERM or SIGHUP; the arm was stopped too |

After 1 and 130 the same command goes on where the run stopped, unless the run is marked invalid
because its judge, its suite or its evidence was changed. Then only a new folder helps.

## A task

The task format is the one of the graders (see `docs/guides/` of the task set). The arena has no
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

## How an attempt is judged

When the arm and everything it started has ended, the runner copies the work folder into the
evidence, without the top `.git` and without `__pycache__`, `.pytest_cache`, `node_modules`,
`target` and `*.pyc`. The grader gets a second copy of that, in new folders, and runs as
`<this Python> -I -X pycache_prefix=<new folder> -m harness_eval.graders grade --task … --workspace
… --transcript …`. Its exit code counts only together with the receipt that says the same.

| Outcome | Meaning |
|---|---|
| `solved` | the arm ended with 0 and the grader passed it |
| `failed` | the grader refused it, or it used more tokens than `token_limit` |
| `timeout` | the arm ran past `time_limit_s` and was stopped |
| `crashed` | exit code other than 0, an output that the adapter cannot read, a write outside its folder, too much output, processes left behind, an error in its own output, or an interruption |

Every attempt is kept. The reasons are the incidents, in the journal and in
`evidence/<attempt>/incidents.json`; each begins with a stable `ERR_…` code.

**When the grader could not run** (`ERR_GRADER`), the attempt has no verdict, and the report says
`"valid": false`. Repair the cause and grade the kept work again. The arm does not run again:

```bash
.venv/bin/python -m harness_eval.arena regrade --suite evals/dev --out path/to/run-folder
```

The tokens of an attempt are fresh input, cached input and output together. When the known counts
are above `token_limit`, the attempt is marked `over_budget` and is no success. The limit is
checked after the run: the runner does not see the tokens while a program works.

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
- `report.json`: for each arm the attempts, outcomes, first and final success, tokens, cost, cost
  and tokens for each verified success, and the metrics. An unknown value is `null`, never zero. A
  group without a success has no value for each success, and says why.

Metrics: `wall_ms`, `queue_ms` (from the start of the attempt to the start of the program) and
`peak_memory_bytes` are measured by the runner. The memory is looked at four times a second, over
the program and all its children, so a short peak can be missed. `turns`, `tool_errors`,
`first_token_ms`, `human_corrections` and `false_blocks` are known only when the output of the arm
says them. Each metric shows how many attempts had a value; a median needs 5, a 95th percentile 20.

## Resume

Run the same command again. The journal must be whole, and suite, arms (with version, command and
model), settings, labels, prices, computer and the code of the runner and the graders must be the
same; otherwise the run is refused and nothing is written. An attempt that was open is stopped as
far as its processes are proven to be ours, kept as `crashed` with `interrupted`, and its cell runs
again under a new number. One runner at a time works in a folder (`ERR_RUN_BUSY`).

A process is ours when it belongs to the program that this run started, when its group has the
recorded start time in the same start of the system, or when its environment holds the random name
of the attempt folder. Other processes in the attempt folder, for example your own shell, are
reported (`ERR_LEFTOVER_NOT_PROVEN`) and left alone. macOS does not show the environment of its own
programs such as `/bin/sleep`, so one of those that hides from its parents is reported only.

## An arms file

```json
[
  {"name": "script", "version": "1.0.0", "adapter": "generic",
   "command": ["python3", "/path/to/solve.py"], "stdin": "prompt",
   "usage_dialect": "openai_responses", "model_id": "model-a", "local": false},
  {"name": "ours", "version": "0.4.0", "adapter": "ours", "model_id": "model-a"}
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

A price table:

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

## What an arm can still do

An attempt folder is not a sandbox. A program runs as you, and until the sandbox of M1.7:

- it can read everything that you can read. It can search the disk for the tasks and their answers,
  and list processes and open files. The runner keeps the paths out of its own command line, and
  out of the arguments and the environment of the arm, but not out of reach;
- it can write everywhere. A write into the suite, the results or the judge is noticed: the first
  two make the attempt `crashed`, and a changed suite, judge or evidence ends the run as invalid.
  The next section says what counts as the judge. A write anywhere else is not noticed;
- it can use the network and the login keychain of the user;
- it can stop the runner. The attempt counts, but nothing can force a run to its end.

So a run with a foreign or an untrusted arm is a measurement, not a proof against cheating.

## What counts as the judge

Before each attempt, after the arm and after the grader the runner compares with the start of the
run (`ERR_SUITE_CHANGED`, `ERR_JUDGE_CHANGED`):

- every file of the suite;
- the code of the runner, the graders and the contract types, native modules too, and the names in
  the folder where these packages lie;
- the Python that runs and judges: the interpreter with its links, its shared library and
  `pyvenv.cfg`, the standard library, and every installed package. It may lie where you can write,
  for example below `/opt/homebrew`. An update of Python during a run therefore ends the run.

The digest of this Python stands in the header, so a run does not go on with another one. A second
grading may use another one, and writes the digests of the code and of Python beside its verdict.

Not watched, so an arm that changes one of these can still change a verdict unnoticed:

- the other tools of the grader: `node` for TypeScript tasks, `rustc` with its toolchain and the
  linker of the system for Rust tasks;
- the tools of the runner: `git`, and `ps`, `lsof` and `sysctl` for the look at processes;
- shared libraries outside of Python that it loads, for example OpenSSL;
- the compiled files in `__pycache__`, because Python writes them itself. The grader does not read
  them, but the program that runs the Python tests reads those of the standard library, and the
  next start of the runner reads those of its own code;
- what happens before the first line of a run: the runner trusts what it finds then.

The sandbox of M1.7 ends all of these, because an arm can then write only into its own folder.

Not checked: the `ours` command, how the prompt reaches it and the `--all-off` flag are assumptions
until the product exists, and its receipt has no final text, so it cannot be graded on tasks that
ask for an answer in words. No live run of a foreign program was made. The runner was tested on
macOS; the Linux parts were not run.
