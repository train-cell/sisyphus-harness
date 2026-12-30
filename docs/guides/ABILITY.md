# Ability: what a model may change here

The harness is the program around the model: it gives the model its tools, asks you before a step with consequences, and
checks the result. It can also get better by itself. A model then proposes a change of the harness, for example a better
instruction or a new check. Not every model is good enough for that, so each one is measured first.

The result is a level, from level 0 to level 2. It decides which changes of the harness a model may propose, and which of them can come
into use. **A level never replaces a gate, a critic or an approval.** Every change still needs those as well. And a level
never limits the work of a model on your own projects.

Greek: [ABILITY.el.md](ABILITY.el.md). The numbers of this guide come from `policy/ability.json`. A test compares each of
them with that file.

## Measure the computer

<!-- check: help it measures this computer for almost a minute, and each one gives other numbers -->
```bash
sisyphus bench hardware
```

This says how much may work on your computer at once: how many tasks, closed rooms for commands (the sandbox), tests and
scheduled jobs, and how large a model beside them may be. Each number names the measurement behind it. Without a
measurement the harness uses careful numbers and says so. The numbers for tasks and rooms are kept as limits. Those for tests and
scheduled jobs are only shown until now: of the jobs two work at once, whatever was measured.

- It takes less than a minute. It needs no network and asks no model. Ctrl-C stops it.
- It works in a private folder that is removed at the end, also after Ctrl-C.
- The result stays on this computer, without its name or yours.
- **The harness never starts, stops or changes a model or a service of yours for it.** It starts and stops only the
  programs that it made for the measurement.

It measures the processor, the memory, the disk, how long a program in the sandbox needs to start, how long one entry in the
harness's own record takes, and how much slower everything gets when several jobs run at once. The heat and the battery are
read before and after.

## Measure a model

<!-- check: help it asks a model, and that can cost money -->
```bash
sisyphus bench model PROVIDER/MODEL --max-cost 5 --yes
```

The model gets new exercises. They are real tasks in small projects that go away afterwards. Programs judge its work, never
another model. The exercises are calls of tools, exact edits, instructions in English and in Greek, a repair over several
steps, a change of the harness, a change of the core, and tasks of which half have no solution. Those show whether a model
says that it cannot do something, or makes something up.

- **They cannot be learned by heart.** Each measurement makes its own exercises, from a number drawn by chance.
- **You see the price first.** The most that the measurement can cost is shown before it begins. A model that is paid, or
  that works on another computer, begins only after your yes. `--max-cost` stops the measurement at a sum.
- **A result counts for exactly this version of the model.** After a new version the model counts as not measured.
- **Nobody can repeat it until it is good.** All exercises of the last 30 days count together. Another measurement adds to
  the first and does not replace it.
- **A measurement that stops before its end has no result.** The model has level 0 until the next one has ended. So nobody
  can drop one that goes badly.

## The levels

The parts of the harness lie in rings, and a ring says how much a mistake there can do. Ring 2A is text, such as a skill (an
instruction for one kind of work) or a setting. Ring 2B is small programs, such as a hook (a program that looks at each step).
Ring 1 is the code of the harness itself. Ring 0 is what judges and guards all the rest.

| Level | How a model gets it | What it may propose |
|---|---|---|
| **0 · Not measured** | It has no valid result, a failed one or one that did not end, or the brake holds it (below) | No change of the harness. It may still report a problem |
| **1 · Small changes** | It passes the exercises with small changes and those without a solution | Ring 2A and Ring 2B: skills, settings, hooks and the like, one small change at a time |
| **2 · Large changes** | It passes the exercises with large changes too | Also Ring 1, the code of the harness |

**Ring 0 has no level.** No model may change it, whatever its result is.

- **The measurement decides.** Neither the name nor the price of a model does. A strong model on your own computer can reach
  level 2. A famous one without a result has level 0.
- **The weakest one counts.** A change has the lowest level of all models that wrote a part of it. When that is too low, the
  change is refused.
- **The critic needs the level too.** That is a model that looks for harm in the change. When it has a lower level than the
  change needs, its yes does not count, and the change waits. Its no always counts.
- **The level is asked for each time**: when a change is proposed, when its trial begins, and when it comes into use.
- **Nothing else can set a level**: no model, no plugin and no file of a project.
- **You may lower a level.** `sisyphus bench lower PROVIDER/MODEL LEVEL --reason WHY` takes it away, and the reason is kept with it. Only a new
  measurement (`sisyphus bench model`) can raise it again. The command makes the kernel call `ability.lower`.

### Why a small local model may improve skills, rules and hooks, but not the program

A skill, a rule or a hook is small, and the exercises with small changes test exactly that kind of work. So a small model on
your computer that passes them may propose such changes. A mistake in one of them is small too, and one command takes it back.
A change of the program needs level 2, and so the exercises with large changes. Ring 0, which judges and guards the rest, has
no level at all: no model changes it.

## The brake

A model that goes round in circles must not damage the harness a little more with each round.

- **One model:** after three failed changes in a row, a model goes to level 0. A change has failed when it was refused, or
  when it was in use and had to be taken back. The model stays there until it has passed a new measurement, or until you
  release it.
- **All models:** after five failed changes in a row, whoever wrote them, all changes stop until you have looked.

This releases one model, or the stop for all of them:

<!-- check: run -->
```bash
sisyphus evolve release PROVIDER/MODEL
sisyphus evolve release all
```

It names the newest changes that failed and asks you first. Where nobody sits at the terminal it needs `--yes`. When nothing has failed, it says so
and asks nothing.

## The way back

<!-- check: run -->
```bash
sisyphus restore --last-good
```

<!-- check: shows -->
```text
There is no good state yet. The first change writes it down.
```

This is the answer in a new home, where nothing has changed yet. Later, `restore --last-good` brings all parts of the
harness back to the last state that was known to be good. That is one of three:

- the state before the first change;
- a state that was compared with the last good one on all test tasks and was not worse;
- a state that you have kept yourself with `sisyphus evolve keep`, or that you have gone back to.

You see first what changes, and the program asks before it does it. It needs no model, and it works with every switch off.
Files that you have edited are shown, and they stay as they are.

`sisyphus undo CHANGE` takes back a single change. Later changes that stand on it go with it, and you see them first.

## The numbers

| Setting in `policy/ability.json` | Value | What it means |
|---|---|---|
| `suite.version` | 2 | The version of the exercises. A result of another version does not count |
| `min_attempts` | 12 | With fewer attempts in one kind of exercise the kind is not passed |
| `least_bound` | 0.5 | So large a share has to be passed for certain: the careful end of the range that the attempts allow |
| `unreported_version_days` | 30 | When a model does not say its version, a measurement older than so many days counts no more |
| `counted_days` | 30 | The days whose exercises count together |
| `small` | small_change, no_solution | The kinds of exercise that level 1 needs |
| `large` | large_change | The kind of exercise that level 2 needs too |
| `small_size` | 4 files, 200 lines | The largest change with level 1. A larger one is refused when it is proposed |
| `in_a_row` | 3 of one model, 5 of all models | The failed changes in a row after which the brake holds |
| `daily` | 3 at level 1, 5 at level 2 | So many changes can come into use in a day: 5 in all, and at most 3 by models of level 1 |

## Where it stands in the code

| What | Where |
|---|---|
| The private folder of the measurement, and what follows from it | `packages/cli/src/bench/hardware/workshop.ts`, `packages/cli/src/bench/hardware/limits.ts` |
| The exercises, their judge, the price and the question | `packages/cli/src/bench/model/exam.ts`, `crates/harness-kernel/src/exam/examiner.rs`, `packages/cli/src/commands/bench-model.ts` |
| The level from the measurements, and the lowest one of a change | `crates/harness-kernel/src/ability.rs` (`judge`, `level_of`, `lowest_in`, `braked`) |
| The checks when a change is proposed, tried and brought into use | `crates/harness-kernel/src/proposed.rs` (`check_level`, `ring0_of`), `crates/harness-kernel/src/rollout.rs` (`may_serve`, `promote`, `check_day`, `check_brake`) |
| The critic's level | `python/harness_eval/gate/decide.py`, `policy/promotion.json` (`critic_level`) |
| The brake and the lowering of a level | `crates/harness-ledger/src/evolution/brake.rs`, `crates/harness-ledger/src/ability.rs` |
| The last good state | `crates/harness-ledger/src/evolution/goods.rs`, `packages/cli/test/history/restore.test.ts` |
