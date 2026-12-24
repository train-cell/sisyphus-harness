# How the harness proposes a change of itself

The engine in `python/harness_evolve` looks at the work that was done, finds what goes wrong again and again, and proposes one change
for it (`docs/PLAN.md` §10.1, H10). This guide covers the first half: watching (M4.1) and proposing (M4.2). A proposal changes nothing.
Whether it is better is decided later, by the arena and the gate (`docs/guides/PROMOTION.md`), and only then can it come into use.

## Switches

Both are off in a new profile. While one is off, nothing of it is asked and nothing is written.

| Flag | What it allows |
|---|---|
| `evolve.observe` | to read codes and numbers of tasks that have ended. No word of a conversation, a prompt or a file |
| `evolve.propose` | to try the examples of a weakness, and to propose a change |

The kill switch has two more, one for changes of what is there and one for new parts. When its file is damaged, both are off.

## Commands

```bash
python -m harness_evolve <command> --app-home <folder>
```

| Command | What it does |
|---|---|
| `observe` | reads the tasks that have ended since the last time |
| `cases` | what fails again and again, each with its cause |
| `rank` | the cases in the order of their turn, with what a change would save and cost |
| `reproduce --case C --arm FILE` | tries the examples of a case in the arena |
| `propose --case C --arm FILE` | shows the case again, and proposes one change for it |
| `learned` | proposes the lessons that you have taught with your corrections and that wait |
| `prove --candidate C --arm FILE` | tries a proposed change and says what the gate has decided (`docs/guides/PROMOTION.md`) |
| `rollout` | takes every accepted change the next step that is due (`docs/guides/PROMOTION.md`) |
| `drift --arm FILE` | compares all live versions with the last good state when that is due |

Every answer is JSON. A command that was stopped goes on where it was when it is started again.

## What a proposal is

One change of one part: a line in a rule, one step of a setting, one phrase or one line in a skill, or one lesson. With it comes a
contract: the weakness, the change, the tasks that it should put right, the tasks that it could harm, what is known about cost and
time, and the way back. The kernel compares the two versions itself, so the contract cannot hide a second change of more rights.

- **Nothing gets more rights.** A right that was denied is no weakness. A change that asks for another tool, command, folder or
  address than the version in use is refused, here and by the kernel again. The kernel looks at each member of a file: one that it
  does not know counts, and so does one that went, because it can have been the one that protected you.
- **You can read what it asks for.** A new part names its programs, addresses, tools and settings with their places. Long texts,
  secrets and folders of yours are not repeated there. What nobody could look through is refused.
- **What you have changed by hand is yours.** The engine leaves such a part alone and says so.
- **A refused change does not come back**, also not in other letters, with another reason, or as a new part with another name. Its
  reason is shown to you, and a model that writes hears only that it was refused. The same idea in other words, or on top of a
  newer version, is another change: each case has three trials, each part has a day of rest, and the gate decides.
- **The numbers of a proposal** are what the engine expects. The kernel checks what it can: the cost is at least what was used
  already, and nobody can say that a saving was measured. That the change is about something wrong, and so need not pay for
  itself, stays a claim of the engine, and you see it there.
- **The simplest thing goes first:** a setting, then a rule, then a skill. Fixed rules write the change. A model is asked only when
  they have nothing left, and only when it was measured (`bench model`) and has at least level 1. Its exact name stands in the proposal.
  Nobody can prove which version of a model has answered, so the weakest one that was measured in the last 30 days counts.
- **A model that writes is asked once** for a trial. Its answer is kept until the trial has an end, so a stop loses nothing that was
  paid for. When the program was stopped before the answer came, the most that it can have used is charged, and the trial is over.
- **What you have taught stays yours.** The part of a skill with your corrections is not shown to a model that writes, and its
  answer cannot change it. A lesson that you refuse gives the one that it would have replaced its place back.

## When nothing is proposed

The answer has a code and a sentence.

| Code | Meaning |
|---|---|
| `off` | the kill switch is on for this kind of change |
| `check_input`, `explain` | a file or a right was missing. That is explained to the person, and nothing is changed for it |
| `grow`, `learn` | a new part or a new skill would help, and those are made in another way |
| `not_shown` | the weakness did not show again on the examples, so it is only watched |
| `waits` | the change would cost more than it saves in 30 days. The missing number is named |
| `rests` | three trials for one case, one trial of a part in 24 hours, the trials of the day are used up, a month has cost more than it saved, or too many changes failed one after the other |
| `queued` | the whole comparison does not fit into the budget of today, so nothing of it was begun |
| `busy` | somebody else holds the part at this moment, or a change of it waits for a decision |
| `held` | a part with lessons of yours was changed by hand, so it is left alone |
| `level` | the model may not propose changes, or nobody knows exactly which one it was |
| `refused` | the kernel said no: the same change was refused before, it asks for more rights, or the version in use has changed meanwhile |
| `nothing_left` | no rule has another change for this case |
| `unfit` | the text of the model or of the lesson does not fit: more than one change, private data, a new address, other letters than Greek and Latin, or no answer |

The limits stand in `config/limits.json` under `trials`: `max_per_cluster`, `cooldown_hours`, `max_per_day`. A comparison with a model
whose price nobody knows does not fit into a limit of money. A model on this computer costs none.

## What it costs

Dollars, tokens and minutes of a person stand side by side. They are never added and never converted, and what nobody knows is
"unknown" and not zero. Correctness and safety go first and need no payback. Everything else has to save more in 30 days than the
trial, the review and the upkeep cost. A whole trial has about 2,000 attempts, and all of them are set aside before the first one. What
nobody has tried after seven days makes room for the next change, and may be proposed again. None of the cases that the engine finds
today is one of safety, so that lane is empty for now.

A proposal that cannot be read any more, because its row is damaged, is named by the kernel with its state. The others go on, and
you can refuse it, so that its part is free again.

## What it has cost, and what came of it

`evolve costs` shows it, and the kernel works it out from its own records:

- **Spent** is everything that the runs of a trial have used: the model that wrote, the comparison and the critic, also when nothing came
  of it or somebody stopped it.
- **Saved** compares the conversations with the new version and with the old one while both were in use by lot. Only the part of the
  difference that is no chance counts, for each task that the new version has done since. At least four conversations of each are needed.
- **A change that repairs something wrong or unsafe** is shown with a star. It does not have to pay for itself, so the month leaves it out.
- **Tokens and dollars are two measures of the same work.** The result is in dollars when something was paid and every price is known, and
  otherwise in tokens. Work of a model on this computer is shown in tokens.

When the last 30 days, or the time since the last finished month with trials began, have cost more than they saved, **no new trial begins by
itself**. What was begun goes on, and what is in use stays. It ends when you say `evolve go-on`, or when the last 30 days have saved more than
they cost. `evolve go-on CASE` lets one trial through. The first look comes 30 days after the first cost, because the savings of a change come
later than its trial.

Before a trial the engine asks whether it can pay. The cost that it expects is what an attempt of the last trials with the same model has
used; the first time it takes the most that an attempt may use. It leaves out what nobody could notice: more room for learned rules when all
of them have room already, or other words in a skill while `skills.fitting` is off. In the engine dollars, tokens and minutes have a type of
their own each, and only two amounts of the same kind have a sum.
