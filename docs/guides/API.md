# The local API

This file is written from `packages/bff/src/table.ts` by `packages/bff/src/table-doc.ts`. Do not edit it by hand: a test fails when
it differs from the table. The routes live under `/api/v1` on `127.0.0.1:7420`, and every answer is one envelope: `{ v, ok: true,
data, revision }` or `{ v, ok: false, error: { code, message, retry } }`. `retry` is `never`, `safe` or `after_reconcile`.

A change names a `command_id` (8 to 64 letters, digits, `_` or `-`). The same ID with the same content gets the same answer; the same ID
with other content is refused. Where a change names an `expected_revision`, the kernel refuses one that is out of date.

`Who may call`: `a session started at this computer` is a sign-in from the terminal. A paired device never gets it. `Mobile` says
whether the home-network listener serves the route too. A route marked `unavailable` answers 501 `ERR_UNAVAILABLE` with the reason
in its message, and it never answers with an empty success.

## System

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/health` | nobody (no session) | yes | none | no | no | Health | `kernel.ping` | built |
| `GET /api/v1/doctor` | a signed-in session | no | none | no | no | Doctor | `kernel.health`, `kernel.resource_status` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/away` | a signed-in session | no | none | no | no | AwayMode | `kernel.away_mode_status` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/away` | a session started at this computer | no | `enabled`, `reason` | yes | no | AwayMode | `kernel.away_mode_set` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/killswitch` | a signed-in session | no | none | no | no | Switches | `guards.killswitch_status` | unavailable: not built yet (M7.1 step 5) |
| `PUT /api/v1/killswitch` | a session started at this computer | no | `evolution_enabled`, `growth_enabled` | yes | no | Switches | `guards.set_killswitch` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/capabilities` | a signed-in session | no | none | no | no | Capabilities | none | built |

## Sign-in

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/auth/session` | nobody (no session) | yes | `code` | no | no | NewSession | none | built |
| `POST /api/v1/auth/ws-ticket` | a signed-in session | yes | none | no | no | NewTicket | none | built |
| `GET /api/v1/auth/session` | a signed-in session | no | none | no | no | SessionView | none | built |
| `DELETE /api/v1/auth/session` | a signed-in session | no | none | no | no | null | none | built |

## Devices

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/devices` | a session started at this computer | no | none | no | no | PairedDevices | `trust.device_list` | unavailable: not built yet (M7.1 step 7) |
| `POST /api/v1/devices/pair` | a session started at this computer | no | `name`, `acts_for_owner` | yes | no | DeviceInvitation | `trust.device_pair` | unavailable: not built yet (M7.1 step 7) |
| `DELETE /api/v1/devices/:id` | a session started at this computer | no | none | yes | no | DeviceDropped | `trust.device_revoke` | unavailable: not built yet (M7.1 step 7) |

## Runs

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/runs` | a signed-in session | no | `command_id`, `goal`, `mode` | yes | no | Begun | `run.submit` | built |
| `GET /api/v1/runs/:id` | a signed-in session | no | none | no | no | RunView | `run.review` | built |
| `GET /api/v1/runs/:id/events` | a signed-in session | yes | none | no | no | stream of RunEvent | `run.events` | built |
| `GET /api/v1/runs/:id/receipt` | a signed-in session | no | none | no | no | ResultReceipt | `run.receipt` | built |
| `POST /api/v1/runs/:id/cancel` | a signed-in session | no | `command_id`, `expected_revision`, `reason` | yes | yes | Run | `run.cancel` | built |
| `POST /api/v1/runs/:id/resume` | a signed-in session | no | `command_id`, `expected_revision` | yes | yes | Resumed | `run.resume` | unavailable: not built yet (M7.1 step 3) |
| `POST /api/v1/runs/:id/reconcile` | a signed-in session | no | `command_id`, `expected_revision`, `effect_id` | yes | yes | EffectRecord | `run.reconcile` | unavailable: not built yet (M7.1 step 3) |

## Sessions and approvals

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/sessions` | a signed-in session | no | none | no | no | Page of Session | `ledger.session_list` | unavailable: not built yet (M7.1 step 3) |
| `POST /api/v1/sessions` | a signed-in session | no | `command_id`, `project_id`, `mode`, `model_profile`, `worktree` | yes | no | Session | `ledger.session_create` | unavailable: not built yet (M7.1 step 3) |
| `GET /api/v1/sessions/:id` | a signed-in session | no | none | no | no | Session | `ledger.session_get` | unavailable: not built yet (M7.1 step 3) |
| `POST /api/v1/sessions/:id/messages` | a signed-in session | no | `command_id`, `text` | yes | no | Begun | `run.submit` | unavailable: not built yet (M7.1 step 3) |
| `POST /api/v1/sessions/:id/compact` | a signed-in session | no | none | yes | no | none | none | unavailable: the kernel has no method for compacting a session: the runtime compacts it, and the page has no way to ask |
| `POST /api/v1/sessions/:id/cancel` | a signed-in session | no | `command_id`, `expected_revision`, `reason` | yes | yes | Run | `run.list`, `run.cancel` | unavailable: not built yet (M7.1 step 3) |
| `GET /api/v1/sessions/:id/events` | a signed-in session | yes | none | no | no | stream of RunEvent | `run.list`, `run.events` | unavailable: not built yet (M7.1 step 4) |
| `GET /api/v1/sessions/search` | a signed-in session | no | none | no | no | Page of EntryHit | `ledger.session_search` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/sessions/:id/steer` | a signed-in session | no | `command_id`, `text` | yes | no | none | none | unavailable: the kernel has no method for steering a run while it works |
| `GET /api/v1/jobs` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for background jobs (M1.8) |

## Approvals

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/approvals` | a signed-in session | yes | none | no | no | OpenApprovals | `trust.approval_list` | built |
| `POST /api/v1/approvals/:id/approve` | a signed-in session | yes | `command_id`, `expected_revision`, `payload_sha256` | yes | yes | Decided | `trust.approval_list`, `trust.approval_resolve` | built |
| `POST /api/v1/approvals/:id/deny` | a signed-in session | yes | `command_id`, `expected_revision`, `payload_sha256` | yes | yes | Decided | `trust.approval_list`, `trust.approval_resolve` | built |

## Time travel and blobs

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/sessions/:id/snapshots` | a signed-in session | no | none | no | no | Page of TurnSnapshot | `ledger.get_turn_snapshots` | unavailable: not built yet (M7.1 step 3) |
| `GET /api/v1/sessions/:id/snapshots/:turn` | a signed-in session | no | none | no | no | TurnSnapshot | `ledger.get_turn_snapshots` | unavailable: not built yet (M7.1 step 3) |
| `POST /api/v1/sessions/:id/fork` | a signed-in session | no | `command_id`, `turn` | yes | no | Session | `ledger.fork_session` | unavailable: not built yet (M7.1 step 3) |
| `GET /api/v1/blobs/:sha256` | a signed-in session | no | none | no | no | BlobPart | `store.get_blob` | built |

## Evolution and growth

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/evolve/queue` | a signed-in session | no | none | no | no | ProposalPage | `promotion.candidates` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/evolve/candidates/:id` | a signed-in session | no | none | no | no | GateDecision | `promotion.decision` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/evolve/candidates/:id/approve` | a session started at this computer | no | `command_id`, `candidate_sha256` | yes | no | RolloutStory | `promotion.approve` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/evolve/candidates/:id/reject` | a session started at this computer | no | `command_id`, `reason` | yes | no | EndedCandidate | `promotion.reject` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/evolve/rollback/:artifactId` | a session started at this computer | no | `command_id`, `force_overwrite_drift` | yes | no | RolloutStory | `promotion.roll_back` | unavailable: not built yet (M7.1 step 5) |
| `POST /api/v1/evolve/grow` | a session started at this computer | no | `command_id`, `capability` | yes | no | none | none | unavailable: the kernel has no method for growth (the growth methods come with M5.2) |
| `GET /api/v1/evolve/gaps` | a signed-in session | no | none | no | no | Page of GapCount | `ledger.query_gaps` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/evolve/economics` | a signed-in session | no | none | no | no | EvolutionAccounts | `promotion.accounts` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/ideas` | a signed-in session | no | none | no | no | Page of IdeaCard | `ideas.list` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/autopromote` | a session started at this computer | no | none | no | no | AutoPromote | `guards.killswitch_status` | unavailable: not built yet (M7.1 step 5) |
| `PUT /api/v1/autopromote` | a session started at this computer | no | `command_id`, `enabled` | yes | no | AutoPromote | `guards.set_autopromote` | unavailable: not built yet (M7.1 step 5) |

## Organs, skills, hooks, soul and tokenizer

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/organs` | a signed-in session | no | none | no | no | Page of OrganMetrics | `store.list_organs`, `ledger.organ_accounts` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/organs/:id/enable` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for enabling an organ (archive and restore are there) |
| `POST /api/v1/organs/:id/disable` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for disabling an organ (archive and restore are there) |
| `POST /api/v1/organs/:id/archive` | a session started at this computer | no | none | yes | no | ArchivedOrgan | `store.archive_organ` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/organs/:id/restore` | a session started at this computer | no | none | yes | no | RestoredOrgan | `store.restore_organ` | unavailable: not built yet (M7.1 step 6) |
| `GET /api/v1/skills` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the skill catalog (it is the curator's, in Python) |
| `POST /api/v1/skills/:id/pin` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for pinning a skill (the curator keeps skills) |
| `POST /api/v1/skills/:id/unpin` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for unpinning a skill (the curator keeps skills) |
| `POST /api/v1/skills/:id/archive` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for archiving a skill (the curator keeps skills) |
| `POST /api/v1/skills/:id/restore` | a session started at this computer | no | none | yes | no | none | none | unavailable: the kernel has no method for restoring a skill (the curator keeps skills) |
| `GET /api/v1/hooks` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the list of hooks |
| `GET /api/v1/context-policies` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the context policies |
| `GET /api/v1/soul` | a session started at this computer | no | none | no | no | none | none | unavailable: the kernel has no method for the persona file SOUL.md |
| `PUT /api/v1/soul` | a session started at this computer | no | `command_id`, `text` | yes | no | none | none | unavailable: the kernel has no method for the persona file SOUL.md |

## Tokenizer

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/tokenizer/status` | a signed-in session | no | none | no | no | Page of TokenizerReport | `tokenizer.list_profiles` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/tokenizer/calibrate` | a session started at this computer | no | `command_id`, `model_id` | yes | no | none | none | unavailable: the kernel has no method for calibrating a tokenizer (tokenizer.calibrate_drift is in Appendix B only) |

## Providers, secrets, MCP and webhooks

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/providers` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the provider configuration |
| `PUT /api/v1/providers` | a session started at this computer | no | `command_id` | yes | no | none | none | unavailable: the kernel has no method for the provider configuration |
| `GET /api/v1/providers/models` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the list of provider models |
| `GET /api/v1/mcp` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the MCP servers |
| `POST /api/v1/mcp` | a session started at this computer | no | `command_id` | yes | no | none | none | unavailable: the kernel has no method for the MCP servers |
| `DELETE /api/v1/mcp` | a session started at this computer | no | `command_id` | yes | no | none | none | unavailable: the kernel has no method for the MCP servers |
| `GET /api/v1/webhooks` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the stored webhooks (the kernel only verifies a signature) |
| `POST /api/v1/webhooks` | a session started at this computer | no | `command_id` | yes | no | none | none | unavailable: the kernel has no method for the stored webhooks (the kernel only verifies a signature) |
| `DELETE /api/v1/webhooks` | a session started at this computer | no | `command_id` | yes | no | none | none | unavailable: the kernel has no method for the stored webhooks (the kernel only verifies a signature) |

## Secrets

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/secrets` | a session started at this computer | no | `command_id`, `name`, `value` | yes | no | SecretState | `trust.secret_set` | unavailable: not built yet (M7.1 step 6) |
| `DELETE /api/v1/secrets/:name` | a session started at this computer | no | none | yes | no | SecretDropped | `trust.secret_delete` | unavailable: not built yet (M7.1 step 6) |

## Memory

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/memory/search` | a signed-in session | no | none | no | no | Page of MemoryHit | `memory.fts_search` | unavailable: not built yet (M7.1 step 6) |
| `GET /api/v1/memory/galaxy` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for the galaxy of nodes and edges |
| `GET /api/v1/memory/note` | a signed-in session | no | none | no | no | NoteHeader | `memory.get_note` | unavailable: not built yet (M7.1 step 6) |
| `GET /api/v1/memory/probation` | a signed-in session | no | none | no | no | Page of NoteHeader | `memory.list_probation` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/memory/probation/:id/approve` | a session started at this computer | no | none | yes | no | ApprovedNote | `memory.approve_probation` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/memory/probation/:id/reject` | a session started at this computer | no | none | yes | no | NoteHeader | `memory.reject_probation` | unavailable: not built yet (M7.1 step 6) |

## Cron, gateways and voice

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/cron` | a signed-in session | no | none | no | no | CronPage | `cron.list` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/cron` | a session started at this computer | no | `command_id`, `name`, `trigger`, `timezone`, `origin_kind`, `blueprint_sha256`, `delivery_channel`, `quiet_hours`, `missed_run_policy`, `permissions`, `next_run_utc` | yes | no | CronJob | `cron.register` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/cron/:id/trigger` | a session started at this computer | no | none | yes | no | CronJob | `cron.trigger_now` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/cron/:id/pause` | a session started at this computer | no | none | yes | no | CronJob | `cron.pause` | unavailable: not built yet (M7.1 step 6) |
| `POST /api/v1/cron/:id/resume` | a session started at this computer | no | none | yes | no | CronJob | `cron.resume` | unavailable: not built yet (M7.1 step 6) |

## Gateways

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/gateways/whatsapp/status` | a signed-in session | no | none | no | no | none | none | unavailable: the WhatsApp gateway is built with M6.4 |
| `POST /api/v1/gateways/whatsapp/pair` | a session started at this computer | no | none | yes | no | none | none | unavailable: the WhatsApp gateway is built with M6.4 |

## Voice

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `POST /api/v1/voice/transcribe` | a signed-in session | no | none | yes | no | none | none | unavailable: the kernel has no method for speech to text (the voice part of M6.3 has no kernel method) |
| `POST /api/v1/voice/speak` | a signed-in session | no | none | yes | no | none | none | unavailable: the kernel has no method for text to speech (the voice part of M6.3 has no kernel method) |

## Telemetry and hardware

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/traces` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for a list of traces (only one trace by its ID) |
| `GET /api/v1/traces/:traceId` | a signed-in session | no | none | no | no | Page of SpanRecord | `ledger.query_trace` | unavailable: not built yet (M7.1 step 6) |
| `GET /metrics` | a signed-in session | no | none | no | no | text of Prometheus | none | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/hardware/status` | a signed-in session | no | none | no | no | HardwareStatus | `kernel.resource_status` | unavailable: not built yet (M7.1 step 6) |

## Arena, flags and profiles

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/arena/runs` | a signed-in session | no | none | no | no | none | none | unavailable: the kernel has no method for a list of arena runs (arena.report reads one experiment) |
| `GET /api/v1/arena/runs/:id` | a signed-in session | no | none | no | no | ArmCounts | `arena.report` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/flags` | a signed-in session | no | none | no | no | Page of FeatureFlag | `flags.list` | unavailable: not built yet (M7.1 step 5) |
| `PUT /api/v1/flags` | a session started at this computer | no | `command_id`, `flag_id`, `model_id`, `value`, `default_value`, `proven_benefit`, `evidence_run_id`, `expected` | yes | no | FeatureFlag | `flags.set` | unavailable: not built yet (M7.1 step 5) |
| `GET /api/v1/profiles` | a signed-in session | no | none | no | no | Page of ModelProfile | `profiles.list` | unavailable: not built yet (M7.1 step 5) |

## Files and preview

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/files/tree` | a signed-in session | no | none | no | no | FileTree | `run.get` | unavailable: not built yet (M7.1 step 6) |
| `GET /api/v1/files/content` | a signed-in session | no | none | no | no | FileContent | `run.get` | unavailable: not built yet (M7.1 step 6) |
| `GET /api/v1/files/diff` | a signed-in session | no | none | no | no | DiffView | `run.review` | built |

## Beyond Appendix C

These routes are not in Appendix C. The page uses them, or asks what the server has.

| Route | Who may call | Mobile | Body | Command ID | Revision | Answer | Kernel methods | Status |
|---|---|---|---|---|---|---|---|---|
| `GET /api/v1/auth/session` | a signed-in session | no | none | no | no | SessionView | none | built |
| `DELETE /api/v1/auth/session` | a signed-in session | no | none | no | no | null | none | built |
| `GET /api/v1/capabilities` | a signed-in session | no | none | no | no | Capabilities | none | built |
