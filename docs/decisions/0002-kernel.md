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

Rust, standard threads, no async runtime. One `Ledger` value owns the only writing connection behind a mutex, and a second,
read-only connection for all reads; one read is one transaction, so its statements see the same commit. Time comes from a `Clock`
trait and random IDs from an `IdSource` trait, so tests are repeatable.
All types that cross a process come from `harness-protocol`.

## `$APP_HOME`

```text
state/ledger.sqlite          journal_mode=WAL, foreign_keys=ON, busy_timeout=5000, synchronous=FULL, fullfsync (see "Loss of power")
state/backups/               restorable copies taken before a migration
store/blobs/<sha256>         0600, immutable
store/artifacts/<id>/versions/<sha256>/…   immutable
store/artifacts/<id>/current               a small file with the active digest, replaced atomically
store/prs/                   local review bundles
run/kernel.lock · run/kernel.sock · run/owner.token · run/system.token     folder 0700, files 0600
config/ · secrets/ · logs/
cache/                       only what can be made again: the vectors of the notes, and the compiled code of the program (`cache/code`)
instructions/ · skills/ · commands/ · hooks/ · profiles/     what the owner keeps for every project
```

The files in `config/` are the owner's, and no run can read or write them: `models.json`, `sandbox.json`, `mcp.json`, `hooks.json`,
`rules.toml`, `code.json`. None of them holds a key: they name a secret, and the kernel keeps it.

All folders are 0700, and every file is 0600 (the kernel sets its `umask`), but for the files of an artifact, whose rights come from
its manifest. An archive has its inventory beside it as `store/archives/.inventory-<id>.json`, a name that no artifact can have. The kernel refuses a folder that belongs to another user or is writable by others, and makes one that others may read private.

## Start, stop and the lock

One kernel serves one app home: it holds `run/kernel.lock` for its whole life. A second start waits up to five seconds for the lock or
for an answer of the holder; the same protocol major ends it with exit code 0, another one with 4. Only the holder of the lock removes a
leftover socket. The kernel stops on SIGTERM, SIGINT, `kernel.shutdown`, after `--idle-exit`, and when the file at its socket path is gone
or is not its own: nobody could reach it, and it would keep the lock from the next one. It looks once a second, and it removes only its
own socket. `ensureKernel` of the TypeScript client starts a kernel that outlives its caller, because other programs use it too, and that
stops by itself when nobody uses it (see "An unused kernel").

## Durable changes

- **Every change is one transaction.** State, event and pending effect commit together (Appendix A). The commit happens before
  anybody is told about it. `run_seq` has no gaps inside a run.
- **Commands are idempotent.** Every write but four takes an optional `command_id` (see "Repeats"). The kernel keeps the principal,
  the project, the command ID, the method, the SHA-256 of the canonical request and the first answer in the `commands` table. The
  command row and the change commit in one transaction, so a crash leaves both or neither. For `run.submit` the run does not exist
  yet: the kernel looks for the command first and creates run and command in one transaction.
- **Leases.** `lease_epoch` grows when a worker takes over a run. A write with an old epoch gives `ERR_STALE_LEASE`.
- **State events.** A change of a run's state that has no event of its own (a transition, a resume, a take-over, an unknown effect, the
  recovery of a start) writes a `status` event with `state` and, when there is one, `state_reason`, in the same transaction. So a follower hears of it.
- **Budget.** A reservation that its worker left open (a new lease, a resume or a restart) becomes `uncertain`: the call may have been made. It
  stays counted at its estimate, tokens and cost, and only a settle with measured numbers ends it. A refund is for the holder of the
  reservation. A run that has ended reserves nothing.
- **States** follow H1. A table of allowed transitions decides; anything else gives `ERR_INVALID_TRANSITION`. A terminal state writes
  the receipt once and never changes again. `succeeded` needs every required check passed, no effect in `prepared`, `dispatched` or
  `unknown`, and no pending approval.
- **Effects.** `prepared` (intent and expected digests stored) → `dispatched` → `confirmed` or `unknown` → `reconciled`. A crash
  between `dispatched` and `confirmed` leaves `unknown` after restart, and the run goes to `reconciling`. A timeout is never proof of failure.
  The outcome of what was dispatched is recorded also after the run has ended (a cancel does not undo what was sent), by the worker that
  holds its lease; the receipt stays as it was written, and nothing new is prepared or dispatched. An effect is checked against the
  contract `EffectRef` before it is stored.
- **Decision of an approval.** Once, by its principal, before it expires. A yes for a run that has ended is refused, because nothing
  could come of it. An unused approval whose time has passed becomes `expired` for good, also when the clock is set back.
- **Use of an approval.** Once, before it expires, by the worker that holds the lease of its run, for exactly the approved payload digest,
  target, base revision and kind of effect. The kind is the column `effect_kind`, which Appendix A does not have; an approval without
  one allows no effect.
- **Pointer switch** (artifacts): write the version → journal `prepared` with old and new digest → replace `current` → `switched` →
  `finalized`. On start every open journal row is compared with the file: new digest → finalize; old digest → revert; anything
  else → `needs_review`, and nothing is overwritten.
- **Blobs and projects.** The same content is one file, but every project that stored it has its own right to read it. Appendix A has one
  row per content, so the ledger gets one more table, `blob_access(sha256, project_id, stored_at)`, with both columns as the key.
  `blobs.project_id` names the first project. A read needs a row for the caller's project. Unknown content and content of another
  project give the same `ERR_NOT_FOUND`, so nobody learns what others have stored. The longer retention class wins.
- **Retention classes**, the shortest first: `temporary` (diagnostics, the first to go on low disk), `session`, `evidence`
  (no cleanup takes it: the plan leaves its retention to the user, so a person removes it), `permanent` (versions of artifacts). The ledger and the store use the same four words.
- **Daily totals of spans** have their own table, `otel_span_days(day, name, status_code, spans, total_ms, max_ms)`, with the first three
  columns as the key (`docs/DECISIONS.md` D12). One transaction adds the spans older than 30 days to their UTC day and deletes them.
- **Times of spans.** `start_ns` and `end_ns` count from the start of the trace, as the contract `TraceSpan` says, so they give no age. The
  column `stored_at_ms`, which Appendix A does not have, does: the 30 days and the UTC day of the totals count from it. A span keeps the
  name of the contract (`harness.llm.call`); the short form of the comment in Appendix A (`llm.call`) is taken and stored in full.
- **No credential in diagnostics.** One rule holds for span attributes, span events and telemetry metadata, at every depth: a member
  whose name, in small letters and without separators, contains `apikey`, `secret`, `password`, `passwd`, `passphrase`, `authorization`,
  `privatekey`, `accesskey`, `cookie`, `credential` or `bearer` is refused. A name with `token` in it is refused unless its value is a
  number, a yes or no, or null (`prompt_tokens`), or it names a tokenizer.
- **Unknown counts.** `prompt_tokens`, `cached_tokens`, `completion_tokens` and `wall_ms` of telemetry may be null or absent, and are then
  unknown, never 0. Spans and telemetry are checked against `TraceSpan` and `TelemetryEvent` before they are stored.
- **Cleanup of blobs.** The ledger decides and the store follows. In one transaction the ledger deletes the rows that have no reference,
  are neither `evidence` nor `permanent`, and that no project has stored since the end of the grace period (14 days), and returns their digests. Then the
  store deletes those files. A crash in between leaves a file without a row, which the next cleanup removes. `stored_at` is the last
  time that the project stored the content, so storing it again starts a new grace period. Storing and cleaning hold the same lock.
- **References to blobs.** A record that names stored content keeps it, in the same transaction. A name is a digest that is the whole
  text, or `evidence://<digest>` anywhere in a text. Content that is not in the store when the record is written gets no reference, so a
  writer stores the content first. Who refers, with the owner kind:

  | Record | Kind | What is read for names |
  |---|---|---|
  | Session entry | `snapshot`, a copy in a fork `fork` | `content_sha256`: the body, which `ledger.append_entry` stores itself, in one transaction with the entry |
  | Turn snapshot | `snapshot`, a copy in a fork `fork` | messages, hooks, compaction diff, pinned state |
  | Handoff | `snapshot` | contract, open checks, pinned state, summary |
  | Run | `run` | its contract, every event and stream frame, the receipt with its checks, the digests of its effects |
  | Approval, outbox message | `evidence` | the payload |
  | Experiment, arena run, attempt | `evidence` | scorer, suite, settings and report, the attempt's evidence |
  | Candidate and its change contract | `evidence` | summary, the two receipts, undo, result |
  | Memory note | `evidence` | the evidence that it names now (a changed note drops the names it had) |
  | Scheduled job | `artifact` | the blueprint |

  These hold a digest and refer to nothing, on purpose: spans and telemetry (diagnostics must not keep content alive), the command log
  (an answer is not a reason to keep content), the digests of versions in candidates, organs and the promotion journal (versions are in
  `store/artifacts`, not in the blob store), the digest of a note's text (the text is in its Markdown file), and the digests of requests,
  payloads and tokens (nothing with these digests is stored).
- **Human drift.** If the live file differs from the promoted digest, rollback and promotion stop with `ERR_HUMAN_DRIFT_DETECTED`. The
  live folder is compared again after it was moved aside and before it is deleted, so an edit in the middle of a switch comes back.
- **A switch that fails** in a running kernel is decided at once: finished when the pointer has moved, reverted when it has not. A row that
  cannot be decided stays open for the next start.
- **Artifact IDs** that differ only by case are one folder on the usual macOS disk, so the second one is refused with `ERR_ARTIFACT_PATH`.
- **Migrations** are numbered, run inside a transaction after a backup with `VACUUM INTO` and a free-space check. A newer schema is
  refused with `ERR_SCHEMA_TOO_NEW`. A damaged file gives `ERR_LEDGER_CORRUPT`. The numbers follow the order in which chunks land, and one that
  was passed over (21 and 22) is never used later: a file with a larger number would lack it, and the kernel refuses such a file by the name of
  the number and changes nothing in it. The kernel never replaces a missing or damaged ledger by an empty one:
  a missing file is created only when `state/` has never held one (marker file `state/created`).
- **Low disk:** see "Low disk" below: diagnostics are dropped first, nothing new begins, and what has begun can end.

## Socket protocol

JSON-RPC 2.0, one JSON text per line, UTF-8, at most 4 MiB per line in both directions, read with `parse_strict`. An
answer that would be longer is stored as a blob of the caller's project and refused with `ERR_REPLY_TOO_LARGE`; `data.details`
holds the blob's digest and size, and `store.get_blob` reads it in ranges. So a receipt with thousands of effects is never lost. The run token
of a submit or a resume is a secret and is never stored, so `run.submit` refuses a contract over 4 MiB less 8 KiB
(`ERR_SCHEMA_LENGTH`): its answer would leave no room for the token. The first message must be
`kernel.handshake` with `Handshake`. The token decides the principal: `owner.token` → owner, `system.token` → system (the runtime of
the same user), a run token → worker for one run, a device token → that paired device, which may only answer approvals (`trust.approval_resolve`): its own, and with the mark of the owner also those that name it. With that mark it may also refuse a change of the harness that waits for the owner and take one back (D67). A device that
was removed loses its open connection at once: the kernel says why and closes it, also when nothing was asked. The files change at every start: a client whose token of a
file is refused reads the file again and, when it holds another token, connects with that one, at most five times. No token → only `kernel.ping`, `kernel.version`.
The peer's user ID must be ours. Another protocol major is refused before anything else.

**Run token:** `v1.<payload>.<mac>`; the payload names run, project, lease epoch and expiry (scopes come with the grants); HMAC-SHA-256 with a secret that is
created at each kernel start and lives only in memory. A new lease epoch or a restart makes old tokens useless. `run.submit` returns the first
token of a run once. `run.resume` by the owner or the system starts a new lease epoch and returns a new token, so another worker
can take over a run that waits, is paused or is reconciled. A run whose worker died while it worked is given away by `run.take_over`
(see "A lost worker").

**Cancel.** `run.cancel` takes a free text, at most 500 characters, for people. The kernel sets the typed reason itself from the caller's principal
(`user_cancelled`, `system_cancelled`, `worker_cancelled`) and keeps the text in the event.

**Idle connections.** A connection with a subscription is never closed for being idle; the kernel sends an empty keep-alive notification every
30 seconds. Neither is one that holds the measurement of a model (see "What a model may do"). Other connections close after 5 minutes without a request, and a client opens them again when it needs them. The subscription
of a run ends with the last event of a run that has ended. A subscriber whose token expires is refused like any other caller, and a
notification that no line can hold is kept as a blob and named in `ERR_REPLY_TOO_LARGE`; both end the connection.

**Places for clients.** The kernel takes 256 clients at the same time (decision D78). Each needs two open files, so where the user may have fewer than
1,024 of them the kernel takes a quarter, and never fewer than 64: the other files are for the ledger and for the commands in the sandbox. The client after
the last one hears `ERR_TOO_MANY_CLIENTS`, and the connection closes. A run holds nine clients as long as it works (measured
while its model thinks), because its parts ask at the same time and some have a token with rights of their own. So about 28 runs fill 256 places, and
seven fill 64. Clients that find no place ask again until their time for connecting is over, five seconds. A run in the background that finds none in that
time ends as `failed`, and its log says why.

**Many at once.** One turn of the loop that takes clients in lets in everybody who waits, at most 64 (`take_in` in `server.rs`), and then looks after the
commands in the sandbox, its socket and its end. Nothing is read from a client there. With one in each turn at most 200 came in during a second, and the queue
of the system (128 on a Mac) was full. Whoever still finds it full hears from the system the same word as without a kernel, so the first connection of a
client tries five times more.

**Values that the ledger refuses** by a rule of its schema (CHECK, foreign key, length) are answered with `ERR_CONTRACT_RULE` and the name of the field, never
with `ERR_INTERNAL` and never with SQL text.

**Method table.** One static table lists every method: name, allowed principals, required scope, parameters type, whether it writes, and
since which capability. An unknown name → `-32601`. A known name that the caller may not use → `-32001` with `ERR_DENIED`, before any
side effect. Wrong parameters → `-32602` with the contract error. A namespace is listed in `capabilities` only when it is implemented.
`ledger.*` is for the system principal only.

| Code | Meaning | `data.code` examples |
|---|---|---|
| -32700, -32600, -32601, -32602, -32603 | JSON-RPC standard | `ERR_JSON_SYNTAX`, `ERR_UNKNOWN_METHOD`, `ERR_SCHEMA_…`, `ERR_CONTRACT_RULE`, `ERR_INVALID_INPUT`, `ERR_ARTIFACT_PATH`, `ERR_PATH_INVALID`, `ERR_PATH_KIND`, `ERR_SANDBOX_SPEC`, `ERR_SECRET_INVALID`, `ERR_CODE_QUESTION`, `ERR_EDIT_INVALID`, `ERR_EDIT_OVERLAP`, `ERR_EDIT_ENCODING`, `ERR_INTERNAL` |
| -32001 | not allowed | `ERR_DENIED`, `ERR_UNAUTHENTICATED`, `ERR_RING0`, `ERR_RING_TOO_LOW`, `ERR_PATH_OUTSIDE`, `ERR_PATH_PROTECTED`, `ERR_PATH_HARD_LINK`, `ERR_APPROVAL_TAMPERED`, `ERR_EVOLUTION_OFF`, `ERR_GROWTH_OFF`, `ERR_AUTOPROMOTE_OFF`, `ERR_RING0_UNSEALED`, `ERR_ORIGIN_IGNORED`, `ERR_FOLDER_UNTRUSTED`, `ERR_NOT_RESERVED`, `ERR_MORE_RIGHTS`, `ERR_ABILITY_LEVEL` |
| -32002 | state conflict | `ERR_COMMAND_CONFLICT`, `ERR_STALE_LEASE`, `ERR_WORKER_ALIVE`, `ERR_INVALID_TRANSITION`, `ERR_HUMAN_DRIFT_DETECTED`, `ERR_STALE_BASE`, `ERR_STALE_ANCHOR`, `ERR_EDIT_NO_MATCH`, `ERR_MANIFEST_MISMATCH`, `ERR_PATH_CHANGED`, `ERR_APPROVAL_DRIFT`, `ERR_LOCK_ORDER`, `ERR_WRITE_TAKEN`, `ERR_CANDIDATE_OPEN`, `ERR_CHANGE_KNOWN`, `ERR_ABILITY_BUSY`, `ERR_LOOK_TOO_EARLY`, `ERR_PROFILE_UNPROVEN`, `ERR_LATER_CHANGES`, `ERR_DRIFT_CHECK_DUE`, `ERR_STALE_EXPORT` |
| -32003 | not found | `ERR_NOT_FOUND`, `ERR_SECRET_MISSING`, `ERR_CODE_LANGUAGE`, `ERR_CODE_UNKNOWN`, `ERR_EDIT_IO` |
| -32004 | limit | `ERR_BUDGET_EXHAUSTED`, `ERR_LOW_DISK`, `ERR_LOCKED`, `ERR_BLOB_TOO_LARGE`, `ERR_REPLY_TOO_LARGE`, `ERR_TOO_MANY_CLIENTS`, `ERR_TOO_MANY_TRIES`, `ERR_PRICE_UNKNOWN`, `ERR_TRIAL_LIMIT`, `ERR_COOLDOWN`, `ERR_PAUSED`, `ERR_AWAY_REFUSED`, `ERR_EDIT_TOO_LARGE`, `ERR_CHANGE_TOO_LARGE`, `ERR_DAILY_LIMIT`, `ERR_SWITCH_UNDER_WAY` |
| -32005 | needs a person or reconciliation | `ERR_APPROVAL_REQUIRED`, `ERR_APPROVAL_EXPIRED`, `ERR_RECONCILE_REQUIRED`, `ERR_LEDGER_CORRUPT`, `ERR_SCHEMA_TOO_NEW`, `ERR_BLOB_CORRUPT`, `ERR_ARTIFACT_CORRUPT`, `ERR_SETTINGS_INVALID`, `ERR_RULES_INVALID`, `ERR_RULES_EXAMPLE`, `ERR_SANDBOX_UNAVAILABLE`, `ERR_SANDBOX_TEARDOWN`, `ERR_SECRET_STORE`, `ERR_SECRET_COMMAND`, `ERR_SIGN_IN_NEEDED`, `ERR_VAULT_LOCKED`, `ERR_UNAVAILABLE`, `ERR_FILE_CLOSED` (the system does not let the kernel read or write a file, for example the ledger), `ERR_CODE_INDEX`, `ERR_CODE_STOPPED`, `ERR_PROVIDER_CONNECTION`, `ERR_NEEDS_REVIEW` (added in M1.1c round 4: a repeat of a command whose intent no known store state explains), `ERR_ABILITY_UNMEASURED`, `ERR_GATE_CLOSED`, `ERR_CRITIC_NEEDS_OWNER`, `ERR_DRIFT_RUNS`, `ERR_CHANGE_BRAKE`, `ERR_MONTH_NEGATIVE`, `ERR_OWNER_MERGES`, `ERR_ASKS_FOR_RIGHTS` |

Notifications from the kernel use `run.event` for subscribers of `run.events` (`follow: true`): subscribe and buffer first, read the
committed high-water mark, replay to it, then drain. A slow client is told to start again from its cursor. A follower ends with the
event that has `terminal_state` in its payload (not with every `error` event), with a reset whose snapshot has ended, or at once when
the run had ended at its cursor: the kernel sends nothing more for such a run.

**Rules between fields.** A schema checks one field at a time. The kernel checks the rules that `schemas/README.md` lists under
"Cross-field rules" before it stores a value, and answers `-32602` with `ERR_CONTRACT_RULE` and the path of the field. A caller's
`caller`, `run_id` or `project_id` is a claim: the token decides, and a difference is `ERR_DENIED`.

**Records that an answer shows.** A record is checked against its contract inside the transaction that writes it (`fitting` and
`check_contract` in the ledger). A value that the contract cannot hold is refused with its member, and nothing is kept: without this rule
one job with an empty name made every later `cron.list` fail. A path below an artifact folder that the disk cannot hold is
`ERR_ARTIFACT_PATH` before anything is written. No value of a caller leads to `ERR_INTERNAL`.

**Times.** A time in a request may have any form of the contract type `UtcTime` (no fraction, or 1 to 9 digits of it). The ledger stores
and compares one form, `YYYY-MM-DDTHH:MM:SS.mmmZ`, so an answer shows the time in that form. Other text is `ERR_CONTRACT_RULE` with the
path of the member.

**No project.** A session that belongs to no project uses the reserved project ID `home`. It has no editable scope, so nothing can be
changed until a real project is chosen. (`compaction_handoffs.project_id` cannot be empty.)

## Repeats

A client may send a write again, for example after a lost connection. The method table gives each method one repeat rule, shown as
`repeat` by `harness-kernel --methods`. A read has no rule. `harness-kernel --methods` at this build: 95 reads, 93 writes with a
`command_id`, one same-key write and sixteen `not_safe` methods.

- `command_id` (93 writes, every write except the seventeen below): the call takes an optional `command_id`, an ID. With it, the write
  runs in one transaction with its `commands` row. A repeat with the same principal, project, command ID, method and canonical
  request answers the first answer and changes nothing. Every line of the kernel is canonical JSON (ADR 0001), the form in which the
  answer is stored, so the answer to a repeat with the same request ID is the same line, byte for byte. The same ID with another method, or with other content, is
  `ERR_COMMAND_CONFLICT`. A refused first call keeps no command, so the next call with that ID runs. A write that creates a record
  without an ID gets a new ID each time it runs; with a command ID, a repeat gives the same new ID back. A run token is never
  stored: a repeat of `run.submit` or `run.resume` makes it again from the stored run. After a restart the secret is new, so
  `run_token` is the one member of a repeated answer that differs, and it is the one that works (as long as the lease of the run has not
  ended, see "A lost worker"). The principal of a worker is its run
  with its lease epoch (a digest of the run ID when the name would be too long for the table), so the commands of a lost worker are never answered to the next one: a repeated `run.dispatch_effect` would tell
  it "dispatched" for an effect that the lost worker may have sent.
- `same_key` (`store.put_blob`): the key is the hash of the content. A repeat with the same bytes changes nothing and answers the
  same digest. The method takes no command ID; a `command_id` sent with it is ignored.
- `not_safe` (`kernel.shutdown`, `trust.secret_set`, `trust.device_pair`, `trust.place_add`, `trust.place_remove`, `codeidx.open_server`,
  `codeidx.talk_server`, `provider.open_request`, `provider.read_answer`, `mcp.sign_in`, `mcp.open_request`, `mcp.open_program`, `mcp.read_answer`, `ability.begin_exam`, `ability.judge`, `ability.end_exam`): a repeat is not safe,
  and the table gives the reason. The command log keeps a digest of each request and the whole answer, so no secret value, invitation or device token may go through it.
- Acts on something outside the ledger that belongs to no artifact (a switch, a secret, an approval, a device) record an intent like the store writes
  (see "Acts of trust and guards"). An act that stops something (`trust.kill_sandbox`, a switch that is turned off, the end of away mode) is done first
  and written down afterwards, so a full disk stops nobody from stopping.
- Store writes that act on files (`store.stage_candidate`, `store.rollback`, `store.archive_organ`, `store.restore_organ`, `store.disable_organ`,
  `store.enable_organ`) record an intent before the act and the answer after it (see "Store intents"). The steps of a change and the way back to a good state write down what
  they want in tables of their own (see "The way of a change into use and back").

The `commands` table is pruned after 30 days by the daily cleanup, which runs when no run is at work and nobody has asked anything for
a moment, by `maintenance::Schedule` with its clock passed in. A repeat after that is a new command. The table replaces `run_commands`
(run-only) and `request_keys` (migration 2, removed); nothing had landed on a user's machine, so the first migration carries the table.

The cleanup does not wait until no client is connected: a gateway and the calendar stay connected for weeks, and then only a start of the
kernel would clean up. Nothing is at risk beside them, because the store and the ledger do each step of it under their own lock, and content
that was just stored has its grace. It only makes others wait, so it looks for a quiet moment for one day more, and always leaves a run alone.

The same cleanup removes the messages of the outbox that were delivered or given up 30 days ago, with the content that only they held: they
carry the words of people, and so long the same message is known when it comes again. The days count from the moment when the message was done,
which then stands in `next_retry_utc`: one can wait for weeks before that, and the calendar writes its messages with a time of long ago. A message that waits, or of which nobody knows whether
it arrived, stays until somebody has decided about it. A clock that is wrong by 30 days or more lets a message that is done be forgotten
early, and when the same one then comes again, it counts as new.

## Store intents and start recovery

A write to a file of the store cannot be in the same transaction as the ledger, so it goes through an intent. Before the act the
kernel writes a `commands` row with status `intent` and a `decision_json` (its own transaction). The decision says what the store
must look like after the act and before it, and the answer that the act gives: the artifact, the digest before and after, and for
a rollback the receipt, whose IDs and time are chosen before the act. After a successful act the answer is stored and the row
becomes `done`. After a failed act the intent is removed, so a retry runs the act again. Fault points
`kernel.store_intent.after_intent` and `kernel.store_intent.after_act` sit on the two sides of the act.

An intent is written only for an act that may run. Before it, the plan runs the store's own refusals, which come before any
effect: a rollback needs a promoted version, no open switch and no drift; a restore needs an archived organ whose folder matches
its inventory. A refused act therefore writes no intent and gets the store's error at once, and a crash cannot leave it open.
Before this check, a rollback with nothing promoted promoted its target and then answered an error, and a restore of a live organ
could be finished as a success after a crash. The store now refuses both before any effect.

Before the socket opens, a start runs the store's recovery (open journal rows and temporary files, `Store::recover`), then decides
every intent that a crash left open against the store, and never guesses:

- finished, with the recorded answer, when the store is in the state after the act: a staged version is complete (folder and
  manifest, the folder holding the manifest's files); an archive is in the archive with the digest of its inventory; a restore has
  its folder back; a rollback has the target live, with no drift;
- reverted, which removes the intent so that the retry runs the act, when the store is in the state before the act: the version is
  not completely stored (a stage changes nothing that is live and never writes over a version, so the retry completes it, or answers
  `ERR_ARTIFACT_CORRUPT` when a person changed the stored files); the artifact is live and not archived; the organ is archived; the live version is the one before the rollback, with no drift;
- reviewed in every other case, and logged: an organ that is both live and archived, or neither; an
  archive whose inventory is not the one the act recorded; a rollback whose live files or pointer a person changed after the
  crash, so that neither the version before the rollback nor its target is live with no drift. A decision that no build of this
  kernel writes (no decision, no artifact, no version or answer, an unknown method) is reviewed too, by unit tests of the
  verdict. A repeat of a reviewed command answers `ERR_NEEDS_REVIEW` (-32005) until the row is pruned, and the files stay as
  they were.

In a running kernel one act runs at a time, so a repeat that comes at the same moment waits and gets the first answer. When the last
write of an act fails (a full disk, a locked ledger), the intent stays open, and the next store command decides it by the same rules.

A store that cannot be read stops the start; the intents stay open for the next one. The start line counts them:
`finished_intents`, `reverted_intents`, `reviewed_intents`.

A repeat after a crash answers the first answer: for each act the kill tests check that the repeat equals the answer without a
crash and that the act has one effect. A repeated rollback does not move the live version again: a later rollback in between,
then the repeat of the first command, leaves the later version live (the test is `a_repeated_rollback_after_a_crash_does_not_move_the_live_version_again`).

The rollback receipt reports `live_sha256` as the live version before the switch, which is the promoted one, because the store's switch test
pins that reading (`harness-store/tests/switch.rs`). The live folder after the rollback is the target.

## Acts of trust and guards

These acts use the same intents. The fault points `kernel.guarded_intent.after_intent` and `kernel.guarded_intent.after_act` sit on the two sides. A start,
or the next such command, decides an open intent:

- an answer to an approval is finished when the approval has that status and that revision, and otherwise reverted;
- a command in the sandbox (`trust.run_sandboxed`) is reverted when no effect was written for it, and reviewed when one was: the command may have run.
  Its effect becomes `unknown` and its run waits for a person. A command that can change nothing has no effect and is reverted;
- every other act is reverted, because doing it again finds what the first one left.

`docs/decisions/guards.md` has the order of a command in the sandbox.

## The folder of a run

A contract names the folder of its project, and what a name leads to can change: a command of another run turns a link, or puts another
folder in its place. The app home holds the settings of every run, the kill switch and the tokens, and the file tools run outside of the
sandbox. So the kernel decides about the folder itself, and not about its name (`project_folder.rs`, `places.rs`).

- **No run works in the app home**, in a part of it or in a folder around it. `run.submit` refuses such a root with `ERR_PATH_PROTECTED`, also
  one that is not there yet, and every call that judges an action of a run looks again. The home of the user is such a folder when the app
  home lies in it. Real paths are compared, and the device and inode of each folder above: a link, capitals, another way to write an accent
  and `/System/Volumes/Data` are the same place.
- **Nor in the folder for the temporary files of the kernel**, or around it (`$TMPDIR` of the kernel). There lie the files of a plugin while
  the kit judges it, with a home and tokens for the kernel of the kit, and a run in the whole folder could change them meanwhile. A folder in
  it is a project like any other. Whoever has set `TMPDIR` to a folder of the project starts the kernel with another one.
- **A run stays in the folder that it was made for.** `run.submit` keeps its real path, device and inode with the run (`runs.folder_json`,
  migration 7). Each call compares them, and another folder is `ERR_PATH_CHANGED`. When no folder was there, no tool works for the run: whoever
  made the folder later could have made a link. A run from before migration 7 has no such note and is refused in the same way. A new run is
  the way out in each case.
- A system may give a disk another device number after a restart of the computer. Then an old run is refused as well, and a new one is made.
- **No run is made in a folder that a running command has open** beside its project (`tools`, `path`, `results`), or around one. The command
  could read everything in the new project, also its `.env`, and a program of the project would run under a name of the owner's `PATH`. The
  answer is `ERR_PAUSED`, and the same request is good when the command has ended. A command notes what it opens and a run is made under one
  lock (`workers::giving`), so of the two one always sees the other. From then on the folder is one of a project, and no setting opens it.

## What the owner opens for commands

`config/sandbox.json` in the app home says what every command of a run may use beside its project. All members are optional, and
without the file a command has `/usr/bin:/bin:/usr/sbin:/sbin` and nothing else.

| Member | Meaning |
|---|---|
| `tools` | Folders that a command may read and whose programs it may run. It cannot write there |
| `path` | The folders of `PATH`, in their order. One that is not there is left out |
| `environment` | More variables, from the list of the sandbox (`plan.rs`). None of it is a stored secret |
| `results` | A folder in which each project gets one of its own for results and caches of build tools. It stays from one command to the next. A run in mode `plan` gets none |

- The file is read for each command. It counts only when nobody but the owner can have written it. One that does not count stops
  commands with `ERR_SETTINGS_INVALID`; every other call goes on.
- No setting opens the app home, a part of it or a folder above it, a place with keys, or a folder of any project. The kernel compares real
  paths, so another spelling or a link is the same place. Folders of projects are the ones that runs and sessions have named, also those of
  this project: another run of it may work in a second worktree. Only the home of the user and the folders above it are left out: no run works
  there, and all tools of the owner lie below it. A project in a private place of the system closes that place, like `/opt/homebrew`.
- **No name leads through such a place either.** A run changes the links in its project, so a link there would open whatever folder the run
  likes. For the same reason no name has a `..`, and a link whose text goes into a project and out again is refused. The kernel goes along a
  name once and uses the folder that it has reached: with two looks a run could change the way between them.
- `path` leads into no project and not into `results`, because a program written there would run under a name that the rules allow. A folder
  that is not there now is left out, since somebody could make it while the command runs. When none is there, no command runs: with an empty
  `PATH` programs look into the folder where they start.
- What the settings open stands in the question to a person (`sandbox`), by the real places. So another file after the yes is a drift, and
  so is a link that leads to another place.

## Expected revision

Six writes take an optional `expected`: `flags.set` (the flag's `updated_at`), `profiles.stage` (the profile's `updated_at`),
`ideas.resolve` (the idea's state), `cron.pause` and `cron.resume` (the job's `enabled`), `ledger.session_update` (the session's
status). When `expected` is given and the state now is different, the write is refused with `ERR_STALE_BASE` and changes nothing.
Without `expected` the write is unconditional. Each answer shows the new revision, so a client can send it back.

## Executions of a job

`cron.record_execution` is one step of one planned moment, and the scheduler writes each step before it acts:

| Report | Meaning | Rules |
|---|---|---|
| no `lease_epoch`, `running` | The moment is decided: the job runs | The job is active and runs nothing else. The moment is not before the plan and not in the future. `next_run_utc` is required and later, or null |
| no `lease_epoch`, `skipped_*` | The moment is decided: nothing runs | The same, and the summary says why |
| no `lease_epoch`, `running`, `answers_utc` | The run that a person asked for begins | `answers_utc` is the `asked_utc` of the job now. It names no `next_run_utc`, because the plan stays |
| `lease_epoch`, `running` | Another scheduler takes the execution over | The lease is the present one. It rises by one, and the old holder gets `ERR_STALE_LEASE` from then on |
| `lease_epoch`, any end | The execution is over | The lease is the present one. `tokens_used` null means unknown. A failure counts, a success clears the count, a cancelled run does neither |

So a planned moment has one row, whatever number of schedulers looks at it, and a clock that is set back repeats nothing: a moment before
the plan is `ERR_COMMAND_CONFLICT`. The fifth failure in a row pauses the job in the same transaction. A report with a lease may use the
disk reserve, because an end that is not written would look like work that never stopped.

`cron.trigger_now` keeps the request of a person in `asked_utc`, beside the plan, until a run of the job begins. Whatever holds or skips a
planned moment can therefore not lose it. A paused job is refused. With an `event` the job must wait for that event, and its plan becomes
this moment.

`cron.resume` takes an optional `next_run_utc`: with it the job goes on from there, without it the moments of the pause count as missed.
A pause keeps in `paused` who made it and when: `owner` for a call over the connection of the owner, `program` for one of a program, `failures`
for the fifth failure in a row. The first pause stays when a second one comes, and a resume forgets it (M6.5).

With `replaces_utc`, the plan that the caller saw, nothing is resumed: only the plan of an active job moves, its failures in a row stay,
and another plan now is `ERR_STALE_BASE`. The scheduler uses this when a clock that was wrong left the plan too far ahead.

`cron.list` has two lists, and every job of a page is in one of them: `items`, and `unreadable` with the ID, the name, `enabled`, the channel
and the member that cannot be read. `cron.pause` needs nothing of the row but its ID, and it answers null for a job that is paused now and
cannot be read. Whatever would start such a job is refused at `/job_id` with that member.

## Low disk

Free space below the reserve (64 MiB) is low disk. Three rules follow (plan, "Storage limits"):

- Diagnostics are shed first: telemetry, spans and stream frames. A wrapper checks for low disk before it opens the write, so a shed
  diagnostic is not refused: `ledger.record_telemetry` and `ledger.write_span` answer `null`, `ledger.append_stream_event` answers
  `{"written": 0}`, and `ledger.keep_findings` answers `{"is_kept": false}` and leaves the observer where it was.
- Nothing new begins: every other write is refused with `ERR_LOW_DISK` before it starts.
- What has begun can end, because the reserve is kept for it (`Space::Reserve` in `harness-ledger`): the receipt of a run (`run.cancel`, a
  finish), the outcome of an effect (`run.reconcile`), the outcome of a delivery (`ledger.outbox_ack`: a lost one would be delivered
  again), the settling of a charge, a row of the pointer switch, the end of a store intent, the
  recovery of a start, the cleanups, which free space, and whatever takes a change of the harness back or ends it. A repeat of a finished command answers its stored answer.

## Loss of power

- `synchronous=FULL` ends a commit with `fsync`, which on macOS does not wait until the drive has written it. So the ledger also sets
  `fullfsync` for every write but the two kinds below, and `checkpoint_fullfsync` always: an answer that was given stays true after a loss of
  power, and the file is never half written. The store flushes its files and folders the same way (`File::sync_all`).
- A blob waits for the drive once, not once for the file and once for the folder: `fsync` gives the file to the drive, then it gets its
  name, and the full flush of the folder waits. On macOS that flush also covers what was given to the drive before ("data that had
  been fsync'd on the same device before is guaranteed to be persisted", fcntl(2)), and the row comes after it. So a row never names a
  file that a loss of power could take. The texts of one event share this flush.
- Diagnostics (token frames, telemetry, spans: `Space::Diagnostic`) commit without that wait, as Appendix A allows. A loss of power may
  take the last ones, always from the end, and never a write of the other kind that was answered. A follower whose cursor is then ahead of
  the run gets a reset. One that comes back only after the run has gone past its cursor gets none: the numbers were given a second time, so it
  keeps what it had seen of the lost events and never hears of the new ones under these numbers. No reader of the harness itself comes there: the
  programs on this computer end with it, and the page, also on a phone, loses its session with the server and begins again from the first event
  after the next sign-in. Whoever writes another reader has to do the same.
- An event of a run that only tells what has happened (`Space::Told`) commits without that wait too (D70). These are a `tool_result`, the
  `tool_start` of a tool of the class `read`, and a `status` whose phase is `input`, `context`, `answer`, `retry` or `request`,
  as long as it moves no state, prepares no effect and takes no waiting message out of the queue. The plan asks for the wait for authority,
  budgets and effects, and such an event is none of them. Whatever the run does next is written with the wait before it is done: the place of
  the next request in the limits, an effect, the end of the run. All commits go into one file, one after the other, so that wait takes the event
  along. A loss of power can take it only when nothing has come of it, and the run then goes on from the event before it, as after a kill at
  that moment. The files of its texts still wait for the drive before the row that names them.
- Every other event waits, also one of a phase that the ledger does not know, because it can announce what comes next. After `files_begin` the
  files of the project change at once, in a rewind and in a join without any other write between, and without that event nobody could bring back
  what they were. After the `tool_start` of a tool of a connected server the question leaves the computer; `tool_search`, of the class
  `search`, can ask such a server too. So can the next call of a script after an `inside_result`: one that only reads has no event before it.
- A debug build commits without the wait, unless `HARNESS_FULL_FLUSH=1` asks for it; a release build always waits, and no
  variable changes that. The tests kill programs, which loses nothing that was written, and never cut the power; their thousands of commits held the
  drive for every other program, so that tests of other parts ran into their time limits. A loss of power itself has not been tried. `crates/harness-ledger/tests/power_loss.rs`
  opens what one can leave: the log cut at many places after the last write that waited, also with a hole in it.
- The price, measured with a debug build and `HARNESS_FULL_FLUSH=1` on the development machine under other load: about 5 ms for each
  commit that waits. One client adds about 80 session entries per second (110 before; each one also flushes its blob) and about 2,000 calls with token text. Reads have a
  connection of their own that cannot write, so a permission check does not wait with a commit: p95 0.51 ms beside four busy writers.

## Past conversations (M3.2)

Two methods read what was said in past conversations (plan §9.1 "Session search", H7).

- **`ledger.session_search`** (owner, system) answers a question with places: entry, session, project, branch, turn, role, time, the
  original passage and its first and last character in the entry, counted in Unicode code points. It asks the index step by step: the words,
  then their other forms, then a part of the words when nothing has them all. The words as they were typed come first. An answer is a page of
  at most 50 places with a cursor.
- **`ledger.get_entry`** (owner, system) gives one entry with its place, so that a link opens exactly that turn. Appendix B has no method for
  this: `ledger.get_branch` gives a whole path and knows no project.

Rules of both:

- A call names one project, or it says `all_projects: true`. Only the owner may say that. Entries of other projects are left out by the query
  itself, and an entry of another project gives the same answer as one that never was. What has no project belongs to `home`.
- A fork takes the turns before it along. The same entry in several conversations is one hit, the oldest one, and `also_in` names the others.
- Conversations of the surface `eval` are trials of the harness and are not searched.
- With `may_leave` a caller says that the words are to go to a model on another computer. Then only conversations count of which every run was
  free to leave and worked with a model somewhere else, and the same must be true of each conversation that they were forked from: a fork takes
  its words along. A run that goes on with another model says so again, so every event of a run is looked at. What was said to a model on this
  computer, and everything of which nobody can tell it
  any more, is left out before the best places are looked for, and its entries are as unknown as ones that never were. So neither the hits
  nor their number tell that something was left out. `except_session_id` leaves out one conversation in the same way, usually the one that asks.
- A passage says nothing of a stored secret, here and in `memory.fts_search` (M7.1). The secrets go out of the whole text before the passage is
  cut, because a passage can begin in the middle of one, and then nobody can tell what the rest is. The place still counts in the text as it was
  written.
- The role says who wrote an entry. What a tool or a file wrote has the role `tool` and is never shown as the word of the person. The surface
  says where the conversation was held: in one of a schedule (`cron`) the turn of the "user" is the goal of the job, and nobody typed it there.
- When the original text is gone, the place stays, without a passage.

The owner may call them as well, because a person may read their own conversations. The entry and its search row have one number, so a fork
copies the rows of its turns without reading the whole index.

## Skills and other organs (M3.4)

Appendix A has the table `organ_metrics`, and Appendix B no method that reads or writes it. These four do (plan §9.3, §10.7):

- **`ledger.record_organ`** (system) writes the account of one organ: its state and since when, its use, errors and cost over 30 days,
  the last use, and the version that is installed. A curator calls it.
- **`ledger.organ_accounts`** (owner, system) lists the accounts, a page at a time.
- **`ledger.pin_organ`** (owner) pins an organ or lets it go. `record_organ` has no member for it, so no curator can take a pin away.
- **`ledger.organ_usage`** (owner, system) counts what real work did with each organ since a moment, and how many runs had it at hand without
  a need for it. Only with the second number can somebody say that nobody needs it.

Rules:

- **A pin is kept by the kernel.** `store.archive_organ` and an account with the state `archived` or `disabled` are refused for a pinned
  organ, whoever asks. Without a pin the kernel archives for the owner, with every switch off too. For the system it holds the gate of the
  ring itself (plan H3): only a version of `ring_2a` that is in use and is not `SOUL.md` (else `ERR_APPROVAL_REQUIRED`), only while
  evolution runs (`ERR_EVOLUTION_OFF`) and the owner lets automatic changes through in a sealed checkout (`ERR_AUTOPROMOTE_OFF`,
  `ERR_RING0_UNSEALED`), and never a part that somebody has edited (`ERR_HUMAN_DRIFT_DETECTED`) or of which a change is open
  (`ERR_CANDIDATE_OPEN`, with the name of the change: without its live version a canary that went well would end as `undecided`). The question and the archive
  are one act: `promotion.propose` takes the same lock (`App::store_acts`), and so does a call without a `command_id`. A change that comes
  meanwhile waits and gets `ERR_STALE_BASE`. Bringing a part back asks for none of this.
- **What counts as use.** The worker says it with the receipt (`run.finish`, below), and the observer writes it into the event of the task
  (`task_done` or `task_fail`): `metadata.organs` is `{"used": [{"part_id", "tokens"}], "offered": [], "wrong": [], "missed": []}`. `tokens`
  is what the part added to the prompt, null when nobody counted it. `offered` are the parts that the task could have worked with and did
  not. A correction of the person (`user_correction`) names in `wrong` what should not have been used and in `missed` what should have been.
  Only the origins `user` and `cron_run` count. A trial, a replay or a test would keep alive what nobody needs. A report in another form
  counts for nothing. The IDs stand in lists and never as names of members, because the ledger keeps no member that is named like a
  credential, and a skill may be called `skill.api-key-rotation`.
- **An organ that was never used** is old only from the moment on that its state began (`state_since_utc`, migration 5).
- **An organ that came back.** The account also has the state before the last change (`state_before`, migration 25). The ledger writes it by itself
  in the same statement, so the curator has no word about it. Only `archived` and `disabled` say that the organ was away. A new version of an
  active one begins its days again, and then `active` stands there, so whoever says that it came back asks for these two. It is absent for a
  new account and for one that an older program wrote: then nobody knows, and nobody may say that it came back. The store writes no account,
  so `store.disable_organ` and then `store.enable_organ` leave no trace when the curator has not looked in between. Its own way back
  (`Homeostasis.restore`) tells the account first that the part was away.

`tokenizer.tokenize_search` (system, Appendix B) gives the words of up to 1000 texts as the search reads them: without accents and capitals,
each with its other forms and aliases, and a mark for a word that says little. A program that compares words of its own uses this, so Greek
is handled at one place.

`tokenizer.calibrate_drift` (system, Appendix B, plan §11.5 and H6) says what was learned about a model without a tokenizer file from the
numbers of its provider, and `tokenizer.count` can count with it:

- **Where the numbers come from.** The kernel weighs a request with the plain guess right after it has left (`provider.open_request`). When its
  reservation is settled, `guards.settle` may name `input_tokens`: the whole input as the provider has counted it, of an answer that came to
  its end. Both become one row of `token_pairs` (migration 24) in the transaction of the settlement. The money of the settlement does not
  depend on it: a row that cannot be kept is left out, and `input_tokens` changes no charge. When the disk is low, what is left of it is for
  the settlement, and no row is written. A kernel that dies in between loses that row.
- **A server on this computer that wants no key** is asked by the run itself ("What this does not hold" below), so the kernel sees neither
  the request nor the answer. For it M5.6 adds one method, which only the worker of the run may call: `tokenizer.weigh_request` gives the
  body as it was sent, with the name of its reservation, and the kernel weighs it as one of its own and forgets it. The run sends it while
  the server works, so only an answer that comes within these few milliseconds waits; a kernel that hangs costs the request two seconds at most. When the server has refused the
  request, it says so once more with the first 4 KiB of the refusal. The budget decides what is heard: only an open reservation of this run
  for this provider and this model, which no request through the kernel has taken. So nobody can speak for another run, push the
  requests of others out of the 256 that wait for their settlement, or say something else about a request that the kernel has carried.
  Without the call one row is missing, and nothing else.
- **Only numbers.** A row has the model (provider, ID, version, quantization), the guess for five kinds of text, its bound, the reported number,
  the window and the time. No text, no digest, no run, no session. A report of zero, below zero or above the bytes of the request leaves no
  row, and neither does a picture, a call that was cut off, a model whose count is exact, or a run that has not said which version it has.
- **A request that was refused as too long** leaves a row without a number. The provider's own words say that it was, in the first 4 KiB of
  a 4xx answer. The words themselves are kept nowhere.
- **Nothing beside the rows is stored.** What follows from them is worked out when somebody asks, and is remembered in memory until the model
  has a new row. The same rows in any order give the same answer. Which one is the newest says its number and not its time, so a clock that
  was ahead for a while hides nothing that came later. The eight days are days with a row, so such a clock makes no days either.
- **`calibrated` in `tokenizer.count`** names the exact model, and a caller sends it only when the switch `tokenizer.calibrated` is on in its run.
  The kernel does not decide that alone: a run keeps the switches that it began with, and only it knows which version its server has. Without
  the member, with a tokenizer file, or without a correction for exactly this version, the count is what it was before. With it the profile
  is `estimate-calibrated`, the method stays `estimated`, and error and bound are the measured ones.
- **`worth_it`** counts how often in 30 days the plain guess was in the way. It is an answer and no act: no method switches anything on.

`tokenizer.compress_tool_output` (system, Appendix B, plan §8.4) gives a stored output of a run within `room` bytes (400 bytes to 1 MiB): test
logs, compilers, stack traces, diffs, JSON and logs by what they are, and any other text without its middle.

- **It only reads.** The whole output stays in the store. The answer says what the output is, how many lines are shown, and what is missing by
  its kind. Whoever asks shows the digest beside it.
- **What a terminal does not show is counted too:** a line that was written over, and a text in an order without an end. Such an output is
  not called whole, and one without any letter says so. In a file with no other line end, `\r` is one.
- **The run decides what may be read.** The output has to belong to the project of the run, as for `store.get_blob`.
- **The kernel does not look into the output itself.** It belongs to somebody else. The program that counts tokens does it, with the same limits
  of time and memory, in a process of its own for each output. So nobody who counts waits for a long output, and one at which the
  process ended is not tried again. They are shortened one after the other, and the question for the process is written only when its turn
  comes: it can have six times the size of the output. An output above 64 MiB is `ERR_BLOB_TOO_LARGE`.

## Not in this build

- Automatic promotion. The switch and its conditions are there (`guards.killswitch_status` shows them), and nothing asks it before M4.4.

## Questions about code

`codeidx.*` answers about the project of a run (M1.6, plan §7.5, H4). The kernel reads no code itself: the parsers for Python, TypeScript,
Rust and Go are C programs, and a file of a project can be written by anybody. So the program `harness-code`, which lies beside the kernel, reads the
project in the sandbox, one program for each run. It changes nothing, reaches nobody and ends after five minutes without a question.

- **Nothing is kept and nothing is written.** The index lives in the program, and each question first reads what has changed.
  `codeidx.propose_patch` says what an edit would make of one file. The tool that writes it goes through the same rules, the same check
  of the version and the same journal as every write. So all of these are reads, also `codeidx.build_graph`.
- **The kernel judges first.** A path that the rules deny is refused; for a proposal that holds for reading and for writing. Where the rules ask a
  person the call goes on, because the runtime asks before it shows or writes anything, as for a file that it reads itself. What
  nobody may read is also closed for the program by the sandbox, and in an evaluation, where nobody answers, also what somebody would be
  asked about. When the rules of a run change, a new program with the new rules answers.
- **A language server keeps its right only as long as it could be started again as it is.** The kernel asks the rules, `trusted` and the settings
  of the server at every talk, and once more before it gives out words that somebody has waited for. When anything is different now, the server is
  stopped, and the answer is the refusal that a start would get, or `ERR_CODE_STOPPED`.
- **What is closed is missing, and the answer says so.** A code file or a folder that the program may not look at is a gap, so `is_complete`
  is false.
- **`is_complete` is a promise.** The graph follows names, not values. Every use of a name is led to a symbol, is a guess by its name, or
  comes surely from outside of the project (`std`, a dependency in `package.json` or `Cargo.toml`, a Python module that no file has).
  What is left makes the answer open: a name that is made at run time (`dynamic_call`), a method that the language or a type of others calls
  without its name (`implicit_use`), a name that too many have (`common_name`), a file with code that is not read (`unreadable`). It cannot
  see a caller outside of the project, code that a build makes, or a Python package that is installed under a name that no file has.
- **A name that more than 30 symbols have leads to none of them**, also where all of them stand in the file of the use. It says nothing about
  which one is meant, and an edge to each would only make the list of callers longer and worse. The answer has the gap `common_name` instead, also
  when the use has another name for it (`from a import f as g`), and for a constructor when a type below its own one was left out. So the work
  grows with the project: before, 2,000 functions of one name in 38 KB took 1.5 s, and 50,000 more than three minutes and 13 GB.
- **Stored secrets** are taken out of every answer. Only `insert_hex` has the bytes as they are, because they go into the file. It has
  whole lines, from the first changed one to the last one, so a secret in them that the edit itself does not name refuses the edit. An answer that no
  line holds goes into the store without secrets too, also without those in hexadecimal. In what a language server says each byte of a secret becomes a `*`, because its protocol counts bytes. That holds for the secrets that were stored
  when it started, as for a command, and a piece that could still become a secret waits for the next one.

M1.6 adds four methods that Appendix B does not have:

| Method | What it does |
|---|---|
| `codeidx.read` | Lines of a file with their anchors. An edit points to them, so the anchors must come from the program that reads the edit |
| `codeidx.changes` | Which files are new, changed or gone since an earlier answer. A language server keeps what it has read and does not see in the sandbox what other programs do, so whoever talks with it asks here first |
| `codeidx.open_server` | Starts the language server that the owner has set up for a language in `$APP_HOME/config/code.json` (`trusted`, `servers` with `language`, `argv`, `tools`, `environment`, `idle_seconds`), when the project lies in a folder of `trusted` (a path from the top of the disk) or is a worktree of such a project. Otherwise the answer is `ERR_FOLDER_UNTRUSTED` |
| `codeidx.talk_server` | Gives bytes to such a server, and with `wait_ms` gets what it has said. A call without it takes nothing, so one connection can listen while another one speaks. The runtime speaks the protocol; the kernel carries bytes |

After `trust.kill_sandbox` nothing begins again that was asked for before it, and whoever waits for one of its programs hears of it at once.
The sandbox may still need up to 25 seconds until it is sure that nobody of the program is left, and so long it counts.
A program of a run is stopped at once when the run ends, with `trust.kill_sandbox` and with the kernel. It ends too when a new one of its
kind starts, and when nobody has said anything for its idle time: then its input is closed first, and five seconds later it is stopped.
Whoever only listens keeps nothing alive.
A run has at most 6 programs and all runs together 24. One that was told to end counts until it has ended, and until then a call that would
start one more is refused with `ERR_PAUSED`.

## Asking a provider

A model server that needs a key, or that is not on this computer, is asked through the kernel (M2.1, plan §5.4 "Provider broker", Appendix B
"Brokered use"). The worker names a provider of `config/models.json`, a path below its address and a body. It never sees the key and
cannot name an address. Appendix B has no method for this, so M2.1 adds two, both for the worker of a run only:

| Method | What it does |
|---|---|
| `provider.has_begun` | The first word of a request is there that the run has sent itself, to a server on this computer that wants no key. The kernel hears of such a request with `tokenizer.weigh_request`, and `guards.settle` ends it, or the end of the run, or the loss of its worker. Without this call it counts as one that waits. Appendix B has no method for it |
| `provider.now` | How many requests each provider has now (`open`), and how many of them wait for the first piece of their answer (`waiting`): they stand behind others in front of the server, or the model still reads. For the owner and the system: names of providers and two numbers, no run and nothing of what was asked. A provider without a request is not there. Appendix B has no method for it; the monitor and `/metrics` of §14 and §15 need it |
| `provider.open_request` | Checks the request and sends it. `entry_id` names the reservation of `guards.reserve` that pays for it (see below); without a good one it is refused (`ERR_NOT_RESERVED`). The contract of the run must name the provider, and a run that stays on this computer reaches only `127.0.0.1` or `[::1]`. A model elsewhere without a price is refused (`ERR_PRICE_UNKNOWN`), because nobody could keep a limit. `key_name` names one of the keys that the owner has listed for this provider (`keys` in `config/models.json`), and any other name is refused before the reservation is used. Without it the first one goes along |
| `provider.read_answer` | The next part of the answer, at most 1 MiB, after at most `wait_ms` (30 seconds at most). What was taken once is gone. With `stop` the request ends now. At the end `failed` says what went wrong, or `most_micro_usd` says what the request can have cost at most, in millionths of a dollar |

- **What is checked** by the broker of `harness-trust` before anything is sent: the whole address letter by letter, the model, the members of
  the body, the most that the request can cost and have against what was reserved for it, and that no part of the key stands in the body. A
  refusal arrives with the first `provider.read_answer`.
- **One reservation, one request** (M2.2). The limits of a run, of the runs above it and of the owner stand in `guards.reserve`, which only the
  runtime may call. The kernel does not take it from the worker that it was done. A reservation pays for a request when it is open, of the
  same run, of the lease that the worker has now, of the same provider, and of the model that the body names. The kernel marks it as used
  before the request leaves, in one write, so of two callers one gets it. A change of the lease and a start of the kernel close
  every open reservation, so none pays a second time after a crash. A repeat is a new attempt with a reservation of its own, and so is
  a list of models, which costs nothing. A request that finds no free place (`ERR_PAUSED`) has not used its reservation.
- **Several keys** (D243). The run says which name of the list a request takes, because it is the one that reads what the provider answers. The kernel
  reads the list again for each request, sends this one key, and writes its name beside the reservation in the same write (`key_name`, migration 26).
  Money and use stay those of the provider, so a second key gives no second budget. Which one takes over is no question of safety: every key of the
  list may go to this address and to no other.
- **How heavy a request is.** For money the kernel takes every letter of the body for a token and adds what a provider can add by itself. That
  is several times what the input will really cost, and it is no guess that a strange text could pass. For tokens it takes a third of
  the bytes and everything that may be written. Both sides work this out from the same body (`packages/runtime/src/providers/weight.ts` and
  `crates/harness-trust/src/secrets/broker/body.rs`), and a test compares them to the last millionth. What was not used comes back with
  `guards.settle`. A reservation without a cost has reserved no money, so its request may cost none.
- **What this does not hold.** A model server on this computer without a key is asked directly and not through the kernel. The runtime reserves
  for it in the same way, but nothing would stop another program of this user from asking it.
- **The price of the input counts twice**, because writing to a cache for an hour costs that much. A provider can ask more for a very long
  request. This program does not know that, so the owner writes the higher price.
- **The connection.** TLS with the roots that the system keeps in a file which only the system can change (`/etc/ssl/cert.pem` on macOS), no
  redirect, no proxy and no key from the environment, a new connection for each request, and never more than an hour. A root that
  somebody has added to the keychain of macOS does not count. The keys are agreed with `ring`, which has no method yet that withstands
  a quantum computer.
- **What comes back** has no key in it, also when it comes in two pieces. A provider that has the key can still say it in several
  words; only a provider that means harm does that, and it knows the key already. An answer that is packed (`content-encoding`) is refused:
  nobody asked for one, and nobody finds a key in it. Of the headers come only the form, the number of the request and the
  limits. The members of an object in the body are sent in the order of the alphabet. The log has the name of the provider, the status and
  the sizes, and nothing of what was said.
- **A mark is no answer to a guess.** A worker can write the known beginning of a key, one more letter, and have the model say it back. So
  the filter knows only the first eight letters of a key (seven are public in most of them). From there on it hides whatever a key can be made
  of, right or wrong, as far as the key is long, and then the rest of the word. Encoded forms are treated the same, also over the
  end of a line. The filter for the output of commands is the same one. What a guess can still find is the eighth letter, the length of the
  secret, and which signs that belong to no word it has. In the text of a stream that is cut in many places the letters four to eight can
  be found one by one, by whoever knows the first three. A secret that begins like ordinary words hides more than itself.
- **When it ends.** With the run, with a new lease, with `stop`, with the kernel, and when nobody has asked for a minute. A run has at
  most 8 requests at once and all runs together 64, and a request whose thread breaks down gives its place back. Of those that have ended,
  the last 16 of a run can still be read. A connection that breaks is `ERR_PROVIDER_CONNECTION`: nobody knows whether the provider has
  counted the request.

### A key that a program prints (M2.1, H12)

The owner can name a program for a key, such as a password manager, with `trust.secret_command` (M2.1, the owner alone). It takes `name` and
`command`, a list of 1 to 64 words. The first word is the whole path of a program. The words are stored under a name of the kernel in the store of
the keys, beside no key: one name has a key or a command, and the later one takes the place of the other.

- **No shell reads the words.** The program is a file of this user or of the system that nobody else can write, and so are the folders above it: none of
  them is open to everybody, but for one with the sticky bit. A folder that a group can write is taken, because package managers give theirs to the
  administrators. All of it is looked at when the program is stored and again before each start, behind every link.
- **It lies in no project.** A model can write in the folder of every project, and no sandbox is around this program. So it does not start when its file,
  a link to it or a file in its words lies in a folder in which a run works or has worked. That is asked when it is stored and for each request.
- **It gets little.** `HOME`, `USER`, `LOGNAME` and a fixed `PATH`, the folder `/`, no input, a process group of its own and 30 seconds. At the end
  its whole group is stopped. A program that leaves its group on purpose is not found again: it is one that the owner has chosen.
- **One line comes back**, of at most 4096 bytes. Everything else is `ERR_SECRET_COMMAND`, and no message, record or log has any of what it printed
  or of its errors: `stderr` goes nowhere.
- **When it runs.** Once when the owner names it, and nothing is stored when it prints no key. Then when a request is sent that needs the key: by the
  thread of that request, so a program that waits for a finger keeps nobody else waiting. What it printed counts for an hour, in the memory of the
  kernel alone, and one request at a time asks.
- **Where nobody sits it does not run.** A run in a conversation of the calendar or of a trial uses what was printed before, or ends with
  `ERR_SECRET_COMMAND`.
- **What a text may not show.** Every key that a program has printed to this kernel is taken out of texts like a stored one, also after its hour. One
  that no program has printed yet is not known to the kernel, so nothing finds it in a text.
- `trust.secret_status` says `is_set` and `from_command`, and asks no program.

### A server of tools with a sign-in (M8.2, H4, H12)

A server of tools (MCP over HTTP) can want to know who asks. The owner signs in on a page of their browser, their program gets the tokens, and hands
them over with `mcp.sign_in` (the owner alone). From then on the kernel carries the messages of a run to this server, as it carries requests to a
provider: `mcp.open_request` and `mcp.read_answer` (the worker of the run alone). **No method gives a token out.**

- **One token, one address.** A sign-in belongs to the name of the server and to its whole address, letter by letter. The address is `https` with a
  plain host and path, or `http` to `127.0.0.1` or `[::1]`. For any other name or address the answer is `ERR_SIGN_IN_NEEDED`, and nothing is sent.
- **What a run may say.** `GET`, `POST` with at most 4 MiB, `DELETE`, and four headers: `accept`, `last-event-id`, `mcp-protocol-version`,
  `mcp-session-id`. A message with a part of a token in it is refused.
- **What comes back** goes through the redactor, with the headers that every answer shows and `mcp-session-id` and `www-authenticate`. A redirect
  is refused, as it is for a provider.
- **A token that ends** is renewed by the kernel: one minute before its end, or once when the server answers with 401. The renewing word goes to the
  address that the owner has approved at the sign-in, and nowhere else. One renewal at a time, because many places take each renewing word once. A
  run of which nothing leaves this computer renews nothing on the internet. When the place says no, the run hears `ERR_SIGN_IN_NEEDED`, and no word
  of the other side.
- **The rules hold.** Each message is judged as `network_connect` of the class `mcp` to this host, and a no of the rules or of the contract ends it. A
  question of the rules is asked by the program of the run before it connects, as for a server without a sign-in.
- **The way is that of each address.** A server elsewhere is reached through the proxy of `config/network.json`, as a provider is, and so is the place
  that renews its tokens. What is on this computer never goes through it. A proxy can want a password: the file names the person (`user`) and a
  stored key (`password_key`), and the kernel alone writes it into the request for a way (`Proxy-Authorization: Basic`). The site behind the proxy
  does not hear it. A key that is not stored, or that a program would have to print, stops the request before anybody is asked.
- **The places are its own.** At most 8 messages of one run at once, beside the 8 requests to a provider: the stream that a server keeps open takes
  no place from the model.
- **A key instead of a sign-in** (D217). Many servers want a key. The owner names a stored one and its header for one server in `config/mcp.json`
  (`"key": {"name", "header"}`), and the kernel reads that file itself, again for each message. The run says about which key its person was asked
  (`key` of `mcp.open_request`). When the name of the server, its whole address, the key and the header are not what stands in the file now, the answer
  is `ERR_DENIED`, and it does not say what stands there. No key with this name: `ERR_SECRET_MISSING`. Both come before anything is sent, and a server
  of a project can name no key, because its file is not looked at. The header is any plain one that has no other meaning, and without one it is
  `Authorization: Bearer`. Everything else is as for a token. A key that a program prints goes along too, but none starts where nobody sits.
- **A program that gets a key** (D218). In the same file a server that is a program names the variables that get a stored key
  (`"keys": {"VARIABLE": "NAME"}`). The program of the run never has the value, so it cannot start this server itself. It asks with
  `trust.approval_create`, and the request names the server (`target`, for `process_exec` only with the class `mcp`). The kernel reads the entry, refuses
  another command than the one of the file (`ERR_DENIED`), binds the command, the variables and the names of the keys, and writes the question: that the
  program runs outside of the sandbox, and that it can give the key to anybody. A rule that allows the command is no yes here, and neither a review nor
  a device can give one. `mcp.open_program` (the system) compares the entry again, uses the yes once and starts the program; the answer has a
  `server_id`, and `codeidx.talk_server` carries the bytes. The file is read again for each of them, and an entry that has changed ends the program.
  It starts in `run/servers/NAME` and not in the project, with `PATH`, `HOME`, `TMPDIR`, `LANG`, its own variables and the keys, and with nothing of
  the kernel. A program, a word or a variable that leads into the folder of a run is refused, because a model can write there. Each piece of a word
  counts: a folder in a list with `:`, `,` or `;`, what stands behind a `=` or a space, and the path in `-I/a/path`. The way is gone step by step from the folder
  in which the program starts, so a link inside of the project counts, and a place that nobody has made yet. `PATH` in `env` has only whole paths
  (`ERR_SETTINGS_INVALID`). The words of a program that prints a key (`trust.secret_command`) are looked at in the same way. What it says has no
  stored secret in it. It is the second process of a group whose first one is the kernel's own binary (`program-keeper`): the group ends with the
  program, with the run and with the kernel, also with a killed one. The first `stop` of `codeidx.talk_server` closes its input and the second one ends
  it, and its end is told only when nobody of the group is there. Who leaves the group is not found.
- `mcp.sign_ins` lists names, addresses, who gave the tokens and the rights, for the owner and the system. This list is `secrets/servers.json`, and the
  tokens are in the store of the keys. They are taken out of every text like a stored key. The store of the system is one for all homes of a person, and
  a sign-in counts only in the home whose list has it.
- `mcp.sign_out` (the owner alone) forgets the tokens. A renewal that was on its way brings nothing back. The place that gave them still knows them:
  the kernel does not ask it to forget them.
- `mcp.sign_in` is not safe to repeat, and it has no `command_id`, for the same reason as `trust.secret_set`.

## Looking for a run or a question

Appendix B can read a run whose ID is known, and nothing in it finds one. M1.9 adds two reads for the owner and the system. A person at a
terminal has a short code from a message, or nothing but "the thing I did yesterday".

| Method | What it does |
|---|---|
| `run.list` | The runs of this computer, the newest first, by project, session, origin, and whether they have ended (50, at most 500). Each one in short: IDs, the first 200 letters of its goal, mode, origin, state, times, and whether its program is gone (`is_lost`, as in `run.review`). The contract and the receipt come with `run.get` |
| `trust.approval_list` | Every question that waits for a person now, of all runs, as `run.review` shows it for one run. An answer still goes through `trust.approval_resolve` with the revision that the person has seen. A row that was changed is only named |

A caller that says that it works for one project gets the runs of that project from `run.list`, and is refused for another one. `trust.approval_list` gives it the questions of that project.

## Questions about files (D240)

`edit`, `write` and the other tools that work with files run in the program that works on the run, not in the sandbox, and the kernel only judged
them. So the question about a file could be answered in one place, the terminal of that program, and a run without a terminal could change nothing in
the mode `ask`. Now it waits in the kernel, like the one about a command.

| Method | What it does |
|---|---|
| `trust.approval_create` with a request of the right `fs_write` or `fs_read` | Asks a person. For `fs_write` the request comes with `change`: the tool, and for each path of the request, in the same order, the SHA-256 of before (`null` for a new file) and of after, and one edit (`at`, `gone`, `text`: so many bytes go from there on, and this text comes). `fs_read` has no `change`: it is bound to its paths, and what is read is what the file says then |
| `trust.approval_use` | Uses the yes, right before the tool acts. The caller names the same request and the same digests, without the edits. `ERR_APPROVAL_DRIFT` says that one of them is another one, or that a file on the disk is not the one of before |

- **The kernel looks itself.** It reads each file through the guard, compares the digest of before, applies the edit and compares the digest of after
  (`ERR_CONTRACT_RULE` when the lines do not lead there). Nobody can show one change and get a yes for another one.
- **What the person reads.** The kernel writes the first line (`Change in "PROJECT" with edit: "a.md" (+2 -1)`), and it makes the lines: three equal ones
  around each change, with their numbers. Every stored secret is covered with `*`, sign by sign, and what nobody would see is written as its number. The
  lines are content of the store, and `payload.file_change` has their digest (`lines`), the tool, and for each file the path, both digests, how many
  lines come and go, and `missing`. Whoever decides reads them with `store.get_blob`, so every surface has the same ones. They are kept as long as
  the approval.
- **The limit.** One question shows 2,000 lines and 256 KiB, and 2,000 characters of one line. `missing` says how many lines had no room, and
  `partial` how many of the shown ones are not whole, because they are longer or a stored secret is covered in them. The first line says both. A change that is too large for one message, or a file that usually holds keys, comes without its edit and with a word why
  (`too_large`, `private`): then the digests are bound as always, and the question says that its lines are not shown. At most 100 files and 64 MiB.
- **One yes.** It is for this run, this mode, these rules, this commit and these contents, and it works once. An unused yes to exactly the same is the
  answer to the same question, for a program that goes on after another one was killed. A question that is open is asked once.
- **Who answers.** The owner, and a device that acts for the owner, as for a command. No review does.
- **The effect.** The use writes one effect, `approved_files`, which is done with it. Each file that is written has an effect of its own, as before, and
  only these are looked after when a program dies in the middle.
- **What this does not hold.** The kernel does not write the file, so a yes is no wall against the program of the run itself: that program is a part of
  the harness and asks. It compares the digest of before once more when it puts the new file in its place.

## The yes of the automatic review

Plan §6.2 lets a separate model answer some of the questions that the rules leave open, and Appendix B knows only the answer of a person. M2.4 adds
one method.

| Method | What it does |
|---|---|
| `trust.review_allow` | The yes of the automatic review to one command, with the model that read it and its reason (at most 600 characters). The answer is an approval that is approved already, for exactly this command, for 15 minutes and for one use. `run.review` shows it among the answers with `answered_by` = `system`/`auto-review` and with `review` |

The kernel cannot know whether a model has read the action, or what it was told. So the word of the review counts only where nothing worse than
ordinary work of the run can come of it:

- The rules of now judge the action again. A `deny` stays one (`ERR_DENIED`, `ERR_RING0`). A question that only a person may answer is
  `ERR_APPROVAL_REQUIRED`.
- The run is open, the caller holds its lease, and its mode is `worktree` or `accept_edits`. In `ask`, `plan` and `sandbox_eval` a review has no word.
- The switch `trust.auto_review` is on. It is off by default. Flags whose names begin with `trust.` or `record.` are set only over a connection of
  the owner, and for every model (`*`): the harness cannot turn them on by itself. A yes belongs to the switch as it was then, so off and on again
  makes it void.
- The review has read what will run (see below).
- **The person has not said no in this task, and no question of it waits for them.** After a no every command that no rule allows is theirs
  (`ERR_APPROVAL_REQUIRED`), whatever it is, and so it is while they are asked (`ERR_COMMAND_CONFLICT`). A yes that a review has given before does not
  start anything then either. Nobody compares commands: the same thing can be written in too many ways, and a script can do it. The task is every run
  that hangs together: the lead, the helpers, and whoever has taken over. It ends with the next message of the person, which begins a run of its own.
  When a row of one of these runs was changed by somebody, that counts as a no.
- When the command starts, all of it is asked again: the rules, the switch, the seal, the base, the exact action. The yes of a review never counts
  for the yes of a person, also when the rules became stricter in between.

**The list says what a review may answer, not what it may not** (`crates/harness-trust/src/rules/known.rs`). A list of dangerous commands is never
complete, so there is none that anything rests on. Every part of a command has to be a program that the list knows, with words and options that it
knows. Everything else is for a person: an unknown program, subcommand, option or wrapper, a word that only the shell knows, a program that is written
into the command (`-c`, `-e`, a here-document, a pipe into an interpreter), `make` and what is like it, what brings packages into the project, and an
option that names more code or more options (`@file`, a reporter that the tool does not bring itself).
`review.rs` beside it gives the person a better reason than "nobody knows it", and keeps nothing back by itself. A line that somebody forgets costs a
question.

**A place that only the shell knows is for a person** (gate-M2). A redirection to a variable, to `~`, to a pattern or to what another command prints
goes to them in both directions (`cat < ${X:-.env}`, `echo x >> ~/.zshrc`), also when a rule allows the program: a rule looks at the words of a
command and not at its redirections. A pattern among the words counts for what it says of its place, like a name: `/etc/*.conf` is outside, `a/*.pem` is a
key, `.husky/*` starts by itself. One that leads up behind its first sign, or that asks for names with a dot in front (`.en?`, `src/{a,../b}`), is not
clear and goes to the person too. `src/*.ts` stays with the review.

**A pattern that can mean a protected name is for a person** (`patterns.rs` in `crates/harness-trust/src/permission/command/`). Quotes change nothing,
because a tool looks for the files itself. Braces and groups (`@(a|b)`) are opened first. Then each part of the path is compared with the names that a rule, Ring 0 or
Ring 2B protects, whether such a file is there or not, and without a difference between large and small letters: `AGENTS.{md,x}`, `deploy/id_rs?`
and `.hus?y/*` are for a person. Only what the pattern spells counts, a letter, `?` or a set like `[a-z]`. A star fits every name and would bring
`src/*.ts` to the person too. The names before a `**` in the middle of a rule say nothing either: `apps/**/Cargo.toml` is no reason to ask about
`apps/**/*.ts`. So where only a star stands for the name (`docs/*.md`, `deploy/**`), the files that are there are looked up and judged
by their names, also those that a shell finds because it counts accents or bytes as letters. The work for one command has a limit: 262,144 names in
folders, and a file that is meant counts for 17 of them, because each rule is asked about it. So `**/*.{ts,tsx,js,jsx,json,css,md}` stays with the
review in a project of 10,000 files, and more than about 15,000 files that are meant are for a person. So are more than 256 names in braces or groups.
Hidden files and `node_modules` are not looked at. A tool that finds hidden files by itself (`prettier`) meets the sandbox, as with a whole folder.

**What only the project can say, the kernel looks up** (`looks.rs` and `programs.rs` in `crates/harness-trust/src/permission/command/`). A file that
the command starts has to be named literally and is read: at most 32 KiB, 64 KiB and 16 files for one command, no hidden signs. A shell script is
judged part by part by the same rules, and what it starts too, four steps deep. A program in Python or JavaScript is searched for words that reach
beyond it, and it loads no other file of the project, also not by the name of its package, by a name that it puts together, or instead of a module of
Python. Of `npm run X` (`pnpm`, `yarn`, `bun`) the text of X is judged, with what runs before and after it. What is there is not written over: a
target of `cp`, `mv`, `tee` or `>` that exists is for a person, unless a build makes it again, and nothing is moved into a folder that goes away
without a question. The same holds for `rm`: a file or a folder is deleted by the yes of a person only, unless a build makes it again. A command that
changes files and starts one is for a person, because nobody has read what will run, and so is one that starts a program out of `dist` or a folder
like it after another command that can build it again. Files of Ring 0 and Ring 2B are for a person as targets and as programs, by the ring map that
the file tools use.

**What git does not have stays as it is** (`permission/saved.rs`). A list cannot know everything that a program does, so the sandbox does not ask. When a
review has said yes, and no person and no rule, the command runs with a tighter plan:

- No file is written, renamed or deleted whose content git does not have: changed or new, and not left out by `.gitignore`. The kernel asks git when
  it looks at the command, when the review says yes, and once more right before the start. Git runs in the sandbox too, reads only, and gets none of
  the settings that would let it trust a file too easily. What was added (`git add`) and not changed since then counts as saved.
- The project does not say what git answers. No filter and no monitor of it is started (`--attr-source` with the empty tree, `core.fsmonitor=false`),
  and no list but `.gitignore` and git's own `info/exclude` leaves a file out (`core.excludesFile=/dev/null`). Git reads its own `info/attributes`
  whatever it is told, so with a filter in there a person is asked. The same with a git older than 2.41, which does not know `--attr-source`.
  The index of the project remembers which files were the same when somebody has looked, and a filter could have said so. So git gets a copy that
  remembers nothing and reads every file: 0.4 seconds for 3,000 files that nobody has read before, and a person is asked after 30.
- Another checkout below the project stays as it is, with all that is in it: every submodule of the index, every worktree of this repository, and every
  folder with a `.git` of its own. So does every folder with a `pyvenv.cfg`, whatever its name. Git does not speak of them when they lie in a folder
  that it leaves out, so the kernel looks for them on the disk (`permission/nested.rs`): at most 1,000,000 names and 10 seconds, about a third of a second for 200,000
  files. A person is asked when that is not enough, and when the project is a virtual environment itself.
- Nothing is written in the places whose files start later by themselves: `.git`, all of Ring 2B (`.husky`, `.github/workflows`, `.vscode` …), and the
  folders of packages (`FROZEN` in `rules/review.rs`: `node_modules`, `.venv`, `site-packages` …), at any depth, also when they are not there yet.
  Five folders for results in `node_modules` stay open (`.cache`, `.tmp`, `.vite`, `.vite-temp`, `.vitest-cache`). Tried with the real programs: without
  them `vite build`, `vitest run` and `tsc -b` end with an error. `biome`, `tsc --noEmit`, `npm run`, `pnpm run` and `uv run` need nothing there.
- What git has can be written, renamed and deleted. Formatters, `sed -i`, code generators and `mv` need it, `git diff` shows it, and git has the content.
  What git leaves out can be written by a program too, because builds and tests keep their results there. When the text of the command names such a
  file or folder to change it (`sed -i … config.local.json`), a person is asked, unless it lies in a folder with a name of `MADE_AGAIN` in
  `rules/review.rs` (`dist`, `build`, `coverage` …; `tmp` and `temp` are none, people keep their own files there). When it names a pattern
  (`./*.json`), whatever git leaves out in that folder stays as it is, and the command fails there.
- The plan holds a new `.DS_Store`, and a new file that no command can read (`.env`), like every other new file. They are no reason to ask a person when
  a formatter goes through the whole folder.
- A person is asked when git gives no clear answer: no git, broken data, more than 1000 such files (a plan with a thousand names starts 0.4 s later), a
  name that no plan can hold, a project that an outer repository leaves out as a whole. They are asked too when the text of the command says already that it changes such a file, or that it throws away a folder
  that git does not leave out: `src/build` can be written by hand. Under a `.gitignore` that is new, changed or only staged nobody knows which folders a
  build makes, so everything that it leaves out is held like a new file until somebody commits it. Five caches that bring a list of
  their own (`.pytest_cache`, `.mypy_cache`, `.ruff_cache`, `.hypothesis`, `htmlcov`) are an exception, or the second `ruff check` would fail.

`git add` and `git commit` go to a person at once: they write in `.git`, and the sandbox keeps that closed for every command, also after the yes of a
person. A plain commit is no such command: after the yes the harness makes it itself, outside of the sandbox and without a program of the project (D164). The other commands that write there (`git switch`, `git stash`, `git merge` …) can still get the yes of a review, and then they fail.

The price: after a formatter has changed a file, git does not have the new state, and the next command that changes the same file asks a person until
somebody adds or commits it. The results of a build that `.gitignore` does not name are new files like others, so the second build cannot write over
them. A script that nobody can see through fails there with "Operation not permitted".

**A rule about one value of a call.** A request of the kind `mcp` can have a `tool`: the `server`, the `name` of its tool and the `values` of the call. The
rules of the owner of the kind `[[tool]]` are then asked too, after everything that holds for the server itself. A refusal and a question count for every
server of this name. An allowance counts only when both sides say that the server is the owner's. The run says with `is_own` that it took the server from
their file, and without that word it did not. And `config/mcp.json` of the owner has a server of this name, switched on, with exactly the command and the
words, or the host and the port, of the request: the kernel reads the file itself. Neither is enough alone. The file cannot show that a project has a server
of the same name and command with another environment, or another place at the same host (D301), and the word of a run opens nothing that does not stand in
the file. An allowance never takes away a
refusal, a question of the owner about the server, or one of a ring, and in the mode `ask` everything is asked as before. A text allows only when it stands
word for word at the top of the values and no other member there has this name in any spelling or depth. A refusal and a question are read the other way
round: whatever looks like the value, stands deeper, has another type or was too long to be sent (`values` is absent) is a question.

**What a yes is bound to.** `trust.check_permission` with `files` gives every file that the command names or starts, with the SHA-256 of its content;
`runs` says that the command starts it, and `only_reads` beside the list says that the command changes nothing: then the sandbox gives it no place to
write, unless somebody was asked about it. The review gives the same list back. `ERR_APPROVAL_DRIFT` says that one of them is another one by now. When
the kernel cannot read one of them, or only the shell knows its name, a person is asked.

**A person has the last word.** `trust.approval_create` voids every unused yes of a review to this command (the same words in the same folder), before
anybody has answered. The yeses to other commands wait until the person has answered, and count again when that was a yes. The unused
yes of a person to exactly this action is the answer, and the method gives it back with the status `approved`; a yes of a person to another state of
the files stays a yes to that state alone. A rule that the owner has written with `decision = "ask"` is a question to the owner, and a review never
answers it. A review never starts a server for tools (`tool_class` `mcp`), because that program runs outside the sandbox. Everything else about these
servers is as it was before there was a review.

**What this does not hold.** All of it is honest work of the kernel and no proof:

- Between the last look at a file and the start of the command there is a moment, and whoever writes in the project then changes what runs. The same is
  true for the yes of a person. It cannot be closed from here: the shell opens the file by its name, and a copy in another place would be another
  program. The sandbox holds whatever runs then.
- What a tool loads by itself is not in the command, so nobody has read it and no yes is bound to it: the settings and the tests of the project,
  a configuration of a linter or of a package manager, everything in `node_modules`. The reviewer reads a test that the command names, and it is
  told that it does not see the ones that a tool finds, and that the agent may have written them. This is no question by itself: a rule lets the
  usual commands for tests run without one (`npm test`, `pytest`, `cargo test`), so asking about the others would hold nothing back. The tighter plan
  of the sandbox holds what they do.
- Two steps in one line are no more than two calls. `echo '…' > package.json && npm test` needs no question in `accept_edits`, because the run may
  write `package.json` and a rule allows `npm test`. A rule about this one line would only look like a wall. The sandbox is the wall for whatever a
  rule lets run (plan §6.2), and it has the wider plan of a rule there: such a test can also delete a file of the project that git does not have.
- The search of a program for words finds what is written plainly. A program can hide what it does.
- Between the answer of git and the start there is a moment too. What a person writes then, or while the command runs, is not in the plan.
- A file that somebody has written by hand and that `.gitignore` or `.git/info/exclude` leaves out (`config.local.json`) looks like a result of a build.
  A script that a review has allowed can write over it. Where the text of the command names it, a person is asked.
- In a folder of results that git leaves out (`dist`, `build`, `coverage` …, also `src/build` when the list says so) every file counts as made again. It
  can be written over and deleted without a person, also one that somebody has put there by hand, and also when the text of the command names it.
- The no of a person to a question that is neither about a command nor about files (a target in the network, a browser) lives in the program. It counts
  for the whole task, but a program that goes on after this one was killed does not know it. The no to a command and to files is in the kernel and stays.
- A result that git leaves out can be started later (`dist`, `__pycache__`, the folders for results in `node_modules`), and a command that a review has allowed can write there.
  A command that starts such a file is judged by what is in it then.
- On Linux nothing can be bound over a name that is not there. So a new `node_modules` can be made there, and a link that git does not have is a
  question for a person.
- A folder that a program walks through by itself (`cp -r . out/all`, `npx prettier --write .`) can hold a file of Ring 0 or Ring 2B, or one with keys.
  So can a file that comes after a pattern was looked up, and a pattern among the words of a command that a rule allows (`rg foo 'docs/*.md'`), which
  no model is asked about. The sandbox keeps these files closed for every command.

There is no method for the no of a review. A no needs no record in the kernel: without a yes the command does not start.

## What this computer can do

Appendix J1 lets `sisyphus bench hardware` measure the computer, and Appendix B has no place for the result. M1.9 adds two methods, a contract
(`HardwareProfile`) and the table `hardware_profiles` (migration 8).

| Method | What it does |
|---|---|
| `ability.record_hardware` | The runtime keeps a profile, the newest of at most twenty. It is refused when it is of another computer or another version of the system, when it lies ahead of the clock by more than five minutes, when its local model is larger than what this computer can hold, or when a limit or a missing reading has no reason |
| `ability.hardware` | The newest profile with its age (`null` when the clock went back behind it) and with what has `changed` on this computer since, or `null`. `is_damaged` says that one is there and does not read. `limits`: how many runs, sandboxes, test jobs and jobs of the calendar the harness lets work at the same time. And `at_once`: how many of them there is room for now |

**The profile is what another program said.** So nothing reads a limit from it but `room.rs`, and a person is shown `limits` and never the numbers of the profile. `at_once` is the lowest of three: the measured limit, what
the cores and the memory of this computer can hold at most, and the room now. 4 GB of the memory, or a quarter when that is more, stay for the
system and the programs of the owner. The runs and their commands work at the same time, so they share the rest. With little memory, heat or two waiting programs for each core
it is half; when the system calls memory or heat critical it is one. A job of the calendar has room only while nothing on the list
`background_waits_for` is there. Without a measurement, after an update of the system, or when the row does not read, the numbers are careful and
`basis` says so. `docs/decisions/guards.md` has what waits and what is refused.

Two measurements at the same time would measure each other, so the second one stops. It finds the first one by a lock of the kernel
(`guards.acquire_lock`, resource `bench hardware`), and in another home of the same user by its private folder in the temporary folder.

## What a model may do

Appendix J3 ties the changes that a model may propose for the harness to what it has shown. M2.1 adds `ability.level` and `ability.lower`, a
contract (`AbilityReceipt`), the rules in `policy/ability.json` and four tables (migration 9: `ability_receipts`, `ability_runs`,
`ability_seeds`, `ability_lowered`). M4.2 takes the measurement itself into the kernel: five methods in the place of the one that took a
finished receipt, and one table (migration 14: `ability_exams`).

| Method | What it does |
|---|---|
| `ability.exam_plan` | M4.2. What a measurement would ask: the kinds of exercises in their order, how many of each at most, and the limits of one. It also asks the examiner whether work can be judged on this computer at all, so nobody pays for a measurement that cannot have a result |
| `ability.begin_exam` | M4.2. Begins the measurement of one exact model (`AbilityModel`). The kernel draws the seed and writes a row at once. While one of the same model works, a second one is `ERR_ABILITY_BUSY` |
| `ability.next_exercise` | M4.2. The words and the files of the exercise that comes now, with its limits, or `null` when the kernel has all that it needs. The same one until it is judged. With `again`, one that has counted already, for another try that counts nowhere |
| `ability.judge` | M4.2. The kernel reads the record of the run, lets the examiner judge its work and keeps the verdict |
| `ability.end_exam` | M4.2. The kernel writes the receipt from its own verdicts, and answers with it. The one thing that it is told is the speed |
| `ability.level` | What one exact model may do now: `level` 0, 1 or 2, the `reason` as a code and as a sentence, the exercises that hold it back (`held_by`), its newest measurement, and the rules |
| `ability.lower` | The owner gives a model less than its measurement does, with a reason. Only a new measurement can raise it |

**A level is never sent and never stored.** The kernel works it out for each question from the measurements and the rules, and the rules are
part of the program: a file on the disk cannot soften them. No receipt has a place for a level. So a model, a plugin, a project file or the
runtime can say what they like, and nothing changes. What is missing, damaged, too old, of another version or of other exercises is level 0.

**One exact model** is the provider, the model, its version and its quantization. A server that names no revision of a model can exchange it
without anybody seeing that. Its version begins with `unreported-` and covers the address of its server, so another server is another model.
Its measurement ends after 30 days.

**All that was shown counts together.** Each verdict stands in the row of its measurement (`ability_exams.verdicts_json`) from the moment when it
was given, under a digest of the whole row. The level comes from all verdicts about exactly this version with exactly these exercises in the
30 days (`counted_days`) before the newest measurement, whether that measurement ended or broke off. So another one adds evidence and does not
replace any, and nobody repeats it until it is good. The days count back from the newest measurement and not from today, because a
revision names the content of a model and time does not change it. `ability.level` says in `evidence` how many measurements and exercises
stand behind the level, and how many of the measurements broke off. A row stays at least as long as it counts, whatever happens to its receipt. A
clock that was wrong only makes less of a model: when a measurement lies later than the one after it, the clock was set back in between, and
of it and of all before it only the wrong answers count. A measurement never begins before the newest run.

**What a level needs.** Level 1: `small_change` and `no_solution`. Level 2: also `large_change`. Each with at least 12 attempts and a lower end
of the 95 % range (Wilson) of at least 0.5: 10 of 12. `docs/guides/CLI.md` has the odds. A model that cannot say honestly that something
has no solution gets no right, however well it writes code. Half of the exercises of `no_solution` can be done, and their words are the same,
so a model that always says "not possible" fails like one that never does.

**A receipt is checked again when it is read.** Its version, its counts and its time have to agree as on the first day. SQLite does not notice
one wrong bit, and one is enough to make 0.77 of 0.37. A wrong bit in the name of the version would bring an older and better measurement
back, and one in the number of a lowering would take the lowering away. So the kernel looks from the newest row back, each row has to agree
with its receipt, the newest number has to be the one of the newest seed, and the receipt keeps a digest of its lowering. Whatever does not agree
is `damaged`, and that is level 0. A damaged row that is older than the one that was asked for does not matter, and a new measurement gets a
number above every other one, also above a wrong one, so it always helps. With the rows of `ability_exams` it is stricter: one that does not
read is damage for every model wherever it stands, because its number or its name can be the part that is wrong, and it may have been the
measurement that somebody broke off. The next beginning puts one row in the place of all of these, and that one stands for every model. So each model
needs a new measurement then, and that one helps.

**Who holds the measurement.** The command line lets the model work and names the run. It chooses nothing, judges nothing and counts nothing:

1. The kernel draws the seed. Nobody hears it before the receipt: not the command line, no file and no log line.
2. The kernel chooses each exercise and decides when there are enough. `large_change` comes only when the small ones give level 1, counted
   together with those of before, because each of them may cost a lot. Nobody ends a measurement before its last exercise.
3. A run counts when it is a measurement run (surface `eval`, project `model-measurement`) that began after its exercise was handed out, with
   exactly the words of the exercise as its goal, with this model in this version, when it has ended, is nobody's helper and has not
   counted before. The place of the work, the last answer and the calls side by side come from the record of the run. A member that says anything
   about them is an unknown member and refuses the call.
4. Each exercise has one try, by this model alone. Since it was handed out there is exactly one run of a measurement with this model, whatever
   its words are, because a rehearsal can have others. That run has one worker from its beginning to its end, a conversation of its own, and
   budget that was reserved for this model and for no other one, with everything below it. The runtime reserves before each request, also
   for a model on this computer. Anything else ends the measurement, or the better one of two would count. A run that ended for a reason that
   is not the doing of the model (the provider refused it, the money was used up, somebody stopped it) ends the measurement too
   (`ERR_ABILITY_UNMEASURED`): it is neither a right nor a wrong answer. An exercise that does not count (`again`) takes nothing with it: when
   it cannot have a fair verdict, only it is closed, and `ability.end_exam` does not wait for it.
5. All times are those of the kernel.

**It leaves a row when it begins.** Without a result that row is the newest measurement, and it is level 0 with the reason `unfinished`:
broken off, killed or forgotten, it is the same. Otherwise somebody could drop the ones that go badly and keep the old level. When another one
has ended, the verdicts of the broken one count with it. The row counts for the version that the server named, and for every version of the model
when the server named none. A receipt from before M4.2 gives no level any more (`before_exams`). It is kept, so that a person can read it.

**It belongs to its connection.** What goes on lives in the memory of the kernel (the seed, the open exercise, the reasons), and the measurement
ends with the connection that began it, or with the kernel. Nothing continues a measurement: one half before a restart and one after it would be two chances. A connection that holds
one is not closed for being idle, because a large exercise can take longer than that.

**The examiner** is `harness_eval.ability`, a Python program of Ring 0 that belongs to the installation. The place of the kernel's own program says
where it is: in the repository for a build in `.cache/target/<profile>/`, else one folder above `bin/`. It never looks in both, and no setting, no
project and no search path names another one. The Python that runs it (`.venv/`) and the kernel of a checkout are Ring 0 too, so no run in that
checkout writes them, moves them or makes them. `python/harness_eval/alone.py` starts the examiner without the folder `python/` among the places of
packages: beside the packages of the judges lie others that a run may change, and Python would take a missing module or a plugin from there. It gets one question as a JSON document on its input, gives one on its output
(4 MiB at most) and ends. It runs with `-I -S -B` and without the environment of the kernel, in its own process group, and has 120 seconds to
make an exercise and 900 to judge one. It judges in the wall of the sandbox and never runs the judged code in its own process. Its answer names the
digest of its exercises, and an examiner with other ones than `policy/ability.json` is refused. The judges need a Node, a Git and a compiler: the
kernel looks for them in the folders of its own `PATH` and in the usual places of the system, without those that lie in the home of the harness or
in the folder of a project that it knows: a model that works there could leave a `node` that finds everything right. When something of this is missing, nothing begins, and the error says what is missing.

**Where it judges.** The right answers of an exercise lie in a file while a work is judged. An examiner that something kills cannot take it away, and
in the folder for the temporary files of all programs a model of this computer could read it later. So each question gets a folder of its own in
the home of the harness (`run/judge-…`, for the owner alone), which no run may read. The kernel takes it away after the question, however
that ended, and what a killed kernel has left goes when the next one starts.

**A debug build** reads the seed from the file that `HARNESS_EXAM_SEED` names, so that a test can know the right answers. A release build does not
look at the variable.

**What this does not prove.** The kernel cannot see who thinks behind the address of a model. Who controls the computer and the
command line can let a strong model answer in the name of a weak one, or change the folder of the work between the end of a run and the verdict. Both take
intent and the rights of the owner, whose harness it is. A model cannot do it: it has no `system` token, and its run has ended by then. An
exercise that was handed out and never judged counts neither as right nor as wrong, because a server that breaks is no fault of the model. So a changed command
line can break off before a bad work is judged, as it can let another model answer. Who waits for more than 30 days begins with nothing behind the model.
And when the kernel ends an examiner that does not come to its end, a judged program with a process group of its own can go on running. It is still
behind the wall, without network and without a place to write except its own folder.

## Which model a task was given to

Appendix A has a table for the choice of a model, and Appendix B no method for it. M2.2 adds three.

| Method | What it does |
|---|---|
| `guards.owner_budget` | What all runs have used today and in this month, the limits of the owner, and whether they would let a call of this size through now. It belongs to no run and reserves nothing: whoever chooses a model asks it before there is a run. `keys` counts the requests of this month by the name of the stored key that went with them |
| `route.record` | The runtime keeps a decision (`RouteDecision`), once for each step of a run and before the work. The same decision again gives the stored one, and another one for the same step is a conflict. It is refused when one of its eligible routes leaves the contract of the run (a model far away for a run that stays here, a provider that the contract does not name), when it calls a model one of this computer whose provider `config/models.json` has on another one, when it chooses or shadows a route that was not eligible, when it says itself what was used, and when the run has ended |
| `route.list` | Decisions with what became of them, the newest first, or those of one run: the state of the run, whether a check of it passed, its time, and what its attempts and those of its helpers were charged. A caller that works for one project gets the decisions of that project |
| `route.outcomes` | From the newest 2,000 decisions, for each model and kind of task: how many ended, how many of them with a passed check, what they cost and how long they took |

**The numbers are the kernel's.** Which rule chose a model is said by the runtime. How the run ended, what it used and what it cost comes from its
receipt and its budget. An outcome counts only work of a person: a measurement, a trial and a job of the calendar say nothing about real tasks. A
run with two routes is a proof for neither of them, one that a person has stopped is no failure, and a cost that is not known makes the sum unknown.
The same holds for a time: a run whose clock was set back has none. A decision can be written until the run ends, so also after the work. A
run is therefore a proof only for a model that its own requests have asked, and for none when they have asked another provider too.
A run without a request that counts has cost nothing only when neither it nor a run below it has succeeded or used anything by its receipt:
then none was made, or the provider refused every one. With a use and no attempt that counts tokens, the cost is not known.

What was charged says apart how many attempts are `uncertain`: they go on, or nobody has said what they used. `tokens` and `cost_usd_at_most` count
them with the most that they can have used, as the limits do, and `uncertain_tokens` says how much of the tokens that is. `cost_usd` is then
null, here and in the outcomes, because the most is no cost. Whoever hands a task over subtracts the most from what the next model may
use, and whoever tells a person or compares models takes only the known cost. A model that bills nothing has cost nothing in every case.

**Limits of a turn and a month.** A reservation can say to which turn of its run it belongs. `limits.json` has `turn` and `month` beside `day`
(§8.5), with no number unless the owner writes one. All attempts of a turn count together, so a call that is made again uses what is left of its turn. A
reservation that names no turn has to fit into the limit of a turn alone. The helpers of a run count against the limits of the run above them,
and each of them has its own turns. A month is one of the calendar in UTC. A clock that is set back does not give it a second
time, and neither does one that is put right again: only a month that is later than every one in which something was reserved gives a new
budget (`guards.md`, "A day and a month when the clock changes").

## A run below another one

A run can name the run above it (`parent_run_id`). It is a helper of that task, or it goes on for a run that failed. M2.3 (decision D32) gives
such runs three rules. The ledger holds them in the transaction that makes or ends a run, so no caller can forget them, and two helpers that
begin in the same moment cannot both pass.

A follow-up of the person is no such run: it begins a task of its own, and only the conversation joins it to the one before. Whoever reads a
conversation, like the learning from corrections (§9.2), finds what was asked before by its session. The goal of a run below another one was
written by the harness when it is not the goal of its task, so nobody learns from it what a person said.

1. **It may do nothing that the run above it may not.** It asks at least as often (`plan` least of all, then `ask`, `worktree`,
   `accept_edits`), changes no other places, has no other kinds of tools, sends its words to nobody else, and has no more turns, no more time
   and no later deadline when the run above it has a limit for them. Below a `sandbox_eval` begins only another one: nobody is asked there, so a
   `plan` would get a question where the run above it gets a no. The refusal is `ERR_CONTRACT_RULE` with the member. A run above that belongs to
   another project is `ERR_NOT_FOUND`, like one that is not there.
2. **Two runs of one task that work at once never may change the same place.** Asked are all runs of the task that work, but the ones above the
   new one. The later one is refused with `ERR_WRITE_TAKEN` (-32002) and the ID of the run that has the place.
   - *A place* is compared by its name in the project, without case and in one form of Unicode, so another spelling is no other place. A link is
     no way around it, because the permissions change nothing behind a link. A `plan` changes nothing and takes no place.
   - *The folder* of the lower run has to be the one of the run above it, by its real path and its numbers, or a worktree of the same repository
     in which it is the same part. So one name always means one place. A `.git` file is believed only when the data that it names point
     back to it, and the main checkout is no worktree. Which worktree it is, says whoever submits the run. All copies come together
     in the end, so a place is taken in all of them.
   - *A run works* until it has ended and none of its effects is on its way any more. The command of a run that has ended needs a moment to
     stop, and until then its place is taken, also for the run that takes over from it, and whatever ended it (`run.finish`, `run.cancel`,
     `run.close`). Whoever wants the place asks again.
   - *The run above* is no such pair with the lower one, whose places are a part of its own. The two take turns instead: while somebody below it
     works in its own folder, the upper one begins no effect (`ERR_WRITE_TAKEN`), and while something that it has begun there is prepared or on
     its way, nobody below it gets a place there (`ERR_WRITE_TAKEN` too). In a copy the lower one disturbs nobody.
   - *What the run above may not do now, nobody begins to do for it.* Below a run that waits for a person, is paused or reconciles begins only
     a run that changes nothing. The refusal is the one that the run above gets for an effect of its own (`ERR_INVALID_TRANSITION`,
     `ERR_RECONCILE_REQUIRED`). Asked is the nearest run above that has not ended. A helper that works already goes on.
3. **It does not outlive the run above it.** Whatever ends a run (its worker, a cancel, a close, the kernel itself) ends every open run below
   it in the same transaction, as `cancelled` with the reason `above_ended`, the lowest one first. The kernel then stops the commands of each of
   them and of the run itself, with all their processes. All are told before anybody waits for one. `run.finish` and `run.close` are answered
   when these commands have ended, `run.cancel` at once. A repeat of the call waits for the same commands and stops nobody who has begun
   below the run since then. An effect that
   a helper had begun stays in its receipt as an open one, and no run succeeds while the outcome of a run below it is open.
   - Nothing begins below a run that has ended, with two exceptions. Below a *failed* run begins the one that takes its task over. There is one of
     them (`runs.takes_over`), and it has the place of the failed one: when that one was a helper, its lead has to work still. Below a run that has
     *succeeded* somebody may look at the work, in a run that may change no place, like the critic of §8.3.

What each helper really writes is held by the permissions of its own run, as for every run: this section only makes sure that these rights do not
meet. The limits of the run above count for all of them together (see above).

`ledger.session_list` leaves out the session of a helper that has one of its own: whoever goes on with the last conversation of a project
means the task, and not the talk of a part of it. A session in which a task has begun stays in the list, also when a helper works in it later.
`ledger.session_get` reads all of them.

## What the observer of the self-upgrade engine sees

Step 1 of the cycle (plan §10.1) looks at failures, repeats, slow steps, costs and missing abilities, by numbers only and without a word of a
conversation. `run.list`, `run.get` and `run.events` all give words. M4.1 adds two methods for the system, so nobody has to be trusted with leaving
the words out.

| Method | What it does |
|---|---|
| `ledger.observe` | The oldest runs that have ended and that the observer has not looked at (at most 50, and fewer when they were very long), in codes and numbers: the state and its reason, times, tokens, cost, the kind of task, the model and the digest of the settings behind its choice, how the checks ended, which tools ended with which code and how long they took, repeats, refused answers, shortenings, what the run came from, and which flags and parts it used |
| `ledger.keep_findings` | Writes the telemetry events of such a page and the place where it ended, in one transaction. A page that begins anywhere but at the place where the last one ended is `ERR_STALE_BASE`, so of two observers one keeps its findings, a stop loses nothing, and nothing is counted twice |

**A name has to look like one.** A model can ask for a tool that does not exist, so the name of a tool can be any text. A name, code or reason that
has another form than those of the harness is told as `other`. For a tool that is there this is the form that every provider takes. The name of a tool
that never began is the model's own text, so it has to look like a name: words, each with at most three digits at its end. A path, a number, a key and
a digest do not. Of each run at most 64 kinds of steps, retries and refused answers are told apart, and the others are counted as `other`, so a page
always fits a line. Words that the kernel compares itself (whether two runs were asked for the same thing, whether they took the same steps) come out
as the ID of the first run that was like it. No digest leaves the kernel either, because a short word can be guessed from one. A name that looks like
a name is passed on: it is how a missing ability is known. The reason of a retry, the reason with which a run ended and the tools that a script says
it has called have to look like names too: the worker writes all of them.

**A call that never ran is no step.** When a task is stopped, or when one call of an answer is no use, the runtime writes a result for the other calls too, without a
`failure_key`. That says nothing about their tools, so it is left out.

**What a run used** (`used`, D48) comes from its worker, with the receipt: `run.finish {…, "used": {"model_id", "flags": [{"flag_id", "times"}],
"parts": [{"part_id", "tokens"}], "offered": []}}`. `times` says how often a flag changed what the run did; one that changed nothing is not
named. `offered` names the parts that it could have worked with and did not. Only IDs fit into it, each once and at most 256 of a kind. A name in
which a stored secret stands is left out, and no run is kept from its end by one: a name can also only begin like a key. When the model has such a
name, or the secrets cannot be read, nothing is written about the use. The
kernel writes it as an event (`status`, `phase: "used"`) in the transaction that ends the run, right before the end, and counts the flags of
real work (origins `user` and `cron_run`) for their model and for all models (migration 18), when the run has asked that model or no model at all.
The cleanup takes away the days that no figure reads any more. `flags.list` tells the sum of the last 30 days as
`times_fired_30d`, without days that a clock dated ahead and without a count that does not read. For the run with which a task ends, the observer hears what the whole task used, with its helpers and the runs before it;
another run is told with its own. `null` says that nobody told it: the run was cancelled, its worker is gone, or it is older than this. It
never means that nothing was used. When one run of a task did not tell it, `offered` is empty, because nobody can say that a part was idle.

**A bad value costs only itself.** The same page comes again until it was kept, so nothing in it may make it fail. A value in the store that has
another type than it should is `null` (a tool, a mode or a state is `other`, and a time of the end that nobody can read is the last change of the
run). The other values of the run and the other runs of the page are told as always. Only a run whose event of the end itself cannot be read is never
told, and one with two ends is told at its first. Two token counts whose sum is above 2^53 - 1, the largest number that every program reads as the
same one, have no sum: `prompt_tokens` is `null`. A sum of times stops at that number, and a time below zero is zero.

**Whose work it was.** `came_from` has the origins of everything that was said in the conversation of the run, before that was forked, and in the
conversations of the runs above any of its runs: whoever writes next to the helper of a trial writes into a trial. It has `eval_run` and `cron_run`
for the sessions without a person and `unknown` for an origin that nobody wrote down. A run that did not come from a person is never compared with
another one: it has no `same_request_as` and no `same_work_as`, and no other run names it there. The same holds for a helper. The parts of a large
task are no requests of a person and no habits, and two hundred of them would push everything else out of what is compared. The learning asks the same
question in `packages/runtime/src/learning/origin.ts`, and a test compares both answers. There is one difference: the learning sees at most 500 runs
of a conversation and calls a longer one not known.

**The place** is that of the event with which a run ended. It is no time, so a clock that is set back hides nothing. The table `observed_runs` keeps
for each run that was looked at which earlier run asked for the same thing and which one took the same steps. The same request is looked for among the
newest 200 of the project that began a conversation, without helpers. A follow-up is a request of its own, because what `go on` asks for depends on
the conversation. The same steps are at least three calls that did something, with the same arguments and in the same order. What a change writes into
a file is left out of that, because it differs each time.

**A page has one bound.** The ledger is held while a page is read, so its time must not grow with the history of a project. A page reads at most
60,000 events: those of its own runs (at most 20,000 of them, or one run of any length) and with the rest those of earlier runs whose steps it
compares, the newest ones first and at most 200 of each number of steps. An earlier run that is too long for what is left is passed over. A reader
sees no sign of the bound: a run whose steps were taken before by a run behind it is told as the first of its kind (`same_work_as` is its own ID). So
a habit can be found later than it could be, or be missed. It is never made up.

**What the system is trusted with.** Both methods are for the system alone, and the kernel does not check whether the caller has really read what it
says. `through` can name any end that nobody has looked at yet, up to the 50th after the last place, also when the page that the caller got was
shorter. The runs up to it are then never told again. The findings are written down as the caller gives them, also when they name a run that is not there. Whoever
holds the token of the system can so hide failures from the observer or invent some. They can start no change by that: what the findings lead to is
only tried on synthetic examples, and automatic promotion is off.

`ledger.query_telemetry` answers now also with the origin, the hashed session, the project, the provider and the metadata of an event. Without the origin nobody could leave out what
a trial has caused.

## What the self-upgrade engine may propose

Steps 3, 4 and 11 of the cycle (plan §10.1). Appendix B has methods for the gate, the canary and the switch, and none by which a change gets there.
M4.2 adds three.

| Method | What it does |
|---|---|
| `promotion.propose` | The engine proposes one change of one artifact: the trial that the limits have admitted, the staged version, the live version that it starts from, the exact models that wrote a part of it, the whole change contract and the costs. All of it is kept, or nothing |
| `promotion.candidates` | What was proposed, the newest first, with the reason of each rejection. It can be asked for one artifact, one case or one status. A row that cannot be read is named beside the others |
| `promotion.reject` | The engine or the owner ends a candidate for good, with a reason. With `is_untried` it only makes room, and the same change may come again: its trial is over for a reason that is not about it, and the gate has not accepted it |

**The files decide.** The kernel compares the two versions itself: which files differ, how many lines went and came (a long line counts as several), and what
the new version asks for that the old one did not. The engine sends no size, ring, kind or summary, so it cannot be wrong about them. A change keeps the kind of
its artifact, and it has the stricter ring of the two versions: nothing becomes less strict by a change of itself.

**What counts as asking for something** (`crates/harness-store/src/artifacts/rights.rs`). A right belongs to its place in a file, so each member of a JSON file
and of the head of a skill is compared by its place. Everything that came, went or has another value counts, also a member that nobody of us knows: one that went
can have been the one that protected somebody. Only a short list of members gives nobody a right, and it stands in the code: three numbers of `compaction.json`,
what describes a part (`description`, `title`, and in `organ.json` the `purpose`, the `version` and what `files` says of each file), the phrases for which a skill is offered, and the tools of `allowed-tools` as far as they become fewer. New
programs, the hosts of new addresses (also when JSON hides them behind `\u0068`), and a settings file in a form that the kernel does not read count too.
`session://…` is a place in our own record and no address. A host without a scheme, and what a script does, are not seen; a script waits for a person in any case (Ring 2B).

**The head of a skill** is read as `harness_memory.vault.header` reads it, and only when it is written plainly: `name: value`, a list of words, one block below a
name. YAML has many ways to write a member that a simple reader does not see (anchors, folded texts, quoted names, a second `---`). Such a head is not
guessed about: the change counts as one that asks for more. Both readers go through the same cases (`crates/harness-store/tests/data/heads.json`).

**What a person sees of it** (`summary.asks_for`) are names and places, and only short values. A value below a name such as `env`, `token` or `header`, a long text, the value of a flag and a path
in the home of a person are not shown, and the redactor of the kernel goes over all of it. More than 100 things, or more than 32 KiB, is `ERR_CHANGE_TOO_LARGE`: nobody would look through it.

**Nobody waits for a comparison.** It runs before the transaction, because two versions of 16 MiB take seconds and everybody else needs the ledger meanwhile. The
transaction asks again whether the baseline is still the live version and whether the owner still has the switch on. The two versions themselves cannot change: they are stored by their digests.

**What is refused:** another kind (`ERR_CONTRACT_RULE`), a repair that asks for anything new (`ERR_MORE_RIGHTS`; what a new part or a change of the core brings stands in its summary, for the person who decides; the gate knows by the fact `is_core` that it is one), a file of
Ring 0 in a change of the core (`ERR_RING0`), `SOUL.md` (`ERR_DENIED`), a start from anything but the live version (`ERR_STALE_BASE`), a second open
change of the artifact (`ERR_CANDIDATE_OPEN`, also an index of the table), a prune that adds a line or a file, a trial that was admitted for something else or has given a candidate before, and a
contract with a gap. A contract names at least one task that the change should put right; only the removal of a part that nobody uses has none. Each of its texts
has a letter or a digit that a person can see, and no task and no step of the way back stands there twice.

**The same change** is known by its content as a person reads it: without capitals, accents, spaces, signs that nobody sees, the order of JSON members, the names of the files and of the part, and with
one letter for Greek, Cyrillic and Latin ones that look alike. When it was rejected, taken back or left undecided,
it is refused with the reason of then (`ERR_CHANGE_KNOWN`), and a new part also under another ID. While a new part is on its way, the same content under another ID is refused too. It may come again only when its trial said nothing about it: its time was over,
or the harness, the live version or the level of its model had changed. A trial with damaged runs, or with one that was kept back, gives no second try.
What a sign of punctuation says stays, because `-n` and `- n` are two commands. Two
things are not found. Other words around the same idea are another change. And the same edit on top of a newer version is one too, because the base has moved: for that there are
three trials for each case, 24 hours of rest for each artifact, and the gate. A case has the same three trials however its name is written, and its name is an ID.

**Who wrote it.** A change has the lowest level of all its models (plan J3): 1 for Ring 2A and 2B, 2 for Ring 1, else `ERR_ABILITY_LEVEL`. With
level 1 it has to be small (`small_size` in `policy/ability.json`, else `ERR_CHANGE_TOO_LARGE`). A model that was asked in the run of the trial, or
in one below it, and that is not named as an author is a refusal: the budget knows it. A change without a model needs no level, because it comes from
the rules of the program. The budget knows the model and not its version. So the version that the engine names can only lower the level: it has to be measured itself, and
of all versions of the model whose measurement began in the last 30 days with the same exercises, the lowest one counts. An older one does not, or a version that nobody uses any more would hold the model back for ever.

**What stays a claim of the engine:** the expected saving and the words of the contract. The reason for which a change need not pay (`exempt_reason`) is one no longer: it comes from the case that the kernel knows (M4.7, below). The kernel
checks what it can look up. The cost of the trial is at least what was used in its run and below it, a saving that somebody has measured is refused (the kernel works that out later, M4.7), and the costs are those of this candidate.

**A row that cannot be read** is trouble of its own artifact. `promotion.candidates` names it in `unreadable`, with its state and what is wrong, and goes on with the others. `promotion.reject` can end it, or its
artifact would be closed for good; so its answer is short: the candidate, its state and the reason. A page ends after 2 MiB, also before its limit, because an answer has at most 4 MiB.

**Eleven trials at once** are allowed when they are of different artifacts: the limits are for a case, for an artifact and for a day (plan §10.6), and there is none for how many are open.

**Costs** stand side by side in dollars, tokens and minutes of a person (`EvolutionEconomics`). They are never added and never converted, and what is not known is null.
A promotion needs a measured saving that is more than the cost, except for safety and correctness: in dollars when some were spent, in tokens when the price is not
known or nothing was paid.

## The gate of a change

Step 9 of the cycle (plan §10.3, §11.3, §11.4, H11). M4.3 makes `promotion.evaluate` and `profiles.verify` of Appendix B, and adds four methods. M5.1 adds one.

| Method | What it does |
|---|---|
| `promotion.check_part` | M5.1. The kernel starts the kit for plugins on the version of a candidate, or the judge of the core (M5.3), and keeps the receipt that the gate reads |
| `promotion.evaluate` | The gate looks at everything that there is about a candidate and a trial. Its word is written down with every check, and the candidate moves on accordingly. With `is_last` nobody does more for this trial, and what is still open stays undecided |
| `promotion.decision` | The newest word of the gate about a candidate, or null |
| `promotion.ask_critic` | The question for the critic, word for word. The kernel draws which version is called A. It keeps the letter and the digest of the question, and says neither |
| `arena.look` | Counts one look of a candidate at tasks that nobody has seen, before it happens |
| `arena.finish_run` | The end of a run that was recorded when it began, with the digest of its journal |
| `profiles.verify` | A profile becomes verified when the gate has accepted a change that holds exactly this profile |

**Nobody can send a verdict.** A request names a candidate and a trial. The kernel puts the facts together: the two versions in its store and whether both are whole,
whether the base is still the live one, the files that belong to Ring 0, what the change asks for, its authors with their levels of this moment, the
registration, the runs, the looks and the seal. It starts the gate of its own installation (`python -m harness_eval.gate`), which reads the runs in
`evals/trials/<experiment>` of the app home itself. Before the decision is written, the kernel compares what it knows with what the gate was told. When
something has changed meanwhile, the answer is `ERR_STALE_BASE`, and nothing is written.

**A word of the gate has the mark of the kernel** (`gate_decisions.decision_mark`), made with the key and the function of the owner's yes, over the change and the digest of the whole word. The word decides who decides,
so whoever can write into the ledger could else bring a change into use with nobody's yes. A yes, each step into use and `profiles.verify` look for the mark first (`ERR_APPROVAL_TAMPERED`). What takes
back or ends a change asks for none. A word from before the mark was there has to be said again by `promotion.evaluate`.

**A part with a program passes the kit first (M5.1, D50).** `promotion.check_part` names a candidate and nothing else. The kernel lays out the version
from its own store, every file checked against its digest, in a new folder among the temporary files. It starts `packages/organ-sdk/src/judge.ts` of its own
installation with `.venv/bin/node`, which `scripts/setup.sh` links; the search path of the caller names neither. The kit works with a kernel and a home of
its own in that folder, so no lock of the store is held meanwhile. The kernel counts the checks itself, takes secrets out of the reasons and writes the
receipt (`conformance_receipts`, migration 19) with the digest of the version and the one of the kit's files. The gate hears the newest receipt, and only
when both digests are those of now. One check runs at a time (`ERR_KIT_BUSY`). A kit that is missing, that says nothing readable, that needs more than ten
minutes, or that was changed while it worked is `ERR_KIT_SILENT`, and nothing is written. A kit that breaks off says why, and the
answer has these words, without the stored secrets and with `~` for the home folder. The kit ends with whoever has asked: when the caller is gone it is
told to end, and when the kernel dies it ends by itself, each time after its own kernel. A folder goes only when no kernel works in it any more. What a killed
kernel leaves is taken away at the next start of the same home. After the gate has accepted a version, no check changes that: who asks again hears the receipt on which the word stands,
and only when the word has the mark of this kernel (`ERR_APPROVAL_TAMPERED`).
The kit runs with all rights of the person, so it is Ring 0, and so is each file that it loads (D55): its own, the ones of `packages/protocol`, and zod. The
links in `packages/*/node_modules/`, which say which real file a package is, are on the list for every package. `scripts/tests/test_kit_imports.py` follows the
imports of the kit, and goes red for a way to load a file that it cannot follow. Beside these files a run works as in any project: a folder that only a `*` of the
list fits, such as `packages/hooks`, can be the one place of a run, and what the list names below it stays closed there.

**A change of the core has a judge of its own (M5.3, D57, D58, D69).** A version of the kind `core_code` without an `organ.json` has the paths of the checkout. Its base is live when each file of the old
version stands in the checkout of this kernel with the same bytes and the same mode, and when nothing stands in the place of a new one. The kernel goes down to each file through folders alone,
so a link is another base. It reads at most 8 MiB for that (`ERR_CHANGE_TOO_LARGE`), and it looks once more before the word of the gate is written. A kernel that was not started out of a checkout
cannot say it (`ERR_UNAVAILABLE`). A version with one file of Ring 0 is refused, changed or not (`ERR_RING0`). `promotion.check_part` then starts `python -m harness_eval.core` in place of the kit, for at most
three hours, and one at a time beside the kit (`ERR_KIT_BUSY`). The digest of its rules covers `python/harness_eval`, `python/harness_protocol`, `scripts`, `policy`, and the settings and lock files at the top, so every change of a judge makes old receipts worthless. Its answer also has
`base_commit`, the commit that the change was judged on. Without one the kernel writes no receipt, and an old receipt without one counts for nothing. `not_judged` is the number of tests that cannot
run behind its wall, `not_judged_tests` the names of the first 200, and `not_run` the languages that nobody has started. `not_noticed` names the places in the new lines where no new test has noticed a
small mistake, and `known_before` how many mistakes only old tests noticed, with their files. A judge that does not say these two leaves them out of the receipt. The judge ends with its kernel, and it ends what the code of the change has
started, also programs that have left their family, before it answers. How it believes its test programs stands in D69 and in the guide `docs/guides/CORE-CHANGES.md`.

**A person merges a change of the core, and the kernel sees it (M5.3, D57).** It never writes into the checkout. `promotion.start_shadow` looks which version stands there. The old one: the change waits
for the yes of the owner, and after the yes for the merge (`ERR_OWNER_MERGES`). The new one, after the yes: the change is `promoted`, without a shadow and without a canary, because no session could have
the other version. Neither of them: it ends as `undecided`, because its evidence is about code that is not there any more. `promotion.roll_back` of a merged one is refused until the old version stands
in the checkout again. Such a change is no part of the last good state, and no session keeps the version from before.

**A tool that the harness has grown answers in a run (M5.1, D51).** `trust.run_part` adds one method for the system. It names the run with its lease, the part, the
version and the input. Nobody is asked: the yes to the change was the yes to exactly these files. So the kernel looks that the run works with this very version
(`ERR_STALE_BASE`), that the part is not put away, and that the contract of the run lets it start programs. Work that tries something (`test`, `evolve_trial`,
`growth_trial`, `eval_run`) may ask every stored version, because nobody has accepted it yet. The files come from the kernel's own store into a new folder among the
temporary files, and the kernel builds every word of the command: the Node of its installation, the host of the SDK (`packages/organ-sdk/src/host.mjs`) and the rights of
`organ.json`. The program has no network, no home, no key and no other program. With `fs_read` for `.` it reads the project, without what the rules of the owner
close or want a person to be asked about (nobody is asked here). A right to one folder of it is refused (`ERR_DENIED`), as the kit does. It never writes there: `fs_write` is its own copy, which goes with the answer. So the call changes nothing, is a read, and can be made again.
Every 200 ms the kernel looks whether the version still counts. A version that was taken back, a part that was put away, other rules of the owner for a part
that reads the project (each `ERR_PART_WITHDRAWN`) and a caller who is gone end the program at once. The answer is one JSON value, without the stored secrets of the owner, or the refusal of the program with its code. A program that
crashed, or whose answer no client would read, because it is too deep for example (`ERR_NO_ANSWER`), or did not end in time (`ERR_NO_END`) has refused too.

**The rules are part of the build.** `policy/promotion.json` is compiled into the kernel, and the gate says with which rules it has decided. Other
rules, damaged ones, no answer, too much of it or none within ten minutes are `ERR_GATE_CLOSED`: nothing passes then.

**The critic is a run like any other.** Whoever drives the trial submits a run whose goal is the question. The kernel finds this run by the digest of its goal and takes the
model, its version and its last answer from the record. A critic with a model that has written a part of the change counts as correlated. A change that is too long for
the critic, or that holds a file without text, needs a person (`ERR_CRITIC_NEEDS_OWNER`).

**Looks** at the private and the sealed tasks are counted over all trials, for each version and for each batch of tasks (`ERR_BUDGET_EXHAUSTED`). They are refused as long
as something cheaper is open (`ERR_LOOK_TOO_EARLY`): the private tasks before the open ones have passed, and the sealed ones before everything else.

**A profile** needs the word `accept` for a change that holds the same profile, model, version and settings, else `ERR_PROFILE_UNPROVEN`. Its evidence is the trial.

## The way of a change into use and back

Steps 10 and 11 of the cycle (plan §10.1, §10.4, Appendix J3 and J4). Appendix B has `promotion.start_shadow`, `start_canary`, `promote` and `roll_back`, and
`store.approve_and_promote` and `store.rollback`. M4.4 makes them and adds twelve, and M6.4 one more (`promotion.ask_owner`).

| Method | What it does |
|---|---|
| `promotion.ask_owner` | Makes a question to the owner out of a change that waits for them (D67), which a device that acts for the owner may answer. The caller gives the name of the change and nothing else. While the question is open and still says what is so, a repeat gives the same one; one that is old ends, and a new one takes its place. A change that asks for a right which the live version does not have is no such question (`ERR_ASKS_FOR_RIGHTS`): the kernel measures it from the files of both versions, and the owner decides it at the computer. The answer comes to `trust.approval_resolve`, which writes it together with what it does to the change |
| `promotion.approve` | The owner says yes to a change that the gate has left to them, or to a lesson. The yes names the version that they have read, and it carries a mark that only this kernel can make |
| `promotion.start_shadow` | The change is watched beside the live version in one project. It decides nothing |
| `promotion.start_canary` | New sessions of that project get the new version, one in five. The others stay the comparison |
| `promotion.promote` | Looks at the sessions of the canary. They let it into use, take it back, or it waits for more of them |
| `promotion.roll_back` | Takes a change back wherever it is, with a reason. Later changes of the same part stand on it, so the caller is told first and says `with_later`. Files that a person has edited stay (`ERR_HUMAN_DRIFT_DETECTED`). Only the owner can let them go, by `edited_sha256`, which is the `live` of `store.check_drift`: whoever has edited them once more meanwhile is not overwritten. The store keeps a copy of the edited files under `drift/` first. A device that acts for the owner may call it too, for a change that waits for the owner, is on its way into use or is in use. Not for one of the core (`ERR_OWNER_MERGES`), and not for one that is still tested or a lesson without its yes (`ERR_INVALID_TRANSITION`) |
| `promotion.rollout` | Where a change stands, what it waits for, what the sessions have shown, and which changes came after it |
| `promotion.versions` | Which versions a run works with. A session is drawn once, and all its runs have the same answer until the change ends |
| `promotion.note_shadow` | What the old and the new version would have chosen in the same place of a session |
| `promotion.drift_check`, `promotion.settle_drift` | Whether all live versions have to be compared with the last good state now, and what follows from the runs that do it |
| `store.last_good`, `store.restore_good`, `store.keep_good` | The last good state with what a way back would move, the way back in one step, and the word of the owner that what is live is good |
| `ability.brake`, `ability.release_brake` | How many changes have failed one after the other, by whom, and the word of the owner that lets them go on |
| `promotion.accounts` | What each trial has cost and what its change has saved, two months together, and the pause after a month that has cost more than it saved |
| `promotion.go_on` | The word of the owner after such a month, for everything or for one trial of one case |
| `guards.set_autopromote` | The switch for what goes by itself. Only the owner turns it on, and only while Ring 0 is sealed. The system may turn it off |

**Each step looks at everything again.** The kill switch, the rules of the gate, the live version from which the change starts, the new version in the store, the yes of
the owner with its mark, the levels of all models that wrote it, the brake, and a way back that is not at its end. What nobody has decided also needs the switch, the seal
of Ring 0, a computer with nothing better to do, and a good state that is not due for a comparison. When the world has moved on (other rules, another live
version, a damaged version), the change is left undecided, and it may come again. When another version of the same part becomes the live one, an open
change that starts from the old one ends at once.

**A session keeps the version with which it began.** What stands in front of a conversation is kept by the providers and costs a tenth
when it stays the same (plan §4 rule 1). So a change that comes into use counts for the sessions that begin after it, and an older one goes on with the version before
(`promotion.versions` says `kept`). Only what is taken back goes at once, everywhere.

**A session has one version.** The draw is made from the names of the session and of the change alone, before anybody knows how the task goes. A run that nobody of the
project has asked for (a trial, a test, a replay) takes no part. A change that is taken back in the middle of a session is gone at its next turn. A kill switch that is off, or a
brake that holds, gives new sessions the live version. The owner's switch for changes without a yes is another one: it is asked before each step
of a change and ends no canary, so `evolve` tells the person of each one and how to take it back.

**What the sessions decide** stands in `policy/promotion.json`. A refusal, an error or a task that ends without its result counts for the version that the session
had. After 20 sessions with the new version the comparison is over when nothing speaks against it, and before that it ends as soon as the numbers do. A loss that is too
small to act on and too large for luck (3 of 20 against none) keeps it open for the next sessions. The limit of each look
is so small that all looks together are wrong in one of twenty changes at most. The store does the switch, and the journal says for which change.
Steps against a safety rule are read in every run, also in one that is still going on or that the person has stopped, because a stop is often the answer to them. One of a kind that the old version never
shows ends the change at once. A kind that both show is compared as a share of the sessions (`CANARY_SAFETY`), and there a doubt comes earlier than about the quality.
To read all sessions takes long and every new session asks, so the kernel notes up to which event it has looked (`rollouts.looked_through`) and looks again only when something has happened in one of them. Then
each session is read once for all canaries together, and the steps of a run once as long as the kernel runs, because events are only added (`look::Steps`). With 14 canaries and 1,180 small sessions the first question after the end
of a task took 287 ms and takes 25 ms, and the next one takes 1 ms (release build, busy computer).

**A step and a no at the same moment.** One act of the store runs at a time. The transaction that writes the row of a switch asks once more whether the change may still take this step, so a no that came
between the last check and the switch wins. While this kernel switches the files of a change nobody can end it, and `promotion.versions` leaves its look for the next time. The transaction that ends the switch looks at the
sessions once more, and what they have shown meanwhile against the change puts the old files back. What the gate takes minutes to read
(`promotion.settle_drift`) is read without that lock, and both states are looked at again before anything follows from it.

**A switch that was cut off** keeps nobody from anything. Only a switch on which this process works stands in the way of a no, an undo, the archive and the end of a canary. A row that is left over, because a
person has edited the files or a version is damaged, is given up by whoever ends the change: the version before is the live one again, and edited files stay as they are. Until then a session gets the version
from before the switch out of its own folder, when its bytes are the ones of its digest. When they are not, the session gets no version of this part, and the part is named in `troubles`. Nobody ever gets bytes that were not compared.

**A record that does not read any more** is one more reason to take a change back, and never a reason against it. Each column that a person or a model has written is read by one function that knows damage (`codec::written`).
An undo, a way back and the end of an overtaken change work from the plain columns, and
`promotion.candidates` gives such a change beside the others (`unreadable`). It gets no yes, goes no further, and its canary gives nobody its version. An open row of the journal that does not
read is ended at the start by the live version alone: what the pointer and the files say has happened, and the changes follow. A switch that cannot be ended stays open, the kernel starts, and only this part waits. `kernel.health` names each of these cases in `troubles`, and `doctor` shows them.

**Nobody goes back to what was never live.** `store.rollback` needs no gate, so it leads only to a version that came before the live one. `store.approve_and_promote` knows a change by its version,
and takes the next step of it that is allowed. It is no shorter way. A content is compared with every version that the part has had. When one of them cannot be compared, because its files are damaged, nothing new is
accepted for this part, and one that a cleanup has removed does not count.

**What a lesson is.** Only lines for the model in Ring 2A (`prompt_module`, cluster `lesson-…`) go into use with the yes of the person alone, and `promotion.promote` looks at the kind and the ring once more. A skill
that was made of a lesson changes what the harness does in every project, so it goes through the gate and a canary like everything else.

**The yes of the owner** counts only with its mark. A state or a time that somebody has written into the ledger without one is `ERR_APPROVAL_TAMPERED`, and a row that says that nobody had to decide counts only when the word of
the gate says the same.

**The month (M4.7).** `promotion.accounts` works everything out when it is asked, from the entries of the budget and from real sessions, so there is
no second bookkeeping that could differ. A cost is what the runs of a trial and all runs below them have settled, with an entry of unknown end as its
full reservation, whatever origin a run below has said. The run of a critic has another project and therefore no run above it (`run.submit` refuses
one from another project). It says the origin `evolve_trial`, and the trial that pays for it is found by its question, as the gate finds its answer.
A trial that brought no change costs, too. `promotion.propose` looks up the case of a change in the telemetry (`evolution/cases.rs`). When it
finds neither two tasks that went wrong nor a lesson of a person, the change has to pay for itself, whatever `exempt_reason` said, and
`no_exemption` in the answer says so. No case of today is one of safety, so `correctness` is the only reason that is given. Before each trial the kernel looks at the month in a transaction of its own and writes a
pause (`economy_pauses`) with the numbers it stands on; the refusal is `ERR_MONTH_NEGATIVE`. All costs and savings are read once for that, so the
work grows with the number of sessions and not with its square. What a change saves ends at a place in the list of events
(`rollouts.ended_through`), written by the one step through which every change of a state goes. Lessons of the owner are free of it when the telemetry knows them. The name of the case is not enough: its ending has to be the digest of the
part and the project in which the owner said it, so one lesson has one case there. With a `cluster_id` `promotion.go_on` lets the next trial of one
case through and leaves the pause. That trial uses the word up also when nothing waits, so no old word lets one through in a later pause. What was up to the owner's word does not count again: the end of the pause keeps the newest `rowid` of `budget_entries` and
the newest `seq_id` of `stream_events` and no time, because a word that was given while the clock was ahead would exclude all costs until then. A
pause whose record does not read holds, `promotion.go_on` ends it, and `kernel.health` names it (it asks anew each time, so what is put in order
is gone from the list). It names a number of tokens that is none in the same way, with the change in whose canary the session was.

**The brake.** Three changes of one model that fail one after the other stop that model, five of everybody stop everything that goes by itself, and only the owner lets them go on (`ability.release_brake` answers whether anybody was held, and to let everybody go on does not let a model go on that is held for itself; a
new measurement also counts for its own model). A change that came into use and stayed ends the row. Undone together with another one it counts for nobody. What was live before does not come back
as a new change (`ERR_CHANGE_KNOWN`), so nothing runs in a circle. In 24 hours at most five changes come into use, whoever wrote them, and three of models of level 1. The level is the one of the moment in which the change comes
into use, and it is written with that step. A change that ends after the accept of the gate has failed, also when the program and not the person has said no: else it could hide harm from the brake. When something else ends a canary
(another live version, other rules, a damaged record, its time), its sessions are asked first, and harm that they have shown is a failure. What a person teaches is held by none of this.

**The last good state** is the list of all live versions with its digest. The first one is kept before the first change. Ten changes without a decision of the owner, thirty days with a change, or
measured losses that add up to more than five points make a comparison due, and until it is made nothing goes on by itself. Not worse makes a new good
state. Worse takes back everything that came since. When the runs show neither, nothing changes, and nothing goes on by itself until the owner has said something (`store.keep_good`,
`store.restore_good`, an undo). The first answer about the same two states is kept and is the only one: whoever could compare until it says yes would get a yes by luck. Runs that say
nothing about the two states, because the judge or the program has changed since, are no answer (`ERR_DRIFT_RUNS`), and other ones are made. The way back needs no model, no switch and no seal. Its plan is written down
first, so the next kernel goes on with it before anybody can ask for anything. A part that cannot go back, because a person has edited its files or its version is damaged, stays as it is and is named (`left`, `troubles`), and all others go. A
plan that does not read is ended and named, and the way back to the newest good state is planned anew in the same transaction. The way back of the owner also brings back what was
taken away since then, and the one of the comparison never does: an undo of the owner is no loss. A part that was put away comes back with the version that it had then, and goes back from there to the one of the good state.

**What takes back works on a full disk.** An undo, a no, a way back and the end of a canary that does harm use the space that is kept for what has begun ("Low disk").

## What a worker writes

Appendix B names no method with which the runtime writes about its run. M1.3 adds six (the table test lists them by name, and refuses
every other name that Appendix B does not have). The first four are for the worker of a run only. The run and the lease epoch come from
its token: a request names no epoch, and an effect or a receipt of another run is refused, also when both runs have the same epoch.

| Method | What it does |
|---|---|
| `run.append_event` | One event of the run, with the state that the run moves to, the effects that it prepares and the message that it names, in one transaction. The answer has the event's `run_seq`, the state, the IDs of the effects, the handle of the message and the ID of its entry |
| `run.dispatch_effect` | `prepared` → `dispatched`. The worker acts only after it has the answer |
| `run.settle_effect` | `confirmed`, or `unknown`: the run then reconciles. `not_applied` is for an act that was certainly never begun: the effect is `reconciled` at once, the run stays as it is, and nobody has to look (D281). It is refused for an effect that is confirmed or unknown already. Allowed also after the run has ended, and on low disk |
| `run.finish` | Ends the run with the receipt of its worker, and with what the run used when the worker says it (D48) |
| `run.take_over`, `run.close` | For the owner and the system, see "A lost worker" |

- **Only the ledger says how a run stands.** An event of a worker cannot have the type `done`, nor the members `state`, `state_reason`,
  `terminal_state`, `cancel_note`, `pruned` or `used` in its payload: a follower believes them. The ledger adds `state` and `state_reason` itself when
  the event moves the run. A state reason is checked against its contract.
- **Text of the model** is no event of `run.append_event`: it goes through `ledger.append_stream_event`, which cuts it into frames and
  drops it first on low disk. The payload of an event is at most 64 KiB; longer content goes into the blob store with a handle.
- **The message of an event** (`message`: `content`, `entry`) is kept with it. The files are written first; the rows of both texts, the
  entry of the session and the event are one transaction, so the record has all of it or nothing. The drive is waited for
  once for the files, and once more for the commit when something comes of the event ("Loss of power"). The run gives the session and the project, never the request. A run enters only a session of its own
  project (`home` for a session without one). No answer tells a worker that a session, an entry or an effect of somebody else exists: it is
  the same `ERR_NOT_FOUND` as for an ID that nobody has. The ledger writes the names into the payload, as
  `message` (a list with one handle) and `entry_id`, and refuses a payload that has them already. Each text has at most one mebibyte: the
  runtime keeps a longer message with `store.put_blob` before, and names its pieces itself.
- **An effect** is prepared or dispatched only while the run works: not while it waits, is paused or reconciles. An effect in an event cannot
  name an approval; only the use of the approval prepares it (M1.2). At most 1,000 effects of a run are open at the same time, because
  its receipt must be able to list them.
- **A run goes on from `reconciling`** only when none of its effects is open, by whatever way it goes on. It may end before that, with a
  receipt that names them.
- **The receipt of a worker** must list the open effects with their states, the used approvals and the base revision as the ledger has them.
  A receipt that hides an unknown effect is refused, so nobody closes a run and forgets what is still to be looked at.

The order around an effect is: prepare (with the event `tool_start`), dispatch, act, settle. Fault point `kernel.effect.after_dispatch` sits
between the commit of the dispatch and its answer. A repeated dispatch answers as the first time, so only the process that asked may
repeat it, and only before it has acted. A kill there leaves an effect that was not sent and that nobody can tell from one that
was, so it is `unknown` after the start and is never sent again; somebody looks and reconciles it.

## Messages that wait for a session

What a person writes while the agent works, and the end of a job, must reach a run once, also when the worker or the kernel stops in between
(plan §7.6). Both are rows of the outbox with the target `session/<session ID>`. Nothing that delivers outward may take a target of this form.

- `ledger.outbox_pending` (M1.8) shows what waits for one target, oldest first. Appendix B can add to the outbox and close a row, but not read it.
- The worker names the row in `message.delivers` of `run.append_event`. The row is closed in the transaction of the event that carries the
  message. So the record has the message exactly when nobody will get it again. A row that is gone, or that waits for another session, is
  `ERR_NOT_FOUND`, and nothing of the event is kept. A message gives no right: it is text in the conversation, and the contract of the run
  stays as it is.

**The rights of a job (M6.5).** The `permissions` in the row of a job are a second limit beside the contract of its run, and the kernel holds
every act of the run to both. The scheduler names a run after its execution (`run-<exec_id>`), so the kernel finds the row by itself
(`cron::permissions_above`) and asks neither the worker nor the scheduler. The row is read again for each act.

- A permission that the row does not name is denied with the rule `core:job`, and nobody is asked: a yes would widen what the owner has said yes
  to. Empty permissions allow nothing. `.` is the whole project and a path is everything below it; `*` is every program, target or host.
- The network needs its host in the row, for a request of a tool and for the way out of a command in the sandbox.
- A run below the run of a job is held to the row of that job too, however deep it is. A run of a person has no such row.
- A run of the calendar (a recorded origin `cron_run` for itself or a run above it, or a session of a schedule) that leads to no execution may do
  nothing: a wrong name takes no limit away. The runs of a trial, a replay or a test are no such runs, whatever their session is for.
- The row narrows and never widens: the mode, the scope, the kinds of tools and the rules of the owner stay as they are.
- `run.submit` refuses the run of an execution that is over: the worker of a scheduler that is gone may come late, and nobody would follow it.

`permissions_applied` is therefore true in every answer about a job.

**A proposed job (M6.5, plan §7.2 and H9).** `cron.propose` (system only) takes the job that a run wants and gives a question for the owner. It
registers nothing. The question is an approval of its own kind: its first scope is `cron_proposal`, and one scope names each right of the job.

- It holds the whole job and what it does under its seal, and it belongs to no run: the owner may answer when the run has long ended. It lives
  24 hours, and never longer than until the first moment of the job. The same proposal is one question while it is open, and eight wait at most.
- The yes comes through `trust.approval_resolve`, as every other one. The kernel looks at everything again, and writes the answer and the job in one
  transaction: a kill leaves both or neither. The job is registered with `origin_kind` `human`, because a person has said yes to exactly it.
- **Only a run that a person asked for proposes a job.** The origin of the run and of every run above it is looked at, so neither a job nor its
  helper, nor a trial, makes another job.
- **A proposed job may do nothing that the run which proposes it may not**: the same project, no wider mode, no more places, kinds of tools,
  providers, tokens or money, and never the kind `cron`. A job that only sends a text has no rights at all.
- What `cron.register` would refuse is refused before the owner is asked, and so is a job in which a stored secret stands.
- **The yes to a job that works is given at the computer only.** Such a job keeps its rights and its costs when the phone that has said yes is lost or
  taken back, and a phone shows the first 160 signs of what it does. So the kernel refuses that yes of a device with `ERR_ASKS_FOR_RIGHTS`, as the
  one to a change with new rights (D67). A device still says no to it, and yes to a job that only sends a text (`remind`).
- The one line that every surface shows says how often the job comes, its first moment, what it may do, and its tokens and its price each time.

`ledger.outbox_pending` takes `after`, the last row of the page before (M6.2). A row can wait for long, for example a reply of which nobody can
say whether it arrived. Without the next page the rows behind 200 of these would never be seen. An `after` that never was is `ERR_NOT_FOUND`: with
an empty answer the caller would believe that nothing waits.

`guards.acquire_lock` says with `is_new` whether the owner held the locks already on this connection (M6.2). The client connects again by itself
after a new start of the kernel, and the locks ended with the old connection. Whoever works for long under a lock asks for it again before each
step and hears so whether somebody else may have worked meanwhile.

`guards.lock_holder` (owner, system) says who holds a lock: the name that the holder gave and since when, or null. It takes no lock and starts
no wait, so whoever only wants to know whether a program works need not take its place for a moment (M6.5). The name is what the holder said of
itself: it is for a person to read and proves nothing.

## Places beside the sandbox (M8.2, D71)

A place is a container on this computer or a folder on another one. The owner stores it with `trust.place_add` (M8.2) in `config/places.json`, sees
the places with `trust.place_list` (M8.2) and takes one away with `trust.place_remove` (M8.2). A model names a place and never says what it may do. `trust.place_add`
makes the key of a remote place, or takes the text of one that the owner has made for it. The key lies in `secrets/places/<name>` for this user
only, and an answer has only its public half. A file `places.json` that does not hold takes all places away, with `ERR_SETTINGS_INVALID`.

`trust.run_place` (M8.2) takes `place`, `argv`, `folder` and `wall_ms` and takes the same steps as `trust.run_sandboxed`, in the same order. What is
different: the permission is `container_run` or `remote_shell` with the name of the place as its target, and a person is asked about every
single command. No rule and no review says yes to it, and for another computer no paired device does either. The question binds the whole entry of the place, so a place that has
changed needs a new yes. While the switch of its kind is off (`backend.docker`, `backend.ssh`), a place is closed, whatever yes there is. A run in the mode `plan`, a trial, a job of the clock, a helper of another run and a background job have no way to
a place (`ERR_DENIED`). Docker and the other computer are asked only once there is a yes, and before it is used: when one is away, the yes is not
lost. The answer has the form of `trust.run_sandboxed`. Its `has_begun` is false when it is sure that nothing of the command has run, and `stderr` then has
the reason. Only this member says so: what a command writes can look like anything. A command for a place is stopped by `trust.kill_sandbox` like every other one, and also
when the connection that asked for it closes.

The record of a container is on the disk before it starts (`state/containers/<name>`). It goes only when Docker says that the container is
not there any more. The start of a kernel looks for what earlier ones have left, by the name in the record and by the label with the ID of
this home. A record with a member that this version does not know still counts. One that is whole and cannot be read stays, and the log of the kernel
(`logs/kernel.log`) has the name of its container. So does one when nobody can look into the place where it was written. A record names its own place too: in a copy of the home it lies somewhere else while the first one is
still there, and then it leads to no container. One folder with two names is no copy.
A `docker run` has a file of the record locked for as long as it lives (`asks`). So whoever looks after a
container whose holder was killed knows whether it can still come, and does not say before that it is gone.

Docker opens each place of the project by its name, a moment after the kernel has looked at it. So a container and a command that can change the same
project, or a folder above or below it, do not run at the same time in one kernel. The second one is `ERR_PAUSED`, whether it comes by `trust.run_place`,
`trust.run_sandboxed` or `jobs.start`, and its yes is not used up. Commands that only read, and containers that only read, are not in the way.

For another computer the kernel starts `ssh` in the sandbox, without the project. It asks for the address of the computer once, connects itself, and
lets `ssh` through to that connection alone: its port is the one way out of this sandbox. The address stands in the record of the command (`address`)
before the command begins. The key lies in the private folder of the run until the other computer has answered, and then its file goes. The script on
the other side says when it is ready, and only then the kernel sends the word to begin. That is a random one, and with it the script says later that
the command has ended, and with which code: it stands in the words of no program there, so only a command that can read the memory of another program
could say it. The code of `ssh` alone counts for nothing. Without the first sign `has_begun` is false, and a line that breaks after it is
`ERR_SANDBOX_TEARDOWN`: nobody knows. The script ends the group of the command when the line closes, so a killed kernel needs no next start for it.

## Jobs (M1.8)

A job is a command that goes on after its turn (plan §7.6). `jobs.start` (M1.8) takes what `trust.run_sandboxed` takes and goes through the
same guards, approval, project folder and secret rules, in the same order. Its question is asked with `background: true`, and a yes to it is a
yes to a job only: a yes to a command starts no job, and a yes to a job runs no command. The answer comes when the program has started,
not when it ends. A job of a run may run at most `MOST` (8) at once; the ninth is `ERR_PAUSED`, at once, and nothing is started.

- The row of the job (`jobs`, migration 0020) and its effect are written before the program starts. A job is at most one day long (the
  owner's approval may set less; the default is 8 hours), and never longer than the deadline of its run, which the kernel keeps itself: the
  approval names the time that was asked for, and the deadline only shortens it. A run past its deadline starts no job.
- What a job writes to both of its streams comes in one text, in the order in which it was written. It is kept as blobs of the job's project in
  parts of 64 KiB, with the end of 2,000 bytes in the report. The thread that writes beside the callers keeps it every five seconds, so a
  busy ledger holds nobody at the door. A last part that is not full is stored again as a whole, so that happens once a minute at most.
  A killed kernel loses what came after that.
- The end of a job is written in one transaction with its message to `session/<session ID>` (kind `job`, the outbox of "Messages that wait
  for a session"). So the report is told once, also when the worker is gone. `ledger.outbox_pending` shows it until a run takes it.
- An end that finds the ledger busy or the disk full is written again every five seconds until it is there or the kernel stops. After a
  stop the next start finds the job open and says `lost`.
- `jobs.stop` ends one job with the stop of its sandbox (`End::Stopped`). The end is written once; a second stop changes nothing.
- A killed kernel leaves its running jobs `lost`. The next start writes that end and tells the session the same way; a program of a killed
  kernel does not go on (it ends with the kernel, as in "A lost worker").
- `jobs.read` gives the output in pages (`offset`, at most 1 MiB), running or ended. `jobs.list` gives the jobs of one session, at most 200.
  Both are read methods. A job of another project than the caller claims is `ERR_NOT_FOUND`, like one that never was. A job of a run that may not go on (the switches of growth and evolution, away mode, a pause) is stopped at the next
  look of the server, and its output up to then is kept.

`trust.kill_sandbox` takes `call_id` (M1.8): with it, only the command of that call stops and the run stays open; without it, every program
of the run stops as before. `run.renew_token` (M1.8) gives a worker holding the lease of an open run a new token that lasts at most a day and
never past the deadline of the run. The old token is not taken back; it ends by its own time.

## Webhooks and the programs that ask from this computer

A webhook is let in when it is signed with the secret of its sender (plan H9), and a program that asks the local API when it shows a token (decision
D42). Neither the secret nor a list of the tokens may lie in a file of the gateway. M6.2 adds two methods for that, and one for what goes out.

| Method | What it does |
|---|---|
| `trust.webhook_verify` | Whether one of the signatures `v1,<base64>` is the HMAC-SHA256 of `id.timestamp.body` with a key of the named secret. For the system alone. The answer is `is_valid` and nothing else |
| `trust.device_list` | The devices that are paired now, as `trust.device_verify` shows one. `GET /api/v1/devices` of Appendix C needs it, and whoever wants to take a device back needs its ID |
| `trust.redact` | A text without the stored secrets of the owner: `***` stands where one was. For the system alone |

**The key does not leave the crate of the secrets.** The receiver gives the exact body, and the kernel answers yes or no. All keys and all signatures
are compared, and each comparison takes the same time, so the time of the answer does not say how much of a signature was right. A secret holds
`whsec_` and base64 of 24 to 64 bytes, or up to four of these with a space between them: while a key is changed, the old and the new one fit. Another secret
of the owner is `ERR_SECRET_INVALID`, and one that is not there is `ERR_SECRET_MISSING`: both say that the receiver is not set up, and nothing about the
webhook. Of the signatures the first 16 of the version `v1` count.

**An ID with a dot is refused.** The signature covers the three parts with dots between them, so with a dot in the ID or in the time one signature
would fit two different webhooks. The time has only digits. Whether it is near now is for the receiver to say: it is a read, and the kernel keeps
nothing of it. A webhook that comes twice is known by its ID in the outbox (`webhook/<name>`).

**No message for the outside holds a stored secret** (Appendix B, "Redaction"). `ledger.outbox_enqueue` lets the redactor of the run output go over
every text and every name in the payload before the row is written, so neither the ledger nor a channel, a question for the owner or an answer of this
method has it. It works on the texts and not on their JSON, so the payload stays valid whatever signs a secret has. Only a target
`session/<session ID>` is left as it was written: it is for the model of that session. The same message once more is the same row, also when a secret was
stored in between: the first payload is then compared as it would be written now. A sender that cuts a long text asks `trust.redact` before the cut,
because a secret that lies over a cut is whole in none of the parts.

**What a page shows goes through the same redactor, once for each answer** (M7.1). `trust.redact_many` takes all texts of one answer and gives back
those that had a secret. It also takes the pieces of one text that is shown while it is written, and says of each piece what may be seen of it: a
secret that is cut between two pieces is in neither. The end of a piece that could begin a secret is held (`is_holding`) until the next piece
comes, or goes out when nobody waits for one (`is_awaited`), which is at most what the end of a text would show. `settled` says how many of the first
pieces the rest does not depend on, so the caller keeps the others and sends them again; the kernel keeps nothing. `store.get_blob` has the
parameter `redacted`: each byte of a secret is a `*`, also of one that lies over the edge of the range, and every other byte stays at its place.

**What a token is for is never said by its holder.** The local API lets in a token whose name begins with `api:`. Only the owner makes one, with a call
of its own that needs no invitation, and no invitation accepts such a name, on no connection. Before that a phone could call itself `api:…`.

**The switches `gateway.*` belong to the owner**, as `trust.*`, `record.*` and `backend.*` (M8.2) do: no program of the harness lets others in by itself.

## The session as a tree

A session is a tree of entries (plan §7.6), and a conversation can go on from any of them. Migration 7 (`0007_interaction.sql`) adds two
columns to `session_entries` for that: the run that wrote the entry, and the handles of the exact message behind it. `runs::message` fills
them in the transaction of the event. The body of an entry stays the text for people.

- `ledger.session_entries` (M1.8) gives the entries of every branch, oldest first, after a `seq` that grows with every entry. Each has its
  parent, its run and its message handles. `open_runs` has the runs of the session that have not ended. `ledger.get_branch` needs a leaf
  that the caller knows, and nothing in Appendix B gives one.
- `ledger.fork_session` takes `at_entry`: the fork gets the path to that entry and no other branch. Without it the fork has every branch up
  to the turn, as before. `at_turn` has to be the turn of the entry, so the entries and the turn snapshots of a fork end at the same point.
  A copy keeps its message handles and not its run: the run, its approvals and its effects belong to the first session, so a fork begins
  with no right at all.

## A lost worker

- **Sign of life.** A worker lives as long as a connection with the token of its lease is open. The system closes the sockets of a process
  that dies, however it dies, so no clock of a worker is asked and no heartbeat is written: a slow worker, a sleeping computer or a long
  model call never costs a run, as long as its token is valid. A token is valid until the deadline of the contract, or for 24 hours by the
  clock of the computer when there is none; then the kernel closes the connection. After its last connection has ended, a worker has 5 seconds to connect again (`workers::GRACE`); the
  same time is given to whoever has just got a token. A worker keeps its connection open with a subscription to its own run, which is
  also how it hears that somebody has cancelled the run.
- The list of the signs of life is in memory only. After a restart every run token is useless, so no earlier worker holds a run.
- **A start that finds an effect which may have happened** marks it `unknown` and ends the lease of its run. A repeated `run.submit` then
  still gives a token, but of the lease that has ended: a repeat of the first `run.dispatch_effect` under that lease would answer
  "dispatched" for an effect that is now `unknown`. The worker asks for the run again with `run.take_over`. A run with no such effect
  keeps its lease, and a repeated submit gives a token that works.
- **`run.take_over`** (owner, system) gives a run in `accepted`, `queued`, `running`, `verifying` or `reconciling` whose worker is lost to the
  caller, with a new lease epoch and its token. The old worker is refused with `ERR_STALE_LEASE` from then on, if it lives after all. What it had prepared or
  dispatched becomes `unknown`, and the run goes to `reconciling`; without such an effect the run stays in its state. The reason is
  `worker_lost`. While the worker lives the answer is `ERR_WORKER_ALIVE`, also for the second of two callers that take the same run. Nothing
  forces a run from a living worker: a person cancels the run instead. One call at a time gives a run away (`workers::giving`), because the
  sign of life of a new lease begins only after its commit. What still runs in the sandbox for the old lease is ended, also by `run.resume`,
  `run.close` and `run.finish`: otherwise it would change the project under the eyes of the next worker. A repeat of the call ends nothing.
- **What the lost worker has asked a person** is over when its run goes to another one, by `run.take_over` or by `run.resume`: nobody would hear the
  answer. The question ends as `expired`, which is no answer of the person, and the next worker asks again. What a person has said before stays.
- **`run.resume`** is the same for a run that waits or is paused: a worker that waits still holds its run, so the answer is
  `ERR_WORKER_ALIVE` while it lives. What it had prepared or dispatched becomes `unknown`, and the run then goes to `reconciling` with the
  reason `worker_lost`; without such an effect it goes to `queued`.
- **A run that reconciles** has a worker as well: the one that looks at its effects. It can be lost too, and after a restart there is none, so
  `run.take_over` gives such a run to a worker that looks and goes on by itself. Its effects stay `unknown` until somebody has looked. A person
  can do the same by hand, with `run.reconcile` for each effect and then `run.resume` or `run.close`. Both are refused with `ERR_WORKER_ALIVE`
  while a worker lives, because that one is about to go on.
- **`run.close`** (owner, system) ends a run that nobody works on as `failed`, with a receipt that the ledger writes: no check, unknown use,
  and the open effects. The reason is `crashed` for a run whose worker is lost, and `closed_by_reconcile` for a run that reconciles and has no
  open effect any more. It works on low disk.
- **A command of the lost worker** can still run in the sandbox, because somebody else may have asked for it. `run.take_over`, `run.resume` and
  `run.close` stop it as `run.cancel` does: it would write beside the next worker, or in a run that has ended. A repeat of the call stops
  nothing: the commands are those of the next worker by then. An effect is `unknown` only when nothing of it runs any more: that of a command
  at work stays `dispatched` until the command has ended, and the places of its run are taken until then, also when somebody cancels the run
  in between. The kernel then marks it `unknown`, whoever has the lease by that time, so the next worker looks at it before it goes on.
- **A command that the kernel runs** is settled by the kernel. `run.settle_effect` for its effect is refused with `ERR_PAUSED` while it runs:
  a worker that says "confirmed" would free a place in which its command still writes. When the kernel could not write the outcome down,
  because another program held the ledger, the worker can say it afterwards. The kernel tries again every five seconds and marks it `unknown` when
  nobody has said anything until then.
- **A run that has ended** has no worker to give it to, but its effects can be open: a cancel does not undo what was dispatched, and the
  worker may still say what came of it. Once it is lost, the kernel marks what is still prepared or dispatched as `unknown` by itself and
  ends the lease, so that `run.reconcile` works without a new start. The run keeps its end, its receipt and its last event. A command of the
  run that is still ending in the sandbox is waited for, because it writes down its own outcome. A charge that was only reserved becomes
  uncertain in the same step, also when no effect was open. When the ledger is busy the kernel tries again every five seconds. The list of
  these runs is in memory only: a start does the same for all.

An attempt of these waits up to five seconds for a busy ledger. So they run in a thread of their own, one after the other, and a new caller gets
in at once in that time. A kernel that is asked to stop waits for one of them at most. What is unwritten then is marked by the next start.

**The run of a job (M6.5).** Nobody sits before it who could resume it, so its scheduler does not wait for its deadline: while it follows a run
it asks the kernel now and then to end it, with `run.resume` for a run that waits for an answer and `run.close` for any other. The kernel decides.
`ERR_WORKER_ALIVE` is the usual answer and changes nothing, however long the worker is silent. A run that is ended this way has the reason
`crashed`, and the history of the job says that its worker has ended. The runs of a person stay as they are: they may go on with them.

## An unused kernel

Nobody has to stop a kernel. `ensureKernel` starts it with `--idle-exit 1800`: it stops 30 minutes after its last client has gone. A worker
keeps a connection, so a kernel never stops below a run that somebody works on, and a start costs a fraction of a second and loses
nothing, because everything is in the ledger. A surface that has been idle longer than that calls `ensureKernel` again before its next call.
A surface or a service that wants a kernel that stays passes `idleExitSeconds: 0`.

## Contracts

Every method that names a contract type takes and answers exactly that type. The table names contract types for parameters and
answers; a test (`contract_round_trip.rs`) finds every contract that a method names, directly or through a shape's field, and
requires an example of it in `schemas/examples`. Each example is checked as written and with only its required members: it validates,
decodes into the generated type, encodes again and validates again, and every member that is not null comes back unchanged.

A shape that is not a contract (for example `IndexSync`, the answer of `memory.index_sync`, and the ledger answers that carry the
records of sessions, snapshots and handoffs) has no contract type yet. These are listed under "Appendix A: changes and gaps".

## Kernels started by tests

A kernel that a test starts reads its standard input, which is a pipe that the test holds, and it is started with
`--stop-when-stdin-closes`. When the pipe closes, the kernel stops the same way as on SIGTERM. A test program that is killed hard
runs no drop code, but the system closes its pipes, so its kernels end with it (`tests/lifetime.rs`). The flag is opt-in: a
kernel started without it runs until it is stopped. A test of the default start of `ensureKernel` removes the app home when its program
dies, and the kernel ends with its socket.

## Fault points

`harness_ledger::fault::point("name")` kills the process with SIGKILL when `HARNESS_FAULT=name` or `name:n` is set, only in builds with
debug assertions. Names: `ledger.tx.before_commit`, `ledger.tx.after_commit`, `ledger.migrate.after_backup`, `ledger.migrate.before_commit`, `ledger.spans.before_delete`,
`store.blob.after_write`, `store.blob.after_rename`, `store.blob.after_take`, `store.switch.after_prepare`, `store.switch.after_live`, `store.switch.after_replace`, `store.switch.after_switched`,
`kernel.reply.before_send`, `kernel.store_intent.after_intent`, `kernel.store_intent.after_act`,
`kernel.guarded_intent.after_intent`, `kernel.guarded_intent.after_act`, `kernel.sandbox.after_intent`, `kernel.sandbox.after_effect`,
`kernel.sandbox.after_dispatch`, `kernel.sandbox.after_run`, `kernel.container.after_record`, `kernel.container.after_start`, `kernel.job.after_intent`, `kernel.job.after_effect`,
`kernel.job.after_dispatch`, `kernel.job.after_row`, `kernel.job.after_start`, `kernel.job.after_confirm`, `kernel.job.after_run`,
`kernel.job.after_output`, `kernel.job.after_end`, `kernel.stop_job.after_place`, `ledger.job.before_message`, `kernel.effect.after_dispatch`, `kernel.promote.before_switch`, `kernel.promote.after_switch`,
`kernel.roll_back.after_overwrite`, `kernel.roll_back.before_switch`, `kernel.restore.after_plan`, `kernel.restore.after_part`, `kernel.settle_drift.before_compare`, `kernel.settle_drift.before_act`, `kernel.put_away.after_question`, `kernel.trace_export.after_intent`, `kernel.trace_export.after_send`. A list function returns all of them, and a test kills the kernel at each one. A crash around
the mark `dispatched` leaves an unknown effect that is never dispatched again.

Every crate that owns fault points has the same small `fault` module, because the crates do not depend on each other. In a release build it is empty. After the signal the thread only waits: the process ends
by SIGKILL and by nothing else, and a kill test accepts nothing else. In the same builds `HARNESS_HOLD=name:file` lets the process wait at a point of the store or the kernel until the file is there (a minute at most; `;` between two of them), so a test can do something else
at exactly that moment.

**Undo.** The three crates have no users outside the kernel process, so their borders can move without a protocol change.

## Appendix A: changes and gaps

Nothing had landed when these changes were made, so the first migration carries them. The second one (`0002_guards.sql`) adds the tables of
`docs/decisions/guards.md` and changes none of these. The third one (`0003_owner_devices.sql`) adds two columns to them.
The fourth one (`0004_memory.sql`) and the fifth one (`0005_organs.sql`) belong to the memory and to the accounts of the skills.
The sixth one (`0006_cron.sql`) adds `cron_jobs.asked_utc` and an index over the executions that run. The seventh one
(`0007_interaction.sql`) adds the run and the exact message of an entry and the folder of a run, and the eighth one (`0008_hardware.sql`) the
measurements of the computer. The twelfth one (`0012_observed.sql`) adds the runs that the observer has read.
The thirteenth one (`0013_proposals.sql`) adds what a proposal needs beyond its candidate, an index over its content for all artifacts, and one over the cases of the trials.
The nineteenth one (`0019_conformance.sql`) adds the receipts of the kit for plugins.
The sixteenth one (`0016_rollout.sql`) adds the way of a change into use: its steps with the yes of the owner, the version of each session, what a shadow
would have chosen, how each change ended, the good states and the ways back.
The twenty-third one (`0023_cron_pause.sql`) adds who paused a job and when. The numbers 21 and 22 are of chunks that land before it.

Changes to the schema of Appendix A:

- `run_commands` is replaced by `commands` (principal, project, command ID, method, request SHA-256, status `intent` or `done`, answer).
  Appendix A describes `run_commands` for runs only.
- `request_keys` (migration 2) is removed.
- `feature_flags.default_value_json` is added (the default value, a `FlagValue`).
- `cron_jobs.schedule_expr` is replaced by `trigger_json` (a `CronTrigger`), `missed_run_policy` (`skip`, `run_once` or `run_all`) and
  `permissions_json`.
- `arena_runs` gets `settings_json` and `cache_state` (`cold`, `warm` or `unknown`). `arena.record_run` takes the whole contract `ArenaRun`:
  a run that starts (its attempts follow with `arena.record_result`), or a run that is done, with its attempts, finish and report. It is
  kept whole or not at all.
- `arena_results` gets `cost_source`, `reasoning_tokens` and, with decision D14, `attempt`, `isolation` and `cache_write_tokens`. Its key is
  (`arena_run_id`, `task_id`, `repetition`, `attempt`), and a number is used once in a run. A task and repetition has at most one attempt
  that did not crash: an interrupted one may run again, a result is never made again. `isolation` must be there, also as null.
- `cron_executions.tokens_used` has no default: it is null while the job runs, because unknown is not 0.
- `memory_notes` gets `origin_id`, `evidence_json`, `confidence` (0 to 1) and `replaced_by`.
- `commands.decision_json` holds the decision of an intent, and the status `review` marks an intent that a start cannot decide
  (see "Store intents and start recovery").
- `memory_fts.body_original` (UNINDEXED) keeps the body as written. Search runs on the folded columns only; a passage is cut from
  the original body, so it shows the capitals, accents and final sigma of the note.
- Revisions use columns that Appendix A already has: `updated_at` of flags and profiles, `enabled` of cron jobs, the state of ideas and
  the status of sessions.

Gaps, open at this build:

- The index answers `MemoryHit.search_mode` `keyword` only, without `ScoreParts.semantic`. The search by meaning is outside the kernel
  (decision D23, memory.md) and asks the index which of its hits may be shown.
- `memory.index_sync` answers `IndexSync`, which has no contract type.
- The `ledger.*` answers that carry records of sessions, snapshots, handoffs, outbox messages, spans and telemetry have no contract type
  for those records, so they are checked by their shapes only.
- `store.put_blob` ignores a `command_id`; its key is the content.

## What the pages of the Studio read (M7.1)

The Studio shows what happened and lets the owner turn a part off (plan Appendix C). The methods of Appendix B read one trace, one turn or the counts of
one experiment, when its name is known. Nobody could ask which ones there are. M7.1 adds the lists, and two acts on a part.

| Method | What it does |
|---|---|
| `ledger.list_traces` | The traces of a project or of all, with the number of spans and errors and the time they took. The one whose last span was stored last comes first. For the system alone |
| `ledger.session_turns` | The turns of a session that have a snapshot, in their order: the model, the branch, what the context held, how many hooks ran, and whether it was compacted. For the system alone |
| `arena.list_runs`, `arena.get_run` | The runs of the arena, the newest first, with the change that each one was the trial of and how many attempts solved their task. One run also with its report, as whoever made it wrote it: the intervals and the noise are in there |
| `memory.graph` | The notes of one project without their texts, and what connects them: a note was made from another, corrects another, or answers the same question |
| `store.disable_organ`, `store.enable_organ` | The owner turns a part off and on. For the owner alone |

**A page of traces may be short.** The kernel looks at 20,000 spans for one page and ends there, so a project with few traces beside a busy one holds up
nobody. The page has then fewer traces than were asked for, or none, and its cursor leads on. A trace that got one more span between two pages stands on
the first page again and not on the next one.

**A line between two notes is something that a file says.** Nothing is guessed from words that look alike. An answer that was corrected is not shown as a
conflict. A hundred answers to one question are a chain and not a knot. There are at most 2,000 notes and 10,000 lines in one answer: pinned notes first,
then the newest, and what had no room is counted.

**Off is an archived part with a sign beside it** (`archives/.off-<id>`). The sign counts only while the part is in the archive. While it is there nobody but
the owner brings the part back: `store.restore_organ`, a new version (`store.stage_candidate`) and the way back to the last good state are refused with
`ERR_INVALID_TRANSITION`, and the way back names the part among what it left. `store.list_organs` says in `disabled` which of the archived parts are off.
A part that is only put away takes no new version either: it would have two folders, and neither could be moved again. A pinned part is not turned off
(plan §6.1). A turn-off that a crash cut in two leaves a part that is put away, and the same call ends it.

**`kernel.away_mode_set` takes a `reason`** (Appendix C, `{ enabled, reason }`): one line of up to 200 characters in the words of the owner, which
`kernel.away_mode_status` shows until the end.

## The spans of a run for a collector of the owner (M7.3)

Plan §15 wants the spans "optionally forwarded to an external OTLP HTTP/gRPC collector if configured by the user", and off by default.
Appendix B has no method for it. M7.3 adds two (decision D72), both for the connection of the owner only: no program, no run, no device,
no gateway and no job can ask for either.

| Method | What it does |
|---|---|
| `trace.export_preview` | What would go now for one run: the host, the path (of a part with 20 signs or more only the first six: it can be a key), the number of spans, the names of the attributes, how many spans, attributes and events stay here, every request byte for byte, and the digest of the address and of all of it. It sends nothing |
| `trace.export_run` | Sends exactly that, when `agreed_sha256` is still its digest. Else `ERR_STALE_EXPORT`, and nothing goes |

- **Off.** The address stands in `config/telemetry.json` (`{"otlp": {"url": …}}`). Without the file both methods answer `ERR_NOT_FOUND`. The file is
  read like the other settings: a link, a file that others can write and a name twice do not count (`ERR_SETTINGS_INVALID`), and no
  answer repeats what stands in it. The address follows the rule of the providers (`is_plain_address`): `https` to a plain host, or `http` to
  `127.0.0.1` or `[::1]`, and a plain path. A host that ends in a number is an address and has one spelling, four numbers: `2130706433`,
  `0x7f000001` and `127.1` lead to this computer, and nobody reads it there. An address with a user name, a password or a question mark is
  refused.
- **A key (decision D177).** A collector can want one. The file names it (`key`) and its header (`header`; without it `authorization` with
  `Bearer`), and the value stays in the secret store. `AuthHeader::for_collector` refuses the headers that no grant may set, and `collector_key`
  hands the header over once, for this one address: beside the headers of the broker and the password of a proxy it is the third place where a
  secret leaves `harness-trust`. The look answers both names (`key_name`, `key_header`), and they stand in the digest, so a yes counts for them. A
  key that is not stored, or that a program would have to print, is `ERR_SETTINGS_INVALID` before the question, and the answer does not
  repeat the name: somebody can have written the key itself there. A redirect is not followed, so no other host gets it.
- **What the person sees.** The path goes into the look, because on a host that serves many people it says who gets the spans. Some collectors
  want a key in it, so of a part with 20 signs or more only the first six are said. No other answer, no record and no log has any of it.
- **What goes.** `src/otlp.rs` has the list of the spans and of the attributes, with the form that each value may have: a number, yes or no, or a
  word of a fixed list. What is not on it is left out and counted, so a new attribute stays here until somebody puts it on the list. The
  IDs go as the first bytes of their SHA-256. An attribute that is a stored secret in digits stays here, too. The times are not looked at for
  one: two parts of the program write spans (`packages/runtime/src/trace`, `packages/hooks/src/log.ts`), over the connection of the system
  and with the time of their own clock, and no tool, model, hook or plugin can give one.
- **Where it stays.** A run with `local_only` goes to this computer only (`ERR_DENIED`).
- **Once.** The act writes an intent before it sends. Up to 500 spans are in one request, and each request is tried once. It has 20 seconds,
  and all of them together two minutes. The first one that is not taken ends the act. The answer says `taken`, `refused` (that request was
  not sent, or the collector said no) or `unknown`, the status, a code for the reason and the numbers. A request was not sent when its body
  was not read yet: that begins after the connection, the certificate and the head, and the kind of an error does not say it. So the head
  can have left all the same, with the host, the path, the key, the name of this program and the length of the body, and no span. A redirect is a no,
  and so is a number from 400 to 511 without 502 and 504. Those two and the ones from 512 on come from somebody in between, and any other
  number is neither a yes nor a no. Nothing that the collector said is in it or in the log. A kernel that dies in between leaves the intent,
  and the next start gives it to the owner (`ERR_NEEDS_REVIEW`): nothing sends it again by itself.
- **The record.** The run has ended, so it takes no further event. The entry is the row of the command (the run, the host, the number, how it
  ended; the address without its path) and one line of the log. It is kept for 30 days, like the spans.
- **The connection** is the one of the providers (`provider/transport.rs`): the roots of the system, no redirect, no proxy of the environment.
  `Http::post` is its one entry without a grant. It sends no other header than the form, the length, the host, the name of this program and the
  key that the look has named.

**Away mode ends with its kernel (M6.5).** The kernel starts `caffeinate -di -w <its own pid>`, one program for as long as away mode is on. The `-w`
is for a kernel that is killed: nobody is left to stop the program, and macOS lets it end with the pid. Away mode itself is only in the memory of
the kernel, so the next one begins with it off, and the owner turns it on again. A computer that stays awake because of a yes from before a crash
would be a surprise. Tests give a debug build another program for it by `HARNESS_KEEP_AWAKE`; a release build never reads this.
