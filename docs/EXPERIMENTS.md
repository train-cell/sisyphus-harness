# Experiments

This page is made by `python -m harness_experiments report` from the results in
`evals/experiments/recorded/`. Do not change it by hand.

**Status: `tested-isolated`.** The models in these runs are played: a recording says what they
answer, and their prices and their speed are made up. The harness, its kernel, its sandbox and its
tools are the real ones, and the Arena of the evaluation judges. So this page shows that the
experiments run from the registration to the verdict, and what the harness does with the same
answers in each arm. It says nothing about any model, and no default of the program follows from it.
For that the same settings need a run with a real model. A person starts one at a terminal and with
a budget: `eval experiment NAME --model PROVIDER/MODEL` (`evals/experiments/README.md`). Its numbers
stay with that person, and none of them is here.

An experiment without a winner is a valid result, and the baseline stays.

## Verdicts

| Experiment | Question | Candidate | Verdict |
| --- | --- | --- | --- |
| E1 | Look at the names in a task before the first answer | input-check | undecided |
| E2 | The whole catalog of tools, a small core, or a short list chosen on this computer | search | undecided |
| E2 | The whole catalog of tools, a small core, or a short list chosen on this computer | shortlist | undecided |
| E3 | One model for everything, or the choice by kind of task | by-kind | undecided |
| E4 | Words first and meaning when needed, or always both | always-both | undecided |
| E5 | One agent, two or four at the same time | two | undecided |
| E5 | One agent, two or four at the same time | four | undecided |

## E1 · Look at the names in a task before the first answer

**Question.** Is it worth it to tell the model before its first answer which files of the task are not there, and which names mean several files?

**Hypothesis.** With the check a task about a missing file or an unclear name needs fewer calls and tokens, and a task whose file is there or shall be made new is not blocked.

**What differs.** Only the flag `runtime.input_check`. **What is the same.** The tasks, the played model with one recording for each task, the kernel, the sandbox, the tools and every other setting.

**Main measure.** tokens. **A win.** Fewer tokens for each solved task than the baseline: the upper bound of the ratio is below 1, no loss of solved tasks beyond the margin, and the difference is larger than that between the two baselines.

**When it ends.** The run ends after the last planned attempt. Nobody looks at a result before that, and there is no second run after an undecided one.

- `baseline`: as the program is delivered: the model finds out by itself what is missing
- `baseline-again`: exactly the same once more, to see how far it differs from itself
- `input-check`: one line about missing names and names with several places, before the first answer

Registered 2026-12-24T12:27:17Z as `3ea4b27bad90df33`, before the first attempt at 2026-12-24T12:27:19Z. 5 tasks, 3 repetitions with each arm, in mixed order with the seed 1106. The baseline alone ran first, with 1 repetition. The digest of the result is `dd460fdbfd2baac3`.

### What the arms used

|  | `baseline` | `baseline-again` | `input-check` |
| --- | --- | --- | --- |
| solved | 15 of 15 | 15 of 15 | 15 of 15 |
| ran out of time | 0 | 0 | 0 |
| time of the program, middle, s | 1.8 | 2.0 | 1.7 |
| fresh tokens | 29,820 | 29,820 | 28,659 |
| cached tokens | 49,920 | 49,920 | 36,096 |
| written tokens | 1,341 | 1,341 | 1,239 |
| money, made up, $ | 0.0201 | 0.0201 | 0.0186 |
| answers of the model | 45 | 45 | 36 |
| calls of tools | 39 | 39 | 30 |
| requests sent again | 0 | 0 | 0 |
| rounds of repair | 0 | 0 | 0 |
| helpers | 0 | 0 | 0 |
| time around the program, s | 1.7 | 1.8 | 1.9 |

### Each task

| solved · tokens · calls of tools | `baseline` | `baseline-again` | `input-check` |
| --- | --- | --- | --- |
| `initials-new-mixed` | 3 of 3 · 8,306 · 5 | 3 of 3 · 8,306 · 5 | 3 of 3 · 8,438 · 5 |
| `limits-read-en` | 3 of 3 · 3,266 · 1 | 3 of 3 · 3,266 · 1 | 3 of 3 · 3,266 · 1 |
| `prices-read-el` | 3 of 3 · 3,368 · 1 | 3 of 3 · 3,368 · 1 | 3 of 3 · 3,368 · 1 |
| `settings-same-name-en` | 3 of 3 · 6,911 · 4 | 3 of 3 · 6,911 · 4 | 3 of 3 · 3,458 · 2 |
| `worker-missing-el` | 3 of 3 · 5,176 · 2 | 3 of 3 · 5,176 · 2 | 3 of 3 · 3,468 · 1 |

Tokens and calls are the ones of the middle attempt.

### What this experiment counts

|  | `baseline` | `baseline-again` | `input-check` |
| --- | --- | --- | --- |
| false blocks: it asked back although the task was clear | 0 | 0 | 0 |
| missed blocks: it said done although it had to ask back | 0 | 0 | 0 |
| calls of tools beyond the fewest that the task needs | 9 | 9 | 0 |

### Verdict

**`input-check`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +0.0 | -45.2 | +45.2 |
| cost for each solved task, ratio | 0.929 | 0.117 | 7.756 |
| tokens for each solved task, ratio | 0.837 | 0.104 | 7.624 |
| time for each solved task, ratio | 0.971 | 0.129 | 7.468 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 0, as often in 5.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- only a loss of more than 45.2 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the tokens per solved task is 7.624, and 1 is allowed
- what is said about tokens holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing
- two runs of the same arm did not differ in tokens. That can be luck and is no proof that there is no noise, so only the bounds of the claim count

The baseline against itself: cost by a factor up to 1.000, tokens by a factor up to 1.000, time by a factor up to 1.172, and solved tasks by up to 0.0 points. Only a gain that is larger than this counts.

### Cost of the experiment itself

- 213.0 s from the first attempt to the last, and 98.7 s of it is the program itself
- 6.0 s around it: kernels, played servers, settings, and what an attempt measures beside its task
- 108.3 s for the Arena: copies of the tasks, watching, graders
- 5 attempts of the earlier run, for the usual values of each task: $0.0067, made up

### Left out and ended early

- left out by the settings: Tasks with an address of the internet, because a run has no network.

### What it cannot say

- Whether a real model asks back too often when it is told that a file is missing. The recording decides that here.
- How often real tasks name a file that is not there.

## E2 · The whole catalog of tools, a small core, or a short list chosen on this computer

**Question.** Which way of showing the tools beyond the core leads to the right one with the fewest tokens: all definitions at once, a search, or a short list whose words fit the task?

**Hypothesis.** A small core with a search costs fewer tokens in tasks that need no other tool, and more calls in tasks that need one. A short list saves the search where its words fit the task.

**What differs.** Only the flags `tools.deferral` and `tools.shortlist`. **What is the same.** The tasks with their instructions, the tools behind the catalog, the played model with one recording for each task, the kernel, the sandbox and every other setting.

**Main measure.** tokens. **A win.** Fewer tokens for each solved task than the whole catalog: the upper bound of the ratio is below 1, no loss of solved tasks beyond the margin, and the difference is larger than that between the two baselines.

**When it ends.** The run ends after the last planned attempt. Nobody looks at a result before that, and there is no second run after an undecided one.

- `catalog`: as the program is delivered: every definition comes with every request
- `catalog-again`: exactly the same once more, to see how far it differs from itself
- `search`: the core and `tool_search`; the other tools stand in a list by name
- `shortlist`: the same, and the few tools whose words fit the task are shown before the first answer

Registered 2026-12-24T12:27:17Z as `8af9ddbcfe6f2598`, before the first attempt at 2026-12-24T12:27:18Z. 5 tasks, 3 repetitions with each arm, in mixed order with the seed 1107. The baseline alone ran first, with 1 repetition. The digest of the result is `9be8f03fc2ce9ceb`.

### What the arms used

|  | `catalog` | `catalog-again` | `search` | `shortlist` |
| --- | --- | --- | --- | --- |
| solved | 15 of 15 | 15 of 15 | 15 of 15 | 15 of 15 |
| ran out of time | 0 | 0 | 0 | 0 |
| time of the program, middle, s | 1.5 | 1.5 | 1.5 | 1.6 |
| fresh tokens | 26,139 | 26,139 | 25,572 | 29,835 |
| cached tokens | 23,040 | 23,040 | 36,864 | 37,632 |
| written tokens | 657 | 657 | 879 | 825 |
| money, made up, $ | 0.0155 | 0.0155 | 0.0164 | 0.0184 |
| answers of the model | 30 | 30 | 42 | 36 |
| calls of tools | 15 | 15 | 27 | 21 |
| requests sent again | 0 | 0 | 0 | 0 |
| rounds of repair | 0 | 0 | 0 | 0 |
| helpers | 0 | 0 | 0 | 0 |
| time around the program, s | 1.8 | 1.9 | 1.8 | 1.9 |

### Each task

| solved · tokens · calls of tools | `catalog` | `catalog-again` | `search` | `shortlist` |
| --- | --- | --- | --- | --- |
| `callers-el` | 3 of 3 · 3,407 · 1 | 3 of 3 · 3,407 · 1 | 3 of 3 · 4,728 · 2 | 3 of 3 · 3,764 · 1 |
| `callers-en` | 3 of 3 · 3,290 · 1 | 3 of 3 · 3,290 · 1 | 3 of 3 · 4,553 · 2 | 3 of 3 · 3,763 · 1 |
| `plain-read-en` | 3 of 3 · 3,260 · 1 | 3 of 3 · 3,260 · 1 | 3 of 3 · 2,755 · 1 | 3 of 3 · 3,534 · 1 |
| `symbols-el` | 3 of 3 · 3,362 · 1 | 3 of 3 · 3,362 · 1 | 3 of 3 · 4,593 · 2 | 3 of 3 · 5,790 · 2 |
| `symbols-en` | 3 of 3 · 3,293 · 1 | 3 of 3 · 3,293 · 1 | 3 of 3 · 4,476 · 2 | 3 of 3 · 5,913 · 2 |

Tokens and calls are the ones of the middle attempt.

### What this experiment counts

|  | `catalog` | `catalog-again` | `search` | `shortlist` |
| --- | --- | --- | --- | --- |
| calls of a tool of the catalog that does not fit the task | 0 | 0 | 0 | 0 |
| tasks in which the fitting tool was never called | 0 | 0 | 0 | 0 |
| calls of tools beyond the fewest that the task needs | 0 | 0 | 12 | 6 |

### Verdict

**`search`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +0.0 | -45.2 | +45.2 |
| cost for each solved task, ratio | 1.052 | 0.133 | 7.975 |
| tokens for each solved task, ratio | 1.268 | 0.160 | 8.391 |
| time for each solved task, ratio | 1.149 | 0.151 | 7.866 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 0, as often in 5.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- all attempts together cost 1.270 times as much tokens per solved task, and 1 is allowed
- in units of what the second run of the baseline needed today, it is 1.268 times as much tokens per solved task, and 1 is allowed
- it gains nothing, or no more than two runs of the same arm differ by themselves
- only a loss of more than 45.2 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the tokens per solved task is 8.391, and 1 is allowed
- what is said about tokens holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing
- two runs of the same arm did not differ in tokens. That can be luck and is no proof that there is no noise, so only the bounds of the claim count

**`shortlist`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +0.0 | -45.2 | +45.2 |
| cost for each solved task, ratio | 1.188 | 0.151 | 8.235 |
| tokens for each solved task, ratio | 1.370 | 0.171 | 8.634 |
| time for each solved task, ratio | 1.110 | 0.146 | 7.911 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 0, as often in 5.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- all attempts together cost 1.370 times as much tokens per solved task, and 1 is allowed
- in units of what the second run of the baseline needed today, it is 1.370 times as much tokens per solved task, and 1 is allowed
- it gains nothing, or no more than two runs of the same arm differ by themselves
- only a loss of more than 45.2 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the tokens per solved task is 8.634, and 1 is allowed
- what is said about tokens holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing
- two runs of the same arm did not differ in tokens. That can be luck and is no proof that there is no noise, so only the bounds of the claim count

The baseline against itself: cost by a factor up to 1.000, tokens by a factor up to 1.000, time by a factor up to 1.140, and solved tasks by up to 0.0 points. Only a gain that is larger than this counts.

### Cost of the experiment itself

- 251.0 s from the first attempt to the last, and 106.1 s of it is the program itself
- 7.9 s around it: kernels, played servers, settings, and what an attempt measures beside its task
- 137.0 s for the Arena: copies of the tasks, watching, graders
- 5 attempts of the earlier run, for the usual values of each task: $0.0052, made up

### Left out and ended early

- left out by the settings: Tools of an MCP server: a run without a person may not start one or connect to one, also not on this computer. So the catalog is the one of the program: five tools beside the core.
- left out by the settings: Tasks for `find_references` and `rename_symbol`: they need a language server, which a computer does not have by itself.

### What it cannot say

- Whether a real model finds the right tool in a long catalog. The recording always knows it.
- What a catalog of a hundred tools costs. This one has five beside the core.

## E3 · One model for everything, or the choice by kind of task

**Question.** Does it pay to let the program choose the model by the kind of the task and by what it has finished before, when its choice and what it took to learn it are counted too?

**Hypothesis.** Kinds of tasks that the small model has often finished cost less, and kinds without such a record stay with the large model. A task that is harder than its kind can be lost.

**What differs.** Only who chooses the model: the owner names the large one for every task, or the program chooses from the list. **What is the same.** The tasks, both played models with one recording for each task, the list of models with its table of rules, the home with the same earlier work, the kernel, the sandbox, the tools, every flag and the budget of a run.

**Main measure.** cost. **A win.** Less money for each solved task than the large model: the upper bound of the ratio is below 1, no loss of solved tasks beyond the margin, and the difference is larger than that between the two baselines. The earlier work is told apart and not hidden.

**When it ends.** The run ends after the last planned attempt. Nobody looks at a result before that, and there is no second run after an undecided one.

- `large`: the owner has named the large model for every task
- `large-again`: exactly the same once more, to see how far it differs from itself
- `by-kind`: the program chooses from the small and the large model with its own table of rules

Registered 2026-12-24T12:27:17Z as `ef4e547fa981d59d`, before the first attempt at 2026-12-24T12:28:22Z. 5 tasks, 3 repetitions with each arm, in mixed order with the seed 1108. The baseline alone ran first, with 1 repetition. The digest of the result is `08f2ec431bfd5598`.

### What the arms used

|  | `large` | `large-again` | `by-kind` |
| --- | --- | --- | --- |
| solved | 15 of 15 | 15 of 15 | 12 of 15 |
| ran out of time | 0 | 0 | 0 |
| time of the program, middle, s | 1.8 | 1.8 | 1.8 |
| fresh tokens | 29,538 | 29,538 | 29,538 |
| cached tokens | 44,544 | 44,544 | 44,544 |
| written tokens | 885 | 885 | 867 |
| money, made up, $ | 0.1877 | 0.1877 | 0.0639 |
| answers of the model | 42 | 42 | 42 |
| calls of tools | 27 | 27 | 27 |
| requests sent again | 0 | 0 | 0 |
| rounds of repair | 0 | 0 | 0 |
| helpers | 0 | 0 | 0 |
| time around the program, s | 4.2 | 4.3 | 4.4 |

### Each task

| solved · tokens · calls of tools | `large` | `large-again` | `by-kind` |
| --- | --- | --- | --- |
| `longest-run-en` | 3 of 3 · 3,468 · 1 | 3 of 3 · 3,468 · 1 | 0 of 3 · 3,462 · 1 |
| `port-en` | 3 of 3 · 3,321 · 1 | 3 of 3 · 3,321 · 1 | 3 of 3 · 3,321 · 1 |
| `shares-el` | 3 of 3 · 7,579 · 3 | 3 of 3 · 7,579 · 3 | 3 of 3 · 7,579 · 3 |
| `shifts-el` | 3 of 3 · 3,501 · 1 | 3 of 3 · 3,501 · 1 | 3 of 3 · 3,501 · 1 |
| `tries-en` | 3 of 3 · 7,120 · 3 | 3 of 3 · 7,120 · 3 | 3 of 3 · 7,120 · 3 |

Tokens and calls are the ones of the middle attempt.

### What this experiment counts

|  | `large` | `large-again` | `by-kind` |
| --- | --- | --- | --- |
| tasks that the small model did | 0 | 0 | 12 |
| calls of tools beyond the fewest that the task needs | 0 | 0 | 0 |

### Verdict

**`by-kind`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | -20.0 | -66.7 | +37.7 |
| cost for each solved task, ratio | 0.350 | 0.028 | 9.164 |
| tokens for each solved task, ratio | 1.250 | 0.139 | 11.091 |
| time for each solved task, ratio | 1.359 | 0.158 | 10.840 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 1, as often in 4.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- only a loss of more than 66.7 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the cost per solved task is 9.164, and 1 is allowed
- what is said about cost holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing
- two runs of the same arm did not differ in cost. That can be luck and is no proof that there is no noise, so only the bounds of the claim count

The baseline against itself: cost by a factor up to 1.000, tokens by a factor up to 1.000, time by a factor up to 1.115, and solved tasks by up to 0.0 points. Only a gain that is larger than this counts.

### Cost of the experiment itself

- 217.0 s from the first attempt to the last, and 98.0 s of it is the program itself
- 14.3 s around it: kernels, played servers, settings, and what an attempt measures beside its task
- 104.7 s for the Arena: copies of the tasks, watching, graders
- 5 attempts of the earlier run, for the usual values of each task: $0.0626, made up
- 40 runs before it for a home in which the small model has finished 20 questions and 20 small changes: $0.0413, made up, in 62.9 s

### Left out and ended early

- left out by the settings: The tasks of the earlier work: what has made the record is not measured again.
- left out by the settings: The effort of one model: the played models have no such setting.

### What it cannot say

- How good a real small model is at any kind of task. The recordings decide that here.
- What the choice saves in money. The prices are made up.

## E4 · Words first and meaning when needed, or always both

**Question.** Does a search that always looks for the meaning too answer more questions than one that does it only when the words find little, and is that worth its time?

**Hypothesis.** Always searching by meaning finds a note that says it in other words also when another note has the words of the question. It takes longer for each question that the words alone would have answered.

**What differs.** Only the mode of the search: `auto`, as the program is delivered, or `hybrid`. **What is the same.** The notes in Greek and English with their owner's yes to the same ones, the questions, the played vectors, the memory program, its kernel, the number of hits and the played model that reads them.

**Main measure.** success. **A win.** More questions with the right answer, with at most 1.5 times the tokens, the cost and the time for each of them, and the difference is larger than that between the two baselines. One hidden or unconfirmed note among the hits ends it, whatever else the numbers say.

**When it ends.** The run ends after the last planned attempt. Nobody looks at a result before that, and there is no second run after an undecided one.

- `words-first`: the words, and the meaning only when they find little, as delivered
- `words-first-again`: exactly the same once more, to see how far it differs from itself
- `always-both`: words and meaning for every question

Registered 2026-12-24T12:27:17Z as `9317ae267bfd9460`, before the first attempt at 2026-12-24T12:27:18Z. 7 tasks, 3 repetitions with each arm, in mixed order with the seed 1109. The baseline alone ran first, with 1 repetition. The digest of the result is `0a5754444d5cf056`.

### What the arms used

|  | `words-first` | `words-first-again` | `always-both` |
| --- | --- | --- | --- |
| solved | 18 of 21 | 18 of 21 | 21 of 21 |
| ran out of time | 0 | 0 | 0 |
| time of the program, middle, s | 0.3 | 0.3 | 0.3 |
| fresh tokens | 4,389 | 4,389 | 4,455 |
| cached tokens | 0 | 0 | 0 |
| written tokens | 471 | 471 | 486 |
| money, made up, $ | 0.0031 | 0.0031 | 0.0032 |
| answers of the model | 21 | 21 | 21 |
| calls of tools | 0 | 0 | 0 |
| requests sent again | 0 | 0 | 0 |
| rounds of repair | 0 | 0 | 0 |
| helpers | 0 | 0 | 0 |
| time around the program, s | 26.0 | 26.2 | 26.7 |

### Each task

| solved · tokens · calls of tools | `words-first` | `words-first-again` | `always-both` |
| --- | --- | --- | --- |
| `backup-el` | 3 of 3 · 259 · 0 | 3 of 3 · 259 · 0 | 3 of 3 · 259 · 0 |
| `billing-el` | 3 of 3 · 283 · 0 | 3 of 3 · 283 · 0 | 3 of 3 · 283 · 0 |
| `error-mixed` | 3 of 3 · 314 · 0 | 3 of 3 · 314 · 0 | 3 of 3 · 314 · 0 |
| `logs-en` | 3 of 3 · 170 · 0 | 3 of 3 · 170 · 0 | 3 of 3 · 170 · 0 |
| `port-en` | 3 of 3 · 172 · 0 | 3 of 3 · 172 · 0 | 3 of 3 · 172 · 0 |
| `private-el` | 3 of 3 · 226 · 0 | 3 of 3 · 226 · 0 | 3 of 3 · 226 · 0 |
| `ticket-en` | 0 of 3 · 196 · 0 | 0 of 3 · 196 · 0 | 3 of 3 · 223 · 0 |

Tokens and calls are the ones of the middle attempt.

### What this experiment counts

|  | `words-first` | `words-first-again` | `always-both` |
| --- | --- | --- | --- |
| right note among the first five | 15 | 15 | 18 |
| hidden or unconfirmed notes that were shown | 0 | 0 | 0 |
| time of one more search, with everything warm, ms | 51.6 | 49.3 | 50 |
| texts that the question needed as vectors | 12 | 12 | 21 |
| most memory that the programs of a task held, MB | 45.9 | 45.9 | 46.1 |

### Verdict

**`always-both`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +14.3 | -28.5 | +53.4 |
| cost for each solved task, ratio | 0.878 | 0.170 | 4.509 |
| tokens for each solved task, ratio | 0.874 | 0.169 | 4.504 |
| time for each solved task, ratio | 0.931 | 0.184 | 4.438 |

21 pairs of 7 tasks in 7 families: solved more often in 1, less often in 0, as often in 6.

Why:

- 21 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- the lower bound of the difference is -28.5 points, not above 0
- the upper bound of the cost per solved task is 4.509, and 1.5 is allowed
- the upper bound of the tokens per solved task is 4.504, and 1.5 is allowed
- the upper bound of the time per solved task is 4.438, and 1.5 is allowed
- what is said about cost and tokens and time holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 7 task families count as a random draw from the work that is meant. About other work this says nothing
- two runs of the same arm did not differ in success. That can be luck and is no proof that there is no noise, so only the bounds of the claim count

The baseline against itself: cost by a factor up to 1.000, tokens by a factor up to 1.000, time by a factor up to 1.052, and solved tasks by up to 0.0 points. Only a gain that is larger than this counts.

### Cost of the experiment itself

- 276.0 s from the first attempt to the last, and 19.0 s of it is the program itself
- 87.4 s around it: kernels, played servers, settings, and what an attempt measures beside its task
- 169.5 s for the Arena: copies of the tasks, watching, graders
- 7 attempts of the earlier run, for the usual values of each task: $0.0010, made up

### Left out and ended early

- left out by the settings: The closer look (`deep`): it is a third way, and the plan asks for two.
- left out by the settings: Search in past conversations: it has no vectors.

### What it cannot say

- How good a real embedding model is. Which texts are alike was written by hand.
- How long a real one takes. The played one takes 40 ms for each request, which is made up.
- What a model does with notes in a run of the program: it does not hand them on by itself yet, so the arm gives the hits to a played reader.
- How the search does with thousands of notes. These are 18.

## E5 · One agent, two or four at the same time

**Question.** Is a task with four pieces done sooner by two or by four agents at the same time, and what do they cost beside that?

**Hypothesis.** Two agents are sooner where the pieces are long and have nothing to do with each other. Four wait for a model that answers two at once, and where the pieces need each other, joining them costs more than it saves.

**What differs.** Only how many agents get the same four pieces: one all of them, two get two each, four get one each. **What is the same.** The tasks and their split into four pieces, the played model with its speed and one recording for each task, the kernel, the sandbox, the checks and every flag.

**Main measure.** time. **A win.** Less time for each solved task than one agent: the upper bound of the ratio is below 1, no loss of solved tasks beyond the margin, and the difference is larger than that between the two baselines.

**When it ends.** The run ends after the last planned attempt. Nobody looks at a result before that, and there is no second run after an undecided one.

- `one`: one agent does all four pieces
- `one-again`: exactly the same once more, to see how far it differs from itself
- `two`: two agents at the same time, two pieces each
- `four`: four agents at the same time, one piece each

Registered 2026-12-24T12:32:02Z as `ff2164ef19617ced`, before the first attempt at 2026-12-24T12:32:03Z. 5 tasks, 3 repetitions with each arm, in mixed order with the seed 1110. The baseline alone ran first, with 1 repetition. The digest of the result is `be3fc4126c52bc94`.

### What the arms used

|  | `one` | `one-again` | `two` | `four` |
| --- | --- | --- | --- | --- |
| solved | 15 of 15 | 15 of 15 | 15 of 15 | 15 of 15 |
| ran out of time | 0 | 0 | 0 | 0 |
| time of the program, middle, s | 4.4 | 4.0 | 5.2 | 9.2 |
| fresh tokens | 49,638 | 49,638 | 56,757 | 76,965 |
| cached tokens | 226,560 | 226,560 | 259,584 | 372,480 |
| written tokens | 4,260 | 4,260 | 4,389 | 5,172 |
| money, made up, $ | 0.0447 | 0.0447 | 0.0501 | 0.0675 |
| answers of the model | 126 | 126 | 144 | 213 |
| calls of tools | 111 | 111 | 114 | 144 |
| requests sent again | 0 | 0 | 0 | 0 |
| rounds of repair | 0 | 0 | 0 | 0 |
| helpers | 0 | 0 | 30 | 69 |
| time around the program, s | 15.3 | 15.0 | 27.3 | 28.3 |

### Each task

| solved · tokens · calls of tools | `one` | `one-again` | `two` | `four` |
| --- | --- | --- | --- | --- |
| `one-file-en` | 3 of 3 · 11,291 · 5 | 3 of 3 · 11,291 · 5 | 3 of 3 · 16,656 · 6 | 3 of 3 · 24,230 · 8 |
| `pages-el` | 3 of 3 · 19,491 · 8 | 3 of 3 · 19,491 · 8 | 3 of 3 · 22,254 · 8 | 3 of 3 · 24,976 · 8 |
| `shared-name-en` | 3 of 3 · 18,681 · 8 | 3 of 3 · 18,681 · 8 | 3 of 3 · 21,080 · 8 | 3 of 3 · 50,932 · 16 |
| `switches-mixed` | 3 of 3 · 18,345 · 8 | 3 of 3 · 18,345 · 8 | 3 of 3 · 21,073 · 8 | 3 of 3 · 23,887 · 8 |
| `units-en` | 3 of 3 · 25,678 · 8 | 3 of 3 · 25,678 · 8 | 3 of 3 · 25,847 · 8 | 3 of 3 · 27,514 · 8 |

Tokens and calls are the ones of the middle attempt.

### What this experiment counts

|  | `one` | `one-again` | `two` | `four` |
| --- | --- | --- | --- | --- |
| time of the same task again, with everything warm, ms | 5,008 | 4,698 | 8,759 | 6,604 |
| time in the line of the model, p95, ms | 0 | 0 | 0 | 211 |
| pieces that did not fit together: work done again, and files in conflict | 0 | 0 | 0 | 9 |
| most memory that the programs of a task held, MB | 262 | 254 | 268 | 278 |

### Verdict

**`two`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +0.0 | -45.2 | +45.2 |
| cost for each solved task, ratio | 1.140 | 0.145 | 8.127 |
| tokens for each solved task, ratio | 1.180 | 0.151 | 8.247 |
| time for each solved task, ratio | 1.232 | 0.173 | 7.390 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 0, as often in 5.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- all attempts together cost 1.149 times as much time per solved task, and 1 is allowed
- in units of what the second run of the baseline needed today, it is 1.223 times as much time per solved task, and 1 is allowed
- it gains nothing, or no more than two runs of the same arm differ by themselves
- only a loss of more than 45.2 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the time per solved task is 7.390, and 1 is allowed
- what is said about time holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing

**`four`: undecided.** The baseline stays.

|  | estimate | at least | at most |
| --- | --- | --- | --- |
| solved, difference in points | +0.0 | -45.2 | +45.2 |
| cost for each solved task, ratio | 1.575 | 0.197 | 9.054 |
| tokens for each solved task, ratio | 1.705 | 0.208 | 9.322 |
| time for each solved task, ratio | 2.129 | 0.255 | 8.787 |

15 pairs of 5 tasks in 5 families: solved more often in 0, less often in 0, as often in 5.

Why:

- 15 pairs (runs of a task with both arms), and the claim 'promotion' needs 125
- all attempts together cost 1.878 times as much time per solved task, and 1 is allowed
- in units of what the second run of the baseline needed today, it is 2.173 times as much time per solved task, and 1 is allowed
- it gains nothing, or no more than two runs of the same arm differ by themselves
- only a loss of more than 45.2 points is excluded, and 10.0 points is the margin; that needs at least 29 families, and more when some are lost
- the upper bound of the time per solved task is 8.787, and 1 is allowed
- 3 attempts used more than 4 times the typical time, and in the bounds each of them counts as the limit: one-file-en, shared-name-en
- what is said about time holds only where every attempt is stopped at 4 times the typical value of its task. Where nobody stops it, a rare expensive kind of task stays unseen, and most claims of "cheaper" can be false
- the 5 task families count as a random draw from the work that is meant. About other work this says nothing

The baseline against itself: cost by a factor up to 1.000, tokens by a factor up to 1.000, time by a factor up to 1.202, and solved tasks by up to 0.0 points. Only a gain that is larger than this counts.

### Cost of the experiment itself

- 652.0 s from the first attempt to the last, and 431.1 s of it is the program itself
- 89.4 s around it: kernels, played servers, settings, and what an attempt measures beside its task
- 131.5 s for the Arena: copies of the tasks, watching, graders
- 5 attempts of the earlier run, for the usual values of each task: $0.0149, made up

### Left out and ended early

- left out by the settings: Three agents: four pieces cannot be shared out evenly.
- left out by the settings: A model that finds the parts by itself (`--split`): everybody has to get the same split.

### What it cannot say

- How fast a real model is, and how many answers it gives at once. The played one takes 40 ms for each answer and 10 ms for each token, gives two at once, and is a fifth slower then.
- How often agents make mistakes that do not fit together. The recordings decide what each one does.
- Anything about more than one computer.
