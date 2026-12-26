# Ability: what a model may change here

The harness measures two things: what this computer can run, and what each model can do inside the harness.
The measured level of a model decides which changes to the harness it may propose, and which of them come into use.
A level is one check among others. The promotion of a change runs its own checks as well (`crates/harness-kernel/src/rollout.rs`, `promote`).

The numbers of this guide come from `policy/ability.json`. A test reads that file and compares every number here with it.

## Measure the computer

<!-- check: help -->
```bash
sisyphus bench hardware
```

`sisyphus bench hardware` needs no network and asks no model server. It works in a private folder that is removed when
it ends, also after Ctrl-C (`packages/cli/src/bench/hardware/workshop.ts`). The result stays on this computer, without
the name of the computer or of its user. It measures the processor, the memory, the disk, the start of a program in the
sandbox, a commit of the ledger, and how much the speed falls when several jobs run at once. The heat and the battery
are read before and after.

The result says how many runs, sandboxes, test jobs and scheduled jobs may work at the same time, and the size of a
local model that fits beside them (`packages/cli/src/bench/hardware/limits.ts`). Each number names the measurement behind
it. Without a measurement the harness uses careful numbers and says so. The harness starts and stops only the programs
that it made for the measurement.

## Measure a model

<!-- check: help -->
```bash
sisyphus bench model PROVIDER/MODEL --max-cost 5 --yes
```

`sisyphus bench model` gives the model new exercises. They run as real runs in small projects that go away afterwards.
The examiner, a program of the kernel, makes the exercises and judges the answers with programs, never with a model
(`crates/harness-kernel/src/exam/examiner.rs`). The exercises are: calls of tools, exact edits, instructions in English
and in Greek, a repair over several steps, a change of the harness (a skill, a hook), a change of the core, and tasks
where half have no solution, to see whether the model gives up properly.

- Each measurement draws its own seed, and the exercises are made from it (`packages/cli/src/bench/model/exam.ts`).
- The most that the measurement can cost is shown first. A paid model, or one that works on another computer, begins only after a yes. `--max-cost` stops it when so much is used up (`packages/cli/src/commands/bench-model.ts`).
- A result counts for exactly this version of the model. When the version changes, the model counts as not measured again (`crates/harness-kernel/src/ability.rs`, `judge`).
- The exercises of the last 30 days count together (`crates/harness-kernel/src/ability.rs`, `Evidence::counted`).
- A measurement that stops before its end has no result. The model stays at level 0 until its next measurement ends (`crates/harness-kernel/src/ability.rs`, `Reason::Unfinished`).

## The levels

| Level | How a model gets it | What it may propose |
|---|---|---|
| **0 · Not measured** | No valid result, a failed result, a measurement that did not end, or the brake (below) | No change of the harness. The kernel refuses it with `ERR_ABILITY_LEVEL` |
| **1 · Small changes** | Passes the small-change exercises and the exercise of giving up properly | Ring 2A and Ring 2B: skills, settings, hooks and the like, up to the size of a small change |
| **2 · Large changes** | Also passes the large-change exercises | Also Ring 1, the core of the harness (`crates/harness-kernel/src/rollout.rs`, `needed_level`) |

Ring 0 has no level. No model may change it, whatever it measures (`crates/harness-kernel/src/proposed.rs`, `ring0_of`).

- The measurement decides. Neither the name nor the price of a model does. A strong local model can reach level 2. A famous model without a result has level 0.
- A change has the lowest level of all the models that wrote a part of it. Each of them needs at least the level that the change needs. Otherwise the kernel refuses the change with `ERR_ABILITY_LEVEL` (`crates/harness-kernel/src/ability.rs`, `lowest_in`).
- The kernel checks the level when a change is proposed, when it is staged for a trial, and when it is promoted (`crates/harness-kernel/src/methods/promotion.rs`, `propose`; `crates/harness-kernel/src/rollout.rs`, `may_serve` and `promote`).
- The level comes from the kernel's measurements and from the owner's lowering (`crates/harness-kernel/src/ability.rs`, `level_of`).
- The owner may lower a level with the kernel method `ability.lower`. A lowered level can only go down. More comes only from a new measurement (`crates/harness-ledger/src/ability.rs`, `lower_in`).
- The levels are read only when a change to the harness is proposed, staged or promoted. A level 0 model can still work on your projects (`crates/harness-kernel/src/ability.rs`, `lowest_in`).

### Why a small local model may improve skills, rules and hooks, but not the program

A skill, a rule or a hook is small, and the small-change exercises test exactly that kind of work. So a small local
model that passes them may propose such changes at level 1. A change of the core needs level 2, which needs the
large-change exercises. Ring 0, which judges and guards the rest, has no level at all: no model changes it.

## The brake

A model that is caught in a loop must not damage the harness a little more with each round.

- **One model:** after three failed changes in a row by the same model (rejected, or taken back after they were in use), that model goes to level 0. It stays there until you release it (`crates/harness-ledger/src/evolution/brake.rs`, `in_a_row`; `crates/harness-kernel/src/ability.rs`, `braked`).
- **All models:** after five failed changes in a row by any models, all changes stop until you have looked (`crates/harness-kernel/src/rollout.rs`, `check_brake`).

Release a model, or the stop for all models, with:

<!-- check: help -->
```bash
sisyphus evolve release PROVIDER/MODEL
sisyphus evolve release all
```

## The way back

<!-- check: run -->
```bash
sisyphus restore --last-good
```

<!-- check: shows -->
```text
There is no good state yet. The first change writes it down.
```

`sisyphus restore --last-good` brings the harness back to the last state of all its parts that was known to be good.
It needs no model, and it works with every switch off. Files that you have edited are shown, and they stay as they are
(`packages/cli/test/history/restore.test.ts`). `sisyphus undo CHANGE` takes back one change. The later changes that
stand on it go with it, and you see them first.

## The numbers

| Setting in `policy/ability.json` | Value | What it means |
|---|---|---|
| `suite.version` | 2 | The version of the exercises. A result of another version does not count |
| `min_attempts` | 12 | The fewest attempts in one kind of exercise before a result can count |
| `least_bound` | 0.5 | The lower bound of the share passed must reach this, with the attempts so far, for the kind to pass |
| `unreported_version_days` | 30 | When the model does not report its version, a measurement older than this many days no longer counts |
| `counted_days` | 30 | The days whose exercises count together |
| `small` | small_change, no_solution | The kinds of exercise that level 1 needs |
| `large` | large_change | The kind of exercise that level 2 needs too |
| `small_size` | 4 files, 200 lines | The largest level 1 change: the number of files and of lines |
| `in_a_row` | 3 one model, 5 all models | Failed changes in a row before the brake holds |
| `daily` | 3 at level 1, 5 at level 2 | The changes that may come into use in one day |

## Where the limits are checked

- **The daily limit.** A change does not come into use while the last day already has 5 changes that came into use, whoever wrote them, or, for a change by a level 1 model, 3 changes by models of level 1 (`crates/harness-kernel/src/rollout.rs`, `check_day`; tests in `crates/harness-kernel/tests/rollout_rules.rs` and `crates/harness-kernel/tests/brake.rs`).
- **The size of a small change.** A change that a level 1 model wrote, in whole or in part, may have at most 4 files and 200 lines. A larger one is refused when it is proposed (`crates/harness-kernel/src/proposed.rs`, `check_level`; test in `crates/harness-kernel/tests/ability_model.rs`).
