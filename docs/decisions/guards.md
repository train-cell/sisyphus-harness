# D20 · Guards: how the kernel holds approvals, limits and switches (M1.2, part B)

Part A (`harness-trust`, see [trust-boundaries](trust-boundaries.md)) decides about one action. This note says how the kernel keeps
the rows behind it, and what the crate `harness-guards` decides about work as a whole.

## Tables beyond Appendix A (migration 2)

- `sealed_approvals`: the exact record of each approval. The seal covers every member, so the record must come back as it was given.
  `pending_approvals` keeps the row that people and runs read. Both change in one transaction, and whichever says "over" is right.
- `approval_tries`: wrong short codes of the last 15 minutes.
- `approval_mark`: one row, a lineage and a count of all changes of approvals (see "A restored backup").
- `trials`: one row for each experiment on a part of the harness, written before it begins, with the run that asked for it.
- `run_origins`: where each run comes from, written in the transaction that creates the run and never changed.

## A restored backup

A right seal cannot show that a row is old. If a backup of the ledger came back, a yes that was used after the backup would work a second
time. So the count of all changes is also in `state/approvals.mark`, with the lineage of the ledger and the file number of
`ledger.sqlite`. The mark is written before the commit. At each start, before the kernel serves, every open approval ends when the ledger
is behind its mark, has another lineage, is another file, or when the mark is gone or damaged. A crash between the mark and the commit
looks the same, and its open approvals end too: the person is asked once more.

Not seen from inside: a computer or a volume that goes back as a whole, with its files under their old numbers.

## Where work comes from

Plan §10.6 ignores work of the harness for itself "and all their descendants". A trial therefore names the run that asks for it,
and nothing else: the ledger reads the origin of that run and of every run above it. A client cannot state an origin when it asks
for a trial. It states one only when it creates a run (`run.submit`), once. A run that says nothing has the origin of its parent,
or without a parent the one of its session: `cron` is `cron_run`, `eval` is `eval_run`, everything else is `user`. A run in a session
of an evaluation is work of an evaluation, whatever it said. The kill switch is asked in the same function, so no caller can
begin a trial without it.

## Limits that nobody wrote

`config/limits.json` is read member by member. What it does not name keeps its default, and a provider that does not name a limit
has the one of all providers. Only an explicit `null` lifts a limit. So `{"day": {"max_tokens": 1000000}}` still allows no money.

Costs are what a provider bills. A model on this computer reserves 0 and settles 0.

## Locks belong to an owner on a connection

A lock is a `flock` on a file below `run/locks/`, so it ends when its holder dies, however it dies. The holder is the owner that the
caller names, on the connection that asked. One program may carry the calls of many runs over one connection, and two of its runs do not
share a lock. The end of the connection ends all of them.

## Who is asked, and who answers

- A question has one addressee: the owner, or one paired device (its pairing is the grant). The seal covers the name.
- The system asks (`trust.approval_create`) and cannot answer. An answer (`trust.approval_resolve`) comes over a connection of the owner or
  of that device, and the principal of the connection counts, not a member of the request.
- The same question is asked once. While it is open the first one is the answer of a repeat; to another addressee it is refused, and so is a
  second yes beside one that was not used.
- **Open: one person with several surfaces.** The owner at the computer and the owner's telephone are two principals here, so a question for
  one cannot be answered by the other. Two ways do not weaken the binding: a list of paired devices that the owner has named as acting for
  the owner, which is part of what the seal covers; or one question for each surface, where the first answer ends the others in the same
  transaction. Nothing of this is built, because it changes who may say yes, and that is for a person to decide.

## What a yes is bound to

The kernel builds the action itself, when it asks and again right before the command starts: the request, the time limit, the folder of the
project, mode and editable scope of the contract and its revision, the version of the rules, the commit of the project (read from the files
of git, without starting git), and the SHA-256 of every project file that the command names. A difference is `ERR_APPROVAL_DRIFT`.

**Limit: a file that a named file opens is not bound.** `sh x.sh` binds `x.sh`, and `make` binds nothing, because its text does not name the
`Makefile`. The same holds for `package.json`, for a module that a script loads, for a file over 64 MiB (its length is bound) and for names
after the first 512. Between the check and the start is a short time in which another program of the user could change a file. What the
command can do is held by the sandbox in each case, not by the approval.

## A command in the sandbox

The order makes it safe to stop anywhere: everything that can refuse the command, then the intent, then the effect in one transaction with
the use of the approval, then the command, then its outcome. The checks include a complete start of the sandbox that is stopped before the
command begins, so a command that the sandbox refuses costs no approval. After a crash the command is never run again by itself: without
an effect the intent is removed; with one the effect is `unknown`, the run waits for a person, and a repeat answers `ERR_NEEDS_REVIEW`.

Output goes to the store after the stored secrets were taken out of it. The answer has only digests and lengths. A command with a stored
secret in its text is refused, because the text is kept with its approval and shown to people.

**Limit: a kernel that is killed with SIGKILL on macOS leaves its command running.** macOS has no signal for the death of a parent (on Linux
`bwrap --die-with-parent` does it). The command stays inside its sandbox and keeps its limits of processor time and file size, but nobody
counts its time. The run waits for a person, so nothing builds on its result.

## Secrets and devices

`trust.secret_set` is for the owner only and is not in the command log, which would keep a digest of the value. The stores cannot list what
they hold, so the names (no values) are in `secrets/names.json`, written before the value. A debug build keeps secrets in memory unless it is
told otherwise, so no test reaches a keychain.

A device gets its token once, for an invitation of the owner that is shown once. The ledger has the hash. A removed device loses its open
connection at its next call, its open questions and every yes that was not used, also when the key of the seal cannot be read.

## The rules of the owner

`config/rules.toml` is the owner's own rule file. A run or a project has no say in it. It is read again when it changed. When it is there and
cannot be used, every question is refused (`ERR_RULES_INVALID`), because it may have forbidden something. The engine of
`harness-trust` joins it with the built-in rules; the kernel compares nothing.

## Work that nobody waits for

Trials and jobs of the curator begin only when no person waits for a run, the computer has room, and away mode allows them. A trial asks
again before each of its commands, so the kill switch stops it there. A switch file that is missing, damaged or writable by others means
off. Memory, load or battery that the computer does not tell count as no room. Heat and the load of the graphics processor are not told by many
computers, and that stops nobody. On a Mac the second number comes from the driver, and no header of Apple promises it. The readers for Linux are written and have never met a Linux kernel.

## Entries of the budget stay

Away mode counts what was spent after a place in the list of entries (`budget::place`), so the list may lose nothing. A trigger
refuses every delete. A later job that has to shorten the list must first replace the place by a number that survives it.

## How to undo it

`harness-guards` has no socket and no tables of its own, so its rules can move without a change of the protocol. The tables of migration 2
stay when nobody writes them. A question to more than one surface needs a new member in the sealed record and a new name of the seal.
