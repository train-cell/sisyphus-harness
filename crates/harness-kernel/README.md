# harness-kernel: the wire format

The kernel is the one process that writes the ledger and the store. Clients talk to it over a Unix socket.
This file is the reference for every client (decision 0002, "Socket protocol"; plan Appendix B and H1).

## Start, stop and the lock

```text
harness-kernel --app-home DIR [--idle-exit SECONDS] [--secret-store system|vault] [--vault-passphrase-file FILE]
harness-kernel --version
harness-kernel --methods
```

- `--methods` prints the method table as one JSON object and exits 0. It needs no app home and starts nothing.
  The clients compare their own tables with it (see "Methods in this build").

- `--secret-store` says where secrets are: the keychain of macOS or the Secret Service of Linux (`system`, the default of a release build), or the
  encrypted file `DIR/secrets/vault.enc` (`vault`), whose passphrase is in a private file (mode 0600). A debug build keeps secrets in memory
  unless it is told otherwise. The store is opened when it is needed first.

- One instance per app home. It holds `DIR/run/kernel.lock` for its whole life.
- A start that finds the lock held tries the lock and the socket again every 50 ms, for up to 5 s. The lock is taken
  as soon as the holder lets go, because a dying kernel closes its socket before it releases the lock. A socket that
  answers the handshake is attached to: the running version is printed (exit 0), or a version conflict is reported
  (exit 4). Exit 3 means the home is refused, or neither the lock nor the socket became available in time. Exit 2 is
  a usage error.
- The socket is `DIR/run/kernel.sock` (mode 0600 in a 0700 folder). It is removed on a clean stop.
- Stop with SIGTERM or with `kernel.shutdown`. `--idle-exit N` stops the kernel after N idle seconds with no client.

## Transport

- One JSON text per line, UTF-8, terminated by `\n`. Both directions.
- At most 4 MiB of content per line, not counting the newline. A longer line gets one answer with `id: null`
  and `ERR_JSON_SIZE`, and the connection closes.
- Every line is read with `parse_strict` rules: duplicate keys, NaN, numbers that overflow, nesting deeper than
  64 levels and lone surrogates are refused. The answer names the code.
- Up to 256 clients at a time, or a quarter of the open files that the user may have, but never fewer than 64. A client beyond that gets one `ERR_TOO_MANY_CLIENTS` answer and the connection closes. A run holds nine
  of them as long as it works, so about 28 runs fill 256 places, and seven fill 64. Both clients of this repository ask again, with growing pauses, until
  their time for connecting is over. A run in the background that finds no place in that time ends as `failed`.
- A new connection must send `kernel.handshake` within 10 seconds. A handshaken connection that sends nothing for
  5 minutes is closed. A reply that cannot be written within 10 seconds closes the connection.
- Each connection is its own thread, so a slow or half-open client blocks only itself.

## Principals and tokens

The first message must be `kernel.handshake`. The handshake may carry `session_token`:

| Token | Principal | Where it comes from |
|---|---|---|
| none | `anonymous` | nothing: only `kernel.ping`, `kernel.version` and `kernel.handshake` may be used |
| contents of `run/owner.token` | `owner` | the owner's own tools, which read the file of the app home |
| contents of `run/system.token` | `system` | the runtime of the same user |
| the token of a paired device | that device | `trust.device_pair`, once |

The two files are new at every start (64 hex characters, mode 0600). A token that is not one of these is refused
with `ERR_UNAUTHENTICATED`, and the connection closes.

A run token is returned by `run.submit`, `run.resume` and `run.take_over`, as `run_token`. It has the form `v1.<hex payload>.<hex HMAC-SHA-256>`
with the run ID, project, lease epoch and expiry in the payload. The key lives in memory for one start only, so a
token from an earlier start is refused. A run token is refused when its expiry has passed (the run's deadline, or
24 hours after creation when there is none), and when its lease epoch is older than the run's
(`ERR_STALE_LEASE`). A worker's connection may call only the methods its table row allows, and only for its run.

A device token stays good over restarts, until `trust.device_revoke`. A device may only ping, ask for the version, and answer approvals that name it, as the one that was asked or as a device that acts for the owner
(`trust.approval_resolve`). One that acts for the owner may also refuse a change of the harness that waits for the owner and take a change back
(`promotion.reject`, `promotion.roll_back`). A removed device loses its open connection at its next call.

A caller may add `caller` to a request. Its `principal`, `project_id`, `run_id` and `grant_id` are claims: a claim
that differs from the token is `ERR_DENIED`, and the answer does not say whether the other project exists.

## Messages

The examples of requests and answers were produced by the running kernel. The notification example shows the shape of `run.event`, which the kernel sends to a subscribed connection. Request ids match the `Id` pattern.

### 1. Handshake (the first message on every connection)

Request, `kernel.handshake` with the `Handshake` schema:

```json
{"jsonrpc":"2.0","id":"hs-1","method":"kernel.handshake","params":{"protocol":{"major":1,"minor":0},"client_name":"example-client","client_version":"0.1.0","capabilities":["kernel"]}}
```

Answer, `HandshakeReply`:

```json
{"jsonrpc":"2.0","id":"hs-1","result":{"protocol":{"major":1,"minor":0},"server_version":"0.1.0","capabilities":["kernel"],"instance_id":"kernel-24ac63c71081385f"}}
```

`capabilities` lists the namespaces that are registered in this build. A namespace that is missing is not offered.
Another protocol major is refused before anything else: `ERR_PROTOCOL_VERSION` with `-32600`, then the connection closes.
Any other first message gets `ERR_UNAUTHENTICATED` with `-32001`, then the connection closes.

With an owner token, the same request adds `"session_token":"<contents of run/owner.token>"` to `params`.

### 2. Call and success

Request:

```json
{"jsonrpc":"2.0","id":"p-1","method":"kernel.ping","params":{}}
```

Success, `RpcSuccess`:

```json
{"jsonrpc":"2.0","id":"p-1","result":{"pong":true}}
```

`kernel.version` answers `{"server_version":"0.1.0","protocol":{"major":1,"minor":0}}`.

### 3. Failure, `RpcFailure`

An unknown method (or one that this build does not register) answers `-32601`:

```json
{"jsonrpc":"2.0","id":"u-1","error":{"code":-32601,"message":"no method of this name is registered","data":{"code":"ERR_UNKNOWN_METHOD","retry":"never"}}}
```

A request that cannot be read has `"id":null`. A duplicate key:

```json
{"jsonrpc":"2.0","id":null,"error":{"code":-32700,"message":"the same key appears twice","data":{"code":"ERR_JSON_DUPLICATE_KEY","retry":"never"}}}
```

A request before the handshake:

```json
{"jsonrpc":"2.0","id":"p-1","error":{"code":-32001,"message":"the first message must be kernel.handshake","data":{"code":"ERR_UNAUTHENTICATED","retry":"never"}}}
```

A request that breaks the envelope (here `params` is missing) answers with the schema code and echoes the id when it is valid:

```json
{"jsonrpc":"2.0","id":"b-1","error":{"code":-32600,"message":"params is missing","data":{"code":"ERR_SCHEMA_REQUIRED","retry":"never"}}}
```

`retry` is `never`, `safe` or `after_reconcile`. `safe` means the same request may be sent again without a second
effect. A `-32603` (`ERR_INTERNAL`) message never shows internal details.

### 4. Notification, `RpcNotification`

A notification has no `id`. A connection that calls `run.events` with `follow: true` receives these three:

- `run.event`: one per committed event of the run, in order, each once. Its `params` are a `RunEvent`.
- `run.reset`: the subscriber fell too far behind (more than 1,000 events) or its cursor has expired. `params` are
  `{cursor, snapshot}`: the run record at the same commit, and the cursor from which the events go on.
- `kernel.keepalive`: sent to a subscribed connection after 30 seconds without a write, so that it is not closed as idle.

The `run.event` example:

```json
{"jsonrpc":"2.0","method":"run.event","params":{"schema_version":"1.0.0","run_id":"run-example","session_id":"session-example","run_seq":1,"ts_utc":"2026-12-23T10:00:00Z","event_type":"status","payload":{}}}
```

## Codes

| JSON-RPC | `data.code` | When |
|---|---|---|
| -32700 | `ERR_JSON_SYNTAX`, `ERR_JSON_DUPLICATE_KEY`, `ERR_JSON_NUMBER`, `ERR_JSON_DEPTH`, `ERR_JSON_UNICODE` | the line is not a strict JSON value |
| -32600 | `ERR_JSON_SIZE`, `ERR_PROTOCOL_VERSION`, `ERR_SCHEMA_*` | the line is too long, the major differs, or the envelope breaks its schema |
| -32601 | `ERR_UNKNOWN_METHOD` | no such method, or a method this build does not register |
| -32602 | `ERR_SCHEMA_*`, `ERR_CONTRACT_RULE` | parameters break their contract; `message` names the path |
| -32001 | `ERR_DENIED`, `ERR_UNAUTHENTICATED` | the caller may not use the method, or has no valid token or handshake. The codes of trust and guards in each of these rows are in the table of decision 0002 |
| -32002 | `ERR_COMMAND_CONFLICT`, `ERR_STALE_LEASE`, `ERR_WORKER_ALIVE`, `ERR_INVALID_TRANSITION`, `ERR_WRITE_TAKEN` | state conflicts from the ledger. `ERR_WRITE_TAKEN`: another run of the same task that works may change this place |
| -32003 | `ERR_NOT_FOUND` | not found, or not visible to the caller (the same answer for both) |
| -32004 | `ERR_TOO_MANY_CLIENTS`, `ERR_LOW_DISK`, `ERR_LOCKED`, `ERR_REPLY_TOO_LARGE`, `ERR_BLOB_TOO_LARGE` | limits. `ERR_TOO_MANY_CLIENTS` (the 65th connection) is not in decision 0002's table; this build adds it. `ERR_REPLY_TOO_LARGE`: the answer was over 4 MiB, so its bytes are kept as a blob of the caller's project and `data.details` gives `sha256` and `size`. Reading that blob is not a method yet. |
| -32005 | `ERR_RECONCILE_REQUIRED`, `ERR_APPROVAL_REQUIRED`, `ERR_LEDGER_CORRUPT`, `ERR_SCHEMA_TOO_NEW`, `ERR_NEEDS_REVIEW` | needs a person or reconciliation. `ERR_NEEDS_REVIEW` (a repeat of a command whose intent no known store state explains) is not in decision 0002's table; this build adds it |
| -32603 | `ERR_INTERNAL` | something the caller cannot fix. A debug build that finds an answer which does not match its contract sends this, with the method and the path of the member in `message` |

## Methods in this build

`harness-kernel --methods` prints the table as JSON: one object per registered method, sorted by name, with
`principals`, `writes`, `repeat`, `params` and `result`, then `shapes` (each object type that has no contract type,
with its exact members) and the notifications with their `type`. `params` and `result` name a contract type, a shape or
`[T]` for a list. `params` is `null` only for the nineteen methods that take nothing. `repeat` is `null` for a read, and otherwise
`command_id`, `same_key` (with its `key`) or `not_safe` (with its `reason`). The clients compare their own tables with
this output. The table in `src/table.rs` is the source, and every name is checked against Appendix B. In this build 95
methods are reads, 93 writes take a `command_id`, `store.put_blob` is keyed by its content, and `kernel.shutdown`, `trust.secret_set`,
`trust.device_pair`, `trust.place_add`, `trust.place_remove`, `codeidx.open_server`, `codeidx.talk_server`, the two of `provider.*`, `mcp.sign_in`, `mcp.open_request`, `mcp.open_program`, `mcp.read_answer`, `ability.begin_exam`, `ability.judge` and
`ability.end_exam` are not safe to repeat.

Registered now, by namespace (205 methods):

- `ability.*`: `hardware`, `record_hardware` (system only), `level`, `lower` (owner only), and the measurement of a model (system only):
  `exam_plan`, `begin_exam`, `next_exercise`, `judge`, `end_exam`; `brake`, `release_brake` (owner only).
- `kernel.*`: `ping`, `version`, `health`, `resource_status`, `away_mode_set`, `away_mode_status`, `shutdown`. `kernel.handshake` is the protocol's own
  method and is not in the table.
- `trust.*`: `check_permission`, `check_ring0_path`, `approval_create`, `approval_use` (both system only), `approval_list`, `approval_resolve` (the owner or a paired device), `review_allow` (system only),
  `run_sandboxed` (system only), `run_part` (system only), `run_place` (system only, M8.2), `place_add`, `place_remove` (both owner only), `place_list`, `kill_sandbox`, `secret_set`, `secret_command` (both owner only), `secret_status`, `secret_delete`, `device_pair`, `device_verify`,
  `device_revoke`, `device_list`, `webhook_verify` (system only), `redact`, `redact_many` (both system only).
- `guards.*`: `acquire_lock`, `release_lock`, `lock_holder` (it only looks), `check_budget`, `owner_budget`, `reserve`, `settle` (system only), `killswitch_status`, `set_killswitch`,
  `set_autopromote` (on only for the owner).
- `route.*`: `record` (system only), `list`, `outcomes`.
- `codeidx.*` (system only): `build_graph`, `changes`, `impact`, `search`, `read`, `propose_patch`, `open_server`, `talk_server`.
- `run.*`: `submit`, `get`, `list`, `cancel`, `resume`, `receipt`, `events`, `review`, `reconcile`; for the worker of the run
  `append_event`, `dispatch_effect`, `settle_effect`, `finish`, `renew_token`; for a run whose worker is lost `take_over`, `close`.
- `jobs.*` (M1.8): `start` (system only, a command that goes on after its turn), `list`, `read`, `stop` (owner or system).
- `tokenizer.*` (system only): `count`, `calibrate_drift`, `compress_tool_output`, `discover_local`, `list_profiles`, `tokenize_search`; for the worker of the run `weigh_request`.
- `mcp.*` (M8.2): `sign_in`, `sign_out` (both owner only), `sign_ins`, and for the worker of the run `open_request`, `read_answer`: a message to a server of tools with the token or a key of the owner, which stays in the kernel; `open_program` (system only): the program of such a server, with a key in its environment
- `provider.*`: for the worker of the run `open_request`, `read_answer`: a request to a model with the key of the owner, which stays in the kernel (of several keys the one that the run names), and `has_begun` for one that the run has sent itself; `now` (owner and system): how many requests each provider has.
- `ledger.*` (system only, but the owner may also call `session_search`, `get_entry`, `organ_accounts` and `organ_usage`): `session_create`, `session_get`, `session_list`, `session_update`, `session_search`,
  `fork_session`, `record_telemetry`, `query_telemetry`, `query_gaps`, `observe`, `keep_findings`, `write_span`, `query_trace`, `list_traces`,
  `save_turn_snapshot`, `get_turn_snapshots`, `session_turns`, `append_stream_event`, `replay_stream_events`, `outbox_enqueue`, `outbox_pending`,
  `outbox_ack`, `save_handoff`, `get_latest_handoff`, `append_entry`, `get_entry`, `get_branch`, `session_entries`, `prune_expired`,
  `record_organ`, `organ_accounts`, `organ_usage`, `pin_organ` (owner only).
- `store.*`: `put_blob`, `get_blob`, `stage_candidate`, `get_manifest`, `list_artifacts`, `list_organs`,
  `check_drift`, `rollback`, `approve_and_promote`, `archive_organ`, `restore_organ`, `last_good`,
  `restore_good`, `keep_good`, `disable_organ`, `enable_organ` (these four for the owner only).
- `cron.*`: `register`, `propose` (system only, for a run; the owner is asked), `pause`, `resume`, `trigger_now`, `history`, `list`, `record_execution` (system only).
- `flags.*`: `set`, `get`, `list`. `profiles.*`: `get`, `list`, `stage`, `verify` (system only). `ideas.*`: `add`, `resolve`, `list`.
- `promotion.*`: `propose`, `evaluate`, `ask_critic`, `ask_owner` (these four for the system only), `check_part`, `candidates`, `decision`, `reject`,
  `rollout`, `roll_back`, `accounts`, `approve` and `go_on` (owner only); for the system only `start_shadow`, `start_canary`, `promote`, `versions`, `note_shadow`, `drift_check`,
  `settle_drift`.
- `memory.*`: `get_note`, `graph`, `fts_search`, `index_sync` (system only), `list_probation`, `approve_probation`, `reject_probation`.
- `arena.*`: `register_experiment`, `record_run`, `record_result`, `finish_run`, `look`, `report`, `list_runs`, `get_run`.
- `trace.*` (owner only): `export_preview`, `export_run`: the spans of one run for the collector that the owner has set.

`store.approve_and_promote` takes the next step of the change that brings this version, and a version without an accepted change is refused with
`ERR_APPROVAL_REQUIRED` for every caller. `store.rollback` works also when the kill switch is off, and only to a version that came before the live one.

Not registered in this build: every method of the other chunks, each named in the table with its chunk. A method that
is not registered is absent from `capabilities` and answers `-32601`. The tests read Appendix B and list the methods
still missing; no entry waits for M1.1c any more.

The parameters of a `ledger.*` or record method are the ledger's own input type. A key that the type does not
have is refused with `ERR_SCHEMA_UNKNOWN_FIELD`, and nothing is written.

## Answers

- An optional member that is null is left out, because the schema allows the member to be absent, not null.
- A required member that the schema allows to be null stays null: `base_revision` of a task contract and of a receipt,
  and the usage counts that are unknown. The stored receipt that `run.receipt` answers is pruned the same way.
- Every answer has a type in the table: a contract type, a shape of `SHAPES`, or `[T]`. A shape has exactly its
  members; a member written `?T` may be absent, `T|null` may be null. A debug build checks every answer and every
  notification against its type before it is sent, and a mismatch is `ERR_INTERNAL` with the method and the path. A
  release build prunes the same way and does not check.

## Runs: submit, cancel and resume

- `run.submit` answers `{run, run_token}`. The run token is the only time the caller sees it.
- `run.cancel` takes `CancelRequest`: `command_id`, `run_id` and an optional `reason`, a free-text note of at most 500
  characters that is kept in the event. The kernel sets the typed `state_reason` from the caller's principal.
- `run.resume` answers `{run, run_token}`. It takes a new lease epoch and gives a new token. The old token is refused
  with `ERR_STALE_LEASE` for every method, also for a call that was waiting.
- `run.take_over` answers `{run, run_token}` for a run whose worker is lost, and `ERR_WORKER_ALIVE` while a connection
  with its token is open or was open in the last 5 seconds. `run.close` ends such a run as `crashed`.
  A run that reconciles is taken over the same way. While its worker lives, `run.resume` and `run.close` refuse it as well.

## The worker of a run

```json
{"jsonrpc":"2.0","id":"w-1","method":"run.append_event","params":{"command_id":"cmd-1","run_id":"run-1","event_type":"tool_start","payload":{"tool":"write"},"effects":[{"kind":"file_write","target":"notes.md"}]}}
{"jsonrpc":"2.0","id":"w-1","result":{"effect_ids":["effect-1"],"run_id":"run-1","run_seq":4,"state":"running"}}
```

An event may bring the message that it names: `"message":{"content":"…","entry":{"parent_entry_id":null,"turn_index":1,"role":"user","body":"…"}}`.
Both texts, the entry and the event are kept in one transaction, and the answer has `message` (the handle) and `entry_id`.

Then `run.dispatch_effect` with the effect ID, then the act itself, then `run.settle_effect` with the outcome
`confirmed`, `unknown`, or `not_applied` when the act was certainly never begun: then the run goes on at once. `run.finish` ends the run with its `ResultReceipt`. The decision is in
`docs/decisions/0002-kernel.md` ("What a worker writes").

## Questions, commands and limits

`docs/decisions/guards.md` has the reasons. The order for a command:

1. `trust.check_permission` answers `allow`, `ask` or `deny` with the reason, and says who may answer (`review` or `person`). It writes nothing.
   With `files: true` it has asked git too: where something would be lost that git does not have, only a person may answer.
2. When a person has to answer, `trust.approval_create` gives the question and its short code. `run.review` shows what waits: `approvals.questions`,
   and in `approvals.tampered` the ID of every open row that somebody changed. Show these to the person; a changed row is never shown as a question.
   When a person has said yes to exactly this action and nobody has used it, that approval is the answer, with the status `approved`.
   `owner_devices` of a question has the devices that may answer it for the owner. `approvals.answers` has what was answered, by whom, and when it was used.
3. `trust.approval_resolve` takes the contract `ApprovalDecision` from the owner, from the device that was asked, or from a device in `owner_devices`. The first answer counts.
4. `trust.run_sandboxed` with the same request, `wall_ms` and `approval_id` uses the yes once. Anything that is different from what was asked is
   `ERR_APPROVAL_DRIFT`. Its `command_id` is required. The answer has `end` (`exited`, `signal`, `deadline`, `output_limit`, `stopped`), `code`, and the
   digests of the two outputs, which `store.get_blob` reads. The call lasts as long as the command: use a connection of its own.
5. `trust.kill_sandbox` stops what runs, and so does everything that ends a run or gives it to another worker: `run.cancel`, `run.finish`,
   `run.close`, `run.take_over` and `run.resume`. The call of the command still gets its answer. The last two also end the open questions of the run
   (`expired`), because whoever has asked is gone. Read them with `run.review` before, to say so to the person.

`trust.device_pair` has four forms: `{acts_for_owner?}` from the owner gives an invitation, `{invitation, name}` pairs the device and gives its token once,
`{device_id, acts_for_owner}` from the owner gives or takes the right to answer for the owner, and `{name}` from the owner makes a token for a program.
That name begins with `api:`, and no invitation accepts such a name. Only the owner may use `acts_for_owner`.

On macOS the kernel starts its own program again beside each command (`harness-kernel sandbox-warden FOLDER`). It ends the command when the kernel is
gone. Nobody else starts it.

A lock of `guards.acquire_lock` belongs to its `owner` on its connection and ends with the connection. `guards.reserve` takes budget before a call to a
provider and `guards.settle` says how the call ended; a call that nobody settled stays counted. `provider.open_request` sends one request for one
reservation: `entry_id` is the name that `guards.reserve` gave, and the reservation has to name the model (`model_id`).

## Live events (`run.events`)

- Parameters: `run_id`, `after_seq`, `limit` and `follow`. The answer is `{run_id, events, last_seq, head_seq}`:
  `head_seq` is the committed mark of the run when the answer was made.
- A cursor that is not contiguous with the stored events gets `reset: {cursor, snapshot}` and `events: []`.
  The snapshot is the run record at the same commit.
- With `follow: true` the connection receives `run.event` notifications after the answer, and a `run.reset` when it
  falls behind. The durable ledger is the buffer, so a slow subscriber never blocks a writer or another client.
- A worker connection whose lease has moved on gets `ERR_STALE_LEASE` and is closed.
- Every end of a run appends one terminal event in the same transaction as its state: `done` for a run that succeeded,
  `error` for one that failed, ran out of budget or was cancelled. Its payload has `terminal_state` and, when there is
  one, `state_reason`. A follower stops at that event and gets nothing after it, no keep-alive either. A follow that starts
  at the end of an ended run gets nothing at all: `run.get` shows the state. An `error` event without `terminal_state`
  reports a failure and ends nothing.

## Repeats

A client may send a write again, for example after a lost connection. Each registered write has one rule, shown as
`repeat` by `--methods`:

- `command_id`: the call takes an optional `command_id`. With it, a repeat with the same principal, project, method and
  request answers the first answer and changes nothing. The same ID with another method, or other content, is
  `ERR_COMMAND_CONFLICT` (-32002). A refused first call keeps no command. The command is stored in the `commands` table in
  the same transaction as its change; the table is pruned after 30 days.
- `same_key`: `store.put_blob` only. Its key is the hash of the content, so a repeat with the same bytes changes nothing.
  It takes no command ID.
- `not_safe`: `kernel.shutdown`, `trust.secret_set`, `mcp.sign_in` and `trust.device_pair`, and the table says why.
- A store write that acts on files (`store.stage_candidate`, `store.rollback`, `store.archive_organ`, `store.restore_organ`, `store.disable_organ`,
  `store.enable_organ`) records an intent before the act, with the decision the act needs (the artifact, the digest before and after, and the answer),
  and its answer after it. A start, before the socket opens, decides each intent that a crash left open against the store:
  finished when the store is in the state after the act (the recorded answer is then the answer), reverted when it is in the
  state before (the retry runs the act again), and reviewed in any other case (every repeat answers `ERR_NEEDS_REVIEW`). An act
  that the store would refuse is refused before its intent is written, so it leaves no intent.
  Nothing is guessed. See `docs/decisions/0002-kernel.md` ("Store intents and start recovery").
- A read has no repeat rule. `docs/decisions/0002-kernel.md` ("Repeats") is the decision.

## Cleanup

- `blobs.reclaim` removes the content that no record names after its grace period. Content of the classes `evidence` and
  `permanent` stays. It runs at start, and once a day when no run is at work and nobody has asked anything for ten seconds.
  A gateway asks every second, so after a second day the first condition is enough. A connected client does not hold it up. While
  runs are at work without a break it waits, and then only a start does it. The daily run takes its clock as a parameter and is
  tested by `maintenance::tests` without waiting a day; `tests/reclaim.rs` tests the start run, and the loop of the kernel with a
  client that asks all the time.
- The same daily run prunes the command log (`commands`) of rows older than 30 days. It writes nothing when no row is due.
- Start, before the socket opens: the store's recovery (open journal rows, temporary files), then the decision on every command
  intent that a crash left open (finished, reverted or reviewed; see above). The log line
  `recovered journal_rows=… swept_temp_files=… finished_intents=… reverted_intents=… reviewed_intents=…` says what it did.

## Timing

Measured on the build machine by `tests/ping.rs` and `tests/trust_timing.rs`, which print the numbers (debug build, one connection, after the handshake):

- `kernel.ping`, 500 calls: p50 0.031 ms, p95 0.034 ms.
- `ledger.session_get` as the system, 300 calls on one session (a permission-sized call): p50 0.071 ms, p95 0.080 ms.
- `trust.check_permission`, 300 calls of seven kinds with `HARNESS_FULL_FLUSH=1`: p50 0.8 ms, p95 1.4 ms with the built-in rules; p50 2.0 ms, p95 3.8 ms with
  200 rules of the owner, and the same while another client writes. The plan allows 5 ms at p95 (§7.8).
