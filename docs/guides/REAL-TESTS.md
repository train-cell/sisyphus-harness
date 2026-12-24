# Real tests

A test over a stand-in shows that the stand-in works. So a test starts the real thing: the kernel in
a temporary home, the real command, real processes, real files, a real sandbox. The step `test-doubles`
of `scripts/check.sh` reads every test in TypeScript and Python and is red when something of ours was
replaced and nobody wrote why. The Rust tests have no stand-in for our own code.

## The two words

`stands in: <why>`
: Something is replaced. The reason (four words or more) stands in a comment at the stand-in, right
  above it, or where the function or object around it begins.

`watches: <what>`
: A wrapper that gives everything to the real thing and returns its answer. The test sees it, or does
  something at that moment. It is counted apart. If the wrapper changes an answer, this is the wrong word.

A shorter time limit or a smaller size is the real thing with another setting and needs no comment.

## What is replaced, and what may stay

| Kind | What it is | Allowed |
|---|---|---|
| limit | only a number is another one | yes |
| outside | a model, a provider, a server of a stranger, the browser or the terminal of a person, another computer | yes, with its reason. A program or server speaks the real protocol: the replay server speaks the HTTP of the provider, a stand-in program reads and writes what the real one does |
| fault | something that no test can order: a full disk, a system without memory, a lost answer at one exact moment, a mistake in our own code that is not there | yes, with its reason |
| ours | a function, a class or a program of ours | no |

The scanner cannot tell a fault from the kind `ours`, so it counts both as `ours`, with or without a reason.

## How to get what is hard to get

- **A kernel:** `packages/protocol/test/client/support/real-kernel.ts`, `a_lab` in
  `python/tests/harness_memory/memory_support.py`, `crates/harness-kernel/tests/common`.
- **A task as the program does it:** `Place` in `packages/runtime/test/support/task.ts`.
- **A lost, late or missing answer:** `packages/runtime/test/support/kernel-proxy.ts` stands between a
  client and the real kernel and cuts, holds or loses real lines.
- **A worker that dies:** a program of its own that ends itself with SIGKILL (`worker-program.ts`).
- **A computer that is busy, warm or on its battery:** a debug build of the kernel reads the files of
  `$HARNESS_SENSORS` in the form of Linux.
- **A program of a stranger:** one fixed program that reads from a data file how it has to behave. A
  test writes no new program, because macOS looks at each new one at its first start.

## Counts

Before is commit `d2bd6f7d`, read with the same scanner. Nothing had a reason then, and "watches" did
not exist. What is left of `ours` is a fault, a person who answers at the screen, or a model that
writes. "Open" has no reason yet (`LATER`).

| | before: limit | outside | ours | now: limit | watches | outside | ours, with its reason | open |
|---|---|---|---|---|---|---|---|---|
| `packages/bff` | 0 | 0 | 9 | 0 | 1 | 0 | 3 | 0 |
| `packages/cli` | 0 | 1 | 18 | 0 | 0 | 0 | 5 | 5 |
| `packages/context` | 0 | 0 | 27 | 0 | 8 | 0 | 6 | 0 |
| `packages/cron` | 0 | 0 | 9 | 0 | 0 | 0 | 4 | 0 |
| `packages/hooks` | 0 | 0 | 6 | 0 | 3 | 0 | 1 | 0 |
| `packages/mcp` | 0 | 1 | 4 | 0 | 0 | 1 | 4 | 0 |
| `packages/orchestrator` | 0 | 0 | 7 | 0 | 1 | 0 | 0 | 0 |
| `packages/router` | 0 | 0 | 1 | 0 | 0 | 0 | 1 | 0 |
| `packages/runtime` | 0 | 0 | 58 | 0 | 12 | 0 | 25 | 9 |
| `packages/testkit` | 0 | 1 | 1 | 0 | 1 | 1 | 0 | 0 |
| `packages/tools` | 0 | 0 | 16 | 0 | 6 | 0 | 12 | 0 |
| `python/tests/harness_eval` | 20 | 15 | 86 | 26 | 0 | 16 | 32 | 3 |
| `python/tests/harness_memory` | 5 | 0 | 11 | 5 | 3 | 0 | 4 | 0 |
| `python/tests/harness_protocol` | 0 | 1 | 1 | 0 | 0 | 0 | 2 | 0 |
| `python/tests/harness_voice` | 3 | 3 | 5 | 3 | 0 | 3 | 4 | 0 |
| `scripts/tests` | 1 | 4 | 12 | 1 | 0 | 4 | 3 | 0 |
| all | 29 | 26 | 271 | 35 | 35 | 25 | 106 | 17 |

Test files that can start the real kernel, before and after. Each of them takes in the helper that starts
it, by itself or through another helper. Not every one has to use it, so this is an upper limit:

| | before | now |
|---|---|---|
| `packages/bff` | 3 of 6 | 4 of 6 |
| `packages/cli` | 42 of 71 | 47 of 72 |
| `packages/context` | 3 of 19 | 10 of 19 |
| `packages/cron` | 10 of 19 | 10 of 19 |
| `packages/hooks` | 3 of 11 | 8 of 11 |
| `packages/mcp` | 1 of 5 | 4 of 5 |
| `packages/orchestrator` | 0 of 14 | 10 of 14 |
| `packages/protocol` | 14 of 28 | 14 of 28 |
| `packages/runtime` | 11 of 52 | 30 of 54 |
| `packages/tools` | 2 of 19 | 16 of 19 |
| `python/tests/harness_memory` | 16 of 16 | 17 of 17 |
| `python/tests/harness_protocol` | 10 of 21 | 10 of 21 |

The other packages have no test that needs the kernel by itself. The judge and the arena
(`harness_eval`) are programs of their own, and their tests start those. The router is shown through
the real command in `packages/cli/test/route-proof.test.ts`.

## What is still shown only with a stand-in

`LATER` in `scripts/harness_dev/doubles.py` has the files whose stand-ins have no reason yet. A line
that nothing needs any more makes the step red, so the list can only get shorter.

- `packages/runtime/test/learning/` and `support/made-up.ts` (M3.3). The kernel, the store and the
  memory program are real there. The folder in which a request is played again, and the commands in
  it, are not: they do not go through the sandbox of the kernel. The product has no such folder yet
  (`ReplayPlace` has no implementation), so M3.3-R8 and M3.3-R9 are shown only with the stand-in.
- `python/tests/harness_eval/ability/` and `packages/cli/test/bench-model*` (M4.2): that chunk was
  being changed when this guide was written.
- The switch for automatic changes (M3.4-R10). It needs a sealed Ring 0, and only a person can seal
  it. One answer of the real kernel is changed there.
