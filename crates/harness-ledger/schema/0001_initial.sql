-- Migration 1: the complete SQL of plan Appendix A (docs/PLAN.md), in an order that loads with
-- foreign keys on, plus CHECK constraints for the values listed in the plan and indexes for the lookups.
-- Text is UTF-8; Greek letters are stored as they are. The runner records this migration itself.

-- 0. Core Sessions, Pending Live Approvals & Paired Home-LAN Devices
CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  parent_session_id TEXT,          -- populated when forked via Time-Travel Inspector
  forked_from_turn INTEGER,
  project_id TEXT,
  repo_root TEXT,
  worktree_path TEXT,
  git_branch TEXT,
  surface TEXT NOT NULL CHECK (surface IN ('tui', 'studio', 'mobile', 'whatsapp', 'acp', 'cron', 'eval')),           -- tui | studio | mobile | whatsapp | acp | cron | eval
  mode TEXT NOT NULL CHECK (mode IN ('ask', 'plan', 'worktree', 'accept_edits', 'sandbox_eval')),              -- ask | plan | worktree | accept_edits | sandbox_eval
  model_profile TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('active', 'idle', 'compacted', 'archived', 'error')),            -- active | idle | compacted | archived | error
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE pending_approvals (
  approval_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  kind TEXT NOT NULL CHECK (kind IN ('tool_exec', 'worktree_merge', 'external_action', 'screenshot')),              -- tool_exec | worktree_merge | external_action | screenshot
  summary TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  payload_sha256 TEXT NOT NULL,
  principal TEXT NOT NULL,         -- who may decide
  run_id TEXT,
  effect_kind TEXT,                -- the kind of the one effect it allows, missing from Appendix A
  target TEXT NOT NULL,
  scopes_json TEXT NOT NULL,
  policy_version TEXT NOT NULL,
  nonce TEXT NOT NULL UNIQUE,
  receipt_mac TEXT NOT NULL,       -- HMAC over the whole record; the short code only identifies it
  expires_at_utc TEXT NOT NULL,    -- auto-deny timeout
  status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'denied', 'expired')),            -- pending | approved | denied | expired
  resolved_by_surface TEXT,
  base_revision TEXT,              -- refused if it changed
  consumed_at_utc TEXT,            -- one use only
  created_at TEXT NOT NULL
);

CREATE TABLE paired_devices (
  device_id TEXT PRIMARY KEY,
  device_name TEXT NOT NULL,
  token_sha256 TEXT NOT NULL UNIQUE, -- hashed bearer token; plaintext NEVER stored
  paired_at_utc TEXT NOT NULL,
  last_seen_utc TEXT,
  revoked_at_utc TEXT
);

-- 1. Telemetry, Capability Gaps & Tokenizer Drift (NEVER indexed into Memory RAG)
CREATE TABLE telemetry_events (
  event_id TEXT PRIMARY KEY,
  ts_utc TEXT NOT NULL,
  origin_id TEXT NOT NULL,
  session_hash TEXT NOT NULL,
  project_id TEXT,
  model_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  event_kind TEXT NOT NULL CHECK (event_kind IN ('task_done', 'task_fail', 'user_correction', 'retry', 'compaction', 'tool_error', 'capability_gap', 'tokenizer_drift', 'cost_spike')),        -- task_done | task_fail | user_correction | retry | compaction | tool_error | capability_gap | tokenizer_drift | cost_spike
  failure_class TEXT,
  gap_signature TEXT,
  artifact_versions_json TEXT NOT NULL,
  prompt_tokens INTEGER DEFAULT 0,
  cached_tokens INTEGER DEFAULT 0,
  completion_tokens INTEGER DEFAULT 0,
  predicted_tokens INTEGER,
  wall_ms INTEGER DEFAULT 0,
  ttft_ms INTEGER,
  decode_tps REAL,
  metadata_json TEXT NOT NULL
);

-- 2. OpenTelemetry Local Spans (Powers Live Waterfall Trace Explorer)
CREATE TABLE otel_spans (
  span_id TEXT PRIMARY KEY,
  trace_id TEXT NOT NULL,
  parent_span_id TEXT,
  session_id TEXT,
  turn_index INTEGER,
  name TEXT NOT NULL,              -- a SpanName of the contract: with the prefix "harness."
  start_ns INTEGER NOT NULL,
  end_ns INTEGER NOT NULL,
  status_code TEXT NOT NULL CHECK (status_code IN ('OK', 'ERROR', 'UNSET')),       -- OK | ERROR | UNSET
  attributes_json TEXT NOT NULL,   -- sanitized, zero secrets/raw private chat
  events_json TEXT NOT NULL,
  stored_at_ms INTEGER NOT NULL    -- UTC, missing from Appendix A: start_ns and end_ns count from the start of the trace
);
CREATE INDEX idx_otel_trace ON otel_spans(trace_id, start_ns);
CREATE INDEX idx_otel_session ON otel_spans(session_id, turn_index);

-- Daily totals of old spans (decision D12, "otel_span_days"). spans.rs `roll_up` adds every span older than 30 days
-- to the UTC day it was stored on here and deletes it from otel_spans, in one transaction. A span counts whole milliseconds, rounded down.
CREATE TABLE otel_span_days (
  day TEXT NOT NULL,                -- UTC day, YYYY-MM-DD
  name TEXT NOT NULL,
  status_code TEXT NOT NULL CHECK (status_code IN ('OK', 'ERROR', 'UNSET')),
  spans INTEGER NOT NULL CHECK (spans >= 0),
  total_ms INTEGER NOT NULL CHECK (total_ms >= 0),
  max_ms INTEGER NOT NULL CHECK (max_ms >= 0),
  PRIMARY KEY (day, name, status_code)
);

-- 3. Time-Travel Session Turn Snapshots (Powers Turn-by-Turn Context Inspector & Fork)
CREATE TABLE session_turn_snapshots (
  snapshot_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  turn_index INTEGER NOT NULL,
  parent_snapshot_id TEXT,
  ts_utc TEXT NOT NULL,
  project_id TEXT,
  git_branch TEXT,
  git_head_sha TEXT,
  model_id TEXT NOT NULL,
  tokenizer_profile_id TEXT NOT NULL,
  context_budget_json TEXT NOT NULL,     -- exact slot token breakdown
  messages_manifest_json TEXT NOT NULL,  -- ordered pointers + hashes to messages/tool handles
  hooks_executed_json TEXT NOT NULL,     -- exact hooks fired, decisions, durations
  compaction_diff_json TEXT,             -- what was pinned vs dropped/summarized
  pinned_state_json TEXT NOT NULL,
  UNIQUE(session_id, turn_index)
);

-- 5. Evolution & Self-Growth Candidates
CREATE TABLE evolution_candidates (
  candidate_id TEXT PRIMARY KEY,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  mode TEXT NOT NULL CHECK (mode IN ('repair_optimize', 'organic_growth', 'homeostasis_prune')),              -- repair_optimize | organic_growth | homeostasis_prune
  cluster_id TEXT NOT NULL,
  artifact_id TEXT NOT NULL,
  organ_kind TEXT,                 -- skill_hook | tokenizer | toolpack | automation | gateway | backend | surface | memory_context
  artifact_type TEXT NOT NULL,
  trust_ring TEXT NOT NULL CHECK (trust_ring IN ('ring_1', 'ring_2a', 'ring_2b')),        -- ring_1 | ring_2a | ring_2b
  baseline_sha256 TEXT,
  candidate_sha256 TEXT NOT NULL,
  eval_receipt_sha256 TEXT,
  conformance_receipt_sha256 TEXT,
  critic_verdict TEXT,
  approval_id TEXT,
  bundle_path TEXT,
  status TEXT NOT NULL CHECK (status IN ('staged', 'evaluating', 'shadow', 'canary', 'awaiting_approval', 'approved', 'promoted', 'rejected', 'undecided', 'rolled_back')),            -- staged | evaluating | shadow | canary | awaiting_approval | approved | promoted | rejected | undecided | rolled_back
  summary_json TEXT NOT NULL
);

-- 6. Organ Homeostasis Metrics
CREATE TABLE organ_metrics (
  organ_id TEXT PRIMARY KEY,
  organ_kind TEXT NOT NULL,
  provenance TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('active', 'lazy', 'stale', 'archived', 'disabled')),             -- active | lazy | stale | archived | disabled
  pinned INTEGER NOT NULL DEFAULT 0,
  invocations_30d INTEGER NOT NULL DEFAULT 0,
  errors_30d INTEGER NOT NULL DEFAULT 0,
  avg_prompt_tokens INTEGER NOT NULL DEFAULT 0,
  avg_wall_ms INTEGER NOT NULL DEFAULT 0,
  last_used_utc TEXT,
  installed_sha256 TEXT NOT NULL
);

-- 7. Durable Outbox (Memory Writes, WhatsApp Delivery & Webhooks)
CREATE TABLE durable_outbox (
  outbox_id TEXT PRIMARY KEY,
  target TEXT NOT NULL,
  idempotency_key TEXT NOT NULL UNIQUE,
  payload_json TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_retry_utc TEXT NOT NULL,
  last_error TEXT,
  status TEXT NOT NULL CHECK (status IN ('pending', 'acked', 'unknown', 'dead_letter'))             -- pending | acked | unknown | dead_letter
);

-- 8. Cron Jobs & Execution Ledger
CREATE TABLE cron_jobs (
  job_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE,
  trigger_json TEXT NOT NULL,      -- CronTrigger (contract CronJob); replaces Appendix A schedule_expr
  timezone TEXT NOT NULL,
  origin_kind TEXT NOT NULL CHECK (origin_kind IN ('human', 'grown_blueprint')),       -- human | grown_blueprint
  blueprint_sha256 TEXT NOT NULL,
  delivery_channel TEXT,
  quiet_hours_json TEXT,
  missed_run_policy TEXT NOT NULL CHECK (missed_run_policy IN ('skip', 'run_once', 'run_all')),  -- missing from Appendix A
  permissions_json TEXT NOT NULL,  -- PermissionGrant list (contract CronJob), missing from Appendix A
  enabled INTEGER NOT NULL DEFAULT 1,
  last_run_utc TEXT,
  next_run_utc TEXT,
  consecutive_failures INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE cron_executions (
  exec_id TEXT PRIMARY KEY,
  job_id TEXT NOT NULL REFERENCES cron_jobs(job_id),
  scheduled_utc TEXT NOT NULL,
  lease_epoch INTEGER NOT NULL DEFAULT 0,
  started_utc TEXT NOT NULL,
  finished_utc TEXT,
  status TEXT NOT NULL,
  tokens_used INTEGER,             -- null while it is unknown, never 0
  delivery_status TEXT,
  summary_json TEXT NOT NULL,
  UNIQUE(job_id, scheduled_utc)    -- one logical run per scheduled moment
);

-- 9. Memory Index (rebuildable from the Markdown vault)
-- FTS tables hold normalized search text (Appendix H7), never the original.
-- SQLite does not remove Greek accents by itself.
CREATE TABLE memory_notes (
  note_id TEXT PRIMARY KEY,
  rel_path TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  layer TEXT NOT NULL,
  title TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  valid_from TEXT NOT NULL,
  valid_to TEXT,
  expired_reason TEXT,
  pinned INTEGER NOT NULL DEFAULT 0,
  ai_visible INTEGER NOT NULL DEFAULT 1,
  probation INTEGER NOT NULL DEFAULT 0,
  tags_json TEXT NOT NULL,
  origin_id TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  replaced_by TEXT,
  updated_at TEXT NOT NULL
);

CREATE VIRTUAL TABLE memory_fts USING fts5(
  note_id UNINDEXED,
  project_id UNINDEXED,
  layer UNINDEXED,
  title,
  body,
  tags,
  exact_terms,                     -- identifiers, paths and codes, unchanged except case
  body_original UNINDEXED,         -- the body as written: never matched, and the passage of a hit is cut from it
  tokenize='unicode61 remove_diacritics 2'
);

-- 10. Idempotent Compaction Handoffs
CREATE TABLE compaction_handoffs (
  handoff_id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  repo_root TEXT NOT NULL,
  git_branch TEXT,
  session_id TEXT NOT NULL,
  compaction_epoch INTEGER NOT NULL,
  active_contract_json TEXT,
  open_acs_json TEXT,
  pinned_state_json TEXT NOT NULL,
  summary_md TEXT NOT NULL,
  created_at TEXT NOT NULL,
  UNIQUE(session_id, compaction_epoch) -- exactly one handoff per compaction
);

-- 11. Session Tree & Search (one row per entry; a branch is a path of parents)
CREATE TABLE session_entries (
  entry_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  parent_entry_id TEXT REFERENCES session_entries(entry_id),
  turn_index INTEGER NOT NULL,
  role TEXT NOT NULL,              -- user | assistant | tool | summary | steer
  content_sha256 TEXT NOT NULL,    -- body lives in the blob store
  created_at TEXT NOT NULL
);
CREATE INDEX idx_entries_session ON session_entries(session_id, turn_index);

CREATE VIRTUAL TABLE session_fts USING fts5(
  entry_id UNINDEXED,
  session_id UNINDEXED,
  project_id UNINDEXED,
  body,
  exact_terms,
  tokenize='unicode61 remove_diacritics 2'
);

-- 12. Model Profiles & Feature Flags
CREATE TABLE model_profiles (
  profile_id TEXT PRIMARY KEY,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('unverified', 'verified', 'retired')),            -- unverified | verified | retired
  settings_json TEXT NOT NULL,
  evidence_run_id TEXT,
  updated_at TEXT NOT NULL,
  UNIQUE(model_id, model_version, profile_id)
);

CREATE TABLE feature_flags (
  flag_id TEXT NOT NULL,
  model_id TEXT NOT NULL,          -- '*' for every model
  value_json TEXT NOT NULL,        -- FlagValue (contract FeatureFlag), canonical JSON
  default_value_json TEXT NOT NULL, -- FlagValue: the contract's default, missing from Appendix A
  proven_benefit INTEGER NOT NULL DEFAULT 0,
  evidence_run_id TEXT,
  times_fired_30d INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (flag_id, model_id)
);

-- 13. Arena
CREATE TABLE experiments (         -- registered before the first run
  experiment_id TEXT PRIMARY KEY,
  hypothesis TEXT NOT NULL,
  primary_outcome TEXT NOT NULL,
  margin REAL NOT NULL,
  max_attempts INTEGER NOT NULL,
  stopping_rule TEXT NOT NULL,
  scorer_sha256 TEXT NOT NULL,
  registered_utc TEXT NOT NULL,
  verdict TEXT                     -- better | worse | undecided
);

CREATE TABLE validation_queries (  -- every look at private tasks is counted
  query_id INTEGER PRIMARY KEY AUTOINCREMENT,
  experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
  split TEXT NOT NULL CHECK (split IN ('private_validation', 'sealed_confirmation')),             -- private_validation | sealed_confirmation
  candidate_sha256 TEXT NOT NULL,
  asked_utc TEXT NOT NULL
);

CREATE TABLE arena_runs (
  arena_run_id TEXT PRIMARY KEY,
  experiment_id TEXT REFERENCES experiments(experiment_id),
  purpose TEXT NOT NULL CHECK (purpose IN ('baseline', 'noise', 'candidate', 'drift', 'release')),           -- baseline | noise | candidate | drift | release
  arm TEXT NOT NULL,               -- harness and version
  model_id TEXT NOT NULL,
  suite_id TEXT NOT NULL,
  suite_sha256 TEXT NOT NULL,
  settings_json TEXT NOT NULL,     -- the run's settings object (contract ArenaRun), missing from Appendix A
  cache_state TEXT NOT NULL CHECK (cache_state IN ('cold', 'warm', 'unknown')),  -- missing from Appendix A
  started_utc TEXT NOT NULL,
  finished_utc TEXT,
  report_json TEXT
);

CREATE TABLE arena_results (
  arena_run_id TEXT NOT NULL REFERENCES arena_runs(arena_run_id),
  task_id TEXT NOT NULL,
  repetition INTEGER NOT NULL,
  attempt INTEGER NOT NULL CHECK (attempt >= 1),  -- its number in the run (decision D14); missing from Appendix A
  outcome TEXT NOT NULL CHECK (outcome IN ('solved', 'failed', 'timeout', 'crashed')),           -- solved | failed | timeout | crashed
  isolation TEXT,                  -- the wall around the judged code; null when none ran (D14); missing from Appendix A
  cost_usd REAL,
  cost_source TEXT,                -- contract Usage; missing from Appendix A
  input_uncached_tokens INTEGER,
  input_cached_tokens INTEGER,
  cache_write_tokens INTEGER,      -- part of the uncached input (D14); missing from Appendix A
  output_tokens INTEGER,
  reasoning_tokens INTEGER,        -- contract Usage; missing from Appendix A
  turns INTEGER,
  tool_errors INTEGER,
  wall_ms INTEGER,
  evidence_sha256 TEXT NOT NULL,
  PRIMARY KEY (arena_run_id, task_id, repetition, attempt),
  UNIQUE (arena_run_id, attempt)
);

-- 14. Self-Upgrade: Contracts, Canary, Economics & Ideas
CREATE TABLE change_contracts (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  weakness TEXT NOT NULL,
  expected_fixes_json TEXT NOT NULL,
  expected_risks_json TEXT NOT NULL,
  expected_cost_delta REAL,
  expected_time_delta REAL,
  undo_json TEXT NOT NULL,
  result_json TEXT                 -- prediction compared with reality
);

CREATE TABLE canary_state (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  share REAL NOT NULL,             -- share of new sessions, 0 to 1
  started_utc TEXT NOT NULL,
  sessions_old INTEGER NOT NULL DEFAULT 0,
  sessions_new INTEGER NOT NULL DEFAULT 0,
  pilot_project_id TEXT,
  verdict TEXT                     -- keep | roll_back | undecided
);

CREATE TABLE evolution_economics (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  trial_cost_usd REAL NOT NULL,
  expected_saving_30d_usd REAL,
  measured_saving_30d_usd REAL,
  exempt_reason TEXT               -- safety | correctness
);

CREATE TABLE idea_cards (
  idea_id TEXT PRIMARY KEY,
  source_url TEXT NOT NULL,
  source_version TEXT,
  license TEXT,
  summary TEXT NOT NULL,           -- untrusted text
  state TEXT NOT NULL CHECK (state IN ('new', 'testing', 'adopted', 'rejected')),             -- new | testing | adopted | rejected
  reason TEXT,
  created_at TEXT NOT NULL
);

-- 15. Runs, Commands, Effects & Budgets
CREATE TABLE runs (
  run_id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  parent_run_id TEXT REFERENCES runs(run_id),
  project_id TEXT,
  base_revision TEXT,
  contract_json TEXT NOT NULL,     -- task contract (Appendix H1)
  contract_revision INTEGER NOT NULL DEFAULT 1,
  state TEXT NOT NULL CHECK (state IN ('accepted', 'queued', 'running', 'verifying', 'waiting_input', 'waiting_approval', 'paused', 'reconciling', 'succeeded', 'failed', 'cancelled', 'budget_exhausted')),             -- accepted | queued | running | verifying | waiting_input | waiting_approval | paused | reconciling | succeeded | failed | cancelled | budget_exhausted
  state_reason TEXT,
  last_seq INTEGER NOT NULL DEFAULT 0,
  lease_epoch INTEGER NOT NULL DEFAULT 0, -- an old worker loses its right to write
  deadline_utc TEXT,
  receipt_json TEXT,               -- written once
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- The command log (decision 0002, "Repeats"; not in Appendix A, which has run_commands for runs only). Every write with
-- a command ID keeps one row, in the same transaction as its change. The key is the principal, the project ('' when
-- the request names none) and the command ID; a repeat checks the method and the SHA-256 of the canonical request.
-- A store write keeps an 'intent' row before it acts and its answer after; a start finishes or reverts such a write
-- by the store's journal before it serves. Rows older than 30 days are pruned, longer than any client repeats.
CREATE TABLE commands (
  principal TEXT NOT NULL CHECK (length(principal) BETWEEN 1 AND 128),
  project_id TEXT NOT NULL DEFAULT '' CHECK (length(project_id) <= 128),
  command_id TEXT NOT NULL CHECK (length(command_id) BETWEEN 1 AND 128),
  method TEXT NOT NULL CHECK (length(method) BETWEEN 1 AND 128),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  status TEXT NOT NULL CHECK (status IN ('intent', 'done', 'review')),
  answer_json TEXT,
  decision_json TEXT,              -- what a start needs to finish or revert a store act (decision 0002)
  created_utc TEXT NOT NULL,
  PRIMARY KEY (principal, project_id, command_id),
  CHECK ((status = 'done') = (answer_json IS NOT NULL))
);
CREATE INDEX commands_created ON commands(created_utc);

CREATE TABLE effects (
  effect_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  approval_id TEXT UNIQUE REFERENCES pending_approvals(approval_id), -- one effect per approval
  kind TEXT NOT NULL,
  target TEXT NOT NULL,
  expected_before_sha256 TEXT,
  expected_after_sha256 TEXT,
  state TEXT NOT NULL CHECK (state IN ('prepared', 'dispatched', 'confirmed', 'unknown', 'reconciled')),             -- prepared | dispatched | confirmed | unknown | reconciled
  updated_at TEXT NOT NULL
);

CREATE TABLE budget_entries (
  entry_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  attempt INTEGER NOT NULL,
  provider_id TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('reserved', 'settled', 'uncertain', 'refunded')),              -- reserved | settled | uncertain | refunded
  tokens INTEGER,
  cost_usd REAL,                   -- NULL means unknown, not zero
  created_at TEXT NOT NULL
);

CREATE TABLE route_decisions (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step INTEGER NOT NULL,
  task_class TEXT NOT NULL,
  eligible_json TEXT NOT NULL,
  selected TEXT NOT NULL,
  reason TEXT NOT NULL,
  shadow_choice TEXT,              -- what a candidate rule would have done
  estimate_json TEXT,
  actual_json TEXT,
  PRIMARY KEY (run_id, step)
);

-- 4. Replayable Stream Event Log (Powers WebSocket/SSE Replay Ring Buffer)
CREATE TABLE stream_events (
  seq_id INTEGER PRIMARY KEY AUTOINCREMENT, -- storage order only
  session_id TEXT NOT NULL,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  run_seq INTEGER NOT NULL,        -- no gaps within a run
  ts_utc TEXT NOT NULL,
  event_type TEXT NOT NULL CHECK (event_type IN ('token_delta', 'tool_start', 'tool_result', 'diff_preview', 'approval_needed', 'status', 'done', 'error')),        -- token_delta | tool_start | tool_result | diff_preview | approval_needed | status | done | error
  payload_json TEXT NOT NULL,
  UNIQUE(run_id, run_seq)
);
CREATE INDEX idx_stream_session_seq ON stream_events(session_id, seq_id);

-- 16. Artifact Switches & Blobs
CREATE TABLE promotion_journal (
  journal_id TEXT PRIMARY KEY,
  artifact_id TEXT NOT NULL,
  candidate_id TEXT REFERENCES evolution_candidates(candidate_id),
  old_sha256 TEXT,
  new_sha256 TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('prepared', 'switched', 'finalized', 'reverted', 'needs_review')),             -- prepared | switched | finalized | reverted | needs_review
  updated_at TEXT NOT NULL
);

CREATE TABLE blobs (
  sha256 TEXT PRIMARY KEY,
  project_id TEXT,                 -- checked on every read, also by hash
  bytes INTEGER NOT NULL,
  retention_class TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE TABLE blob_refs (
  sha256 TEXT NOT NULL REFERENCES blobs(sha256),
  owner_kind TEXT NOT NULL CHECK (owner_kind IN ('run', 'snapshot', 'fork', 'artifact', 'evidence')),        -- run | snapshot | fork | artifact | evidence
  owner_id TEXT NOT NULL,
  PRIMARY KEY (sha256, owner_kind, owner_id)
);

-- 16b. Access to blob content, one row per project that may read it (decision 0002, "Blobs and projects").
-- blobs.project_id names the first project that stored the content; a read needs a row for the caller's project.
CREATE TABLE blob_access (
 sha256 TEXT NOT NULL REFERENCES blobs(sha256),
 project_id TEXT NOT NULL,
 stored_at TEXT NOT NULL,         -- the last time this project stored the content; a grant does not renew it
 PRIMARY KEY (sha256, project_id)
);
-- 17. Indexes for the lookups of the ledger modules (added to Appendix A).
CREATE UNIQUE INDEX idx_budget_attempt ON budget_entries(run_id, attempt);
CREATE INDEX idx_runs_parent ON runs(parent_run_id);
CREATE INDEX idx_runs_session ON runs(session_id);
CREATE INDEX idx_effects_run_state ON effects(run_id, state);
CREATE INDEX idx_approvals_status ON pending_approvals(status, expires_at_utc);
CREATE INDEX idx_approvals_run ON pending_approvals(run_id);
CREATE INDEX idx_outbox_due ON durable_outbox(status, next_retry_utc);
CREATE INDEX idx_telemetry_kind_ts ON telemetry_events(event_kind, ts_utc);
CREATE INDEX idx_spans_start ON otel_spans(start_ns);
CREATE INDEX idx_cron_exec_job ON cron_executions(job_id);
CREATE INDEX idx_entries_parent ON session_entries(parent_entry_id);
CREATE INDEX idx_memory_project ON memory_notes(project_id, layer);
CREATE INDEX idx_blobs_project ON blobs(project_id);
CREATE INDEX idx_arena_runs_experiment ON arena_runs(experiment_id);
CREATE INDEX idx_validation_experiment ON validation_queries(experiment_id, split);
CREATE INDEX idx_journal_state ON promotion_journal(state);
CREATE INDEX idx_candidates_status ON evolution_candidates(status);
CREATE INDEX idx_flags_model ON feature_flags(model_id);
