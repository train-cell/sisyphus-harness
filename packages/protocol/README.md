# @harness/protocol

Generated contract types and validators, and the TypeScript client of the kernel (`src/client/`).

## Client

- `KernelClient` connects to the kernel and makes calls from the method table (`src/client/methods.ts`).
  The parameters and the answer of every method are checked against its description. A key the table does
  not have is refused with `ERR_SCHEMA_UNKNOWN_FIELD`, in the parameters and in the answer alike.
- A call is sent again only when its method repeats (`repeat` in `harness-kernel --methods`) and its
  connection was lost before the kernel answered. A write with `command_id` gets one command ID per logical
  command when the caller gives none; it is sent again with the same ID, on a new connection, until the call's
  deadline. A `same_key` write (`store.put_blob`) is sent again the same way. If an earlier attempt may have
  reached the kernel, the final error keeps outcome `unknown_outcome`.
- A kernel with as many clients as it takes refuses the next connection (`ERR_TOO_MANY_CLIENTS`) before it reads a word of it. The client asks
  for a connection again until its deadline for connecting, and then gives this reason. No call was sent before that.
- Never sent again by the client: reads, `not_safe` writes (`kernel.shutdown`, `trust.secret_set`, `trust.device_pair`: outcome
  `unknown_outcome`, retry `never`), and every kernel answer. `ERR_COMMAND_CONFLICT`, `ERR_STALE_BASE` and `ERR_NEEDS_REVIEW`
  are typed errors (`CommandConflictError`, `StaleBaseError`, `NeedsReviewError`), so a caller can tell them
  apart. `NeedsReviewError` means that a person must look at the store command before it can be repeated.
  `ERR_STALE_LEASE` stops the client; it never connects again by itself.
- `test/client/kill-proof-real.test.ts` proves the rule against the real kernel: clients write with command IDs
  while the kernel is killed with SIGKILL and started again (at least 20 kills, each with a call open), and the
  store then holds one effect per command, with the same answer for a repeat. The Python test
  `python/tests/harness_protocol/test_client_kill_real.py` makes the same proof.
- `test/client/store-after-crash-real.test.ts` (and `test_client_store_crash_real.py`): a blob write answered
  before a SIGKILL gives the first answer again, field for field, after the kernel is started again.
- A kernel that a test starts runs with `--stop-when-stdin-closes`, and its standard input is a pipe that the
  test program holds. It stops when the program exits, and also when the program is killed with SIGKILL
  (`test/client/kernel-exit.test.ts`, `python/tests/harness_protocol/test_client_kernel_exit.py`).
- `follow(runId)` (`src/client/follow.ts`) is **TypeScript only**. The Python client has no `follow()`. It reads
  `run.events`, then the live `run.event` notifications. It ends after the event that ends the run: a `done` or
  `error` event whose payload has `terminal_state`. An `error` event without one reports a failure in a run that
  goes on. The kernel sends nothing more for a run that has ended, no keep-alive either. So the follow also ends
  after a reset whose snapshot has ended, and at once when the run had ended at the sequence number it starts from
  (it asks with `run.get`). `close()` of the client ends its follows with `ERR_CLOSED`.
- `ProgramRunner` (`src/client/programs.ts`) starts programs through `trust.run_sandboxed`, for the hooks of a run and for the kit
  that checks plugins. It is **TypeScript only** too. `ProgramError` says why a program could not be started.
- The deadline of a call holds in every step, also while the client connects again and while the kernel does not read.
  It is 10 seconds when the caller names none, and 30 for a method whose answer can take longer (`deadlineMs` in the table).

## Method description for Python

`python/harness_protocol/client/methods.json` is written from the TypeScript table by
`scripts/describe-methods.ts`. The TypeScript test `test/client/description.test.ts` keeps the file equal to the
table, so the Python client checks the same rules.

Run the TypeScript client tests with `node_modules/.bin/vitest run packages/protocol/test/client`.
