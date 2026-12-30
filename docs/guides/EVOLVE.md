# How the harness proposes a change of itself

The engine in `python/harness_evolve` looks at the work that was done, finds what goes wrong again and again, and proposes one change
for it (`docs/PLAN.md` §10.1, H10). This guide covers the first half: watching and proposing. A proposal changes nothing.
Whether it is better is decided later, by the arena and the gate (`docs/guides/PROMOTION.md`), and only then can it come into use.

## Switches

All are off in a new profile. While one is off, nothing of it is asked and nothing is written.

| Flag | What it allows |
|---|---|
| `evolve.observe` | to read codes and numbers of tasks that have ended. No word of a conversation, a prompt or a file |
| `evolve.propose` | to try the examples of a weakness, and to propose a change |
| `evolve.homeostasis` | to keep the 30-day accounts of the plugins, and to mark the ones that nobody uses, whenever `plugins review` is called, and each night. The skills have an account of their own, and the night looks at it too ([SKILLS.md](SKILLS.md#the-curator)) |
| `evolve.radar` | to read the public release pages of six other agent programs once a day |

The kill switch has two more, one for changes of what is there and one for new parts. When its file is damaged, both are off.

**No switch takes a change back.** `sisyphus evolve auto off` only means that nothing more comes into use without your yes. A change that is on
trial already goes on in one of five new conversations of its project, and `sisyphus evolve` names it with the command that takes it
back (`sisyphus undo CHANGE`). After `sisyphus evolve off` no new conversation gets it, and those that have it keep it.

## Commands

<!-- check: reason a pattern with placeholders in angle brackets; the real arguments are in the help of the module -->
```bash
.venv/bin/python -m harness_evolve <command> --app-home <folder>
```

You type this in the folder of the checkout; [INSTALL.md](INSTALL.md#what-an-installed-program-does-not-change) has the line for an installed
program. `<folder>` is the home of the harness, `~/.sisyphus` when you have named no other. Its kernel has to run, and `sisyphus evolve` starts it.

| Command | What it does |
|---|---|
| `observe` | reads the tasks that have ended since the last time |
| `cases` | what fails again and again, each with its cause |
| `rank` | the cases in the order of their turn, with what a change would save and cost |
| `reproduce --case C --arm FILE` | tries the examples of a case in the arena |
| `propose --case C --arm FILE` | shows the case again, and proposes one change for it |
| `learned` | proposes the lessons that you have taught with your corrections and that wait. They are collected while `sisyphus learn on` is set, and the command `learn` calls this step for you |
| `radar` | reads the release pages that are due today, and keeps idea cards of their news |
| `ideas [--lang el]` | shows the idea cards |
| `no-idea --idea I --reason TEXT` | closes a card with your reason, so that it does not come again |
| `grow [WORDS]` | makes a new tool for something that is missing (below). A person types `sisyphus grow` |
| `prove --candidate C --arm FILE` | tries a proposed change and says what the gate has decided (`docs/guides/PROMOTION.md`) |
| `flags --arm FILE` | tries which switches of the program help one model, and proposes them together (below) |
| `rollout` | takes every accepted change the next step that is due (`docs/guides/PROMOTION.md`) |
| `drift --arm FILE` | compares all live versions with the last good state when that is due |

**What runs by itself, and what does not.** While the lasting program runs (`sisyphus daemon start`, [AWAY.md](AWAY.md#nightly-work)), it does `observe`,
`learned`, `rollout`, the look at the plugins and `radar` once a night, each only when its switch is on. At the end of the night it does `propose` and `prove` for one
change (below), and a person can begin both at any time.

Every answer is JSON, and `flags --text` writes for a person. A command that was stopped goes on where it was when it is started again.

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
  Nobody can prove which version of a model has answered, so the weakest one that was measured in the last 30 days ([source](../../policy/ability.json)) counts.
- **A model that writes is asked once** for a trial. Its answer is kept until the trial has an end, so a stop loses nothing that was
  paid for. When the program was stopped before the answer came, the most that it can have used is charged, and the trial is over.
- **What you have taught stays yours.** The part of a skill with your corrections is not shown to a model that writes, and its
  answer cannot change it. A lesson that you refuse gives the one that it would have replaced its place back.

## When nothing is proposed

The answer has a code and a sentence.

| Code | Meaning |
|---|---|
| `off` | the kill switch is on for this kind of change |
| `learning_off`, `proposals_off` | the switch that this kind of lesson needs is off: `learning.corrections` for what you have said, `evolve.propose` for a skill from a hard task |
| `check_input`, `explain` | a file or a right was missing. That is explained to the person, and nothing is changed for it |
| `grow`, `learn` | a new part would help (`grow`, below), or a new skill |
| `measure` | in two tasks of 30 days a model read the whole of a long output again and again, because its short form (`context.output_filters`) hid what it needed. No text cures that. The sentence of the night names the form and the command that switches the short forms off for this model, and [the search for switches](#which-switches-help-a-model) can measure it |
| `not_shown` | the weakness did not show again on the examples, so it is only watched |
| `waits` | the change would cost more than it saves in 30 days. The missing number is named |
| `rests` | three trials for one case, one trial of a part in 24 hours (what you have taught does not wait for the next day), the trials of the day are used up, a month has cost more than it saved, or too many changes failed one after the other |
| `queued` | the whole comparison does not fit into the budget of today, so nothing of it was begun |
| `busy` | somebody else holds the part at this moment, or a change of it waits for a decision |
| `held` | a part with lessons of yours was changed by hand, so it is left alone |
| `level` | the model may not propose changes, or nobody knows exactly which one it was |
| `refused` | the kernel said no: the same change was refused before, it asks for more rights, or the version in use has changed meanwhile |
| `nothing_left` | no rule has another change for this case |
| `nothing_found` | a search has ended without a better set of switches |
| `unfit` | the text of the model or of the lesson does not fit: more than one change, private data, a new address, other letters than Greek and Latin, or no answer |

The limits stand in `config/limits.json` under `trials`: `max_per_cluster`, `cooldown_hours`, `max_per_day` and `max_days`. A comparison with a model
whose price nobody knows does not fit into a limit of money. A model on this computer costs none.

## What the harness tries at night

<!-- check: help it switches parts on, and starts a program that stays -->
```bash
sisyphus evolve on      # once: the switches `evolve.observe` and `evolve.propose`, and the one for new parts
sisyphus daemon start   # the lasting program does the rest, each night
```

Nobody types a case or a candidate. At the end of the nightly work ([AWAY.md](AWAY.md)) the engine does the next right thing for **one** change, as
far as it goes:

1. a proof that was stopped goes on, with every attempt that it has already;
2. else a proposal that waits is proven, the oldest first, wherever it comes from: a change of a part, a tool that `grow` has made, or a tool pack
   that you have brought (`plugin add`). One that cannot be tried keeps no other one back: nothing is set aside for its trial, its time is over, or
   the switches of the tools are off. The night names the reason;
3. else the first case of the ranking for which a change is known is shown once more, with every part that is in use now. One change for it is
   proposed, and it is proven.

One night brings one new change at most, and two nights at once are not possible in one home. While a change for a weakness is on its way, also when it
waits for your yes, no second one is tried for the same weakness. The limits of the section above stay as they are.

**With what it works.** The arm is this harness with the model in which the weakness was seen, with your switches, and in a home of its own for
each attempt. The critic is another model that was measured (`bench model`, level 1 or more). When there is no other one, the same model
judges, and the night says so. When none was measured, nothing begins. A [job on offer](#a-job-for-what-you-ask-again-and-again) has words of yours in it, so its critic can be another one.

**A model that costs money** or is not on this computer is never asked at night. For that there is a yes of its own with an amount:
`sisyphus flags set trust.night_dollars 20` is for 30 days ([`night.py`](../../python/harness_evolve/night/night.py)) and for all changes together. Only you can set it, and the whole trial has to fit into what is left
of it before it begins, together with what showing the weakness has cost and with what its critic may cost. A critic that costs money gets a twentieth
of the amount for each question, two questions at most for one proof in a night, and counts with all of that, also when the model that works is free.
`config/limits.json` has to allow it too. When nobody knows what a trial would cost, or what a night of the last month has cost (its record does not
read, or a step of it was cut off), nothing that costs money begins, and the night names the file. A record that does not read is never written over:
it stays beside the new one as `<day>.damaged-<number>.json`. A record that somebody has deleted cannot be seen, so its dollars are not counted.

**A server that wants a key.** Each attempt has an empty home and a kernel of its own. The key gets there only through the keychain of macOS, with a
release build of the kernel (`docs/guides/ARENA.md`, "The key"). Where it does not, the model is left out with that reason before any attempt.

**You need not wait for the night.** `evolve prove CHANGE` does the same for one change, now: the same engine, models and limits. It shows
what is set aside for the trial and asks you. Then it says how many attempts it has made, and Ctrl-C stops it. Nothing is lost: the same command goes on where it
was, and so does the next night. A month that did not pay does not hold it back, because you have asked for it. `evolve` and `evolve show CHANGE` say of
each open change whether something is set aside for its trial. One that has nothing cannot be tried by anybody, so take it back (`undo CHANGE`).

**What has to be there** is asked first, and what is missing is one sentence: the switch, a model that answers, a measured critic, the
generator of the unseen tasks (it comes with the program), 5 GB on the disk ([`night.py`](../../python/harness_evolve/night/night.py)), no pause after a month that did not pay, no brake after changes
that failed one after the other. In that pause only what you have asked for goes on (`evolve go-on CASE`), and while the brake holds nothing does
(`evolve release all`). The private and the sealed tasks are made in your own home, new ones for each batch.

**What comes of it.** Nothing of it is in use while automatic promotion is off, and it is off until you switch it on. What the gate has
accepted waits for your yes (`evolve show`, `evolve approve`). `daemon status` and `history --nights` say what was tried, how long it took and what it used.
The record is `$APP_HOME/evals/nights/<day>.json`. It has codes, numbers and one sentence, and no word of a conversation.

You go first: a run of yours stops the proof within seconds, and it goes on at a later look. So does a server of the model that goes away: the attempt
that it leaves in the middle is made again and counts against nobody. When a server is there and answers only with errors, the proof stops after three
such attempts in a row, and each later look tries one more. These few stay in the numbers as attempts that failed. A version that cannot be read is an
error of the attempt too, and never a task that was done without it.

Your no counts in the middle too. `evolve off`, or fewer dollars in `trust.night_dollars`, ends the proof within seconds, and nothing else is begun.

A night belongs to the day on which it begins, also after midnight, and the hour that comes twice in October makes no second one.

The lasting program starts two commands for it, and you can do the same:

<!-- check: reason a pattern with placeholders in angle brackets; it needs a home with a kernel that runs -->
```bash
.venv/bin/python -m harness_evolve night --app-home <folder> --night 2026-12-27 --look          # is there anything to do? asks no model
.venv/bin/python -m harness_evolve night --app-home <folder> --night 2026-12-27 --hands FILE    # does it
```

`FILE` has `hands`, one for each model: `model`, `arm` (`docs/guides/ARENA.md`, with `{part}`), `server` (`host` and `port`, or null), `critic`
(`command`, `model`, `most_usd`, the most that one question to it may cost, or null when it is free, and `is_here`, whether it works on this computer), `judges` (the other
measured models in the same form, for a change that the critic may not read) and `prices`; and `without`, why there are not more of them. `packages/cli/src/daemon/night-hands.ts` makes it from your settings.

## A new tool for what is missing

<!-- check: help it needs a measured model that writes the tool, and asks it -->
```bash
sisyphus grow                            # for the tool that was missing most often
sisyphus grow count the lines            # for what you need, in your own words
sisyphus grow --model here/large count   # another model than the one that you work with
```

`/grow` on the screen is the same command, and the page "What was missing" of the Studio (`/learn/gaps`) has a field and a button for it, with
the steps and a stop. It needs the switches `evolve.observe` and `evolve.propose`, and the one for new parts (`sisyphus evolve on` sets
them). The model that you work with writes the tool. It must have shown before that it can do large changes (`bench model`, level 2). It gets
the wish and our rules, no tool and nothing of your project, and 30,000 tokens for one answer ([source](../../python/harness_evolve/grow/grow.py)). A model that costs money or is not on this computer
needs `--yes`, and `--max-cost` sets the most that one answer may cost. On the page such a model is refused, with the command for the terminal.
A model of your own server that has a price of zero needs none. An answer that was cut off or is empty makes no tool, and the reason is said. Whoever
stops the work, on the page or with Ctrl-C, stops the question to the model too.
With `--writer FILE` a program of your own asks the model; `sisyphus grow --help` shows what stands in that file.

The local API has the same work as a route, `POST /api/v1/evolve/grow`: it answers at once, and the list of what was missing says how far the tool is. A page may not
name a program for this computer to start, so the model is the one that you work with, and `--writer` is for the terminal alone. `GET /api/v1/evolve/candidates/:id/bundle` gives what the engine has found
out about an accepted change of the program (its `REPORT.md`), and whether that still holds. The page of the change shows both. The table in [API.md](API.md) says so for each route.

1. **What opens it.** The same tool was missing in two independent tasks of the last 30 days, or you ask for it. When you have done the same
   work three times by hand and no tool is missing, a skill is enough for that, and the command says so. At the same time of the day it can be a
   job ([below](#a-job-for-what-you-ask-again-and-again)).
2. **It looks first.** Tools, skills, plugins (also the ones that you have turned off or that were put away), commands, switches and guides.
   What answers the wish is named with the command that helps, and nothing is made. One word that only stands in a description is no answer.
   When it is not what you mean, `grow --new WORDS` goes on. The commands and most switches have a Greek sentence for this look
   (`packages/cli/src/grow/greek.ts`); one without it is found by English words only.
3. **What it does not do.** A wish about a part of the program itself (its kernel, its guards, its ledger, its limits) is refused, and so is
   one with something private in it, because the words go to a model. A language of code that the program does not support takes a change of the
   program.
4. **What the model writes, and what it does not.** It writes the program, the description of the tools and the cases. The manifest, the rights
   and the limits are ours: one right, to run its own file in the sandbox, without a network and without files. An answer that does not fit
   is refused and never repaired.
5. **The cases.** At least twelve inputs with their right answers, and at least ten different wrong ones with at least five kinds of mistakes. A wrong
   input that says its code itself does not count, because a program can repeat it without looking. Ours are added to them, and the model does not see them before: for each tool a missing argument, a wrong type, a text that is too long, a member
   that nobody knows, another tool, a name with a Greek letter that looks the same, and others. The kernel runs all of them in the sandbox.
6. **What you get** is a change that waits, and it says in words what the tool may do, what it costs and that the same model wrote its
   examples. It is not in use. The trial (`prove`) makes a task of each of the first twelve right cases, and the old version has no tool for
   them. When they go right without it too, the tool is not needed and is rejected. The trial compares everything else as well, and then you
   decide (`docs/guides/PROMOTION.md`). The night begins that trial like every other one ("What the harness tries at night"), or you do:
   `evolve prove CHANGE`. A run has the tools of a pack only with the switches `tools.grown` and `tools.deferral` on, so with one of them off no
   trial begins, and the night says which one.

The model has written the right cases together with the tool. They show that the tool does what the model says, and not that this is what
you meant, so read them before you say yes. When you stop the command, nothing is lost: the same command goes on where it was. The model is
asked a second time only when its answer was not there yet. A tool that has failed can be tried again after 24 hours, three times in all
([source](../../python/harness_evolve/grow/words.py)).

What you have typed goes to the model and is written down nowhere: the contract only says that you have asked for a tool.

A tool that is in use can go to somebody else: `sisyphus plugin bundle NAME --to FOLDER --license MIT` writes it into a folder
([HUB.md](HUB.md#give-your-setup-to-somebody)). One that was grown before 2026-12-30 goes as well, although its `organ.json` says that it has no file.
A newer version of such an old one is refused as a change of it (`/files: gone`): give the new one another ID, as the refusal says.

## A job for what you ask again and again

<!-- check: help it needs the record of some days -->
```bash
sisyphus grow --job                          # offers a job, when there is a habit
sisyphus cron task --offer automation-grow-… # makes the job after your yes; `cron` shows the name
```

When you ask for the same thing every morning, a job can do it. `grow` without words looks for such a habit too, when no tool is missing, and in
the morning the night says once how many there are, without their words.
No model writes anything of it, so it costs no question to one.

1. **What a habit is.** You asked for it in the same words, letter by letter, in the same project, as the first thing of a conversation, and it
   ended well: on at least three different days of the last 30, within 90 minutes of the clock, and on at least two thirds of all days
   on which you asked for it. The last time is at most eight days ago. Between 23:00 and 06:00 nothing is offered. The numbers and their reasons stand in
   one place ([source](../../python/harness_evolve/grow/routine.py)). It reads the record of your runs that is there already, and watches nothing more. What a
   helper, a job, a trial or a program has asked for is no habit of yours.
2. **What the job is.** Your words, as you typed them. The time in the middle, on the clock of this computer, so summer time moves nothing. The days
   that you asked on, or every working day, or every day. When none of your runs changed anything, it only reads. Else it works in a copy of the
   last commit, and its changes wait for you. It gets the kinds of tools, the places, the providers and the limits that **every** one of
   those runs had, never more, and no network, server, page or other job.
3. **What is not offered.** A work that a job does already, also a paused one. One that you have said no to, or that did not stay: it does not come again, also not
   with other capitals or at another time. Words with something private in them (an address, a key, a home folder), with `#noai`, with signs that
   nobody sees, about a part of the program itself, or longer than 1,000 letters ([source](../../python/harness_evolve/grow/job.py)). The reason is said, and `cron task` makes the job without an offer.
4. **What you get** is a change that waits like every other one, here and on the page of what was learned in the Studio. It is a text: its program is ours,
   the same in every such part ([source](../../templates/jobs/entry.mjs)), and only says when the job comes and what it may do. The kit asks it more than twenty wrong questions, and
   the trial asks a model with and without it. The trial shows that the offer tells the truth about itself and spoils nothing. Whether the job is worth having,
   only you know.
5. **Your yes to the change makes an offer and no job.** `cron` lists it with its time, its rights and the command that takes it. `cron task --offer NAME` shows
   your project, the model, the limits and the next moments, and the job begins with your yes there. `plugin off NAME` takes the offer away; a job that you
   have made stays yours, and `cron pause` stops it.

Your words are not shown to the model of the trial. The critic reads them, as it reads every change. **What your runs had to keep on this computer stays here then too:**
a critic away from this computer gets such a job only when every run of it was allowed to send your words to the same provider. Otherwise the most able measured
model on this computer judges it. When there is none, the trial waits before its first attempt, and the night and `evolve prove` say so with the way on: let a model here be measured
(`bench model`), or make the job yourself (`cron task`). The command that asks the critic looks once more before it sends anything
([source](../../packages/cli/src/work/kept-words.ts)).
What this cannot see: a habit in other words each day, one between whose days more than 200 other runs of the project lie ([source](../../crates/harness-ledger/src/observe/kin.rs)),
and a name in your words that no rule knows.

## Which switches help a model

What helps one model can hurt another one, so switches belong to a model. `evolve switches` finds out which ones help, by trying:

<!-- check: help each of these needs a model, and the last two can take a night -->
```bash
sisyphus evolve switches --look                      # the model that you work with, and only the answer
sisyphus evolve switches ollama/qwen3:8b             # another one, and the best set is proposed
sisyphus evolve switches --only tools.deferral       # one switch: the shortest search
```

It shows the model and the most that the search may use, and begins after your yes. It can take a night and a day. Ctrl-C stops it, and the same
command goes on where it was. Only the attempt that was cut off is made again, and it counts with the most that it could have used. The arm is this program itself, with your model and your settings, in an empty home for each task, made
in the same way as for the trials of the night ([source](../../packages/cli/src/history/switches.ts)). The night begins no search like this one by itself, because it would use all of your
computer for a question that nobody has asked. `evolve.propose` has to be on (`evolve on`).

The tasks are the open ones of `evals/dev`, or those of `--tasks FOLDER`; at least five kinds of them are needed. For an arm of your own,
from a checkout: `.venv/bin/python -m harness_evolve flags --app-home <folder> --arm FILE`. It is a program that does one task with
`--parts {part}`, as for `prove` (`docs/guides/PROMOTION.md`), and its `model_id` is the exact name of the model.

1. Every switch is off, and each task is done three times. That shows what a task usually needs.
2. Each switch is tried alone, in an order that nobody chooses (`--seed` of the engine gives another one). One that does nothing without another
   one is tried together with it.
3. Then two at a time, but none that did harm alone and none that is known to have changed nothing.
4. Those that helped are taken away one after the other. One stays only when it is worse without it.
5. The set that is left is compared with what is switched on for this model now. A switch that was not tried stands in the set as it
   does now, so what is proposed is exactly what was measured.

In every comparison the first set runs twice, and all of them take turns. A difference counts only when it is larger than the one
between runs of the same set, and a saving below 5 % does not count ([source](../../python/harness_evolve/flaglab/compared.py)). This is a search on a few tasks and no proof. A better set becomes one proposed
change, and the gate tries it on hundreds of tasks that nobody has seen, like every other change.

| Word | Meaning |
|---|---|
| helps | a solved task needs fewer tokens, and no task was lost for it |
| solves more tasks | but it saves nothing. Whether that is worth it, you decide |
| no difference | not more than two runs of the same differ |
| harms | it loses tasks, or it needs more tokens for the same. This is a careful word: with one switch in a comparison chance alone gives it in 4 to 9 of 100 cases |
| never changed anything | it was on, and it had nothing to do in any run. The program itself says that at the end of each run, and when one run did not say it, no switch gets this word |
| no room in the budget | it was not tried |
| you have decided | there is a row of yours for exactly this model. Nobody tries another setting, and nobody tries a switch that needs one which you have switched off |

**The budget** is `--tokens` (10 million), `--minutes` (480), and `--max-cost`, which a model that costs money or is not on this computer needs ([source](../../packages/cli/src/history/switches.ts)). Its price has to stand in `config/models.json`. It is set aside in the kernel before the first
run, together with the comparison that the gate will need; with `--look` nothing is proposed, and only the search is set
aside. A comparison begins only when all of it fits, and there has to be room for the ones that must come after it: for one switch that is nine times
all tasks, three times each, after the first measurement. Before each attempt the lab asks again: none begins that could go over the tokens or the money.
Only the time can end a little later, because an attempt that has begun is not cut off. An attempt that was killed counts as the largest that a
task may use, also in money. When nobody knows the price of a paid model, the search ends after three attempts (`ERR_PRICE`). A trial like this one takes its turn like the others: one a day for a model, none while a month has cost
more than it saved, and none while the computer has other work. With 16 switches the first comparison alone is 18 times all tasks, three times each.
`--only a,b` tries fewer of them.

**What it finds** stands in a part of its own, `flags.for-…`, and never in your settings. Your own word for this model goes before it, and it
goes before your word for all models. `flags` in the command line shows it as "measured". It comes into use and goes back like every other change.

**What is not tried:** switches that only you decide about (`trust.*`, `record.*`, `voice.*`, `learning.*`, `evolve.*`, `gateway.*`, hooks), those that bring other agents or models
into a task (`orchestration.*`), the cache of the provider, which changes the price of a token and not their number, settings that are a number,
`tokenizer.calibrated`, because each task of the lab begins in an empty home, so there is nothing to learn from,
and `context.kept_summary`, because no task of the lab goes on with the conversation of another one.

How sure is it? Searches with six switches against a truth that was made up, 60 of each kind, with 14 tasks. "Noise" is how much two attempts of the same task differ:

| Truth | Noise 20 % | Noise 50 % |
|---|---|---|
| nothing helps | found something: 0 | 0 |
| one saves 35 % | found it: 60 | 59 |
| one saves 20 % | 60 | 27 |
| one saves 10 % | 42 | 1 |
| two save 35 %, but only together | 57 | 50 |
| one saves 35 % and loses one of the tasks | 0 | 0 |

## Counting tokens

Before each request the program has to know how full the window of the model is. When the tokenizer file of the model is here, it counts
with it. Without one it guesses from the letters. In our tests that guess was wrong by 30 percent for a newer kind of tokenizer and by 3 percent for
an older one. Its limit is kept high on purpose, so a conversation is made shorter earlier than it needs to be.

After each request the provider, or the server on this computer, says how many tokens it really had. From these numbers a better count is
learned (`docs/PLAN.md` §11.5, H6):

1. **What is kept:** one row for each request in the table `token_pairs`: the model with its version and quantization, the guess for five
   kinds of text (Greek, English, code, mixed, tools), the limit of that guess, the number of the provider, the window, and the time. No text,
   no digest of one, and no name of a run or a conversation. A model keeps its newest 500 rows ([source](../../crates/harness-ledger/src/token_pairs.rs)). A request with a picture, one that was cut
   off, and one whose number cannot be true leave none.
2. **What is learned:** a factor for each kind of text, from 0.25 to 4. Three of four rows make the factors and the fourth judges them. They
   count only with at least 40 different requests on at least 8 different days (or 200 requests), when the error on the judging rows is below 2 % and
   smaller than before, and when none of those rows is above the new limit
   ([source](../../crates/harness-tokenizer/src/growth/mod.rs)).
3. **When it ends:** when the newest 40 requests do not fit any more ([source](../../crates/harness-tokenizer/src/growth/mod.rs)), for example because another tokenizer stands behind the same name, or
   when the provider refuses a request that would have had room. Then the plain guess counts again at once, and learning begins anew.
4. **What it is used for:** only for the question how full the window is. What a request may cost and what is reserved for it stay the limits
   for the worst case, and nothing that was learned makes them smaller.

It is off until you switch it on. The flag lab does not try it: each of its tasks begins in an empty home, so there is nothing to learn from.

<!-- check: help the second names a model of yours -->
```bash
sisyphus models tokens                                                # what was learned, and whether it would have helped
sisyphus flags set tokenizer.calibrated on --model PROVIDER/MODEL     # count with it from the next run on
```

The page of the context (`web`, then Settings, Context and tokenizer) measures the same with one press.

`models tokens` also says how often in the last 30 days the plain guess was in the way: it was wrong by more than 10 % in a request that filled
more than 80 % of the window, a request was refused as too long, or a conversation was made shorter although more than 10 % less was in the
window than the guess said. When that is above zero and the switch is off, `doctor` says it in one line ([source](../../crates/harness-tokenizer/src/growth/worth.rs)). Nothing is switched on by it.

How good it is depends on what the rows have shown. In our tests the error was 1.5 percent on texts like the ones before. When another project
began, with texts like none before, its first requests were counted worse, and after 1 to 40 of them the correction ended and the plain
guess counted again. Until then the limit can be too low for such a text. A request that the provider refuses for it ends its run, and the correction too.

What it cannot do: a model that makes more than twice as many tokens as the guess is never corrected. A provider that always reports the same
wrong factor is believed, because nobody else counts; it only makes the count less useful, and a refused request ends it. For letters that the
rows have never shown, such as another alphabet or a long line of random letters, the limit goes back towards the plain one, which is a careful
limit and no promise.

## What it costs

Dollars, tokens and minutes of a person stand side by side. They are never added and never converted, and what nobody knows is
"unknown" and not zero. Correctness and safety go first and need no payback. Everything else has to save more in 30 days ([source](../../crates/harness-ledger/src/evolution/economics.rs)) than the
trial, the review and the upkeep cost. A whole trial has about 2,200 attempts, and all of them are set aside before the first one. What
nobody has tried after 14 days (`max_days`, [the default](../../crates/harness-guards/src/limits.rs)) makes room for the next change, and may be proposed again. At the end of a trial the rest of what was set aside is free again. Only when
nobody went on with a trial for more than 30 days ([source](../../crates/harness-ledger/src/retention.rs)), nobody can give the rest back, and all of it stays in the books of the day on which it was set aside.
The limits of the day and of the month do not count it any more. `evolve costs` does, as spent, and new trials can pause because of it until you say `evolve go-on`. None of the cases that the engine finds
today is one of safety, so that lane is empty for now.

A proposal that cannot be read any more, because its row is damaged, is named by the kernel with its state. The others go on, and
you can refuse it, so that its part is free again.

## What it has cost, and what came of it

`evolve costs` shows it, and the kernel works it out from its own records:

- **Spent** is everything that the runs of a trial have used: the model that wrote, the comparison and the critic, also when nothing came
  of it or somebody stopped it. The month counts the same, and each run once.
- **Saved** compares the conversations with the new version and with the old one while both were in use by lot. Only the part of the
  difference that is no chance counts, for each task that ended well with the new version at work. A task that failed has saved nothing, and
  neither has one in which the part was not used. At least four conversations of each are needed. It stops when the change goes out of use.
  A conversation whose numbers are damaged is left out, and `doctor` names it.
- **A change that repairs something wrong or unsafe** is shown with a star. It does not have to pay for itself, so the month leaves it out.
  The engine cannot just say so: the kernel has to know two tasks that went wrong in this way, or that you have taught it.
- **The tries of a lesson** (each lesson that you teach is tried twice before you see it) stand in lines of their own, with what they have
  used in the last 30 days ([source](../../crates/harness-ledger/src/evolution/economics.rs)). A lesson repairs something wrong, so no month counts them. The kernel does not know which try belongs to which
  lesson, so this is one sum for all of them.
- **Tokens and dollars are two measures of the same work.** The result is in dollars when something was paid and every price is known.
  When a price is missing, dollars that are lost for certain are still a loss. Otherwise the result is in tokens. Work of a model on this
  computer is shown in tokens. Work whose price nobody knows says so, and does not look free.

When the last 30 days ([source](../../crates/harness-ledger/src/evolution/economics.rs)), or the time since the last finished month with trials began, have cost more than they saved, **no new trial begins by
itself**. One of the two is enough. What was begun goes on, and what is in use stays. It ends when you say `evolve go-on`. That shows what
it would let begin and asks you first. Where nobody sits it needs `--yes`: without it nothing begins, and it ends with 3 ([source](../../packages/cli/src/exit.ts)). By itself the pause ends
only when the last 30 days ([source](../../crates/harness-ledger/src/evolution/economics.rs)) have saved more than they cost and the other month has not cost more than it saved.
What was spent up to your word does not count again. When the record of the pause is damaged, `doctor` says so, and `evolve go-on` ends it all
the same. `evolve go-on CASE` is for the next trial of this case, and asks in the same way: it is let through, and the word is used up. The first look comes 30 days ([source](../../crates/harness-ledger/src/evolution/economics.rs)) after the first cost, because the savings of a change come
later than its trial.

Before a trial the engine asks whether it can pay. The cost that it expects is what an attempt of the last trials with the same model has
used; the first time it takes the largest task in which the weakness was seen. What is set aside is more: room for an ordinary task in each
attempt. It leaves out what nobody could notice: more room for learned rules when all of them have room already, or other words in a skill
while `skills.fitting` is off. In the engine dollars, tokens and minutes have a type of their own each, and only two amounts of the same
kind have a sum.

## Ideas from outside

With `evolve.radar` on, the command `radar` reads the release pages of Claude Code, Codex, Antigravity, Pi, oh-my-pi and Hermes. Each page
is read once a day, and only while the computer has nothing better to do. A page that did not answer is tried again after an hour. The
list of the pages stands in `python/harness_evolve/radar/sources.py`. Nothing that a page says adds an address to it, a redirect to
another site is refused, and the only thing that is sent is the name `harness-radar`. In the network of a company the radar takes the proxy
and the certificates of [`config/network.json`](PROVIDERS.md#behind-the-proxy-of-a-company) too.

A release that names a part that the harness has too becomes an **idea card**: the address, the version, the licence and the first lines
of the text. You get the five newest of each page at most, no versions for testers, and the number of what was left out.

- **A card is text of a stranger.** It is shown in quotes, with every hidden sign made visible. Nothing in it is ever run, and it changes
  no file, no switch and no right.
- **The licence is the one of the project**, as a person has noted it from the project's own files. A line in the text of a release
  gives none. `unknown` means: ideas only, no code.
- **You decide what comes of it.** `propose --case C --arm FILE --idea I` tries a change for a weakness that your own work has shown. The
  change comes from the case and never from the card. The card and the proposal name each other, and the card gets the same end.

## Fine-tuning

Fine-tuning is not built. It stays outside autonomous execution. A proposal needs a repeated weakness on at least 20 independent tasks after cheaper alternatives have been tested ([the boundary in the plan](../PLAN.md), Appendix H10).
