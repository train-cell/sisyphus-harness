# How fast the harness itself is

The budgets are in plan §7.8. They cover what the harness adds, without the time of a model or a tool. `scripts/bench_local.sh` measures
them on any computer with a release kernel, in a temporary folder, without a model, an account or a network. A miss is shown and does not
fail the script: a busy computer is slow, and the number stays here instead of being hidden.

<!-- check: reason it builds the kernel in release mode and times five budgets on this machine; it is run by hand -->
```bash
cargo build --release --offline -p harness-kernel -p harness-codeidx
scripts/bench_local.sh          # the five budgets
scripts/bench_local.sh --turn   # where the time of one turn goes
scripts/bench_local.sh --tui    # the terminal interface: until it is there, and until it answers a key
```

## Measured

Reference machine: Apple M5 Max, 18 cores, 128 GB, macOS, Node 26.14. For build gate M4 on 2026-12-26 at 16:22, at 755f19f2, with a load
average of 4 to 5 on 18 cores: builds and tests of other work went on, but few. Under heavy load everything is slower: at 32, on 2026-12-23, a
start took 422 to 791 ms and a turn 89 to 210 ms.

| Part | Budget | 2026-12-26, load 4: p50, p95 | |
|---|---|---|---|
| Start of a command that asks nobody | 500 ms | 108, 164 ms | kept |
| Start of a command that asks the kernel | 500 ms | 203, 371 ms | kept |
| Permission check in the kernel | 5 ms | 0.3, 0.7 ms | kept |
| Overhead of a turn | 50 ms | 58, 91 ms | **missed** |
| Python programs in a plain session | none | none | kept |

Two minutes later everything was measured once more, at a load of 9: 131 and 226 ms, 252 and 552 ms, 0.6 and 1.3 ms, and 94 and 137 ms for a turn.
So at that load the start of a command that asks the kernel misses its budget too. For build gate M1, on the same morning at a load of 10 to 14, the
starts took 125 and 196 ms, and 221 and 419 ms, and a turn 63 and 83 ms.

Both starts are measured while the kernel runs already and its files are in the memory of the computer. Not measured yet: the first command
after a restart, which starts the kernel too.

A start took 392 ms (p50) for a command that asks nobody and 423 ms for one that asks the kernel, on the same morning at a load of 8, before
three things made it faster. An empty program of Node takes 38 ms.

- Only the file of the command that was asked for is loaded (`packages/cli/src/find.ts`). Before, every start loaded all 82 commands.
- The clients of the providers are loaded with the first request to a model. They have 350 files.
- The compiled code is kept between two starts in `$APP_HOME/cache/code` (`packages/cli/src/code-cache.ts`), in a home that has begun and
  that nobody else can write to. `NODE_DISABLE_COMPILE_CACHE=1` switches it off. Node.js writes it when a program ends, all that is new in one go.
  `daemon serve`, `gateway` and `web`, which work until somebody ends them, keep none: on a busy disk that has taken 45 seconds after a SIGTERM.
  `web` ended after 8.8 seconds with the cache and after less than 0.1 without it (load 47 to 59), and it was ready after 2.4 to 5.5 seconds
  with a filled cache and after 4.0 to 6.2 without one, with the start of its kernel.
- A program that finds none of its code there does not write it either. It starts another one at its end, which keeps the code of the whole
  program, about 2,900 files, while nobody waits ([decision D377](DECISIONS.md)). Until then a start takes as long as without the cache.

How long a program stayed after its last word, when it was the first one to keep the code in a new home, on 2026-12-30:

| The computer | before | now | the code is there after |
|---|---|---|---|
| other work only, load 12 to 20, ten times | 0.27 to 0.35 s | 0.01 to 0.02 s | 1.4 to 2.1 s |
| 40 programs more on its 18 cores, load 32 to 78, ten times | 0.5 to 1.6 s | 0.01 to 0.15 s | 4.1 to 6.4 s |
| six programs more that write small files, load 27 to 62 | 8.5, 14.5 and 15.3 s | 0.01 to 0.03 s, five times | 6.7 to 27 s |

So it is the disk that made it long, and not the processor. Homes of the tests, of the demo and of an attempt of the arena go away again and keep no code.

`--help` alone, which shows all commands, still loads all of them: 385 ms without the cache and 235 ms with it.

## The terminal interface

The same computer in a pseudo terminal of 80 columns, with the picture and a kernel that runs already. The clock begins when the program is
started or a key is written, and stops when the terminal has got the picture that shows it.

| Part | Budget | 2026-12-26, load 4: p50, p95 | |
|---|---|---|---|
| Terminal ready for input, a new program | 500 ms | 287, 372 ms | kept |
| The first screen with what the kernel says | 500 ms | 357, 459 ms | kept |
| A letter in the line, also while an answer streams | 200 ms | 1, 2 ms | kept |
| Enter: the task is taken | 200 ms | 1, 3 ms | kept |
| Esc: the task is asked to stop | 200 ms | 12, 14 ms | kept |
| `y` at a question. It waits 100 ms to see that the key came alone | 200 ms | 105, 106 ms | kept |

At a load of 9 the first screen took 414 and 446 ms. On the same morning, at a load of 10 to 14, it took 347 and 503 ms, and once 384 and 548 ms: above
the budget. So it is kept with little room.

It begins like every command, so what is said above about the start holds for it too. The same morning, before the start was made faster, the terminal was ready after 528 ms (p50) and its first screen after 613 ms.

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

One turn that reads a file, 91 ms from one request to the next in the turn that was looked at, at load 8 on 2026-12-26. The numbers are for a
turn on average:

| Step | Times | ms in all |
|---|---|---|
| Events that must be on the disk before the run goes on | 4 | 33 |
| Two programs of git: is a filter set, and what has changed. They run while the result of the tool is written | 2 | 25 |
| The place of the request in the limits of the owner, taken before it and settled after it | 2 | 11 |
| The snapshot of the turn | 1 | 8 |
| Permission checks, counting of tokens, waiting messages, the tool | 11 | 3 |

What was changed on 2026-12-23: a turn asked git three times for the same state and now asks once, and each message is kept once. Before
that a turn took 176 ms (p50) at load 25.

What was changed on 2026-12-26, after the tables on this page were made: an event that only tells what has happened does not wait for the drive by
itself (docs/DECISIONS.md, D70), and git is asked while the tool reads. Both versions were measured in turn, twice each, within five minutes:

| | Load | Before: p50, p95 | After: p50, p95 |
|---|---|---|---|
| Overhead of a turn that reads | 4 to 9 | 58, 91 ms | 53, 73 ms |
| The same once more | 9 to 10 | 94, 137 ms | 52, 71 ms |

So the budget of 50 ms is still **missed**, by 2 to 3 ms in the middle and by 21 to 23 ms at p95. The four events take about 21 ms of a turn now
instead of 29, and the time of git runs beside them. This is a turn that reads. A turn that changes files was not measured again: what it announces
before the change waits for the drive as before.

The trace of the run (its spans, which the kernel keeps for the waterfall) costs about 3 ms of a turn: 77.3 ms with it and 75.2 ms without it, the
middle of 16 pairs of runs with 55 turns each, at a load of 11 on 2026-12-26. The pairs differ by 6 ms among themselves, so it may be nothing
and may be 6 ms.

What could still be saved, and is not done: the snapshot of the turn and the place in the limits are two waits for the drive one after the other,
and could share one. The settings of git are read before each look, because a file of the project can name a program that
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
