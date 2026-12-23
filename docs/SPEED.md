# How fast the harness itself is

The budgets are in plan §7.8. They cover what the harness adds, without the time of a model or a tool. `scripts/bench_local.sh` measures
them on any computer with a release kernel, in a temporary folder, without a model, an account or a network. A miss is shown and does not
fail the script: a busy computer is slow, and the number stays here instead of being hidden.

```bash
cargo build --release --offline -p harness-kernel -p harness-codeidx
scripts/bench_local.sh          # the five budgets
scripts/bench_local.sh --turn   # where the time of one turn goes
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
after a restart, which starts the kernel too, the start of the terminal interface, and how fast it answers a key (at most 200 ms).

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
