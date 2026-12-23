-- The account of each organ (chunk M3.4). No build has written this table before, so it is made again with the moment from which
-- an organ has its state: what was never used is old only from there.
DROP TABLE organ_metrics;

CREATE TABLE organ_metrics (
  organ_id TEXT PRIMARY KEY CHECK (length(organ_id) BETWEEN 1 AND 128),
  organ_kind TEXT NOT NULL CHECK (organ_kind IN ('skill_hook', 'tokenizer', 'toolpack', 'automation', 'gateway', 'backend', 'surface', 'memory_context')),
  provenance TEXT NOT NULL CHECK (provenance IN ('human', 'harness', 'imported', 'upstream')),
  state TEXT NOT NULL CHECK (state IN ('active', 'lazy', 'stale', 'archived', 'disabled')),
  state_since_utc TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0 CHECK (pinned IN (0, 1)),
  invocations_30d INTEGER NOT NULL DEFAULT 0 CHECK (invocations_30d >= 0),
  errors_30d INTEGER NOT NULL DEFAULT 0 CHECK (errors_30d >= 0),
  avg_prompt_tokens INTEGER NOT NULL DEFAULT 0 CHECK (avg_prompt_tokens >= 0),
  avg_wall_ms INTEGER NOT NULL DEFAULT 0 CHECK (avg_wall_ms >= 0),
  last_used_utc TEXT,
  installed_sha256 TEXT NOT NULL CHECK (length(installed_sha256) = 64)
);
