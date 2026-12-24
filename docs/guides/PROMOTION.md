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

`FILE` of `--arm` is one arm (`docs/guides/ARENA.md`) whose command has `{part}` in it: the folder with the files of one version. The
critic is a program as a JSON list of words, for example `["harness", "evolve", "critic", "--model", "local/large"]`.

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
| 3 | the critic | reads both versions | it finds a reason against the new one |
| 4 | private tasks | 80 families that nobody has seen, five times | it is worse there, or its gain is not there |
| 5 | sealed tasks | a batch of its own | anything breaks |

What is cheap comes first, and the first no ends the trial. A stop between two attempts is always possible: the owner rejects the
change, switches changes off, or the time of the trial is over. The same command goes on where it was, also after a kill.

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

A lesson that you have taught with a correction is not compared. It has one example, and one example proves nothing. You read its lines
and decide.

## The rules

They stand in `policy/promotion.json` and are built into the kernel. A file that is damaged, or that is not the one of the kernel, closes
the gate: nothing passes. They belong to Ring 0, so no change of the harness can touch them.

## What it costs

A trial that goes to its end has about 2,000 attempts. Two numbers belong to it, and they are not the same.

- **What it will probably cost**: every attempt as much as the largest task in which the weakness was seen. It decides which change comes
  first and whether a saving pays. So a change that only saves tokens is tried when its weakness comes very often, and a repair is tried in
  any case.
- **What is set aside** before the first attempt: every attempt at least 30,000 tokens, an ordinary task, also when the weakness was seen in
  small ones. The tasks of the open suites are larger than many tasks of a person, and an old version that runs into the limit would look
  bad for no reason. No attempt gets more than its part. What was not used goes back.

A limit of the day has to hold what is set aside: about 60 million tokens. With a model that costs money, the dollars grow in the same
ratio. When it does not fit, the change waits and nothing is begun.
