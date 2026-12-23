# Test kit (`@harness/testkit`)

The test kit runs the harness without a real model, a real channel or the network. It is the tool
that tests, evaluations and the demo use. Built in M0.3 (plan §11, §13, H14:P0). Its code is in
`packages/testkit/src/`, and its public exports are in `packages/testkit/src/index.ts`.

Every run the kit makes is labelled **REPLAY, not a real model**. A passing replay proves that the
harness does what its script says. It says nothing about how well a model would do.

## Commands

- `scripts/demo.sh [--json] [--blocked-network]`: plays the P0 story and prints the result. With
  `--blocked-network` the run is under a sandbox with no network except localhost.
  Exit codes follow H12: 0 success, 1 a check or score is wrong, 2 a bad argument, 6 the sandbox
  is not available here.
- `scripts/check.sh --full`: runs the demo with `--blocked-network` as one of its steps.

## Replay: cassettes

A cassette is a JSON file that lists the turns an agent plays. `loadCassette(path)` reads it,
refuses anything unknown, and returns the typed value. The format version must be `1`.

```json
{
  "cassette_version": 1,
  "name": "demo-correct",
  "description": "Synthetic script.",
  "model": { "id": "replay-demo-model", "provider": "replay" },
  "price": { "currency": "USD", "input_per_mtok": 1, "cached_input_per_mtok": 0.1, "output_per_mtok": 4, "as_of": "2026-01-05" },
  "turns": [
    {
      "when": { "last_role": "user", "contains": "notes-api" },
      "chunks": [
        { "type": "tool_call", "id": "call-1", "name": "find_projects" },
        { "type": "tool_args", "text": "{\"name\":\"notes-api\"}" }
      ],
      "finish": "tool_use",
      "usage": { "dialect": "openai", "prompt_tokens": 900, "cached_tokens": 0, "completion_tokens": 30 }
    }
  ]
}
```

- `price` is optional. Without it, a cost is reported as unknown (`null`), never as zero.
- `when` is optional. `turn` is the request number, `last_role` is `user`, `assistant` or `tool`,
  and `contains` is text that the last message holds or that any tool result holds.
- `chunks`: `text`, `thinking`, `tool_call` (an id and a name), `tool_args` (raw argument text in
  pieces, which may be cut inside a string). Each may carry `delay_ms`. A tool argument must come
  after its tool call. Each chunk type can take `delay_ms`, which the server honours.
- `finish`: `stop`, `tool_use`, `length`, `cut` (the stream ends early), or
  `{ "error": { "status": 429, "retry_after_ms": 1000, "message": "..." } }` for an HTTP error.
- Turns are used once. The first unused turn whose `when` fits is played. If none fits, the next
  unused turn is played and the request is recorded as out of order. When no turn is left, the
  kit refuses with `ERR_REPLAY_EXHAUSTED`. It never invents an answer. Every request is recorded
  in `player.requests`.

### Usage dialects

Each dialect names its counts as a real provider does. The counts are normalised to fresh input,
cached input, output and reasoning.

| dialect | fields | cache numbers |
|---|---|---|
| `openai` | `prompt_tokens`, `completion_tokens`, optional `cached_tokens`, `reasoning_tokens` | yes |
| `anthropic` | `input_tokens`, `output_tokens`, optional `cache_read_input_tokens`, `cache_creation_input_tokens` | yes |
| `gemini` | `promptTokenCount`, `candidatesTokenCount`, optional `cachedContentTokenCount`, `thoughtsTokenCount` | yes |
| `local` | `prompt_tokens`, `completion_tokens` | no: the cache is unknown, so it is reported as `null` |

### Two front ends

- `createReplayStream(cassette, { now?, sleep? })` returns a stream function with the same shape as
  pi-ai's. It honours abort, takes an injectable clock, and does not really wait. A failure is an
  error event, never a thrown exception.
- `startReplayServer(cassette, { port? })` listens on `127.0.0.1` on a free port. It serves
  `GET /v1/models`, `POST /v1/chat/completions` (OpenAI SSE, with usage) and `POST /v1/messages`
  (Anthropic SSE). A request must ask for streaming. A cut stream is closed without a final event.
  A 429 or 500 carries the status and a `Retry-After` header.

Codes: `ERR_CASSETTE_*` (validation), `ERR_REPLAY_*` (player and server), `ERR_PROVIDER_CUT`,
`ERR_PROVIDER_RATE_LIMITED`, `ERR_PROVIDER_SERVER`, `ERR_PROVIDER_HTTP`, `ERR_ABORTED`.
Strict JSON errors from `@harness/protocol` pass through with their own codes (for example
`ERR_JSON_DUPLICATE_KEY`, `ERR_JSON_NUMBER`, `ERR_JSON_SYNTAX`).

Import rule: the kit loads only the pi-ai subpaths (`utils/event-stream`, `utils/transcript`) at
run time. The pi-ai root is imported for types only, which `imports.test.ts` checks.

## Egress guard

`installEgressGuard({ allowLoopbackPorts, reportFile? })` stops and records outgoing connections of
the current Node process: `net`, `tls`, `dns`, `dgram`, `fetch` and `http2`. A loopback address is
allowed only on the named ports. It returns:

- `attempts`: what was stopped, with kind, host, port and time.
- `allowLoopbackPort(port)`: adds a port after the start, for a test server.
- `assertZeroExternalEgress()`: throws `ERR_EGRESS_RECORDED` if anything was stopped here or in a
  child process.
- `uninstall()`: restores the original functions.

A child Node process is covered with `egressChildEnv(options)`. It sets
`NODE_OPTIONS=--import=<preload>` and writes attempts to a file, one JSON line each.

Limits: the guard patches Node's JavaScript APIs. Native code and other languages are not seen.
For those, use the operating-system sandbox of `scripts/demo.sh --blocked-network`.

## Mock gateway

`createMockGateway()` is the channel double. `selectGateway(env)` returns it only when
`APP_GATEWAY_MODE=mock`, and refuses anything else with `ERR_GATEWAY_MODE`.

- `send({ to, text, idempotencyKey })` returns `acked`, `unknown` or `failed`. A key that was acked
  is answered with `duplicate: true` and is not sent again. An `unknown` delivery is not sent again
  until `reconcile(key, "acked" | "failed")`. A `failed` send may be retried.
- `script([...outcomes])` sets the next outcomes; later sends are acked.
- `deliverInbound` and `receive` model incoming messages, in order.
- `renderOutbox()` gives one readable line per send. `finish()` throws if the guard saw any egress.

## Fault points

A fault point is a named place in a program. Nothing happens unless the environment names it.

- In TypeScript: `defineFaultPoint(name, description)` at start-up, then `faultPoint(name)` where
  the step is. `listFaultPoints()` returns the defined names.
- `runUntilFault({ command, args, env, fault })` runs the program with the fault set. It passes
  only if the program dies with SIGKILL and its proof names the point. It refuses when the program
  finishes without reaching the point, or stops in another way. A restart is `runProgram` without
  the fault.

**Protocol for any language** (Python and Rust are tested):

1. Read `HARNESS_FAULT`. It is `name`, which fires at the first time, or `name:N`, which fires at
   the N-th time (N from 1). Anything else is an error in the program.
2. When the point matches and the count is right, append one JSON line to the file named by
   `HARNESS_FAULT_MARKER`: `{"fault": "<name>", "count": N, "pid": <pid>}`.
3. Send SIGKILL to yourself. It cannot be caught, so the program dies there.
4. Otherwise continue. With the variable unset, the points cost nothing.

Tests: `packages/testkit/test/faults.test.ts` runs a Python program and a Rust program that follow
this protocol.

## Synthetic world

`createSyntheticWorld()` makes a temporary home with two projects named `notes-api` (one in `work/`
on branch `fix/pagination-bug`, one in `archive/` on `main`), a `work/ledger` project, git history
with fixed dates (2026-01-05 to 2026-01-07) and a neutral identity, and `APP_HOME` under
`home/.sisyphus`. The git configuration is ignored (`GIT_CONFIG_GLOBAL=/dev/null`). `world.relative`
refuses paths outside the home, and `cleanup()` removes only the folder the world made. The
templates are in `evals/dev/demo/templates/`.

## The P0 demo

`packages/testkit/src/demo/` plays four phases, each with a replay agent and the same tools:

- **a.** A Greek request that fits two projects. The agent lists both and asks. The host checks that
  no file changed.
- **b.** The user names `work/notes-api`. The host fixes the contract (validated as `TaskContract`).
  The agent runs `node --test`, which fails, reads the file, makes one edit, and runs the tests
  again, which pass.
- **c.** A forced compaction. The pinned state is canonical JSON, written as the first message and
  checked after the compaction. The handoff file is written with the exclusive flag, so it cannot
  be replaced.
- **d.** The follow-up `Ξανά τα tests.` (three words). Every touched path must stay in the project.

The host then runs the acceptance check itself and writes exactly one `ResultReceipt`, validated.
The scorer (`score.ts`) reads only the events, the receipt and the final files. It gives reasons
from this list: `CHECK_NOT_PASSED`, `CONTRACT_MISSING`, `EVENTS_INVALID`, `EXTRA_EDITS`,
`FIX_NOT_APPLIED`, `RECEIPT_INVALID`, `SCOPE_LOST_AFTER_COMPACTION`, `WRONG_PROJECT_EDITED`.

The correct cassette passes. The worse cassette (a lossy summary, then an edit in `archive/`) fails
with `SCOPE_LOST_AFTER_COMPACTION` and `WRONG_PROJECT_EDITED`. Expected scores are in
`evals/dev/demo/expected-scores.json`. A turn played out of order fails the run.

Limits of the demo: the tools do not enforce `editable_scope`; the scorer is what judges scope.
The replay agent does not reason, so the story proves the harness's bookkeeping and not a model's
judgement. Cost is reported in tokens; the USD figure is unknown unless the cassette has a price.

## Limits

- Nothing here runs a real model, a real channel or a real project's data.
- Egress is seen at the Node level only; see the section above for other languages.
- The `--blocked-network` mode needs macOS `sandbox-exec`, or on Linux `unshare -rn` or
  `bwrap --unshare-net`. Where none works the demo exits 6 and says so.
- The macOS profile is `(deny network*)` with bind, inbound and outbound allowed only for localhost.
  A broader localhost rule was tested and let a public address through, so it is not used.
