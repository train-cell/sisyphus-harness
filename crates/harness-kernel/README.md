# harness-kernel: the wire format

The kernel is the one process that writes the ledger and the store. Clients talk to it over a Unix socket.
This file is the reference for every client (decision 0002, "Socket protocol"; plan Appendix B and H1).

## Start, stop and the lock

```text
harness-kernel --app-home DIR [--idle-exit SECONDS]
harness-kernel --version
```

- One instance per app home. It holds `DIR/run/kernel.lock` for its whole life.
- A second start attaches: it asks the running kernel for its handshake and prints the running version (exit 0),
  or reports a version conflict (exit 4). Exit 3 means the home is refused or the running kernel does not answer.
  Exit 2 is a usage error.
- The socket is `DIR/run/kernel.sock` (mode 0600 in a 0700 folder). It is removed on a clean stop.
- Stop with SIGTERM or with `kernel.shutdown`. `--idle-exit N` stops the kernel after N idle seconds with no client.

## Transport

- One JSON text per line, UTF-8, terminated by `\n`. Both directions.
- At most 4 MiB of content per line, not counting the newline. A longer line gets one answer with `id: null`
  and `ERR_JSON_SIZE`, and the connection closes.
- Every line is read with `parse_strict` rules: duplicate keys, NaN, numbers that overflow, nesting deeper than
  64 levels and lone surrogates are refused. The answer names the code.
- Up to 64 clients at a time. A client beyond that gets one `ERR_TOO_MANY_CLIENTS` answer and the connection closes.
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

The files are new at every start (64 hex characters, mode 0600). A token that is not one of these is refused
with `ERR_UNAUTHENTICATED`, and the connection closes.

A run token is returned once, by `run.submit`, as `run_token`. It has the form `v1.<hex payload>.<hex HMAC-SHA-256>`
with the run ID, project, lease epoch and expiry in the payload. The key lives in memory for one start only, so a
token from an earlier start is refused. A run token is refused when its expiry has passed (the run's deadline, or
24 hours after creation when there is none), and when its lease epoch is older than the run's
(`ERR_STALE_LEASE`). A worker's connection may call only the methods its table row allows, and only for its run.

A caller may add `caller` to a request. Its `principal`, `project_id`, `run_id` and `grant_id` are claims: a claim
that differs from the token is `ERR_DENIED`, and the answer does not say whether the other project exists.

## Messages

The examples of requests and answers were produced by the running kernel. The notification example shows the shape that `run.events` will send; no kernel produces it yet. Request ids match the `Id` pattern.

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

A notification has no `id`. `run.events` subscribers will receive `run.event` in this shape:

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
| -32001 | `ERR_DENIED`, `ERR_UNAUTHENTICATED` | the caller may not use the method, or has no valid token or handshake |
| -32002 | `ERR_COMMAND_CONFLICT`, `ERR_STALE_LEASE`, `ERR_INVALID_TRANSITION` | state conflicts from the ledger |
| -32003 | `ERR_NOT_FOUND` | not found, or not visible to the caller (the same answer for both) |
| -32004 | `ERR_TOO_MANY_CLIENTS`, `ERR_LOW_DISK`, `ERR_LOCKED`, `ERR_REPLY_TOO_LARGE`, `ERR_BLOB_TOO_LARGE` | limits. `ERR_TOO_MANY_CLIENTS` (the 65th connection) is not in decision 0002's table; this build adds it. `ERR_REPLY_TOO_LARGE`: the answer was over 4 MiB, so its bytes are kept as a blob of the caller's project and `data.details` gives `sha256` and `size`. Reading that blob is not a method yet. |
| -32005 | `ERR_RECONCILE_REQUIRED`, `ERR_APPROVAL_REQUIRED`, `ERR_LEDGER_CORRUPT`, `ERR_SCHEMA_TOO_NEW` | needs a person or reconciliation |
| -32603 | `ERR_INTERNAL` | something the caller cannot fix |

## Methods in this build

Registered now, by namespace (the table in `src/table.rs` is the source; each name is checked against Appendix B):

- `kernel.handshake` (protocol), `kernel.ping`, `kernel.version`, `kernel.health`, `kernel.resource_status`, `kernel.shutdown`.
- `run.submit`, `run.get`, `run.cancel`, `run.resume`, `run.receipt`, `run.review`, `run.reconcile`, `run.events`.
- `ledger.*` (system only): `session_create`, `session_get`, `session_list`, `session_update`, `session_search`,
  `fork_session`, `record_telemetry`, `query_telemetry`, `query_gaps`, `write_span`, `query_trace`,
  `save_turn_snapshot`, `get_turn_snapshots`, `append_stream_event`, `replay_stream_events`, `outbox_enqueue`,
  `outbox_ack`, `save_handoff`, `get_latest_handoff`, `append_entry`, `get_branch`, `prune_expired`.
- `store.put_blob`.
- `flags.set`, `flags.get`; `cron.register`, `cron.pause`, `cron.resume`, `cron.history`; `profiles.get`,
  `profiles.stage`; `memory.get_note`, `memory.fts_search`; `arena.register_experiment`, `arena.record_run`,
  `arena.record_result`, `arena.report`; `ideas.add`, `ideas.resolve`.

Not registered in this build, so they answer `-32601`: `cron.list`, `cron.record_execution`, `flags.list`,
`profiles.list`, `memory.index_sync`, `memory.list_probation`, `ideas.list` (M1.1c: no ledger function serves them
yet), and every method of the other chunks (named in the table with its chunk). A method that is not registered
is missing from `capabilities`. The tests read the plan's Appendix B and list the methods still missing.

The parameters of a `ledger.*` or record method are the ledger's own input type. A key that the type does not
have is refused with `ERR_SCHEMA_UNKNOWN_FIELD`, and nothing is written.

## Timing

Measured on the build machine by `tests/ping.rs`, which prints the numbers (one connection, after the handshake):

- `kernel.ping`, 500 calls: p50 0.031 ms, p95 0.034 ms.
- `ledger.session_get` as the system, 300 calls on one session (a permission-sized call): p50 0.071 ms, p95 0.080 ms.
