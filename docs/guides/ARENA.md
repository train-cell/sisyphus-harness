# The arena: running arms on a task suite

The arena runs the same tasks through several arms (ways of running an agent) and records every
attempt, so that a claim about one arm can be checked against the others. This guide covers the
M0.4 runner. It does not cover statistics or reports across runs (M0.6).

## Run it

```bash
python -m harness_eval.arena run \
  --suite path/to/suite \
  --arms-file path/to/arms.json \
  --repeat 3 \
  --seed 7 \
  --out path/to/run-folder
```

- `--arms a,b` runs only the named arms from the file. Default: all of them.
- `--repeat N` runs each task N times per arm.
- `--out` holds `attempts.jsonl` (the journal), `evidence/<attempt>/` (stdout, stderr, grader
  output, incidents) and `report.json`. Use a new folder for each run.
- `--tmp-base` is where attempt folders are made (default: a `harness-arena` folder in the system
  temporary folder). Each attempt folder is removed when its attempt ends.
- `--grace-s` (default 5) is how long a stopped process group has after SIGTERM before SIGKILL.
- `--output-limit` (default 1 MiB) bounds stdout and stderr of an arm.
- `--allow-live ARM` lets one foreign arm start its program. See "Foreign arms" below.

Exit code 0: the run finished and `report.json` was written. Exit code 2: a refusal stopped the
run before anything ran; the code and message are on standard error.

## A suite

A suite is a folder with `tasks/<task-id>/`. Each task folder holds:

- `task.toml`: `id`, `family`, `code_language` (python, typescript, rust or other),
  `request_language` (el, en or mixed), `kind` (bug_fix, feature, refactor, question, test or
  docs), `prompt_file`, `time_limit_s`, `token_limit`, `grader_command` (a list; `{grader}` is
  replaced by the grader folder of the attempt), `protected`.
- the prompt file (UTF-8; Greek is fine),
- `repo/`: the start state, copied into each attempt and committed there as its first commit,
- `grader/`: the grader files. They are copied in only after the arm has ended, so the arm never
  sees them.

Task ids must be ASCII (letters, digits, `_`, `.`, `:`, `-`). Greek belongs in the prompt, not in
the id. Duplicate ids are an error. Symbolic links inside a suite are refused.

The suite digest covers every file under `tasks/`. A run records it; a later run on a changed
suite is refused, so results from two versions of a suite are never mixed.

## An arms file

A JSON list. Each entry needs a `name` (unique) and a `version` (recorded in the run; a changed
version on a later run is refused).

```json
[
  {"name": "solves", "version": "1.0.0", "adapter": "generic",
   "command": ["python3", "scripts/solve.py"], "stdin": "prompt"},
  {"name": "ours", "version": "0.4.0", "adapter": "ours"}
]
```

Adapters:

| Adapter | What it runs | Usage |
|---|---|---|
| `generic` | the `command` you list; `{prompt}` in it is replaced by the prompt; `stdin: "prompt"` writes the prompt to standard input | unknown |
| `ours` | `sisyphus run --mode worktree --project . --json -` with the prompt on standard input | from the printed receipt |
| `ours-all-off` | the same, with a flag that turns every optional flag off (`--all-off`, an assumption) | from the printed receipt |
| `codex` | `codex exec --json <prompt>` | from `turn.completed` (cache: convention not stated) |
| `claude_code` | `claude -p <prompt> --output-format json --bare` | unknown (usage fields not verified) |
| `pi` | `pi --mode json <prompt>` | from the last message with usage (cache: not stated) |
| `hermes` | `hermes -q <prompt> --oneshot --format stream-json` | from the final `result` record (cache: not stated) |
| `antigravity` | `agy -p <prompt> --output-format json` | from the envelope (cache: not stated) |

An adapter reads its output only if the output is complete. A truncated or garbled output makes
the attempt `crashed`, and its usage is unknown, never zero.

`version_command` for each adapter is written to the run header. The runner never runs it.

## Foreign arms

`codex`, `claude_code`, `pi`, `hermes`, `antigravity` and any `generic` command whose program is one
of those (or `agy`) are foreign. A foreign arm:

1. is refused unless its name is also given with `--allow-live`;
2. is refused unless the arms file states a `permitted_route` for it (a sentence saying how the
   arm is allowed to run). Without one, the arm runs nowhere. The default is "not permitted to run
   here".

The plan (§8.6) says third-party apps may not use a Claude subscription, and that starting the
user's own unmodified `claude` as an external worker is checked separately before it is switched
on (M2.6). The M0.4 build never starts a foreign program; the tests start only their own scripts.

## Outcomes

Each attempt ends with one outcome:

- `solved`: the arm finished cleanly and the grader exited 0.
- `failed`: the arm finished cleanly and the grader exited non-zero.
- `timeout`: the arm, or the grader, ran past the task's `time_limit_s`. The group was stopped.
- `crashed`: the arm exited non-zero, wrote outside its attempt folder, exceeded the output limit,
  left processes running after it ended, or printed output the adapter could not read. The grader
  is not run.

Every attempt is kept, including crashed and interrupted ones. Incidents (for example
`ERR_OUTSIDE_WRITE: <path>`) are in the journal and in `evidence/<attempt>/incidents.json`.

## Resume

The journal is written with a flush and a sync after every line. If the runner is killed, run the
same command with the same `--out` again:

- an attempt with a start line and no end line is stopped (its process group, if known), kept as
  `crashed` with an `interrupted` incident, and its cell runs again under a new attempt number;
- a completed cell is not run again;
- a different suite digest, arm version or setting is refused (`ERR_RUN_MISMATCH`) before anything
  runs.

A partly written last line is ignored and cut off.

## The report

`report.json` has one group per arm: attempts, solved, outcome counts, solved on the first try and
in the end, usage totals, cost totals, cost per success and tokens per success, and wall-time
percentiles when there are enough known samples. A value that cannot be known is `null` with an
undefined reason; it is never shown as zero.

## Limits and assumptions

- Isolation is not a sandbox. It keeps each attempt in its own folder with its own home and
  temporary folders, a clean environment, a process group and a snapshot of the watched folders
  (the suite and the run folder). A process that leaves its group, or that writes outside the
  watched folders, is not stopped.
- The token limit in `task.toml` is read but not enforced by M0.4.
- The `ours` command, how its prompt reaches it, and the `--all-off` flag are assumptions. Check
  them before any measured run.
- Cache conventions (whether cached tokens are included in the input count) are not stated by
  Codex, Pi, Hermes or Antigravity. Their adapters keep the cache-read count and leave the other
  input count unknown.
- No live run has been made. The build tests use only the runner's own scripts.
