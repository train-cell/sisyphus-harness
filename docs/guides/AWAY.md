# Away mode, waking up and the lasting program

This guide says what runs after the computer sleeps, what the lasting program does, and what does not run yet. The code is
`packages/gateways/src/away/` (sleep, reconnect, wake) and `packages/cli/src/daemon/` with `packages/cli/src/commands/daemon.ts`.

## What is here

- `daemon start`, `daemon status`, `daemon stop` and `daemon serve` (the program itself; `start` runs it in the background). They are
  off until you start them. `daemon serve` in a terminal ends when the terminal closes; `daemon start` keeps it running after that (its own
  session). `nohup` does not: Node resets an ignored SIGHUP when it starts. Nothing starts them at login, and nothing does it for you: no launchd, no login item, no change of the sleep
  settings of the computer. If you want the program after a restart, start it again by hand.
- One program for each home. It holds the kernel lock `daemon`. The lock ends with the program's connection, so a SIGKILL of the program,
  or an end of the kernel, leaves nothing held and the next `daemon start` works. No file with a process number decides whether it runs.
- `daemon stop` asks through the kernel lock `daemon-stop`, which the program looks at once a second. It then waits until the program has
  released its lease.
- `daemon status` says whether the lease is held, the pid, the last look, what ran, the WhatsApp channel (on, running, last end, next
  start), the nightly work (on, last end, failed steps, next night). Greek and English. `--json` gives the same fields.
- After a sleep, the reconnect and the check of uncertain deliveries exist in `packages/gateways/src/away/` and are tested on a simulated
  clock (`wake-recovery.test.ts`). The program does not call them yet.

## What is not here yet

- **Away mode** (`/away on|off|status`, and the `caffeinate -di` process of the kernel) is not built. The kernel's keeper hard-codes
  `/usr/bin/caffeinate`, so a test of it would keep the computer awake: that needs a change in the kernel first.
- **The scheduler** does not start in the program. A run of a job needs a worker program, and none is installed. Without one, every due job
  would count as a failure, and after five a job pauses. So nothing runs in the program yet, and `status` says so.
- **Channels** run in the program only while their switch is on: WhatsApp with `flags set gateway.whatsapp on`. A channel program that
  cannot start, or ends, waits with a pause that grows, and is started again.
- `status` does not say what waits for you, or the last end of a run: those need the scheduler.

## Nightly work

The nightly work runs once a night, at the hour the person sets with `flags set daemon.night_hour 4` (03:00 local when nothing is set),
and only while no run of the harness is at work. The night of a day begins at that hour and runs at the first look after it: a computer
that slept through the hour runs it at the first look after waking. A clock set back, and the hour that comes twice in autumn, give no
second night.

The steps are those whose switches are on: `observe`, `learned`, `rollout`, `homeostasis review` and `radar`. `propose` and `prove` say
what is missing and do not run yet. A step that fails waits five minutes, then longer, and is tried three times at most; the other steps
go on, and a new start of the program does not begin again from zero. Before each step the pass asks whether a run is at work; when one
is, the pass ends there and goes on at a later look. The ledger is pruned at the end of each night, also when no switch is on.
`daemon status` names the failed steps and the next night. The kernel keeps the state of the night, so a stop or a kill goes on at the
step that was not done.

## Signals

A Ctrl-C or a SIGTERM (a restart of the system) ends `daemon serve` at once, also in the pause between two looks: the nightly work
stops, the channels end, the lease is freed, and the program exits with code 130. A SIGHUP (a terminal that is closed) ends a program
that has no handler for it, as the system does; its channel programs end when their input pipe closes, and the lease is freed by the
kernel. A stop and a signal at the same moment end it once.

To keep `daemon serve` after the terminal closes, start it with `daemon start`, which runs it in the background in its own session.
`nohup` does not do this for a Node program: Node resets an ignored SIGHUP when it starts.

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

Away mode gives no right to anything: approvals, budgets and quiet hours stay as they were. A message or approval that expired during a
sleep stays expired.

## Tests

- `packages/gateways/test/away/sleep.test.ts`: the same cases on both kinds of running clock (`SimClock` with and without
  `runningThroughSleep`).
- `packages/gateways/test/away/wake-recovery.test.ts`: reconnect with growing pauses, a wake in the middle of a delivery, a late network,
  two wakes that share one recovery.
- `packages/cli/test/daemon.test.ts`: one lease per home, Greek and English messages, a SIGKILL that frees the lease, and a SIGSTOP of a
  real program for longer than its limit.
- `packages/cli/test/daemon-night.test.ts`: the night at its hour, three tries with growing pauses on a clock that moves, a failed step that
  does not hold up the next, the pruning with no switch on, a run at work that ends a pass, a clock set back.
- `packages/cli/test/daemon-signal.test.ts`: Ctrl-C and SIGTERM end `daemon serve` in its pause with code 130, SIGHUP ends it by the signal,
  and the lease and the channel program are gone after each; a stop and a signal at once end it once.
- `packages/cli/test/lasting-orphan.test.ts`: a gateway ends when its input closes; a SIGKILL of the program ends its gateway child, and a
  new start never has two gateways of one home.
