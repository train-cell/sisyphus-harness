# Ability: what a model may change here

The harness measures two things: what this computer can run, and what each model can do inside the harness.
The measured level of a model decides which changes to the harness it may propose. A level never replaces a
gate, a critic or an approval, and it never limits the work of a model on your own projects.

The numbers of this guide come from `policy/ability.json`. A test reads that file and compares every number here with it.

## Measure the computer

<!-- check: help -->
```bash
sisyphus bench hardware
```

`sisyphus bench hardware` takes less than a minute. It needs no network and asks no model server. It works in a
private folder, and the result stays on this computer, without the name of the computer or of its user. Ctrl-C
stops it. It measures the processor, the memory, the disk, the start of a program in the sandbox, a commit of the
ledger, and how much the speed falls when several jobs run at once. The heat and the battery are read before and after.

The result says how many runs, sandboxes, test jobs and scheduled jobs may work at the same time, and the size of a
local model that fits beside them. Each number names the measurement behind it. Without a measurement the harness
uses careful defaults and says so. The harness never starts, stops or changes a model or a service of yours.

## Measure a model

<!-- check: help -->
```bash
sisyphus bench model PROVIDER/MODEL --max-cost 5 --yes
```

`sisyphus bench model` gives the model new exercises. They run as real runs in small projects that go away
afterwards. Programs judge the answers, never another model. The exercises are: calls of tools, exact edits,
instructions in English and in Greek, a repair over several steps, a change of the harness (a skill, a hook), a
change of the core, and tasks where half have no solution, to see whether the model gives up properly.

- The exercises are made with a seed, so they cannot be learned by heart. They are repeated.
- The most that the measurement can cost is shown first. A paid model is measured only after a yes. `--max-cost` stops it at a sum.
- A result counts for exactly this version of the model. When the version changes, the model counts as not measured again.
- All exercises of the last 30 days count together. A second measurement adds to the first, and does not replace it.
- A measurement that stops before its end has no result, and that model is at level 0 until the next one.

## The levels

| Level | How a model gets it | What it may propose |
|---|---|---|
| **0 · Not measured** | No valid result, a failed result, or the brake (below) | Nothing. It may report a problem |
| **1 · Small changes** | Passes the small-change exercises and the exercise of giving up properly | Ring 2A and Ring 2B: skills, settings, hooks and the like, one small change at a time |
| **2 · Large changes** | Also passes the large-change exercises | Also Ring 1, the core of the harness |

Ring 0 has no level. No model may change it, whatever it measures.

- The measurement decides. Neither the name nor the price of a model does. A strong local model can reach level 2. A famous model without a result has level 0.
- A change has the lowest level of all the models that wrote a part of it. The critic needs at least the level that the change needs. Otherwise the change waits for you.
- The kernel checks the level when a change is staged, and again when it is promoted. A model, a plugin or a file of the project cannot set the level.
- You may lower a level. Only a new measurement can raise it.
- The choice of a model for your normal work is not touched. A level 0 model can still work on your projects.

### Why a small local model may improve skills, rules and hooks, but not the program

A skill, a rule or a hook is small, and the small-change exercises test exactly that kind of work. So a small local
model that passes them may propose such changes at level 1. A change of the core needs level 2, which needs the
large-change exercises. Ring 0, which judges and guards the rest, has no level at all: no model changes it.

## The brake

A model that is caught in a loop must not damage the harness a little more with each round.

- **One model:** after three failed changes in a row by the same model (rejected or rolled back), that model goes to level 0. It stays there until it passes a new measurement, or until you release it.
- **All models:** after five failed changes in a row by any models, all changes stop until you have looked.

Release a model, or the stop for all models, with:

<!-- check: help -->
```bash
sisyphus evolve release PROVIDER/MODEL
sisyphus evolve release all
```

## The way back

<!-- check: help -->
```bash
sisyphus restore --last-good
```

`sisyphus restore --last-good` brings the harness back to the last state of all its parts that was known to be good,
that is the last state that passed the full suite. It needs no model, and it works with every switch off. Files that
you have edited since that state are shown, and they stay as they are. `sisyphus undo` goes back one version, for one change.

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

## What is not built yet

- **The daily limit is not enforced.** The program reads the two numbers of `daily` and checks that they are sound, but no code stops a change at the limit yet.
- **The size of a level 1 change is not counted.** The program reads `small_size` and checks that it is a number, but no code counts the files and lines of a change yet.
- **The preview of the restore** is not yet shown by a test. The help says which files are shown, and this guide says only that.
