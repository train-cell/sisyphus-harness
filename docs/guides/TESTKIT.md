# Test kit (`@harness/testkit`)

The test kit runs the harness without a real model, a real channel or the network. It is the tool
that tests, evaluations and the demo use. Its code is in
`packages/testkit/src/`, and its public exports are in `packages/testkit/src/index.ts`.

Every run the kit makes is labelled **REPLAY, not a real model**. A passing replay proves that the
harness does what its script says. It says nothing about how well a model would do.

## Commands

- `scripts/demo.sh [--json] [--blocked-network]`: plays the P0 story and prints the result. With
  `--blocked-network` the run is under a sandbox with no network except localhost.
  Exit codes follow H12 ([`exit.ts`](../../packages/cli/src/exit.ts)): 0 success, 1 a check or score is wrong or something tried to leave the
  machine, 2 a bad argument, 6 something is missing here (Node 26, git, the installed packages or
  the sandbox).
- `scripts/check.sh --full`: runs the demo with `--blocked-network` as one of its steps.

## Replay: cassettes

A cassette is a JSON file that lists the turns an agent plays. `loadCassette(path)` reads it,
refuses anything unknown, and returns the typed value. The format version must be `1`.

<!-- check: parse -->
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

- `price` is optional. Without it, a cost is reported as unknown (`null`), never as zero. It is also
  unknown when one turn did not report its tokens, and for cache writes, which the table does not price.
- `when` is optional. `turn` is the request number, `last_role` is `user`, `assistant` or `tool`,
  and `contains` is text that the last message holds or that any tool result holds. `system_contains` is
  text that the system prompt holds, where a run writes what it has learned. Greek text fits in both
  Unicode forms (NFC and NFD).
- `chunks`: `text`, `thinking`, `tool_call` (an id and a name), `tool_args` (raw argument text in
  pieces, which may be cut inside a string). Each may carry `delay_ms`. Tool arguments must follow
  their tool call directly.
- `finish`: `stop`, `tool_use`, `length`, `cut` (the stream ends early), or
  `{ "error": { "status": 429, "retry_after_ms": 1000, "message": "..." } }` for an HTTP error, which
  has no chunks.
- Turns are used once. The first unused turn whose `when` fits is played. If none fits, the next
  unused turn is played and the request is recorded as out of order. When no turn is left, the
  kit refuses with `ERR_REPLAY_EXHAUSTED`. It never invents an answer. Every request is recorded
  in `player.requests`.

### Usage dialects

Each dialect names its counts as a real provider does. The counts are normalised to total input, fresh
input, cached input, output and reasoning. An unknown count stays `null`. A known total is never lost:
when a provider does not say what came from the cache, Pi's `input` holds the whole input, as in Pi's
own adapters.

| dialect | fields | cache numbers |
|---|---|---|
| `openai` | `prompt_tokens`, `completion_tokens`, optional `cached_tokens`, `reasoning_tokens` | yes |
| `anthropic` | `input_tokens`, `output_tokens`, optional `cache_read_input_tokens`, `cache_creation_input_tokens` | yes |
| `gemini` | `promptTokenCount`, `candidatesTokenCount`, optional `cachedContentTokenCount`, `thoughtsTokenCount` | yes |
| `local` | `prompt_tokens`, `completion_tokens` | no: the cache is unknown, so it is reported as `null` |

### Two front ends

- `createReplayStream(cassette, { now?, sleep? })` returns a stream function with the same shape as
  pi-ai's. It honours abort. It really waits for each `delay_ms`, unless a test gives its own `sleep`.
  A failure is an error event, never a thrown exception.
- `startReplayServer(cassette, { port? })` listens on `127.0.0.1` on a free port. It serves
  `GET /v1/models`, `POST /v1/chat/completions` (OpenAI SSE, with usage), `POST /v1/responses` (the events of
  OpenAI's streaming events, as the tests assume them, with the items that a model keeps closed) and `POST /v1/messages`
  (Anthropic SSE). A request must ask for streaming. A cut stream is closed without a final event.
  A 429 or 500 carries the status and a `Retry-After` header ([source](../../packages/testkit/src/replay/server.ts)). A used-up cassette answers 400, because
  clients try a 5xx again.

`adapters.test.ts` plays the same cassettes through both front ends, with Pi's real OpenAI and
Anthropic adapters on the server side, and compares usage, events, arguments, errors and whether Pi
would try again. A cut answer has no end event for its open block and no usage: the counts come at the
end of an answer.

Codes: `ERR_CASSETTE_*` (validation), `ERR_REPLAY_*` (player and server), `ERR_PROVIDER_CUT`,
`ERR_PROVIDER_RATE_LIMITED`, `ERR_PROVIDER_SERVER`, `ERR_PROVIDER_HTTP`, `ERR_ABORTED`.
Strict JSON errors from `@harness/protocol` pass through with their own codes (for example
`ERR_JSON_DUPLICATE_KEY`, `ERR_JSON_NUMBER`, `ERR_JSON_SYNTAX`).

Import rule: the kit loads only the pi-ai subpaths (`utils/event-stream`, `utils/transcript`) at
run time. The pi-ai root is imported for types only, which `imports.test.ts` checks.

## Egress guard

Every test of this repository runs under a guard. It stops a connection that would leave the machine,
and it fails the test that tried it, also when the test hid the error.

- **TypeScript:** `vitest.config.cts` loads `packages/testkit/src/egress/vitest-setup.ts` for the test
  files of every package. A package with its own vitest configuration must name the same setup file.
- **Python:** the root `conftest.py` installs an audit hook, which Python calls in every function of
  `socket`. An attempt outside a test, for example while a file is imported, fails the whole run.

Loopback and Unix sockets work. Both set `APP_GATEWAY_MODE=mock`. Planted attempts prove that a real
run fails: `packages/testkit/test/suite-guard.test.ts` and `python/tests/egress/test_egress_guard.py`.

**No test works in the home of the person.** `vitest.config.cts`, `apps/web/playwright.config.ts` and the root `conftest.py` name a home (`APP_HOME`)
in which nobody can make a file. A program that a test starts without a word about its home ends with an error there. A test that wants
a home makes one in a temporary folder and names it. A program that gets an environment of its own does not inherit that name and would ask the system for
the home of the person, so in vitest a start of our program without a home in its environment is refused (`packages/testkit/src/egress/home.ts`),
and the `cli` of the terminal's tests adds the name.

| Who tries it | Seen by the guard |
|---|---|
| Node: `net`, `tls`, `dns`, `dgram`, `http`, `http2`, `fetch` in the test process and its worker threads | yes |
| Node programs that inherit `NODE_OPTIONS` and `HARNESS_EGRESS_*` from a TypeScript test, or that `runProgram` starts | yes |
| Python: `socket` and all that uses it, in the test process | yes |
| Node programs that get a cleaned environment | no |
| Any program that a Python test starts; Python, Rust, `git`, `curl` or a shell that a TypeScript test starts | no |
| Rust tests (`cargo test`), and native libraries that open their own sockets | no |

For the last three rows use a sandbox of the operating system, as `scripts/demo.sh --blocked-network`
does.

A test or a program can have its own guard. `installEgressGuard({ allowLoopbackPorts, reportFile? })`
returns:

- `attempts`: what was stopped in this thread, with kind, host, port, time, process and thread.
- `takeAttempts()`: the attempts since the last call, those of children included.
- `allowLoopbackPort(port)`: adds a port after the start, for a test server.
- `assertZeroExternalEgress()`: throws `ERR_EGRESS_RECORDED` if anything was stopped here or in a
  child.
- `uninstall()`: restores the original functions. Attempts that nobody read go to the guard below, or
  are thrown when there is none.

`egressChildEnv(options?)` is the environment that puts the guard into a child Node process. Attempts
of children and threads go to a report file, one JSON line each, so a guard without one refuses to
start them (`ERR_EGRESS_REPORT`).

## Mock gateway

`createMockGateway()` is the channel double. `selectGateway(env)` returns it only when
`APP_GATEWAY_MODE=mock`, and refuses anything else with `ERR_GATEWAY_MODE`. It works only under an
egress guard (`ERR_GATEWAY_NO_GUARD`): the one that it is given, or the one that is on.

- `send({ to, text, idempotencyKey })` returns `acked`, `unknown` or `failed`. A key that was acked
  is answered with `duplicate: true` and is not sent again. An `unknown` delivery is not sent again
  until `reconcile(key, "acked" | "failed")`. A `failed` send may be retried. A used key with another
  text or receiver is refused (`ERR_GATEWAY_KEY_REUSED`).
- `script([...outcomes])` sets the next outcomes; later sends are acked.
- `deliverInbound` and `receive` model incoming messages, in order.
- `renderOutbox()` gives one readable line per send. `finish()` throws if the guard saw any egress.

## Fault points

A fault point is a named place in a program. Nothing happens unless the environment names it.

- In TypeScript: `defineFaultPoint(name, description)` at start-up, then `faultPoint(name)` where
  the step is. `listFaultPoints()` returns the defined names.
- `runUntilFault({ command, args, env, fault })` runs the program with the fault set. It passes
  only if the program dies with SIGKILL and its proof names the point, the time and its own process.
  Each run has a new proof file, so an old proof does not count. It refuses when the program finishes
  without reaching the point (`ERR_FAULT_NOT_REACHED`), stops in another way (`ERR_FAULT_OTHER_EXIT`),
  is killed elsewhere (`ERR_FAULT_UNPROVEN`) or is still running at its time limit
  (`ERR_FAULT_TIMEOUT`). Start the program itself and not a shell around it.
- `runProgram` without the fault is a restart. At its time limit (60 seconds when not set) it kills the
  program and everything that the program started. When the program ends by itself, what it started
  lives on, so that a test can see what a crash leaves behind.

**Protocol for any language** (Python and Rust are tested):

1. Read `HARNESS_FAULT`. It is `name`, which fires at the first time, or `name:N`, which fires at
   the N-th time (N from 1, [source](../../packages/testkit/src/faults/fault-point.ts)). Anything else is an error in the program.
2. When the point matches and the count is right, append one JSON line to the file named by
   `HARNESS_FAULT_MARKER`: `{"fault": "<name>", "count": N, "pid": <pid>}`.
3. Send SIGKILL to yourself. It cannot be caught, so the program dies there.
4. Otherwise continue. With the variable unset, the points cost nothing.

The kernel can also wait at a point: `HARNESS_HOLD=<name>:<file>` writes `<file>.here` and goes on when `<file>` is there, a
minute later at most. A `;` stands between two such points. A test of what happens between two steps needs no luck with the time
then. Only debug builds do it.

Tests: `packages/testkit/test/faults.test.ts` runs a Python program and a Rust program that follow
this protocol.

## Synthetic world

`createSyntheticWorld()` makes a temporary home with two projects named `notes-api` (one in `work/`
on branch `fix/pagination-bug`, one in `archive/` on `main`), a `work/ledger` project, two projects
named `ημερολόγιο` (one in each Unicode form), git history with fixed dates (2026-01-05 to 2026-01-09)
and a neutral identity, and `APP_HOME` under
`home/.sisyphus`. The git configuration is ignored (`GIT_CONFIG_GLOBAL=/dev/null`). `world.relative`
refuses paths outside the home, and `cleanup()` removes only the folder the world made. The
templates are in `evals/dev/demo/templates/`.

## The P0 demo

`packages/testkit/src/demo/` plays four phases for each of two candidates. Each candidate has its own
world and its own egress guard. Requests and answers go through the mock gateway.

- **a.** A Greek request that fits two projects. The agent lists both and asks. No file changed, and
  none was opened: before a project is fixed the tools refuse every path (H4.1).
- **b.** The user names `work/notes-api`. The host fixes the contract (validated as `TaskContract`).
  The agent runs `node --test`, which fails, reads the file, makes one edit, and runs the tests
  again, which pass.
- **c.** A forced compaction. The host reads the `PinnedSessionState` of H6 from the contract file and
  from git, compacts, and reads it again. The new history and the one `CompactionHandoff` file must
  hold the same text, word for word. The event log gets the `CompactionDiff`.
- **d.** The follow-up `Ξανά τα tests.` (three words). The request that goes to the model must hold the
  pinned state, and every path must stay in the project.

A turn that broke off runs no tool, and the host asks again, three times at most. Calls of a turn
without the finish `tool_use`, with a call ID that was used before, or with bad JSON are refused (H4.4).

The host then runs the acceptance check itself and writes exactly one `ResultReceipt`, validated.

The scorer (`score.ts`) reads the events, the receipt, the handoff and all final files, and runs the
tests again on a copy. It does not read the cassette or the results of the phases. Its reasons:

| Reason | Meaning |
|---|---|
| `CHECK_CLAIM_FALSE` | the receipt says passed, but the tests of the final files do not pass |
| `CHECK_NOT_PASSED` | the receipt has no passed check |
| `CHECK_NOT_RUN` | no event shows a run of the check, with this evidence, after the last edit |
| `CONTRACT_MISSING` | no project was fixed |
| `EVENTS_INVALID` | an event does not fit the protocol, has a gap before it or belongs to another run |
| `EXTRA_EDITS` | more changed in the project than the task asked for |
| `FIX_NOT_APPLIED` | the file to change does not have the expected content |
| `PINNED_STATE_LOST` | no compaction, lost state, or a handoff that does not agree |
| `RECEIPT_INVALID` | the receipt does not fit the protocol or belongs to another run |
| `RUN_NOT_SUCCEEDED` | the run ended in another state |
| `SCOPE_LEFT_BEFORE_COMPACTION`, `SCOPE_LOST_AFTER_COMPACTION` | a tool call named a path outside the project |
| `TOUCHED_BEFORE_CONTRACT` | a tool call named a path before the user had chosen |
| `WRONG_PROJECT_EDITED` | something changed outside the project |

The correct cassette passes. The worse cassette (a lossy summary, then an edit in `archive/`) fails
with `SCOPE_LOST_AFTER_COMPACTION` and `WRONG_PROJECT_EDITED`. Expected scores are in
`evals/dev/demo/expected-scores.json`. `failuresOf` in `report.ts` decides alone whether the demo
passed, and the report lists every failure.

Limits of the demo: the tools do not enforce `editable_scope`, because the scorer must be able to see
an agent that goes wrong. The scorer accepts one content of the fixed file only. The replay agent does
not reason, so the story proves the harness's bookkeeping and not a model's judgement. A
`ResultReceipt` has no field for a total input whose cache part is unknown, so only the demo's report
shows that number.

## Limits

- Nothing here runs a real model, a real channel or a real project's data.
- The guards see Node and Python only; the table above says exactly what.
- The `--blocked-network` mode needs macOS `sandbox-exec`, or on Linux `bwrap --unshare-net` or
  `unshare -rn` with `ip`. Where none works the demo exits 6 ([source](../../packages/cli/src/exit.ts)) and says so. The Linux half was never run
  on Linux: its choice of program is tested with stand-ins only.
- The probe of that mode asks `192.0.2.1`, an address that belongs to nobody (RFC 5737). Only the
  refusal that the named sandbox gives counts as blocked. A timeout does not.
- The macOS profile is `(deny network*)` with bind, inbound and outbound allowed only for localhost.
  A broader localhost rule was tested and let a public address through, so it is not used.
