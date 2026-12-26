# D20 · Guards: how the kernel holds approvals, limits and switches (M1.2, part B)

Part A (`harness-trust`, see [trust-boundaries](trust-boundaries.md)) decides about one action. This note says how the kernel keeps
the rows behind it, and what the crate `harness-guards` decides about work as a whole.

## Tables beyond Appendix A (migrations 2 and 3)

- `sealed_approvals`: the exact record of each approval. The seal covers every member, so the record must come back as it was given.
  `pending_approvals` keeps the row that people and runs read. Both change in one transaction, and whichever says "over" is right.
- `approval_tries`: wrong short codes of the last 15 minutes.
- `approval_mark`: one row, a lineage and a count of all changes of approvals (see "A restored backup").
- `trials`: one row for each experiment on a part of the harness, written before it begins, with the run that asked for it.
- `run_origins`: where each run comes from, written in the transaction that creates the run and never changed.
- Migration 3 adds two columns: `sealed_approvals.bound_json` (which devices may answer for the owner, and who has answered) and
  `paired_devices.owner_mark`. It is a migration of its own, because a home that already has the second one must stay readable.

## A restored backup

A right seal cannot show that a row is old. If a backup of the ledger came back, a yes that was used after the backup would work a second
time. So the count of all changes is also in `state/approvals.mark`, with the lineage of the ledger and the file number of
`ledger.sqlite`. The mark is written before the commit. At each start, before the kernel serves, every open approval ends when the ledger
is behind its mark, has another lineage, is another file, or when the mark is gone or damaged. A crash between the mark and the commit
looks the same, and its open approvals end too: the person is asked once more. The devices that act for the owner lose that mark in the same
step, because an old ledger may name one from which the owner has taken it.

Not seen from inside: a computer or a volume that goes back as a whole, with its files under their old numbers.

## Where work comes from

Plan §10.6 ignores work of the harness for itself "and all their descendants". A trial therefore names the run that asks for it,
and nothing else: the ledger reads the origin of that run and of every run above it. A client cannot state an origin when it asks
for a trial. It states one only when it creates a run (`run.submit`), once. A run that says nothing has the origin of its parent,
or without a parent the one of its session: `cron` is `cron_run`, `eval` is `eval_run`, everything else is `user`. A run in a session
of an evaluation or of the calendar is work of that, whatever it said. The kill switch is asked in the same function, so no caller can
begin a trial without it.

## Limits that nobody wrote

`config/limits.json` is read member by member. What it does not name keeps its default, and a provider that does not name a limit
has the one of all providers. Only an explicit `null` lifts a limit. So `{"day": {"max_tokens": 1000000}}` still allows no money.

Costs are what a provider bills. A model on this computer reserves 0 and settles 0. A call of which nobody knows the price has no most, so it
fits into no limit of money in this file, also not into one that is hardly used: fifty of them would leave it as it was. The owner writes the
price into `config/models.json`, also when it is 0, or lifts the limit with `null`. The money in the contract of a run counts only for a
model with a price, and there a limit of tokens or time has to stand in for it.

## A day and a month when the clock changes

Nobody can tell the kernel what the right time is, so it trusts the order of the entries more than the clock. The sum of a day or a month
(UTC) begins at the first entry whose day is not before the beginning of it, and every entry after that counts, whatever day it has. An
entry that was given back begins nothing. So a new budget comes only with a day, or a month, that is later than every one in which
something was reserved, and in between a limit is given once, whatever the clock does. With a clock that only goes on, this is the plain sum
of the day and of the month. Two tests with drawn orders say both.

It cannot do more: whoever sets the clock on to a month that no entry has gets the budget of that month early, and the months after it
bring nothing until the clock is really there.

The other side: a clock that once stood far in the future would hold every limit until then. The refusal therefore names the day, and so do
`later_day` and `later_month` in the answers of `guards.check_budget` and `guards.owner_budget`, and `sisyphus costs`. The owner says that
it was wrong with `"wrong_days": ["2099-01-01"]` in `config/limits.json`. No sum begins at such a day while it is still to come. What was used
in it counts in every sum that had begun before it. A wrong day that has come is a day like every other, so nobody can take today out
of the count with it.

## Locks belong to an owner on a connection

A lock is a `flock` on a file below `run/locks/`, so it ends when its holder dies, however it dies. The holder is the owner that the
caller names, on the connection that asked. One program may carry the calls of many runs over one connection, and two of its runs do not
share a lock. The end of the connection ends all of them.

## Who is asked, and who answers

- A question has one addressee: the owner, or one paired device (its pairing is the grant). The seal covers the name.
- **One person, several surfaces.** A paired device can have the mark `acts_for_owner`. It is off until the owner sets it, with the invitation or
  later, over a connection of the owner, and the owner can take it back. No device and no program can set it. A question to the owner carries the
  sorted list of these devices inside its seal. The owner answers it, or a device that is in that list and still has the mark and is still
  paired at the moment of the answer. A device that was marked after the question has no say in it.
- The answer records who gave it. `run.review` shows it (`approvals.answers`), also after the yes was used. The first answer counts, also when
  two surfaces answer at once.
- **For the owner alone**, whatever the mark says: actions of Ring 0 and Ring 3 and actions outside this computer have an empty list. Automatic
  promotion, secrets, the pairing and the mark are methods that a device cannot call.
- **A change of the harness** (D67) is a question like the others, with the scope `harness_change` and no run. It binds the change, its base, the
  word of the gate and the critic. A yes is used in the moment in which it is given, in one transaction with the change, so there is never an
  answer without what it does. What has moved since the question ends it: `ERR_APPROVAL_DRIFT`, `ERR_STALE_BASE`, or
  `ERR_INVALID_TRANSITION` when somebody has decided it elsewhere. A switch that is off refuses the yes and leaves the question open; a no always
  works, also on a full disk. Whether it is a change of the core says the word of the gate, which has the mark of the kernel, and not only the
  ring in a row. A device with the mark may also call `promotion.reject`, for a change that waits for the owner, also one of the core, and
  `promotion.roll_back`, for one that waits for the owner, is on its way into use or is in use, and never for one of the core. A change that is
  still tested, and a lesson that waits for its yes, end at the computer. A device never lets edited files go. The mark is looked at in the
  moment in which the call acts, under the lock that takes a mark back, so a call that has waited does nothing any more.
- **New rights are decided at the computer** (D67). A change that asks for a right which the live version does not have is no question for a
  device: `promotion.ask_owner` answers `ERR_ASKS_FOR_RIGHTS`, and so does the yes of a device to a question that an older kernel has made. Its
  no and its undo work, and the owner says yes in the Studio or with `evolve approve`. The kernel compares the files of both versions each time
  (`rights.rs`): tools, network, files, commands, secrets and the programs that a part starts. A setting of which it does not know that it is
  harmless counts too. No word of the engine and no row does. What a program does with the rights that it has already is not measured here: the
  gate, the checks of its kind and whoever reads the change look at that.
- An answer of a device is looked at again when it is used: a device that has lost its mark, or was removed, has given nothing.
- The system asks (`trust.approval_create`) and cannot answer. An answer (`trust.approval_resolve`) comes over a connection of the owner or
  of that device, and the principal of the connection counts, not a member of the request.
- The same question is asked once. While it is open the first one is the answer of a repeat; to another addressee it is refused. A yes of a
  person that was not used is the answer of a repeat too, when it is a yes to exactly this action. From the moment a person is asked,
  every unused yes of the automatic review to the same command is void, also when its files are others by now. While they are asked, and after they have
  said no, no review answers anything of the task (`docs/decisions/0002-kernel.md`). A yes of a person to another state of its files stays a yes to
  that state alone.
- Rejected: one question for each surface, where the first answer ends the others. It needs a step over several approvals, and a person would
  see one question several times.

## What a yes is bound to

The kernel builds the action itself, when it asks and again right before the command starts: the request, the time limit, the folder of the
project with its real path, device and inode, mode and editable scope of the contract and its revision, the version of the rules, the commit
of the project (read from the files of git, without starting git), the SHA-256 of every file that the command names in the project or in its
folder for results, and what `config/sandbox.json` opens for it, by the real folders. A difference is `ERR_APPROVAL_DRIFT`.

Every run of a project can write in its folder for results, so a program there is bound like a file of the project. The kernel puts the places
of `$CARGO_TARGET_DIR` and the like into a name. It cannot follow every name that a shell makes up (`$(…)`, `${…}`, `*`, a name after
`cd "$X"`, a variable that the command itself may change). Such names stand in the question as ones that are not bound (`files`, under the
empty name). So does a result that has another name outside of the folder.

**Limit: a file that a named file opens is not bound.** `sh x.sh` binds `x.sh`, and `make` binds nothing, because its text does not name the
`Makefile`. The same holds for `package.json`, for a module that a script loads, for a file over 64 MiB (its length is bound) and for names
after the first 512. Between the check and the start is a short time in which another program of the user could change a file. What the
command can do is held by the sandbox in each case, not by the approval.

## A command in the sandbox

The order makes it safe to stop anywhere: everything that can refuse the command, then the intent, then the effect in one transaction with
the use of the approval, then the command, then its outcome. The checks include a complete start of the sandbox (`Sandbox::prepare`): its wall is
tried and its warden is ready. So a command that the sandbox refuses costs no approval. The command then runs in this very wall, folder and
warden, so nothing is checked twice. A stop ends each of these waits. After a crash the command is never run again by itself: without
an effect the intent is removed; with one the effect is `unknown`, the run waits for a person, and a repeat answers `ERR_NEEDS_REVIEW`.

Output goes to the store after the stored secrets and those in the settings of git were taken out of it. The answer has only digests and lengths. A command with a stored
secret in its text is refused, because the text is kept with its approval and shown to people.

**A command does not outlive its kernel**, also when the kernel is killed with SIGKILL. On Linux `bwrap --die-with-parent` does that. macOS has no
signal for the death of a parent, so the kernel starts itself a second time as the warden of each run (`harness-kernel sandbox-warden`):

- The kernel holds the only write end of a pipe, and the warden waits at the other one. The end of the pipe says that the kernel is gone. There
  is no clock in it, and no process id that may belong to somebody else by then.
- It stands beside the command and not between kernel and command. So it has nothing to pass on: no words, no environment, no output. No program
  in the sandbox can signal it or reach its pipe.
- A command that was just started when the kernel died is not in its sandbox yet, and looks like a stranger. So the first step inside the
  sandbox looks for a file that the warden removes before it looks for processes. Whoever comes later ends by itself.
- When the warden ends for another reason, the kernel stops the command (`ERR_SANDBOX_TEARDOWN`).
- A command begins when its warden is ready. Measured with a release build at a load of 24 (200 times): that takes 8.7 ms (p50) and 17.2 ms (p95), and
  its end after the command 3.6 and 24 ms. A whole run of an empty command still became shorter, from 219 to 153 ms (p50) and from 253 to 225 ms
  (p95), because the list of processes comes from the system and no longer from `ps`.
- After SIGKILL to the kernel nothing was left after 88 ms (p50), 211 ms (p95) and 276 ms at most, in 50 rounds with children in sessions of
  their own.

**Whoever kills the kernel and its warden at the same moment**, for example with `pkill -9 harness-kernel`, because both are the same program,
leaves the command running inside its sandbox with its limits. The next kernel that starts, for whichever home, ends it (`end_left_runs`). It takes only
the folder of a run whose pipe has no kernel and whose lock has no warden. Until a kernel starts, the command goes on; that is the limit.

The run itself still waits for a person, because nobody knows how far the command came.

**A run changes hands when its old command has ended.** `run.take_over`, `run.resume`, `run.close` and `run.finish` end the commands of the leases
before and wait for it, because with the answer the next worker gets its token and begins. A command that ignores SIGTERM makes them wait about five
seconds, its grace. After 25 seconds the answer is `ERR_PAUSED`. The new lease does not get lost during the wait. The clients in TypeScript and
Python wait 30 seconds for these four, if the caller says nothing else, and 10 for all others. They never repeat an answer of the kernel, and nobody
learns a `command_id` that a client has drawn. So a caller that wants to ask again names one. Without it the new lease is lost a few seconds later,
and the run can be taken over again. The receipt of `run.finish` is written before the wait, and a worker whose answer does not come reads it.

**What a command brings with a folder starts no program of the person.** A command may write everything in its temporary folder and can move a
folder from there into the project. So everything that a program of the person runs or obeys when it only looks is put aside after the command
(how, is in [trust-boundaries](trust-boundaries.md)). Covered are:

- data of git in every form that git takes: `.git` as a folder, a file or a link, in every spelling that the disk takes for the same name, and a folder
  that is a repository without that name (`HEAD` beside `objects` and `refs`, or beside `commondir`). Also in `node_modules`;
- hooks and workflows, and what shells (`.envrc`, `mise`, `autoenv`), editors (VS Code, JetBrains, Zed, Helix, Fleet, Sublime, Vim, Neovim, Emacs, dev
  containers) and agents (Claude, Codex, Cursor, Gemini, Windsurf, Roo, Kiro, Junie, Continue, Amazon Q, opencode, Crush, Aider, MCP) read in a
  project, and files with instructions for agents. The lists are in `defaults/permissions/default.toml`, and an owner can add to them;
- a new link through which one of these files can be seen, also one to a package or to the folder for results.

Not covered are:

- ordinary code of the project that a person starts: `package.json`, `build.rs`, `Makefile`, `conftest.py`, settings of ESLint or Vite. Changing it is
  the work of a command. An editor that starts such code by itself, for example a language server, does so with what the command wrote;
- tools that are not on the lists, and files with other names that a program was told to read;
- the time between the move and the end of the command, and a search that did not come to its end. The second one is said in the error;
- a link through which such a file of a package could be seen before the command already: package managers may change files in packages, so what
  it says can be new. And what lies outside of the project, which no command can change;
- Linux: the same code runs there, and was not tried.

## Places

As many commands run in the sandbox at the same time as `at_once.sandboxes` says, of all runs together (chunk M1.9, plan J1).

- A command asks for its place after everything that can refuse it and before its intent. While it waits nothing is written down, so a stop, a
  cancel or a crash leaves nothing to clean up, and its approval is not used.
- After a wait everything is asked again: the run may have ended, a rule or a file may have changed.
- A command whose client has closed its connection, or was killed, leaves the line and never begins. One that runs already goes on to its end.
- Commands of a person's run go first, then whoever came first. After 30 seconds without a place the answer is `ERR_PAUSED`, which may be sent again.
- When the number falls, nobody loses a place. One place is always there, however bad it is.
- A program that answers questions about code (`codeidx.open_server`) takes no place. It lives as long as its run, so it would keep the place
  from the commands that the same run waits for.
- **Runs.** A run that no person asked for (its origin, or one above it) does not begin while as many runs work as `at_once.runs` says:
  `ERR_PAUSED`. A run that has a living run below it waits for that one and does not count, so the first run below another one always finds its
  place, and the two never wait for each other. A run of a person and the runs below it are never refused by a number. Whoever starts several
  of them asks `ability.hardware`.
- **A run that comes back.** `run.resume` and `run.take_over` ask the same for such a run, because it works again then. Without that, everything
  that paused, or that a restart of the kernel left without a worker, could come back at once. The run stays as it was and may be asked for
  again. A repeat gets its first answer however full it is, and `run.close` and `run.cancel` need no room.
- Each home has a kernel and a line of its own. Two homes on one computer know nothing of each other. What the other one does is only seen as
  pressure, which halves the numbers.
- `test_jobs` and `cron_jobs` have no user yet. The jobs of a run and the calendar (M6.1) ask the same function before they start something.

## Secrets and devices

`trust.secret_set` is for the owner only and is not in the command log, which would keep a digest of the value. The stores cannot list what
they hold, so the names (no values) are in `secrets/names.json`, written before the value. A debug build keeps secrets in memory unless it is
told otherwise, so no test reaches a keychain.

A device gets its token once, for an invitation of the owner that is shown once. The ledger has the hash. A removed device loses its open
connection at once, at the latest after a tenth of a second, its open questions and every yes that was not used, also when the key of the seal cannot be read.

## The rules of the owner

`config/rules.toml` is the owner's own rule file. A run or a project has no say in it. It is read again when it changed. When it is there and
cannot be used, every question is refused (`ERR_RULES_INVALID`), because it may have forbidden something. The engine of
`harness-trust` joins it with the built-in rules; the kernel compares nothing.

## Work that nobody waits for

Trials and jobs of the curator begin only when no person waits for a run, the computer has room, and away mode allows them. A trial asks
again before each of its commands, so the kill switch stops it there. A switch file that is missing, damaged or writable by others means
off. Memory, load or battery that the computer does not tell count as no room. Heat and the load of the graphics processor are not told by
many computers, and that stops nobody. On a Mac the second number comes from the driver, and no header of Apple promises it. The readers for
Linux are written and have never met a Linux kernel.

## Entries of the budget stay

Away mode counts what was spent after a place in the list of entries (`budget::place`), so the list may lose nothing. A trigger
refuses every delete. A later job that has to shorten the list must first replace the place by a number that survives it.

## What was not tested

Everything here is written and has unit tests, and none of it has met the real thing:

- **Linux:** no computer with Linux was there. `bwrap`, the seccomp program, the relay for the proxy, the readers of `/proc` and `/sys` and the
  Secret Service are tested piece by piece on macOS only (R27 to R29, R35, R56, R75, R76).
- **The keychain of macOS:** no test calls it. That it is in the program is all that R35 says.
- **Keychain, clipboard and Apple events from inside the sandbox:** no test tries to use them. macOS was asked by their real names whether a
  program inside may, and says no; outside it says yes (R2). That it does what it answers was seen with other services and files.

## How to undo it

`harness-guards` has no socket and no tables of its own, so its rules can move without a change of the protocol. The tables of migration 2
stay when nobody writes them. Without marked devices every question has an empty list, and only the owner answers, as before.
