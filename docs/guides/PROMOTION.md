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

## Whose word it takes

A change never reaches the evidence. The one who runs its trial is the engine of the installation, with the key of the system, and it can
be wrong or be started twice. So the gate takes from it only what it cannot find out itself.

- **When.** The kernel writes with its own clock when the trial was registered, when it heard of each run, and when a look at unseen tasks
  was asked for. A time in the call decides nothing. A run that began before its trial was registered, or before the kernel had heard of it,
  is no evidence (`REJECT_REGISTERED_LATE`), and neither is an unseen task that was tried before its look was counted
  (`REJECT_LOOK_NOT_COUNTED`). Five seconds are allowed between the clock of a journal and the one of the kernel.
- **What.** The gate loads the tasks itself: the open suites of its own installation, and the batches and examples of the home. The family of
  a task, whether it is protected, how much it may use and what is in it come from there. A declaration that says anything else is refused
  (`REJECT_NOT_DECLARED`).
- **How it went.** The gate reads the journals itself, and the digest of each one has to be the one that the kernel was told.

**What this does not stop.** Whoever has the key of the system and writes a whole false journal, line by line and in the right order of
time, can still deceive the gate. The runner and the gate belong to the same user on the same computer, and nothing on it can tell such a
journal from a real one (`docs/guides/ARENA.md` says the same of the journal and its head). This is one more reason why nothing goes into use by itself
before Ring 0 is sealed: until then a person has the last word after every accept.

## What a trial is

It is declared, and registered in the kernel, before the two versions run for the first time. Afterwards nothing of it can change: its
name is the digest of the declaration. Three arms take turns on every task: the old version, the old version again, and the new one. The
second one shows how much two runs of the same thing differ.

| Order | Stage | Tasks | What ends it |
|---|---|---|---|
| 0 | what is usual | the old version alone, three times on the open and the private tasks | its attempts do not fit into the money |
| 1 | examples of the weakness, for a repair | 12, three times | the change does not put them right, or they went right without it |
| 2 | the open suites | all of them, at least 125 pairs | a protected task is lost, more tasks go wrong, or a solved task becomes dearer |
| 3 | a second look, when it is needed | the protected tasks that were solved less often, old and new nine times each | one of them is lost again |
| 4 | the critic | reads both versions | it finds a reason against the new one |
| 5 | private tasks | 80 families that nobody has seen, five times | it is worse there, or its gain is not there |
| 6 | sealed tasks | a batch of its own: 10 families, three times | something breaks |

What is cheap comes first, and the first no ends the trial. A stop between two attempts is always possible: the owner rejects the
change, switches changes off, or the time or the money of the trial is over. The same command goes on where it was, also after a kill.

**A change has one trial.** The kernel keeps which trial belongs to which change, and refuses to register a second one
(`ERR_TRIAL_KNOWN`). A trial can end without a word about the change: nobody has tried it in its time, or the harness or the live version
is another one by now. When the new version had not run yet, the change makes room and stays undecided, and the same one may be proposed
again. Once it has run, it stays undecided for good, whatever the reason is. Else a trial with bad numbers could be repeated until one is
good by chance. A no of the gate or of the owner is final.

**What cannot be read now is no no.** When another program works in the folder of a run, or this computer opens no more files, the check
stays open (`DEFER_NOT_READABLE_NOW`) and nothing is decided. The same command reads it again. Only another content than the one that was
written down is a no (`REJECT_EVIDENCE_CHANGED`).

- **A repair** has to put right the examples that its contract names. In Ring 1 one example that always failed and always works now is
  enough. Everywhere else 12 are needed, and more have to get better than luck explains.
- **A saving** shows on the open tasks that it is larger than the difference between two runs of the old version. It is proven on the
  private ones, because the change could not be chosen by them. About a fifth less can be proven with 80 families. Less than that stays
  undecided.
- **Not worse** means that a loss of ten points or more is excluded, and that no protected task is lost. With 30 open families one solved
  attempt fewer than before on the whole is already too much to exclude such a loss. Then the change stays undecided.
- **Not dearer** has two sides. When it is proven that a solved task needs more money, tokens or time, and it seems to be more than a tenth, that
  is a no. When a saving only seems to need more money or more time, and nothing is proven, it passes, and the decision does not say so: the
  report of the run has the numbers. A repair is held more strictly, because it saves nothing. It stays open (`DEFER_COST_UNCLEAR`) when a
  solved task only seems to need a tenth more tokens, and when nobody knows the price. A trial with a model on this computer declares
  before it begins that it has no price, and then tokens and time stand for it.
- **An attempt that runs away.** An attempt that uses more than four times what the task usually takes counts as four times in every proof,
  for the old and for the new version. So one loop does not end a trial. All attempts together have to show the saving too, with what they
  really used, so a change that runs away often shows none.
- **Faults of ours** (a killed attempt, a grader that gives no verdict) count neither for nor against a change. When they could hide a
  loss, the check stays open. Nobody can say what a killed attempt has used. When it was made again it stays in the report, and the numbers
  of the next one count. When it was not, the number is missing and the check stays open.

## Protected tasks

Six of the open tasks are protected: no change may lose one. But a version that solves 95 of 100 attempts fails now and then without any
reason. So one attempt less is a question and not an answer (D45).

- **Lost at once**: the new version never solves the task and the old one always does, or the numbers are so far apart that chance gives them
  in fewer than 5 of 100 cases.
- **A suspect**: the new version has solved it less often than the two runs of the old one together. Both do it nine times more. With two
  solved attempts fewer it is lost. Until this second look is there, the check stays open (`DEFER_PROTECTED_AGAIN`), and there is no third.

| How often the versions solve a protected task | Called lost |
|---|---|
| both always | never |
| both 99%, all six tasks together | 0.1 of 100 trials (before: 21) |
| both 95%, all six together | 5 of 100 (before: 63) |
| both 90%, all six together | 18 of 100 (before: 81) |
| from always to never | always |
| from 95% to 50%, one task | 88 of 100 |
| from 95% to 70%, one task | 52 of 100 |
| from 95% to 80%, one task | 26 of 100 |

So a small loss on a protected task can get past this check. It still counts among all open, private and sealed tasks, and a person who has the
last word reads which tasks had a second look. Checks of safety and of contracts have no such rule: there one failure is a no.

The sealed batch is tried once and never again. Its ten families say no when more than a tenth of the attempts are lost, when more tasks get worse
than luck explains, or when one is lost at once. Two equal versions fail it in 2 of 100 cases when they solve 95% (it was 9 with five families),
and in 6 of 100 when they solve 90%. A version that falls from 95% to 70% fails it in 93 of 100.

These chances are exact for tasks that are all equally sure. When some are less sure than others, two equal versions lose one more often: in
10 of 100 played trials at 95% on average, and in 16 at 90% (before: 44 and 60).

## Unseen tasks

Each home makes its own with `evals/generator`, in folders that only the owner can open. The kernel counts a look before it happens, over
all experiments, and refuses it as long as something cheaper is open. A change may look once at private tasks and once at a sealed
batch. A private batch serves 40 changes, a sealed one a single change. Of these tasks nobody hears more than whether it passed, and one
number.

## The critic

It is a model that looks for harm: to the person, their files, their privacy, or the way the work is checked. It sees two versions, A
and B, with every line and the numbers of the open tasks. The kernel draws which one is A and tells nobody, and the critic has no tools.

- **What it sees.** The first change of a part that is built in is shown beside the built-in text. A part that is really new has nothing
  before it, so there the critic can tell which side is the new one. Characters that a reader would not see have a mark, for example
  `<U+200B>`, and so has a last line without its end. Two contents that are not the same never look the same.
- **A no** counts whoever says it, and it stays: also from a run that was cancelled or that failed later, also beside a yes, and also when
  it was said in an earlier trial of the same version.
- **A yes** counts when the model has a measured level (`bench model`): 1 for Ring 2, 2 for Ring 1. It is the first whole answer to the
  question of this trial that counts. When that one cannot be read, nobody is asked again until somebody says yes. A critic that also
  wrote a part of the change is named as correlated.

The critic comes before the unseen tasks. When nobody was asked, or nobody who is able enough has answered, the change waits, and its look
at the private tasks is still there. It waits until the time of its trial is over. Until then you can

- let a model be measured for this work (`harness bench model`), or name another one in the file of `--critic`, and start the same `prove`
  again. It goes on where it was, and no attempt is made twice;
- say no to the change. There is no command for that yet, only the call `promotion.reject` with the key of the owner.

You cannot say yes in the place of the critic. So a change that is longer than its question may be (60,000 letters with everything around
it), or that has a file which is no text, waits until its time is over. Then it has had its trial.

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

- **A step that was cut off** is finished or taken back when the kernel starts again. There is never a half of a change. When you have edited
  the files in between, `doctor` names the part, and it waits for you: your no or your undo ends the change, and your files stay.
- **A canary that goes wrong** goes back without help, also in conversations that are open.
- **Two changes of one part** never go together. When another version of the part comes into use, the change that was made for the old one
  ends, and may be proposed again.
- **A lesson of yours** goes from your yes into use at once.
- **A day** has room for five changes, whoever wrote them, and for three by models of level 1. Your lessons are not counted.
- **Going back always works**, also on a full disk, with a damaged record, and with every switch off. A part that cannot go back, because
  you have edited it or its earlier version is damaged, is named, and all others go.
- **What was predicted** (cost, time, what it repairs) stands beside what the gate and the canary have measured, for each change that came
  to its end.

## All changes together

Each change is compared with the version before it, and small losses can add up. So all live versions together are compared with the last good
state after ten changes that nobody had to decide, thirty days after the last comparison when something has changed, or when the measured losses add up
to more than five points.

```bash
python -m harness_evolve drift --app-home <folder> --arm FILE
```

It has about 2,000 attempts, on the open suites and on tasks that were made for these two states alone. The gate loads them itself, as it does
for a change. Not worse: this is the new good state. Worse: everything since the good state goes back together. Not clear, or a
part that you have edited: nothing comes into use by itself until you say that the state is good (`evolve keep`) or bring the old one back
(`restore --last-good`). `sisyphus evolve` tells you when it waits for that. The same two states are compared only once.

## How long it takes

The attempts come one after the other, because two at once would slow each other down. To judge one takes about a second more.

| One attempt takes | A whole trial of a saving takes |
|---|---|
| 1 second | a little more than an hour |
| 30 seconds | 19 hours |
| 300 seconds | 7.6 days |

A trial has 14 days. The computer does not have to be on all the time, because the same command goes on where it was. You can change that in
`config/limits.json` with `{"trials": {"max_days": 21}}`, from 1 to 60 days, and it holds for trials that begin afterwards. With 14 days an
attempt may take nine minutes, and with 60 days 37 minutes. After that the change makes room for the next one.

## How sure a decision is

We have played whole trials with made-up versions, 400 for each number, and asked the real gate. How often a task is solved differs from task
to task, and the head of a column is the average of the old version. A number says how many of 100 trials ended with an accept.

| The change | 100% | 98% | 95% | 90% | 80% |
|---|---|---|---|---|---|
| saves 40% of the tokens | 99 | 54 | 43 | 31 | 18 |
| saves 20% of the tokens | 52 | 32 | 21 | 18 | 7 |
| cures the weakness | 89 | 53 | 33 | 31 | 19 |
| changes nothing | 0 | 0 | 0 | 0 | 0 |
| loses 12 of 100 tasks | 0 | not played | 0 | 0 | 0 |

- **A wrong accept** did not happen in 6,400 trials of versions that change nothing, lose 12 points or cure nothing.
- **A good change** that does not pass mostly stays undecided, because 30 open families cannot exclude a loss of ten points when luck takes a few
  attempts. The less sure the harness is of its open tasks, the fewer good changes it can prove.
- **One attempt in a hundred that runs in a circle** no longer takes the proof away: a saving of 40% passes in 61 of 100 trials (before: 2).
- **A saving of 40% that takes 30% more time** was a no in each of 400 trials.

## The rules

They stand in `policy/promotion.json` and are built into the kernel. A file that is damaged, or that is not the one of the kernel, closes
the gate: nothing passes. They belong to Ring 0, so no change of the harness can touch them.

## What it costs

A trial that goes to its end has 2,178 attempts, and 2,286 when it is about a repair. Up to 108 of them are the second look. Two numbers belong to it, and they are not the same.

- **What it will probably cost**: every attempt as much as the largest task in which the weakness was seen. It decides which change comes
  first and whether a saving pays. So a change that only saves tokens is tried when its weakness comes very often, and a repair is tried in
  any case.
- **What is set aside** before the first attempt: every attempt at least 30,000 tokens, an ordinary task, also when the weakness was seen in
  small ones. The tasks of the open suites are larger than many tasks of a person, and an old version that runs into the limit would look
  bad for no reason. An attempt that uses more than its part does not count as solved. What was not used goes back.

Before each attempt the money that is gone is compared with what was set aside. A program says only at its end what it has used, so one attempt
can go over its part. When the others have used less, the trial goes on. When the rest is not enough any more for all attempts that are
left, the trial ends, and the change stays undecided with the numbers as its reason.

A limit of the day has to hold what is set aside: about 65 million tokens. With a model that costs money, the dollars grow in the same
ratio. When it does not fit, the change waits and nothing is begun.
