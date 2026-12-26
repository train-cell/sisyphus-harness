# How fast the harness itself is

The budgets are in plan §7.8. They cover what the harness adds, without the time of a model or a tool. `scripts/bench_local.sh` measures
them on any computer with a release kernel, in a temporary folder, without a model, an account or a network. A miss is shown and does not
fail the script: a busy computer is slow, and the number stays here instead of being hidden.

```bash
cargo build --release --offline -p harness-kernel -p harness-codeidx
scripts/bench_local.sh          # the five budgets
scripts/bench_local.sh --turn   # where the time of one turn goes
scripts/bench_local.sh --tui    # the terminal interface: until it is there, and until it answers a key
```

## Measured

Reference machine: Apple M5 Max, 18 cores, 128 GB, macOS, Node 26.14. 2026-12-23, at ba7ce16. All of these are from a computer that was
building other things at the same time (load average 10 and 32, with 18 cores). A third one, taken while the load rose from 11 to 33, was
worse than both: 208 and 339 ms for a turn. A measurement on a quiet computer belongs to build gate M1.

| Part | Budget | Load 10: p50, p95 | Load 32: p50, p95 | |
|---|---|---|---|---|
| Start of a command that asks nobody | 500 ms | 261, 351 ms | 422, 791 ms | kept, missed under heavy load |
| Start of a command that asks the kernel | 500 ms | 275, 363 ms | 405, 650 ms | kept, missed under heavy load |
| Permission check in the kernel | 5 ms | 0.2, 0.3 ms | 0.6, 1.4 ms | kept |
| Overhead of a turn | 50 ms | 51, 79 ms | 89, 210 ms | **missed** |
| Python programs in a plain session | none | none | none | kept |

Both starts are measured while the kernel runs already and its files are in the memory of the computer. Not measured yet: the first command
after a restart, which starts the kernel too.

## The terminal interface

The same computer, 2026-12-24, in a pseudo terminal of 80 columns with the picture and a kernel that runs already. The clock
begins when the program is started or a key is written, and stops when the terminal has got the picture that shows it.

| Part | Budget | Load 6: p50, p95 | Load 12 to 17: p50, p95 | |
|---|---|---|---|---|
| Terminal ready for input, a new program | 500 ms | 283, 304 ms | 365, 391 ms | kept |
| The first screen with what the kernel says | 500 ms | 329, 351 ms | 423, 449 ms | kept |
| A letter in the line, also while an answer streams | 200 ms | 3, 5 ms | 3, 4 ms | kept |
| Enter: the task is taken | 200 ms | 3, 7 ms | 3, 4 ms | kept |
| Esc: the task is asked to stop | 200 ms | 13, 15 ms | 15, 17 ms | kept |
| `y` at a question. It waits 100 ms to see that the key came alone | 200 ms | 107, 118 ms | 106, 107 ms | kept |

Not measured: the first start after the computer was switched on, when no file is in memory yet, and a first screen that has to start the
kernel. The line for words does not wait for the kernel.

## The page in the browser

The same computer, 2026-12-24, in the headless browser of the tests, with a run of 1,500 calls on the page. The clock begins at the click
and stops when the browser has drawn its effect: another tab, other colors.

| Part | Budget | Load 11 to 12: p50, p95 | |
|---|---|---|---|
| An action on the page is acknowledged | 200 ms | 16, 17 ms | kept |

`apps/web/e2e/follow.spec.ts` measures it at each full check and fails above the budget. That the button of an answer shows at once that
the answer is on its way, also when the server is slow, is checked in `apps/web/e2e/review.spec.ts`.

## Where the time of a turn goes

One turn that reads a file, 44 ms from one request to the next at load 11:

| Step | Times | ms in all |
|---|---|---|
| Events that must be on the disk before the run goes on | 4 | 23 |
| Two programs of git: is a filter set, and what has changed. They run while the result of the tool is written | 2 | 19 |
| The snapshot of the turn | 1 | 6 |
| Permission checks, counting of tokens, waiting messages, the tool | 7 | 1 |

What was changed on 2026-12-23: a turn asked git three times for the same state and now asks once, and each message is kept once. Before
that a turn took 176 ms (p50) at load 25.

What could still be saved, and is not done: the four events are four writes to the disk. Two of them could share one, if a crash
between them is still told apart. The settings of git are read before each look, because a file of the project can name a program that
git would start.

## The copies of files before a change

A change that names its files (an `edit` or a `write`) looks at those files only, before and after the change. A command (`bash`)
looks at the whole project: every file that git does not ignore (or, in a folder without git, every file but `node_modules`) is
looked at, and a file is read again only when its inode, size, mtime or ctime have changed. Copies go to a private folder that is
removed when the call ends. Measured in a project of 5,000 files in 50 folders, on this computer, with the snapshot layer alone
(`packages/runtime/test/interaction/snapshots.test.ts` takes the look of the whole project; the times below were taken with a
temporary test that ran the same host, then deleted): an edit of one named file takes 6 ms the first time and 2 ms the next; a
command takes 1,762 ms the first time (it copies and hashes the project) and 92 ms the next one. The first look is the cost of the
copies; the next ones are the cost of the stat calls. `--no-snapshots` on `run` takes the layer away, and rewind then cannot bring
the files back. The record keeps only what changed, as content of the run's own record.

In a project of 19,602 files in 200 folders (3 KB each, the most that is looked at is 20,000) the first look takes 2.3 s and the next one
0.12 s, and the copies take 97 MiB of the disk until the run ends. The copies of a run whose program was killed go when that run has ended
and another one begins.

A rewind of 5,000 files waits for the disk once for each file that comes back, so that no file is half there after a power cut. Measured
on 2026-12-26 at load 11 to 15: bringing them back took 70 s one after the other, and the whole test (a change of 5,000 files, its rewind
and the rewind of that) 80 s. Now eight files wait together, what the harness has kept already is not kept again, and the same content
goes to the kernel once an hour: the whole test takes 34 s. Each other content is still one write of the kernel with a wait for the disk.
A method of the kernel that takes many at once would save most of that, and is not there.
