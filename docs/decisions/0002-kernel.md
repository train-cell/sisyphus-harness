# 0002 · Kernel, ledger and store: boundaries and rules

**Context.** Three Ring 0 crates write everything durable (plan §5.1, Appendix A and B, H1). They are built by different
people at the same time, so their borders are fixed here.

## Crates

| Crate | Owns | Knows nothing about |
|---|---|---|
| `harness-ledger` | The SQLite file, migrations, and one typed function per durable change | sockets, files of artifacts, policy |
| `harness-store` | Blob files, artifact versions, the pointer switch, rollback, drift, archive | sockets, sessions |
| `harness-trust` (M1.2) | Path guard, rules, sandbox, secrets, approvals | sockets |
| `harness-guards` (M1.2) | Locks, budgets policy, kill switch, pressure, away mode | sockets |
| `harness-kernel` | The process: lock file, socket, handshake, method table, calling the crates above | SQL, file layout |

Rust, standard threads, no async runtime. One `Ledger` value owns the only writing connection behind a mutex; readers may use
extra read-only connections. Time comes from a `Clock` trait and random IDs from an `IdSource` trait, so tests are repeatable.
All types that cross a process come from `harness-protocol`.

## `$APP_HOME`

```text
state/ledger.sqlite          journal_mode=WAL, foreign_keys=ON, busy_timeout=5000, synchronous=FULL
state/backups/               restorable copies taken before a migration
store/blobs/<sha256>         0600, immutable
store/artifacts/<id>/versions/<sha256>/…   immutable
store/artifacts/<id>/current               a small file with the active digest, replaced atomically
store/prs/                   local review bundles
run/kernel.lock · run/kernel.sock · run/owner.token · run/system.token     folder 0700, files 0600
config/ · secrets/ · logs/
```

All folders are 0700. The kernel refuses a folder that belongs to another user or is writable by others.

## Durable changes

- **Every change is one transaction.** State, event and pending effect commit together (Appendix A). The commit happens before
  anybody is told about it. `run_seq` has no gaps inside a run.
- **Commands are idempotent.** Key: principal, run and command ID, plus the SHA-256 of the canonical request. The same key and
  content returns the stored receipt; other content gives `ERR_COMMAND_CONFLICT`. For `run.submit` the run does not exist yet: the
  kernel looks for the key first and creates run and key in one transaction.
- **Leases.** `lease_epoch` grows when a worker takes over a run. A write with an old epoch gives `ERR_STALE_LEASE`.
- **States** follow H1. A table of allowed transitions decides; anything else gives `ERR_INVALID_TRANSITION`. A terminal state writes
  the receipt once and never changes again. `succeeded` needs every required check passed, no effect in `prepared`, `dispatched` or
  `unknown`, and no pending approval.
- **Effects.** `prepared` (intent and expected digests stored) → `dispatched` → `confirmed` or `unknown` → `reconciled`. A crash
  between `dispatched` and `confirmed` leaves `unknown` after restart, and the run goes to `reconciling`. A timeout is never proof of failure.
- **Pointer switch** (artifacts): write the version → journal `prepared` with old and new digest → replace `current` → `switched` →
  `finalized`. On start every open journal row is compared with the file: new digest → finalize; old digest → revert; anything
  else → `needs_review`, and nothing is overwritten.
- **Blobs and projects.** The same content is one file, but every project that stored it has its own right to read it. Appendix A has one
  row per content, so the ledger gets one more table, `blob_access(sha256, project_id, stored_at)`, with both columns as the key.
  `blobs.project_id` names the first project. A read needs a row for the caller's project. Unknown content and content of another
  project give the same `ERR_NOT_FOUND`, so nobody learns what others have stored. The longer retention class wins.
- **Retention classes**, the shortest first: `temporary` (diagnostics, the first to go on low disk), `session`, `evidence`, `permanent`
  (versions of artifacts). The ledger and the store use the same four words.
- **Daily totals of spans** have their own table, `otel_span_days(day, name, status_code, spans, total_ms, max_ms)`, with the first three
  columns as the key (`docs/DECISIONS.md` D12). One transaction adds the spans older than 30 days to their UTC day and deletes them.
- **Cleanup of blobs.** The ledger decides and the store follows. In one transaction the ledger deletes the rows that have no reference,
  are not `permanent`, and that no project has stored since the end of the grace period (14 days), and returns their digests. Then the
  store deletes those files. A crash in between leaves a file without a row, which the next cleanup removes. `stored_at` is the last
  time that the project stored the content, so storing it again starts a new grace period. Storing and cleaning hold the same lock.
- **Human drift.** If the live file differs from the promoted digest, rollback and promotion stop with `ERR_HUMAN_DRIFT_DETECTED`.
- **Migrations** are numbered, run inside a transaction after a backup with `VACUUM INTO` and a free-space check. A newer schema is
  refused with `ERR_SCHEMA_TOO_NEW`. A damaged file gives `ERR_LEDGER_CORRUPT`. The kernel never replaces a missing or damaged ledger by an empty one:
  a missing file is created only when `state/` has never held one (marker file `state/created`).
- **Low disk:** diagnostics (spans, telemetry, stream frames) are dropped first; new runs are refused when a receipt could not be
  stored; reading and recovery keep working.

## Socket protocol

JSON-RPC 2.0, one JSON text per line, UTF-8, at most 4 MiB per line in both directions, read with `parse_strict`. An
answer that would be longer is stored as a blob of the caller's project and refused with `ERR_REPLY_TOO_LARGE`; `data.details`
holds the blob's digest and size, and `store.get_blob` reads it in ranges. So a receipt with thousands of effects is never lost. The first message must be
`kernel.handshake` with `Handshake`. The token decides the principal: `owner.token` → owner, `system.token` → system (the runtime of
the same user), a run token → worker for one run, a device token (M1.2) → device. No token → only `kernel.ping`, `kernel.version`.
The peer's user ID must be ours. Another protocol major is refused before anything else.

**Run token:** `v1.<payload>.<mac>`; the payload names run, project, lease epoch, scopes and expiry; HMAC-SHA-256 with a secret that is
created at each kernel start and lives only in memory. A new lease epoch or a restart makes old tokens useless. `run.submit` returns the first
token of a run once. `run.resume` by the owner or the system starts a new lease epoch and returns a new token, so a dead worker can be replaced.

**Cancel.** `run.cancel` takes a free text, at most 500 characters, for people. The kernel sets the typed reason itself from the caller's principal
(`user_cancelled`, `system_cancelled`, `worker_cancelled`) and keeps the text in the event.

**Idle connections.** A connection with a subscription is never closed for being idle; the kernel sends an empty keep-alive notification every
30 seconds. Other connections close after 5 minutes without a request, and a client opens them again when it needs them.

**Values that the ledger refuses** by a rule of its schema (CHECK, foreign key, length) are answered with `ERR_CONTRACT_RULE` and the name of the field, never
with `ERR_INTERNAL` and never with SQL text.

**Method table.** One static table lists every method: name, allowed principals, required scope, parameters type, whether it writes, and
since which capability. An unknown name → `-32601`. A known name that the caller may not use → `-32001` with `ERR_DENIED`, before any
side effect. Wrong parameters → `-32602` with the contract error. A namespace is listed in `capabilities` only when it is implemented.
`ledger.*` is for the system principal only.

| Code | Meaning | `data.code` examples |
|---|---|---|
| -32700, -32600, -32601, -32602, -32603 | JSON-RPC standard | `ERR_JSON_SYNTAX`, `ERR_UNKNOWN_METHOD`, `ERR_SCHEMA_…`, `ERR_CONTRACT_RULE`, `ERR_INVALID_INPUT`, `ERR_ARTIFACT_PATH`, `ERR_INTERNAL` |
| -32001 | not allowed | `ERR_DENIED`, `ERR_UNAUTHENTICATED`, `ERR_RING0`, `ERR_RING_TOO_LOW` |
| -32002 | state conflict | `ERR_COMMAND_CONFLICT`, `ERR_STALE_LEASE`, `ERR_INVALID_TRANSITION`, `ERR_HUMAN_DRIFT_DETECTED`, `ERR_STALE_BASE`, `ERR_MANIFEST_MISMATCH` |
| -32003 | not found | `ERR_NOT_FOUND` |
| -32004 | limit | `ERR_BUDGET_EXHAUSTED`, `ERR_LOW_DISK`, `ERR_LOCKED`, `ERR_BLOB_TOO_LARGE`, `ERR_REPLY_TOO_LARGE`, `ERR_TOO_MANY_CLIENTS` |
| -32005 | needs a person or reconciliation | `ERR_APPROVAL_REQUIRED`, `ERR_APPROVAL_EXPIRED`, `ERR_RECONCILE_REQUIRED`, `ERR_LEDGER_CORRUPT`, `ERR_SCHEMA_TOO_NEW`, `ERR_BLOB_CORRUPT`, `ERR_ARTIFACT_CORRUPT` |

Notifications from the kernel use `run.event` for subscribers of `run.events` (`follow: true`): subscribe and buffer first, read the
committed high-water mark, replay to it, then drain. A slow client is told to start again from its cursor.

**Rules between fields.** A schema checks one field at a time. The kernel checks the rules that `schemas/README.md` lists under
"Cross-field rules" before it stores a value, and answers `-32602` with `ERR_CONTRACT_RULE` and the path of the field. A caller's
`caller`, `run_id` or `project_id` is a claim: the token decides, and a difference is `ERR_DENIED`.

**No project.** A session that belongs to no project uses the reserved project ID `home`. It has no editable scope, so nothing can be
changed until a real project is chosen. (`compaction_handoffs.project_id` cannot be empty.)

## Repeats

A client may send a write again, for example after a lost connection. The method table gives each write one repeat rule, shown as `repeat` by `harness-kernel --methods`. A read has no rule.

- `command_id`: the call takes a `command_id`. A repeat with the same command answers the first time and changes nothing; other content under the same command is `ERR_COMMAND_CONFLICT`. Only `run.submit`, `run.cancel` and `run.resume` take one.
- `same_key`: the write creates a record once for its key, the members of the request that the table names. A repeat with the same request answers the first time and changes nothing; the same key with other content is `ERR_COMMAND_CONFLICT`. The first answer is kept in the ledger table `request_keys` (migration 2). The write and that row are two transactions: a crash between them lets the next call run the write again, and the write's own rules refuse a duplicate where they have them.
- `not_safe`: a repeat is not safe, and the table gives the reason. A write that moves a state (pause, resume, a status change, a reconcile) is not safe to answer from a stored answer, because a repeat after a later change would undo that change.

## Fault points

`harness_ledger::fault::point("name")` kills the process with SIGKILL when `HARNESS_FAULT=name` or `name:n` is set, only in builds with
debug assertions. Names: `ledger.tx.before_commit`, `ledger.tx.after_commit`, `ledger.migrate.after_backup`, `ledger.migrate.before_commit`,
`store.blob.after_write`, `store.blob.after_rename`, `store.blob.after_take`, `store.switch.after_prepare`, `store.switch.after_replace`, `store.switch.after_switched`,
`kernel.reply.before_send`, `kernel.effect.after_dispatch`. A list function returns all of them, and a test kills the kernel at each one.

Every crate that owns fault points has the same small `fault` module, because the crates do not depend on each other. In a release build it is empty. After the signal the thread only waits: the process ends
by SIGKILL and by nothing else, and a kill test accepts nothing else.

**Undo.** The three crates have no users outside the kernel process, so their borders can move without a protocol change.
