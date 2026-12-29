# Away mode, waking up and the lasting program

This guide says how the harness goes on while you are not at the computer: away mode, the lasting program, what happens after a sleep, and the
nightly work. The code is `packages/gateways/src/away/` (sleep, reconnect, wake), `packages/cli/src/daemon/` with
`packages/cli/src/commands/daemon.ts`, and for away mode `crates/harness-guards/src/away.rs` with `packages/cli/src/commands/away.ts`.

## Away mode

<!-- check: help the first keeps the computer awake on which it is typed -->
```bash
sisyphus away on --until 18:30 --reason "at work"    # also --until 3h; ten hours when left out, seven days at most
sisyphus away off
```

<!-- check: run -->
```bash
sisyphus away                                        # or `away status`; --json gives what the kernel says
sisyphus daemon status                               # the lasting program, below
```

<!-- check: shows -->
```text
away mode: off
running: no
```

- The kernel holds the mode and keeps the computer awake (`caffeinate -di` on macOS, tied to the kernel: when the kernel ends, it ends). The page
  `/settings/away` uses the same method, and so does `/away on` or `/away off` in your own WhatsApp chat ([WhatsApp](WHATSAPP.md)) and the Status tab of a phone that may act
  ([phone](MOBILE.md)), each for ten hours.
- It ends at its time, with `away off`, with the kernel, and below 20 % of battery. A battery that cannot be read is unknown and never full: away
  mode is refused with it, and ends with it. More charge does not bring it back. Neither does an `/away on` that you sent before the end and that
  arrives late: `ended_utc` in `away --json` says when the last one ended, until the next one begins or the kernel ends. When the battery has ended it, the lasting program tells you once
  in the channel that is on.
- The kernel reads the battery itself: from IOKit on macOS and from `/sys/class/power_supply` on Linux. No text of `pmset` is read.
- It gives no right to anything: approvals, budgets and quiet hours stay as they were. `--may-run` names what may begin meanwhile: the jobs that you
  have made (`cron`), also the trials of its own changes (`all`), or `nothing`. `--max-tokens` and `--max-cost` set a limit of their own for it.

## The lasting program

- `daemon start`, `daemon status`, `daemon stop` and `daemon serve` (the program itself; `start` runs it in the background). They are off
  until you start them. `daemon serve` in a terminal ends when the terminal closes. `daemon start` keeps it running after that, because it
  runs the program in its own session. `nohup` does not do that: Node resets an ignored SIGHUP when it starts, so a hangup still ends the
  program. Nothing starts them at login, and nothing does it for you: no launchd, no login item, no change of the sleep settings of the
  computer. If you want the program after a restart, start it again by hand.
- One program for each home. It holds the kernel lock `daemon`. The lock ends with the program's connection, so a SIGKILL of the program, or an
  end of the kernel, leaves nothing held and the next `daemon start` works. No file with a process number decides whether it runs. Whoever asks
  whether it runs asks the kernel who holds the lock (`guards.lock_holder`), and takes nothing by it.
- `daemon stop` asks through the kernel lock `daemon-stop`, which the program looks at once a second. The program then begins nothing more, ends the
  step of the night and the channel, lets the workers of the jobs go on, and gives its lock back. `daemon stop` waits for that, 20 seconds at most
  ([source](../../packages/cli/src/commands/daemon.ts)).
- **The jobs.** The program starts what is due, and each job has a worker program of its own (`daemon worker`), which goes on when the program
  ends. The next program takes it up again. [CRON.md](CRON.md) says how a job is made, and what it may do. A job that changes files works in a copy
  in the folder beside the home whose name ends with `-jobs`. The copy goes when its changes are kept as a patch. One whose changes could not be kept
  stays, and the job says where. The harness removes no home, so when you remove yours, remove that folder too.
- **The channels** run while their switch is on: WhatsApp with `flags set gateway.whatsapp on`. A channel program that cannot start, or ends, waits
  with a pause that grows, and is started again.
- The program gets only the variables of your shell that it or its channel reads, and no key of yours. `APP_VOICE_PROGRAM` is not one of them, because
  it names a program to start: a channel of the lasting program uses the voice program of this installation.
- It writes what it knows into `daemon/state.json`. When that cannot be written, as on a full disk, the program goes on, tries it at the next look, and
  `daemon status` names it as the last trouble afterwards.
- Its log is `daemon/log.txt` in the home. Above 1 MiB the text moves to `log.txt.1` and the log begins again, also while the program runs.

### What `daemon status` says

Whether the program runs, since when and with which process number; the last look; the jobs that are at work, the one that ran last and how it ended,
the one that comes next and when, on the clock of the job, and why it has not begun when its time has come: a run of yours goes first, or the computer has no
room; what your reminders without a channel have said since yesterday; the WhatsApp channel, and whether a phone is paired with it at all; the nightly work; what waits for you and where you answer it
(`approve CODE` for a question of a run, `evolve` for a change of the harness, `gateway questions` for a message that may not have arrived,
`cron resume JOB` for a job that five failures in a row have paused); what the
last sleep has skipped; and the last trouble of the program. In Greek and in English, and with `--json`. It takes nothing and changes nothing, and it
works while no program runs.

**For the page** the same answer is `GET /api/v1/daemon`, for a signed-in session of the person, and `/settings/away` shows it. It is not in
`GET /health`: that one answers everybody who can reach the port, and what you have planned is nobody else's business. The page of the jobs says when no
program runs that would start them.

## After a sleep

A look that comes more than a minute late means that the computer slept, that somebody set its clock, or that the program was stopped. Then this
happens, in this order, and nothing else begins before it is done:

1. **The channel.** The program tells its channel program that the computer was asleep. The channel connects again, with pauses that grow, and looks
   up each reply of which nobody knows whether it arrived. The jobs wait for it, two minutes at most; it goes on trying after that.
2. **The jobs.** What was missed is decided by the policy of each job: skipped, or one run for all of it. A job that is in its quiet hours decides
   when they end, and says it then itself.
3. **One message** in the channel that is on, for you alone: which jobs were skipped and how often, and which questions have expired meanwhile. When
   nothing was missed there is none. Two sleeps in a row are one message. Without a channel it stands in `daemon status`.

A question that expired during the sleep stays expired. The waking is written down before anything is done, and the words of the message before they are
sent. So when the program ends in the middle of it, the next one goes on with the same words, and the message goes once. A message that could not be left
is tried again each minute, and the jobs do not wait for that.

## Nightly work

The nightly work runs once a night, at the hour that you set with `flags set daemon.night_hour 4` (03:00 local when nothing is set, [source](../../packages/cli/src/daemon/night-settings.ts)), and only while
no run of the harness is at work. The night of a day begins at that hour and runs at the first look after it: a computer that slept through the hour
runs it at the first look after waking. A clock set back, and the hour that comes twice in autumn, give no second night. A night that was written
down for a day after tomorrow came from a clock that was wrong, and it is not believed.

The steps are those whose switches are on: `observe`, `learned`, `rollout`, `homeostasis review`, `skills`, `notes`, `radar`, and at last `improve`, with
`evolve.propose`: the harness tries one change of itself ([EVOLVE.md](EVOLVE.md), "What the harness tries at night"). A step that fails waits five minutes, then longer, and is tried three times at most; the other steps go on, and a new
start of the program does not begin again from zero. The ledger is pruned at the end of each night, also when no switch is on.

`skills` is the look at skills that nobody uses, with `evolve.homeostasis`. It puts nothing away that nobody has counted for 30 days ([SKILLS.md](SKILLS.md#the-curator)).
`notes` tidies the notes, with `tools.note`: it only proposes, and stops when somebody needs the computer or a limit of yours is nearly used up
([SKILLS.md](SKILLS.md#tidying-the-notes)).

**The time of a night.** All steps of one night together may work for four hours, or for the time that you set with
`flags set daemon.night_minutes 90` (10 to 720, [source](../../packages/cli/src/daemon/night-settings.ts)). That is the limit of each step too: it gets an equal share of what is left, and what it does not use
is for the steps after it. A step that uses up its share is stopped, which is a try. When the time is used the night is over, and the next one goes
on with the steps that have not ended: the engine keeps what it has done. The time in which the computer slept does not count.

**You go first.** Before each step, and each two seconds while one works, the night asks whether a run is at work. When one is, or at `daemon stop`,
the step is told to end. It gets eight seconds for it, because the engine gives five to what it has started itself; then it is killed. That is no try,
and the night goes on with this step at a later look. A run that has given no sign for 15 minutes is not at work ([source](../../packages/cli/src/daemon/night.ts)): its program is gone, or it waits for
an answer. When the lasting program is killed, its step ends by itself, after 30 seconds at the latest.

`improve` works for hours, so it also stops when the memory is short, the battery is low or the computer is hot, and after a sleep in the middle of it. The
load does not stop it, because the model that answers is what makes the load. That is no try either, and neither is a night whose time is used
up in the middle of a proof. The other steps are short and come all the same.

`daemon status` shows the last night of `improve`: one sentence, and each step with its time, its tokens and its end. `history --nights` shows all of
them, and so does the page of away mode. When something was tried, the same sentence goes to your phone, if WhatsApp is on, at eight in the
morning and not at night. What `skills` and `notes` have done stands there too, in one message with it, and only when it is new.

The same message names what the night has found and leaves to you ([source](../../python/harness_evolve/night/found.py)): a tool that was missing in two tasks of the last 30 days (with
`evolve.observe`; `grow` makes one), how many of the works that you ask for every day a job could do (counted, without their words; `grow --job` offers it), and, with `evolve.homeostasis`, plugins that you may want to put away, plugins that say nearly the same, and learned
lines that never had room (`plugins` shows them all). You hear each of them once, and again only when it was gone and 30 days have passed. A plugin of
somebody else is counted and not named: its name and its words stay at the computer.

`daemon status` names the failed steps, the steps that go on in the next night, and the next night. The kernel keeps the state of the night, so a stop
or a kill goes on at the step that was not done.

## Signals

A Ctrl-C or a SIGTERM (a restart of the system) ends `daemon serve` at once, also in the pause between two looks: the nightly work
stops, the channels end, the lease is freed, and the program exits with code 130 ([`exit.ts`](../../packages/cli/src/exit.ts)). A SIGHUP (a terminal that is closed) ends a program
that has no handler for it, as the system does; its channel programs end when their input pipe closes, and the lease is freed by the
kernel. A stop and a signal at the same moment end it once.

## Sleep and the two clocks

The program looks at a fixed interval. A look that comes much later than its interval is "away": a sleep, a clock that somebody set, or a
program that was stopped (Ctrl-Z or SIGSTOP). The two clocks do not agree on every system, so the code reads both:

| What the clock does | macOS (the running time goes on through a sleep) | Linux (the running time stands still through a sleep) |
|---|---|---|
| Date | goes on | goes on |
| Running time (`performance.now`) | goes on, and so it shows a sleep | stands still through a sleep, and so it shows none |
| A sleep is seen as | `sleep`, with the running time | `clock`, with the date |
| A clock set forward, no sleep | `clock` | `clock` |
| A clock set back during a sleep | still `sleep`, the running time shows it | hidden: the date shows less than went by, and the running time none. A known limit |
| A stopped program | `sleep` | `sleep` |

The measurement that decided this was made on macOS on 2026-12-26: `performance.now()` 1,303,706 s, CLOCK_MONOTONIC 1,303,699 s and
CLOCK_UPTIME_RAW 1,289,254 s. Node's running clock goes on through a sleep there.

Where the code compares the two clocks (the answers are for a sleep of eight hours):

| Place | What it compares | On macOS after eight hours | On Linux after eight hours |
|---|---|---|---|
| `packages/cron/src/execution.ts` (`checkDeadline`) | date deadline of the run, and a running-time budget | the run ends (both) | the run ends (the date deadline) |
| `packages/cron/src/scheduler.ts` | the date only: a gap between two looks is a sleep | a gap, the same | a gap, the same |
| `packages/gateways/src/core/limits.ts` (reply limit) | running time only: the window of one minute | the old replies have left the window | the old replies still count for their awake minute: a reply can wait a little longer, nothing is sent twice |
| `packages/gateways/src/openai/left.ts` (kept answer, one hour) | running time only | the kept answer is gone | the kept answer is still served to a retry. The existing test decides that a date set by hand does not change this. No second run starts |
| `packages/gateways/src/core/worker.ts` (settle wait) | running time only | the settle wait is over | the settle wait still counts the awake time: a little slower, nothing is sent twice |
| `packages/gateways/src/away/sleep.ts` | both | a sleep (the running time) | a clock change (the date) |
| Quiet hours of a job | the date only | unchanged | unchanged |
| Leases of the gateway | the kernel's lock, no clock | unchanged | unchanged |

This table and the two before it are a measurement and a reading of the code. No test can put a computer to sleep, so the tests use a clock that
behaves as each of the two systems, and a program that is stopped with SIGSTOP.

## Tests

- `packages/gateways/test/away/sleep.test.ts`: the same cases on both kinds of running clock (`SimClock` with and without
  `runningThroughSleep`).
- `packages/gateways/test/away/wake-recovery.test.ts`: reconnect with growing pauses, a wake in the middle of a delivery, a late network,
  two wakes that share one recovery.
- `packages/cli/test/daemon.test.ts`: one lease per home, Greek and English messages, a SIGKILL that frees the lease, and a SIGSTOP of a
  real program for longer than its limit.
- `packages/cli/test/daemon-night.test.ts`: the night at its hour, three tries with growing pauses on a clock that moves, a failed step that
  does not hold up the next, the pruning with no switch on, a run at work that ends a pass, a clock set back.
- `packages/cli/test/daemon-night-improve.test.ts`: the last step with the real engine and this program as its own arm: which model works and which
  one judges, that a paid one is not asked, a person who comes in the middle, a SIGKILL, and what is told.
- `packages/cli/test/daemon-signal.test.ts`: Ctrl-C and SIGTERM end `daemon serve` in its pause with code 130, SIGHUP ends it by the signal,
  and the lease and the channel program are gone after each; a stop and a signal at once end it once.
- `packages/cli/test/lasting-orphan.test.ts`: a gateway ends when its input closes; a SIGKILL of the program ends its gateway child, and a
  new start never has two gateways of one home.
- `packages/cli/test/daemon-night-limits.test.ts`: the time of a night and the share of a step, a run that was left behind, a day of a wrong clock,
  a step that hangs, and a real engine that is stopped while it waits for its kernel. `packages/cli/test/ask-python.test.ts`: a program that does not
  listen, and one that has left something behind which holds its output open.
- `packages/cli/test/waking.test.ts` (the order, on a clock that moves) and `packages/cli/test/daemon-wake.test.ts` (the whole program with its
  channel, stopped with SIGSTOP): one message for two sleeps, and none when nothing was missed.
- `packages/cli/test/daemon-kills.test.ts` and `packages/cli/test/job-kills.test.ts`: a SIGKILL of the channel, of a step of the night, of a worker, of
  the kernel, and of everything at once.
- `packages/cli/test/away.test.ts` and `packages/cli/test/daemon-away.test.ts`: away mode in the terminal at 21, 20, 19 % and with an unknown
  battery, that it gives no right to anything, and the one message when the battery ends it.
- `packages/cli/test/daemon-view.test.ts` and `apps/web/e2e/away.spec.ts`: what the status and the page say.
