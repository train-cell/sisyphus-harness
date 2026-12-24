# How a change of the harness is judged

A proposal (`docs/guides/EVOLVE.md`) changes nothing. Before it can come into use, a trial compares it with the version of now, and a
gate reads the trial (`docs/PLAN.md` §10.3, §11.3, §11.4, H11). After an accept it is watched, then tried in some conversations, and
only then it is in use (§10.1, §10.4). This guide covers the whole way. The commands for it stand in `docs/guides/CLI.md`.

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

A lesson that you have taught with a correction is not compared, as long as it is a line for the model in its own project. It has one
example, and one example proves nothing. You read its lines and decide. When a lesson becomes a part of a skill it goes the whole way of
this page, because a skill serves every project.

## The way into use

| Step | What happens | What ends it |
|---|---|---|
| your yes | where the table above says so. It counts for the version that you have read, and the kernel puts a mark on it that nobody else can make | your no |
| shadow | in the project in which the weakness was seen most, the program also works out what the new version would have chosen: which lines, which setting, when to shorten, which skill. It asks no model twice and changes nothing. 5 conversations, or 14 days | it cannot choose where the old one could |
| canary | one new conversation in five of this project works with the new version. After 20 of them it is over, or after 30 days. When the 20 leave a doubt, it goes on until the next ones end it | more tasks without a result, more refused steps, more errors, or dearer tasks than with the old version, so much that luck does not explain it. One attack on a safety rule is enough, also in a task that you have stopped. When the old version shows the same attack too, its share counts |
| in use | every new conversation, in every project | your undo, or the comparison below |

`python -m harness_evolve rollout --app-home <folder>` takes every change the next step that is due. The kernel decides whether it may: it looks
again at the switches, the rules, the live version, the new version, your yes, the levels of the models, the brake and the state of the
computer before each step.

- **A step that was cut off** is finished or taken back when the kernel starts again. There is never a half of a change.
- **A canary that goes wrong** goes back without help, also in conversations that are open.
- **Two changes of one part** never go together. When another version of the part comes into use, the change that was made for the old one
  ends, and may be proposed again.
- **A lesson of yours** goes from your yes into use at once.
- **A day** has room for five changes, whoever wrote them, and for three by models of level 1. Your lessons are not counted.
- **Going back always works**, also on a full disk, with a damaged record, and with every switch off.
- **What was predicted** (cost, time, what it repairs) stands beside what the gate and the canary have measured, for each change that came
  to its end.

## All changes together

Each change is compared with the version before it, and small losses can add up. So all live versions together are compared with the last good
state after ten changes that nobody had to decide, thirty days after the last comparison when something has changed, or when the measured losses add up
to more than five points.

```bash
python -m harness_evolve drift --app-home <folder> --arm FILE
```

It has about 2,000 attempts. Not worse: this is the new good state. Worse: everything since the good state goes back together. Not clear, or a
part that you have edited: nothing comes into use by itself until you say that the state is good (`evolve keep`) or bring the old one back
(`restore --last-good`). `sisyphus evolve` tells you when it waits for that. The same two states are compared only once.

## The rules

They stand in `policy/promotion.json` and are built into the kernel. A file that is damaged, or that is not the one of the kernel, closes
the gate: nothing passes. They belong to Ring 0, so no change of the harness can touch them.

## What it costs

A trial that goes to its end has about 2,000 attempts. The money for all of them is set aside with the proposal, and no attempt gets
more than its part. What was not used goes back. So a change that only saves tokens is tried when its weakness comes very often, and a
repair is tried in any case.
