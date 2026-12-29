# Scheduled jobs

A job is work that starts by itself: at fixed times, once at a moment, or when something happens. This guide says what a job does and
what it does not do. The code is `packages/cron`; the kernel keeps the jobs, their plan and their history.

The lasting program runs the scheduler: after `sisyphus daemon start` the jobs start by themselves, each with a worker program of its own, and
without it nothing starts. The WhatsApp channel keeps the reminders and the briefing of the owner as jobs ([WHATSAPP.md](WHATSAPP.md)), and
`sisyphus gateway` only makes jobs due that exist already.

## Make a job

<!-- check: reason a fragment of the package's own code, with names that come from the package; it does not run alone -->
```ts
const service = new CronService({ call: client.call.bind(client), clock: new SystemClock(), onChange: () => scheduler.wake() });
const proposal = service.propose({
  name: "χάπια",
  text: "κάθε Δευτέρα στις 9",
  timezone: "Europe/Athens",
  does: { format: "cron_blueprint/1", kind: "remind", text: "Πάρε τα χάπια" },
  delivery_channel: "chat-1",
});
// proposal.schedule: "κάθε Δευτέρα στις 09:00"
// proposal.next: ["2026-12-28 09:00", "2027-01-04 09:00", "2027-01-11 09:00"]
await service.save(proposal);
```

`propose` saves nothing. It shows the schedule as a sentence, the next three moments that will really run, and notes on everything that
was guessed. `save` is the yes to exactly that: when the next moments are not the shown ones any more, it refuses with
`ERR_CRON_PROPOSAL_OLD`, and the proposal has to be looked at again.

A name is one line of 1 to 64 characters ([source](../../packages/cron/src/service.ts)), without control characters or invisible ones, and no two jobs share one. Two ways to write the
same accented letter are the same name. The kernel decides this for everybody who registers a job; the service only says it earlier.

There are three kinds of work:

| Kind | What happens |
|---|---|
| `remind` | The text is sent as it is. No model runs |
| `task` | A separate worker runs a task contract with a pinned model, limits for tokens and cost, and a deadline |
| `person_command` | A separate worker runs one command of the person. No model is asked, and none can propose or offer such a job |

A task or a command runs in mode `plan` (it reads and changes nothing) or `worktree` (it works in a copy of the last commit). Its changes come back
as a patch that waits for a person. A job never merges anything, and it never starts or changes other jobs. The host says where the copies
lie (`new Worktrees(folder)`): outside of the app home, because the kernel refuses a run in it.

What a task may do is said twice, and both count. The task contract says the mode, the kinds of tools, the folders and the limits. The
`permissions` of the job are a second limit, which stands in the row of the job: **the kernel refuses a run of the job, and every helper of that
run, whatever the row does not name, and nobody is asked about it.** They can only make the contract narrower. Without a word of yours the job
gets exactly what its description needs (`rightsOf` in `packages/cron/src/rights.ts`), and you see that list before your yes. The network is never
in it by itself: a job that needs a host names it. Every answer of the kernel about a job has `permissions_applied: true`.

Only the job works in its conversation. A run of yours there would belong to no job, and the kernel would refuse it every tool, so `run --session` and
`fork` say that at once and begin nothing. `cron history JOB` shows what the job has said, and a new conversation is the place for more.

A model can propose a job with the tool `schedule`, when you have switched it on (`flags set tools.schedule on`). The proposal is a question that
waits for you, at most for a day and never longer than until its first moment, also when the conversation is over. `approve CODE` shows the whole
task, its next moments, its rights, its limits for one time and the commands that check it, and only your yes makes it a job. It never has more
rights, tokens or money than the run that proposes it, and a job never proposes a job. From your phone you can say yes to a reminder, and no to
everything. A job that works by itself needs your yes at the computer, because the phone shows only the beginning of what it does.

## When a job runs

`cron add`, `cron task`, `cron command` and the page "Scheduled jobs" take the same three forms of WHEN:

| Form | Example |
|---|---|
| words, in Greek or in English | `"κάθε Δευτέρα στις 9"`, `"every weekday at 8:30"`, `"in 20 minutes"` |
| the five fields of cron: minute, hour, day, month, weekday | `"0 9 * * 1-5"` |
| the name of an event | `"when calendar_changed happens"`, `"όταν συμβεί calendar_changed"` |

A signed webhook brings an event ([GATEWAYS.md](GATEWAYS.md#webhooks)). Such a job has no next moment, so the proposal says "each time it happens"
and with which command somebody may send it. A name has small Latin letters, digits and `_`. `gateway hooks` says which jobs a sender starts.
"When monday comes", "when sunset comes" and "each time it happens" are no events, because nobody sends one with such a name: you are asked for a time. When an event of
yours has the name of a time, write it in quotation marks: `'when "monday" happens'`.

## Ready jobs

Three jobs come with the program, as words to begin with. None of them is there by itself: `cron task --ready NAME` shows it with your project, your model
and your limits, and only your yes makes it a job. All three run in mode `plan`, so they read and answer and change nothing.

| Name | When | What it tells you |
|---|---|---|
| `what-changed` | every day at 8 | what the commits of the last 24 hours have changed, and what looks unfinished |
| `left-open` | every Friday at 16:00 | the ten TODOs, FIXMEs and skipped tests that matter most |
| `old-texts` | every Monday at 9 | which sentences of the README and the guides are not true any more |

`cron task "every sunday at 7" --ready left-open` takes another time. The words are in `defaults/cron`, in English and in Greek, and you get those of
your language.

## Offered jobs

`cron` lists under your jobs what the harness offers as one. Nothing runs from an offer. Two kinds of them are there:

- **One that you have earned by habit.** You asked for the same thing at about the same time, so `grow --job` has made an offer of it
  ([EVOLVE.md](EVOLVE.md#a-job-for-what-you-ask-again-and-again)). It has a time and rights of its own, and `cron task --offer NAME` makes the job after a yes that shows its next moments.
  It takes the folder of its project by itself, and your model of now. `--model`, `--check`, `--name`, `--channel` and lower limits are yours to choose, and a WHEN of
  yours counts before its own. What it does and may do is fixed: with `--mode`, `--scope`, `--tools`, `--deadline` or a GOAL it is refused. A model that your runs
  of this work kept their words from is refused too. When you have taken it, it is listed no more.
- **A blueprint of a plugin.** It has no schedule, and no command takes it: make a job of your own with `cron add` or `cron task`.

In the store the first kind is a `blueprint.json` of the format `cron_offer/1`. It has no folder, no model and no checks in it: the folder is private, and the others
belong to the moment of your yes. The format counts only in a part that the harness has made itself. In a plugin of somebody else it is no offer: the list says so in its
place and shows none of its words, and `plugin look` and `plugin add` refuse it (`ERR_ONLY_OURS`).

## A command without a model

`cron command WHEN -- COMMAND` makes a job that runs one command at its times and asks no model. It costs nothing, and its end stands in the history:

<!-- check: reason JOB is yours, and the lasting program has to be there at that time -->
```console
$ sisyphus cron command "every day at 7" -- "git log --oneline --since=yesterday | head -20"
$ sisyphus cron history JOB
2026-12-29 07:00  done  [exit 0, 0.1 s] 1c2f0aa Repair the clock
```

- **After `--`, one word in quotes is a whole line for the shell.** Several words are one program with its arguments, and a space inside a word
  stays inside it.
- **It runs as a command that you type with `!`**: in the sandbox, without the network, and under your rules ([CLI.md](CLI.md)). In mode `plan`, which
  is the usual one, it may only read. With `--mode worktree` it works in a copy of the last commit, and what it changes waits for you as a patch.
- **The rules are asked before your yes.** A command that they refuse makes no job. When they ask, the question comes at each time to your phone or
  your page and waits until the time of the job is over (`--deadline`), and an hour at most. The rules of the moment at which it runs are the ones that count.
- **You see the whole line before the yes, and only you can say it, at a terminal.** There is no `--yes`. A line with a sign that a screen does not show,
  or a second line, is refused. The tool `schedule` knows no such job, the kernel refuses a proposal of one, and a part of the store cannot offer
  it. To change the command, pause the job and make another one.
- **It has failed when its end is not `exit 0`.** The history then has the end and the last part of what it printed (`cron history` shows
  the beginning of that, and the page of the run has all of it). Five failures in a row pause it like any other job. A project whose folder is not there any more is
  told as that. After 30 minutes it is stopped (`--deadline`; [source](../../packages/cli/src/commands/cron-command.ts)).
- What it printed goes to nobody without `--channel`. With one it goes out as the answer of any other job, without your stored secrets.

## Say when

| Greek | English | Stored |
|---|---|---|
| κάθε Δευτέρα και Πέμπτη στις 9 | every Monday and Thursday at 9 | `0 9 * * 1,4` |
| τις καθημερινές στις 8 και μισή | on weekdays at half past 8 | `30 8 * * 1-5` |
| κάθε 15 λεπτά από τις 9 μέχρι τις 17 | every 15 minutes from 9 to 17 | `*/15 9-16 * * *` |
| την 1η κάθε μήνα στις 9 | on the 1st of every month at 9 | `0 9 1 * *` |
| σε 20 λεπτά, αύριο στις 9, την Παρασκευή στις 5 το απόγευμα | in 20 minutes, tomorrow at 9, on Friday at 5 pm | one moment |

No model reads these words, so the same words always give the same schedule. What cannot be kept exactly is refused with a way on: "every
45 minutes", "every other day", "the first Monday of the month", "except Sunday", "until Friday", "for two weeks", "tomorrow or Friday", "never on
Monday", "at 9 Tokyo time". In `cron add`, `cron task` and `cron command` the text says only when, so a word that nobody understands is named and refused too:
"every day at 9 when it rains". What was guessed is a note, for example
"You named no time, so I took 09:00" (the text is in [`explain.ts`](../../packages/cron/src/propose/explain.ts)).

The other form has five fields: minute, hour, day of the month, month, weekday. Names (`MON`, `JAN`), ranges, lists and steps are read and
stored as numbers. When both the day of the month and the weekday are limited, one of the two is enough, as cron has always done it. A
field that begins with `*`, such as `*/2`, counts as not limited there.

## One run for each planned moment

The kernel stores every planned moment of a job at most once. Two schedulers, a second wake up or a restart cannot start it again. One
scheduler works at a time; another one waits and takes over when the first is gone. It takes over what was running too: a run that still
works is followed to its end, one that never began is started if its deadline has not passed, and the rest is written down as interrupted.

A result goes into the durable outbox with the key of its execution, before the end is written. So a crash between the two repeats the
write and not the message.

## When clocks change

- **Fixed hours follow the clock on the wall.** A time that is left out in spring runs at the first moment after the change (03:30 becomes
  04:00 in Athens). A time that comes twice in autumn runs the first time only ([test](../../packages/cron/test/schedule/moments.test.ts)).
- **A job of every hour follows real time.** It runs whenever the clock shows its minute, so no hour is missed and none is crowded.
- "In 12 hours" is real time. "In 1 day" is the same time on the clock on the wall.
- A clock that is set forward has missed moments, as after sleep.
- **A clock that is set back repeats nothing**, because a moment that has a line in the history never gets a second run.

A clock can be wrong for a while: a flat battery, or a wrong time server. One look at a clock that is a year ahead moves the plan of a
repeated job a year ahead. When the clock is right again, the scheduler sees that the plan is later than the next moment of the job, and
plans it again for the first moment that has no line in the history and is outside the quiet hours. Whoever gets the results of the job
reads this once, with the old time and the new one. The failures in a row stay counted, and a paused job stays paused. An event that came
under the wrong clock starts its job at once, and the time limit of a job that began then still ends it.

These things follow from this:

- Moments that ran while the clock was ahead have their run. A clock that was four hours ahead for two hours leaves a job of every hour
  waiting until it is behind the moments that ran.
- Several missed moments can share one run, and only the last of them has a line. When the clock goes back over them, each of the others
  can still run once. A correction of up to ten minutes moves no plan, so the usual small corrections do not cause this.
- A timer whose time came under the wrong clock is over, as after a sleep: it has run, or its policy was `skip` and the person reads that.
- A message that was written under the wrong clock goes out all the same, unless quiet hours held it back: then it waits for their end as
  that clock had it.
- After a clock that was far behind, the number of missed moments that a run names also counts moments that had their run before.

## Run it now

`service.runNow(id)` asks for one run besides the schedule. The kernel either keeps the request or refuses it:

- **Kept:** the job shows since when it was asked (`asked_utc`), and exactly one run follows. It starts when the job is free: at once, or
  after the run that goes on. A restart of the scheduler or of the kernel loses nothing, and asking again before the run begins is the same
  request.
- **Refused:** a paused job has to be resumed first (`ERR_INVALID_TRANSITION`; `cron run` says in words that it is paused, and how it goes on). A paused timer whose time has passed cannot be resumed; make a
  new one. When a job is paused while its asked run still waits, the run comes after the resume.

Quiet hours and the policy for missed moments do not stand against such a run. It still needs a free place and room on the machine, and it
waits for them as long as it takes. The schedule stays as it is. When a planned moment is due anyway, its run is the one that was asked for,
so one yes never gives two runs.

An event (`service.emit`) is different: it makes its jobs due, and they wait for the end of their quiet hours. Whoever tells of something
that could be told twice gives a key with it, `service.emit("calendar_changed", "message-1")`: the same key starts each job once, also after a
stop in between. The webhooks of the gateway do so ([GATEWAYS.md](GATEWAYS.md)).

## Missed moments

A moment is missed when it is seen more than a minute late because the computer slept or the harness was off.

| `missed_run_policy` | After a night with 8 missed moments |
|---|---|
| `run_once` (the usual one) | One run, which says that it stands for 8 |
| `skip` | No run. One line in the history says how many and from when to when |
| `run_all` | They run one after the other, the newest 10 at most. The rest is one line in the history |

Whoever gets the results of the job also gets one message about everything that was skipped.

## Reasons to wait

- **Quiet hours** belong to a job and may go over midnight. A repeated job skips them with one line for the whole night. A timer or an
  event waits until they end. Results wait too: the outbox does not send them earlier. A run that a person asks for starts at once.
- **No room:** under memory pressure, heat, a low battery, or while the user works, a job is held. After half an hour, or when its next
  moment comes, the moment is skipped as `skipped_pressure`, with what it waited for. So is a job whose model would put
  [another one out of the memory](CLI.md#one-line-before-a-model-of-this-computer) of its server. A timer waits on, because nothing would come after it.
  A reminder (`cron add`) starts no program and no model, so it goes out on time all the same, also beside two jobs that work. Only away mode
  without jobs holds it.
- **Too many at once:** two jobs run at the same time. The others keep their place in line, and that is not a missed moment.

## When a job fails

The history says why: the time limit, the budget, checks that did not pass, a worker that died, no worktree, an unreadable description.
After five failures in a row the kernel pauses the job, and one message says how to go on. `resume` plans from now on; what came during the
pause was not missed. A run that a person cancels does not count as a failure.

The list says who paused a job and when: you, the harness on your word from another place such as the chat, or the kernel after five failures.
A second pause changes nothing of that, and `resume` forgets it. A job that was paused before the harness kept this says nothing about it.
`cron` names the command that lets the job go on, and after five failures first the one that shows why it stopped (`cron history JOB`). The page
`/settings/jobs` says the same with a button. A job that its failures have paused is also among what waits for you, in `daemon status` and on
`/settings/away`.

A job for one moment is **over** when that moment has passed and its run has ended. The list and the page say so, and it stays there with its
history. Nothing starts it by itself any more, and it cannot be resumed; `cron run JOB` still asks for one run of it.

Tokens are written as unknown (`null`), and never as none, when nobody can say how many were used.

## When a job cannot be read

A damaged file or another version can leave a job whose stored row nobody can read: broken JSON, an unknown trigger, a time zone that is
nowhere. Such a job stops alone, and the others run on.

- `service.list()` names it with `job: null` and the place of the trouble in `problem`. Its history stays readable.
- Whoever gets its results reads about it, at most once a day, until it is paused or repaired. When another job joins it on the same day,
  one more message names both.
- `service.pause(id)` works, because it needs nothing of the row. `runNow` and `resume` refuse with `ERR_CRON_UNREADABLE`, because their yes
  would be empty. A job whose ID itself is damaged is in the list too, but nothing finds it by that ID, so it can be neither paused nor
  started.
- A run of it that goes on is written down at its end. After a repair the next look takes the job up again, and what came meanwhile counts
  as missed.
