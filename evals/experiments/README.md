# The experiments E1 to E6

Five questions about the harness itself (`docs/PLAN.md` §11.6). Each has settings that are
registered before the first attempt, one change between its arms, and the Arena
(`docs/guides/ARENA.md`) as the judge. The last results are in `docs/EXPERIMENTS.md`.

| | Question | Arms |
|---|---|---|
| E1 | Tell the model before its first answer which names in the task do not exist or mean several files? | as delivered, `runtime.input_check` |
| E2 | How to show the tools beyond the core? | all definitions, `tool_search`, `tools.shortlist` |
| E3 | One model for everything, or the choice by kind of task? | the large one, the table of rules |
| E4 | Always search by words and by meaning, or by meaning only when words find little? | words first, always both |
| E5 | One agent, two or four at the same time, with the same four pieces? | one, two, four |

**The models are played**, unless you name one of yours. A recording says what they answer, and
their prices and their speed are made up. The harness, its kernel, its sandbox, its tools and the
Arena are the real ones. So a run shows that the experiments work (`tested-isolated`) and what the
harness does with the same answers. It says nothing about any model, and it changes no default.
[With a model of yours](#with-a-model-of-yours) the same experiment says something about that one.

E6 is another kind: one change of the harness itself, from two failures of a person to the word of
the gate and beyond. It lies in `e6/`, and `python -m harness_experiments.pilot` plays it together
with Suite A of the plan (§11.5). Its settings are `e6/stories.json`, its results `recorded/e6.json`
and `recorded/suite-a.json`, and its page is `docs/PILOT.md`.

Suite B is the same for a change of the program's own code. It lies in `core/`, and
`python -m harness_experiments.core` plays it. Its settings are `core/cases.toml` and the tests
beside it, its results `recorded/core.json`, and its page is `docs/CORE-REPAIRS.md`. Each story has
a digest of its own, so after a change of one of them only that one is played again.
`report --from` takes the folder of each run.

## Run them

<!-- check: reason it runs the experiments with models and costs money; it is run by hand -->
```bash
source scripts/env.sh
.venv/bin/python -m harness_experiments run e1 --quick           # one task, once with each arm
.venv/bin/python -m harness_experiments run all --out runs/all   # all of them
.venv/bin/python -m harness_experiments report --from runs/all   # stores the results, writes the page
.venv/bin/python -m harness_experiments report                   # writes the page again from the stored results
.venv/bin/python -m harness_experiments report --check           # is the page still the one of the results?
```

The command `eval experiment e1` of the program does the same as the first two. A quick look takes
about a minute. All of them took 13 and a half minutes once and 16 on a busier computer: E1 to E4
run beside each other for about four, and then E5 runs alone for ten, because it judges time.

A run that was stopped goes on with the same `--out`. With other settings, other tasks, another
recording or another state of the program it is refused (`ERR_EXPERIMENT_CHANGED`): results of both
do not belong together. It is refused, too, when somebody took the registration away and left the
attempts. Two runs at once in one folder are refused. A stored result has its own digest, and one
that was changed by hand gives no page.

After Ctrl-C or a stop nothing is left. When the runner is killed, the attempt of that moment ends by
itself, and its folder (`hx-…` in the folder for temporary files) stays until the same command runs
again.

## With a model of yours

<!-- check: reason it asks a real model, which can cost money; it wants a yes at a terminal -->
```bash
.venv/bin/python -m harness_experiments run e1 --quick --model work/big --max-cost 2
.venv/bin/python -m harness_experiments run e1 --model local/qwen --max-tokens 3000000 --max-minutes 240
.venv/bin/python -m harness_experiments run e3 --model work/big --small work/little --max-cost 20
```

`eval experiment` of the program takes the same words. The names are the ones of
`config/models.json` in your home, which is only read. The tasks, the arms and the judge stay the
same. Each attempt is the program with a home and a kernel of its own, so a request goes the same
way as in every other task: the kernel holds it back until it fits, and counts it.

- **A budget is needed**, for all attempts together. In dollars (`--max-cost`) for a model that costs
  money, in tokens and minutes (`--max-tokens`, `--max-minutes`) for one on this computer. Without a
  budget it is refused.
- **First it says** which model it asks, how many attempts there are, and how many calls, tokens and
  dollars that can be at most: the token limit of a task and one whole answer more, all of it at the
  dearest price. What comes is usually far less.
- **It begins after your yes** at a terminal. Without a terminal it is refused, whatever a pipe says.
- **It stops before the budget is used up:** no attempt begins that could need more than what is
  left. An attempt of which nobody knows what it has used, such as one that was killed, counts with
  the most. The same command with a higher budget and the same `--out` goes on.
- **A model that does not answer** stops it too. That attempt counts against no arm, and the same
  command goes on later. When it was one of the earlier run, with which all others are compared, the
  folder can give no result any more. It says so, and a new one begins with another `--out`.
- E3 compares two models by what they cost, so both have a name and at least one has a price. Before
  its first attempt the small one does 40 tasks, and they count for the budget.
- In E4 your model reads what the memory has found. Which texts are alike still comes from
  `vectors.json`.
- What your `config/limits.json` allows in a day holds in each attempt by itself, because each has a
  home of its own. When it allows less than one attempt may need, the experiment does not begin. The
  budget is what holds for all of them.
- The time limit of a task is the one of the settings, 5 minutes. A slow model on this computer can
  run into it, and that counts as a failure of the arm.

The result is `verified-live` and lies in `result.json` below `--out`. It does not come onto the page
`docs/EXPERIMENTS.md`, which is about played models. Nobody has made such a run yet.

## What an attempt is

1. The Arena copies the task into a new folder and starts `arm.ts EXPERIMENT ARM` in a clean
   environment, with the text of the task on standard input.
2. The arm finds the played model by the digest of that text, starts it on this computer, starts a
   kernel of its own in a home of its own, and writes the settings of the arm as an owner would. With
   a model of yours it starts none, and the home gets your entry of it.
3. It runs the program as a person does (`run … --json -`, without a person at the terminal). E4
   asks the memory program the same way.
4. It prints the usage of each request and the last answer, and leaves an account: turns, calls,
   rounds of repair, helpers, checks, and the time of the program apart from the time around it.
5. It ends everything that it has started, also after it was told to stop. When it is killed, its
   kernel and its helpers end by themselves.
6. The graders of the Arena judge the folder and the answer in another process. The arm never reads
   the right answers.

The baseline runs alone first: that gives the usual values of each task. Then all arms run in mixed
order, and the baseline is in it twice. How far it differs from itself is the noise.

## The files

| | |
|---|---|
| `models.json` | the played models: windows, places and made-up prices |
| `eN/experiment.json` | question, arms, tasks, repetitions, order, stop rule, main measure, margin, limits, what is a win, what was left out, what it cannot say |
| `eN/suite/` | the tasks, as every suite of the Arena: text, project, graders, and good and bad answers that test the graders |
| `eN/played/TASK.json` | what the model answers. One recording for all arms: a turn is chosen by what the harness has shown (`when`), never by the name of the arm |
| `e3/warm-up.json` | the earlier work from which the program learns which model finishes what |
| `e4/vectors.json` | which texts are alike, for the played embedding model |
| `recorded/eN.json` | the results from which `docs/EXPERIMENTS.md` is made |
| `arm.ts`, `prepare.ts`, `lib/` | the programs of an attempt and of the earlier work |

The command, the registration, the counting and the page are in `python/harness_experiments/`.
A recording that lacks an answer gives no result at all (`ERR_EXPERIMENT_RECORDING`): that would be
a fault of the experiment, and not of an arm.
