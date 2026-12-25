# @harness/orchestrator

How several agents do one task (plan §8.3, H4): who plans, who works on which part, and how the parts come together. It knows no kernel
and no terminal. Whoever uses it gives it hands that begin runs (`Hands`), a record (`RunStore`) and a way to run a command. The guide for people is the
chapter "Several agents on one task" of `docs/guides/CLI.md`.

One agent does most work. The other ways are off until their flag is on:

| Way | Flag | Module |
|---|---|---|
| planner and executor | `orchestration.planned` | `src/modes/planned.ts` |
| parallel workers | `orchestration.parallel` | `src/modes/parallel.ts`, `src/modes/split.ts` |
| a script leads | `orchestration.scripted` | `src/modes/scripted.ts` |
| a critic reads the change afterwards | `orchestration.critic` | `src/critic/` |
| a program of somebody else does a part | `orchestration.external` | `src/external/` |

## How it works

- **One run leads.** It asks no model itself. Every agent is a run below it with a contract of its own, and the kernel holds that contract: no
  right beyond the run above, no place that another agent may change at the same time, one budget, one end (decision D32).
- **The board** (`src/board/`) is made only from the events of the leading run. Whoever takes the run over after a crash reads them and has
  the same board. `Board.write` checks a change, writes it down, and only then shows it to those who wait. Nobody asks again and again: `Board.until` is
  asked once and after each change.
- **The crew** (`src/crew/`) begins a worker when what its part builds on is accepted and no other worker has its places. The second worker starts when
  the first one has its first answer, so the common beginning of their requests is in the cache.
- **The stage** (`src/stage/`) is the copy of the project in which the parts come together. Each part is one commit. It is tried on top of everything accepted
  before, checked there, and then taken or given back. Git runs without hooks and filters of the repository.
- **A stop is no failure.** A worker that was stopped with the whole task hands on what it has done, and the next one goes on with it. A copy goes
  away only when everything in the places of its part is in a commit.
- **Two failures** of a part, a split that is not clear, or a check that only the whole breaks: one agent does the rest with everything accepted.
  When that one fails too, the task has failed (`LastWords.left`), whatever the checks see.

## Programs of others

`src/external/` starts an unmodified command-line agent as one more worker (plan §8.6). It is chosen by a person only: `Card.by` names it, and no
model can write that.

| File | What it does |
|---|---|
| `workers.ts`, `claude.ts`, `codex.ts` | which programs there are, how each is started, and how its answer is read |
| `codex-talk.ts` | speaks with `codex app-server`. It runs beside that program in the sandbox, because a command there has no input |
| `run.ts`, `start.ts` | one run: the question to the person, one command in the sandbox of the kernel, a diff and evidence |
| `verdict.ts`, `measure.ts` | when its work cannot count at all: a bad end, no change, or a change of what measures it |
| `look.ts` | our review, after the checks and before the work is taken |
| `terms.ts` | the notice for the owner, with the day on which the pages were read |

- Its exit code and its words decide nothing in either direction. They are shown, and marked as its own. Before that they get a bound and lose
  their control signs, because one line of the record has 64 KiB.
- Each start is asked of a person (`answeredBy: "person"`), also when a rule allows the command. After the yes `ready()` is asked once more: a
  program that was switched off or replaced meanwhile does not start.
- Its sign-in is its own matter. Nothing here reads, asks for or passes on a key, a token file or a home folder.
- The environment, the process group, the folders and the time are held by the kernel (`trust.run_sandboxed`), and nothing here weakens them. A real
  program needs a network and its sign-in, and has neither there. That is said to the person each time.
- Another program: an `ExternalWorker` with its words and its form of answer, a line in `WORKERS`, its terms, and a stand-in in `test/external/stand-ins/`.

## Words

`orchestrate(plan, options)` runs a task. `chooseWay` says how a task is worked on, and why. `cardsOf` checks parts that somebody has
written. `reasonsForCritic` says whether a change needs a second look, `criticStep` and `verdictIn` make and read one.

## Tests

`test/` uses real git folders and stand-ins for the agents, so each moment of a crash can be tried. The same ways with the real program, a real kernel
and replayed models are in `packages/cli/test/team-*.test.ts`, and those with the stand-ins of `test/external/stand-ins/` in `packages/cli/test/external*.test.ts`. What a stand-in does
stands in the file `.stand-in` of the folder in which it works. No test starts a real `claude` or `codex`. About external workers nothing of
ours is played: `test/external/` has pure functions and the talk with the two stand-ins, and everything else is a real command there.
