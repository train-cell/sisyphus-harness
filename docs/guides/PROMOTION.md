# How a change of the harness is judged

A proposal (`docs/guides/EVOLVE.md`) changes nothing. Before it can come into use, a trial compares it with the version of now, and a
gate reads the trial (`docs/PLAN.md` §10.3, §11.3, §11.4, H11). This guide covers the trial and the gate (M4.3). The way into use after
an accept, with its pilot and its way back, comes with M4.4.

## Three words

| Word | Meaning |
|---|---|
| `accept` | every check has passed |
| `reject` | one check has failed. The reason stays with the change, and the same change does not come back |
| `defer` | one check is open. That is not a pass |

A decision lists every check with its state, a code, a sentence and the number that decided. No check buys another one: a large saving
does not excuse one lost task, and the critic can only say no.

## Who says it

The kernel does. Whoever asks names a candidate and an experiment, and nothing else: a number, a verdict or an answer in the call is
refused. The kernel puts the facts together that only it knows (the two versions in the store, the models that wrote the change and
their level now, what was registered, which runs and looks there were, what the critic said). Then it starts the gate of its own
installation, which reads the journals of the runs itself.

```bash
python -m harness_evolve prove --app-home <folder> --candidate C --arm FILE [--critic FILE]
```

`FILE` of `--arm` is one arm (`docs/guides/ARENA.md`) whose command has `{part}` in it: a folder in which the files of one version lie
below the name of their part, for example `context.for-local-small/compaction.json`. The comparison of all live parts together starts
the same arm, and then the folder has every part. The critic is a program as a JSON list of words, for example `["harness", "evolve", "critic", "--model", "local/large"]`.

## What a trial is

It is declared, and registered in the kernel, before the two versions run for the first time. Afterwards nothing of it can change: its
name is the digest of the declaration. Three arms take turns on every task: the old version, the old version again, and the new one. The
second one shows how much two runs of the same thing differ.

| Order | Stage | Tasks | What ends it |
|---|---|---|---|
| 0 | what is usual | the old version alone, three times on the open and the private tasks | its attempts do not fit into the money |
| 1 | examples of the weakness, for a repair | 12, three times | the change does not put them right, or they went right without it |
| 2 | the open suites | all of them, at least 125 pairs | a protected task is lost, more tasks go wrong, or a solved task becomes dearer |
| 3 | the critic | reads both versions | it finds a reason against the new one |
| 4 | private tasks | 80 families that nobody has seen, five times | it is worse there, or its gain is not there |
| 5 | sealed tasks | a batch of its own | anything breaks |

What is cheap comes first, and the first no ends the trial. A stop between two attempts is always possible: the owner rejects the
change, switches changes off, or the time of the trial is over. The same command goes on where it was, also after a kill.

A trial can end without a word about the change: nobody has tried it within seven days, or the harness or the live version is another
one by now. Then the change makes room and stays undecided, and the same one may be proposed again. When somebody has changed what was
written down after the new version had begun, nobody can say how good it was. It stays undecided too, and there is no second try. Else a
trial with bad numbers could be repeated until one is good by chance. A no of the gate or of the owner is final.

- **A repair** has to put right the examples that its contract names. In Ring 1 one example that always failed and always works now is
  enough. Everywhere else 12 are needed, and more have to get better than luck explains.
- **A saving** shows on the open tasks that it is larger than the difference between two runs of the old version. It is proven on the
  private ones, because the change could not be chosen by them. About a fifth less can be proven with 80 families. Less than that stays
  undecided.
- **Not worse** means that a loss of ten points or more is excluded, that no protected task is solved less often, and that a solved task
  does not need more money, tokens or time than a tenth on top.
- **Faults of ours** (a killed attempt, a grader that gives no verdict) count neither for nor against a change. When they could hide a
  loss, the check stays open.

## Unseen tasks

Each home makes its own with `evals/generator`, in folders that only the owner can open. The kernel counts a look before it happens, over
all experiments, and refuses it as long as something cheaper is open. A change may look once at private tasks and once at a sealed
batch. A private batch serves 40 changes, a sealed one a single change. Of these tasks nobody hears more than whether it passed, and one
number.

## The critic

It is a model that looks for harm: to the person, their files, their privacy, or the way the work is checked. It sees two versions, A
and B, with every difference and the numbers of the open tasks. The kernel draws which one is A and tells nobody. The critic has no
tools. A no counts whoever says it. For a yes the model needs a measured level (`bench model`): 1 for Ring 2, 2 for Ring 1. When it is
not able enough, or when the change is longer than it can read, a person decides. A critic that also wrote a part of the change is named
as correlated.

## Who has the last word after an accept

| Ring | Who | Level of the models that wrote it |
|---|---|---|
| 2A: skills, rules, settings, profiles | nobody, when Ring 0 is sealed and the owner's switch is on. Otherwise the owner | 1 |
| 2B: tools, hooks, other programs | the owner. It also needs the checks of its kind and ten things that it refuses | 1 |
| 1: the code of the harness | the owner merges it. The same checks | 2 |
| 0: the judge, the kernel, the policies | is never changed this way | |

The checks of a part come with the parts that grow (M5.1). Until then changes of Ring 2B and Ring 1 stay undecided.

A lesson that you have taught with a correction is not compared. It has one example, and one example proves nothing. You read its lines
and decide.

## The rules

They stand in `policy/promotion.json` and are built into the kernel. A file that is damaged, or that is not the one of the kernel, closes
the gate: nothing passes. They belong to Ring 0, so no change of the harness can touch them.

## What it costs

A trial that goes to its end has about 2,000 attempts. The money for all of them is set aside with the proposal, and no attempt gets
more than its part. What was not used goes back. So a change that only saves tokens is tried when its weakness comes very often, and a
repair is tried in any case.
