# Real tests

A test over a stand-in shows that the stand-in works. So a test starts the real thing: the kernel in
a temporary home, the real command, real processes, real files, a real sandbox. The step `test-doubles`
of `scripts/check.sh` reads every test in TypeScript, Python and Rust and is red when something of ours
was replaced and nobody wrote why.

## The two words

`stands in: <why>`
: Something is replaced. The reason (four words or more, and some of them name something) stands in a
  comment at the stand-in, right above it, or where the function or object around it begins.

`watches: <what>`
: A wrapper that gives everything to the real thing and returns its answer. The test sees it, or does
  something at that moment. It is counted apart. If the wrapper changes an answer, this is the wrong word.
  A mock with an answer of its own cannot watch, so the check does not take this word there.

A shorter time limit or a smaller size is the real thing with another setting and needs no comment.

## What is replaced, and what may stay

| Kind | What it is | Allowed |
|---|---|---|
| limit | only a number is another one | yes |
| outside | a model, a provider, a server of a stranger, the browser or the terminal of a person, another computer | yes, with its reason. A program or server speaks the real protocol: the replay server speaks the HTTP of the provider, a stand-in program reads and writes what the real one does |
| fault | something that no test can order: a full disk, a system without memory, a lost answer at one exact moment, a mistake in our own code that is not there | yes, with its reason |
| ours | a function, a class or a program of ours | no |

The scanner cannot tell a fault from the kind `ours`, so it counts both as `ours`, with or without a reason.

## What the check sees

It reads the text of a test and starts nothing. It finds:

- mocks of vitest, of `node:test` and of `unittest.mock`, also under another name or taken out of `vi`;
- what is written over: a method of a real object, also of one that a fixture or a helper has made, a name
  in a module, a table of ours, `sys.modules`, a `Proxy`, `Object.defineProperty`, `setattr` with and
  without `monkeypatch`, `vars(module).update(…)`, and a helper that writes into whatever its caller gives it;
- an object, a class or a function with a type of ours, by a cast, a return type, a type of its own that is
  made from ours, a subclass, or a trait of ours in Rust;
- one that goes by the name of a part (`gate`, `store`, `hooks` …), and one that has the same functions as an
  interface or a protocol of ours although nobody says so;
- one that says itself what it is: `fake…`, `Stub…`, `stand_in…`.

It does not see everything, and it cannot judge whether a reason is true. Whoever reviews a test looks for
these by hand:

- a callback that a function gets as a plain argument, or in Python under a keyword (`judge=lambda …`);
- a part without a type that a helper gives to the tests under a name that is no name of a part;
- another program in the place of ours through a variable of the environment (`HARNESS_KERNEL_BIN`);
- an object that is put together in steps: `Object.fromEntries`, `.bind()`, `dataclasses.replace`;
- in Rust an `impl` that a macro writes, and a `feature` that makes the program another one.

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

## When a test fails only sometimes

`scripts/check.sh` runs all tests at once: 18,221 in the full check at `8fb433aeb076`
(`docs/EVIDENCE-LEDGER.md`). A test that asks how long something takes can be too
slow on a busy computer, and that says nothing about the code. So a test file that fails there runs
once more, alone, when everything else has ended. It counts as passed only when every test of the
file is there again and passes; only one that was skipped at first may be skipped again. A hook that
fails (`beforeAll`, `afterAll`) is a failure of its file, also when no test failed. Nobody looks again
when more than three files failed, when a test file did not run, when a program crashed, hung or could
not be read, when a Python file tried to leave the computer outside of its tests, or when another step
failed. The run without a network follows the same rule, and so do the browser tests: there a test that
never began, because something before it failed, counts as failed too. One that asks for more tries by
itself and needs them has failed, without a second look, and no run writes down what a test compares with.

Such a pass is never silent. The end of the check says `seen twice: <test>`, the report has it under
`second_look`, the evidence ledger and the gate name it, and both logs stay
(`.cache/check/<step>.log` and `<step>.again.log`; the run without a network has its own below
`.cache/check/no-network/`). A name that comes back is a fault: of the code, or
of a limit in the test that is too small. Find out which one, and repair that.

## Counts

Before is commit `c6ea2608`, read with the same scanner. Nothing had a reason then, and "watches" did
not exist. What is left of `ours` is a fault, a person who answers at the screen, a model that writes, or
a helper that begins the real thing in another way than the program does. One place replaces a whole part
of ours: the desk in the tests of the screen and of the plain lines, which need a clock that the test
moves. `packages/cli/test/tui/terminal.test.ts` has the real desk there. "Open" has no reason yet (`LATER`).
"Now" is the output of `scripts/find_doubles.py --list` on 2026-12-26; "–" means that the folder was not there before, and
for `apps/web` that nobody counted it then.

| | before: limit | outside | ours | now: limit | watches | outside | ours, with its reason | open |
|---|---|---|---|---|---|---|---|---|
| `apps/web` | – | – | – | 0 | 1 | 0 | 4 | 0 |
| `crates/harness-kernel` | 0 | 0 | 1 | 0 | 0 | 0 | 2 | 0 |
| `crates/harness-store` | 0 | 0 | 3 | 0 | 0 | 0 | 3 | 0 |
| `crates/harness-trust` | 0 | 0 | 4 | 0 | 0 | 0 | 4 | 0 |
| `packages/bff` | 0 | 0 | 13 | 0 | 4 | 0 | 21 | 0 |
| `packages/cli` | 0 | 2 | 27 | 0 | 6 | 1 | 24 | 0 |
| `packages/context` | 0 | 0 | 32 | 0 | 8 | 0 | 9 | 0 |
| `packages/cron` | 0 | 0 | 13 | 0 | 1 | 0 | 8 | 0 |
| `packages/gateways` | – | – | – | 0 | 0 | 0 | 2 | 0 |
| `packages/hooks` | 0 | 1 | 17 | 0 | 3 | 0 | 3 | 0 |
| `packages/mcp` | 0 | 1 | 8 | 0 | 0 | 1 | 8 | 0 |
| `packages/orchestrator` | 0 | 2 | 11 | 0 | 2 | 0 | 0 | 0 |
| `packages/organ-sdk` | – | – | – | 0 | 0 | 0 | 1 | 0 |
| `packages/protocol` | 0 | 0 | 2 | 0 | 0 | 0 | 2 | 0 |
| `packages/router` | 0 | 0 | 2 | 0 | 0 | 0 | 2 | 0 |
| `packages/runtime` | 0 | 4 | 89 | 0 | 45 | 1 | 46 | 13 |
| `packages/testkit` | 0 | 1 | 1 | 0 | 1 | 1 | 0 | 0 |
| `packages/tools` | 0 | 0 | 32 | 0 | 9 | 0 | 22 | 0 |
| `python/tests/harness_eval` | 20 | 18 | 88 | 27 | 1 | 15 | 34 | 0 |
| `python/tests/harness_evolve` | – | – | – | 1 | 1 | 0 | 3 | 0 |
| `python/tests/harness_experiments` | – | – | – | 0 | 0 | 0 | 2 | 0 |
| `python/tests/harness_memory` | 5 | 0 | 20 | 5 | 7 | 0 | 4 | 0 |
| `python/tests/harness_protocol` | 0 | 1 | 2 | 0 | 0 | 0 | 3 | 0 |
| `python/tests/harness_voice` | 3 | 4 | 5 | 3 | 0 | 4 | 4 | 0 |
| `scripts/tests` | 1 | 4 | 13 | 1 | 0 | 4 | 4 | 0 |
| all | 29 | 38 | 383 | 37 | 89 | 27 | 215 | 13 |

Test files that can start the real kernel, before and after. Each of them takes in the helper that starts
it, by itself or through another helper. Not every one has to use it, so this is an upper limit. "Now" was counted on 2026-12-24;
some packages have more test files today:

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

- `packages/runtime/test/learning/` and `support/made-up.ts`. The kernel, the store and the
  memory program are real there. The folder in which a request is played again, and the commands in
  it, are not: they do not go through the sandbox of the kernel. The product has no such folder yet
  (`ReplayPlace` has no implementation), so playing a request again after a correction, and what is learned from it, are shown only with the stand-in.
- The switch for automatic changes. It needs a sealed Ring 0, and only a person can seal
  it. One answer of the real kernel is changed there.
- Every provider on the internet, and every model server of a person. Seven kinds of servers are played as their own pages and
  sources describe them (`packages/runtime/test/support/played-servers.ts`). A real request costs money, or needs a server that is not ours.
  `models check` asks a real server on this computer, and [PROVIDERS.md](PROVIDERS.md) says how to try one on the internet.
