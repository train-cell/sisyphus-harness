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
- Never sent again by the client: reads, `not_safe` writes (`kernel.shutdown`: outcome `unknown_outcome`,
  retry `never`), and every kernel answer. `ERR_COMMAND_CONFLICT` and `ERR_STALE_BASE` are typed errors
  (`CommandConflictError`, `StaleBaseError`), so a caller can tell them apart. `ERR_STALE_LEASE` stops the
  client; it never connects again by itself.
- `test/client/kill-proof-real.test.ts` proves the rule against the real kernel: clients write with command IDs
  while the kernel is killed with SIGKILL and started again (at least 20 kills, each with a call open), and the
  store then holds one effect per command, with the same answer for a repeat. The Python test
  `python/tests/harness_protocol/test_client_kill_real.py` makes the same proof.
- `follow(runId)` (`src/client/follow.ts`) is **TypeScript only**. The Python client has no `follow()`. It reads
  `run.events`, then the live `run.event` notifications, and it ends on a terminal event (`TERMINAL_EVENTS`:
  `done` and `error`). The kernel ends a cancelled run with an `error` event whose payload has the terminal
  state `cancelled`, so a cancel needs no name of its own.

## Method description for Python

`python/harness_protocol/client/methods.json` is written from the TypeScript table by
`scripts/describe-methods.ts`. The TypeScript test `test/client/description.test.ts` keeps the file equal to the
table, so the Python client checks the same rules.

Run the TypeScript client tests with `node_modules/.bin/vitest run packages/protocol/test/client`.
