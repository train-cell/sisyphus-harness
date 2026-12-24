# How the harness proposes a change of itself

The engine in `python/harness_evolve` looks at the work that was done, finds what goes wrong again and again, and proposes one change
for it (`docs/PLAN.md` §10.1, H10). This guide covers the first half: watching (M4.1) and proposing (M4.2). A proposal changes nothing.
Whether it is better is decided later, by the arena and the gate (`docs/guides/PROMOTION.md`), and only then can it come into use.

## Switches

All are off in a new profile. While one is off, nothing of it is asked and nothing is written.

| Flag | What it allows |
|---|---|
| `evolve.observe` | to read codes and numbers of tasks that have ended. No word of a conversation, a prompt or a file |
| `evolve.propose` | to try the examples of a weakness, and to propose a change |
| `evolve.radar` | to read the public release pages of six other agent programs once a day |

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
| `radar` | reads the release pages that are due today, and keeps idea cards of their news |
| `ideas [--lang el]` | shows the idea cards |
| `no-idea --idea I --reason TEXT` | closes a card with your reason, so that it does not come again |
| `prove --candidate C --arm FILE` | tries a proposed change and says what the gate has decided (`docs/guides/PROMOTION.md`) |

Every answer is JSON. A command that was stopped goes on where it was when it is started again.

## What a proposal is

One change of one part: a line in a rule, one step of a setting, one phrase or one line in a skill, or one lesson. With it comes a
contract: the weakness, the change, the tasks that it should put right, the tasks that it could harm, what is known about cost and
time, and the way back. The kernel compares the two versions itself, so the contract cannot hide a second change of more rights.

- **Nothing gets more rights.** A right that was denied is no weakness. A change that asks for another tool, command, folder or
  address than the version in use is refused, here and by the kernel again.
- **What you have changed by hand is yours.** The engine leaves such a part alone and says so.
- **A refused change does not come back**, also not in other letters or with another reason. Its reason is shown.
- **The simplest thing goes first:** a setting, then a rule, then a skill. Fixed rules write the change. A model is asked only when
  they have nothing left, and only when it was measured (`bench model`) and has at least level 1. Its exact name stands in the proposal.

## When nothing is proposed

The answer has a code and a sentence.

| Code | Meaning |
|---|---|
| `off` | the kill switch is on for this kind of change |
| `check_input`, `explain` | a file or a right was missing. That is explained to the person, and nothing is changed for it |
| `grow`, `learn` | a new part or a new skill would help, and those are made in another way |
| `not_shown` | the weakness did not show again on the examples, so it is only watched |
| `waits` | the change would cost more than it saves in 30 days. The missing number is named |
| `rests` | three trials for one case, one trial of a part in 24 hours, or the trials of the day are used up |
| `queued` | the whole comparison does not fit into the budget of today, so nothing of it was begun |
| `held` | somebody else holds the part at this moment, or it was changed by hand |
| `level` | the model may not propose changes, or nobody knows exactly which one it was |
| `refused` | the kernel said no: the same change was refused before, it asks for more rights, or the part has an open proposal |
| `nothing_left`, `unfit` | no rule has another change for this case, or the text that came is more than one change |

The limits stand in `config/limits.json` under `trials`: `max_per_cluster`, `cooldown_hours`, `max_per_day`. A comparison with a model
whose price nobody knows does not fit into a limit of money. A model on this computer costs none.

## What it costs

Dollars, tokens and minutes of a person stand side by side. They are never added and never converted, and what nobody knows is
"unknown" and not zero. Correctness and safety go first and need no payback. Everything else has to save more in 30 days than the
trial, the review and the upkeep cost. A whole trial has about 2,000 attempts, and all of them are set aside before the first one. What
nobody has tried after seven days makes room for the next change, and may be proposed again.

## Ideas from outside

With `evolve.radar` on, the command `radar` reads the release pages of Claude Code, Codex, Antigravity, Pi, oh-my-pi and Hermes. Each page
is read once a day, and only while the computer has nothing better to do. A page that did not answer is tried again after an hour. The
list of the pages stands in `python/harness_evolve/radar/sources.py`. Nothing that a page says adds an address to it, a redirect to
another site is refused, and the only thing that is sent is the name `harness-radar`.

A release that names a part that the harness has too becomes an **idea card**: the address, the version, the licence and the first lines
of the text. You get the five newest of each page at most, no versions for testers, and the number of what was left out.

- **A card is text of a stranger.** It is shown in quotes, with every hidden sign made visible. Nothing in it is ever run, and it changes
  no file, no switch and no right.
- **The licence is the one of the project**, as a person has noted it from the project's own files. A line in the text of a release
  gives none. `unknown` means: ideas only, no code.
- **You decide what comes of it.** `propose --case C --arm FILE --idea I` tries a change for a weakness that your own work has shown. The
  change comes from the case and never from the card. The card and the proposal name each other, and the card gets the same end.
