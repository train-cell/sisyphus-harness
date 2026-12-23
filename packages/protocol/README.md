# @harness/protocol

Generated contract types and validators, and the TypeScript client of the kernel (`src/client/`).

## Client

- `KernelClient` connects to the kernel and makes calls from the method table (`src/client/methods.ts`).
  The parameters and the answer of every method are checked against its description. A key the table does
  not have is refused with `ERR_SCHEMA_UNKNOWN_FIELD`, in the parameters and in the answer alike.
- After a lost connection a call is retried by its `repeat` behaviour, which the kernel also prints
  (`harness-kernel --methods`). `command_id` and `same_key` calls may be sent again. A `not_safe` call ends
  with outcome `unknown_outcome` and retry `never`.
- `follow(runId)` (`src/client/follow.ts`) is **TypeScript only**. The Python client has no `follow()`. It reads
  `run.events`, then the live `run.event` notifications, and it ends on a terminal event (`TERMINAL_EVENTS`:
  `done` and `error` for now). When the kernel names the terminal event of a cancelled run, add that name to
  `TERMINAL_EVENTS` and to the schema.

## Method description for Python

`python/harness_protocol/client/methods.json` is written from the TypeScript table by
`scripts/describe-methods.ts`. The TypeScript test `test/client/description.test.ts` keeps the file equal to the
table, so the Python client checks the same rules.

Run the TypeScript client tests with `node_modules/.bin/vitest run packages/protocol/test/client`.
