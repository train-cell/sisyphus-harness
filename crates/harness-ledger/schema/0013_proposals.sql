-- What a proposal of the self-upgrade engine needs beyond its candidate (chunk M4.2, plan §10.1 steps 3, 4 and 11, §10.5, §10.6).

-- The trial that the limits have admitted for it. One trial gives one candidate.
ALTER TABLE evolution_candidates ADD COLUMN trial_id TEXT REFERENCES trials(trial_id);
-- The digest of the new content as a person reads it, by which the same change is known again.
ALTER TABLE evolution_candidates ADD COLUMN change_key TEXT;
-- The exact models that wrote a part of it. An empty list: no model did.
ALTER TABLE evolution_candidates ADD COLUMN authors_json TEXT;
-- Why it was rejected.
ALTER TABLE evolution_candidates ADD COLUMN reason TEXT;
CREATE UNIQUE INDEX idx_candidates_trial ON evolution_candidates(trial_id);
-- One artifact has one open change at most.
CREATE UNIQUE INDEX idx_candidates_open ON evolution_candidates(artifact_id COLLATE NOCASE)
  WHERE status IN ('staged', 'evaluating', 'shadow', 'canary', 'awaiting_approval', 'approved');
CREATE INDEX idx_candidates_change ON evolution_candidates(change_key);
-- The name of a case in other letters is the same case.
CREATE INDEX idx_trials_case ON trials(cluster_id COLLATE NOCASE);

-- The one change, in plain words. NULL only in rows from before this migration.
ALTER TABLE change_contracts ADD COLUMN change_text TEXT;

-- Dollars, tokens and minutes of a person stand side by side. NULL is unknown, never zero. No build has written this table before, so it
-- is made again.
DROP TABLE evolution_economics;
CREATE TABLE evolution_economics (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  trial_cost_usd REAL CHECK (trial_cost_usd >= 0),
  expected_saving_30d_usd REAL,
  measured_saving_30d_usd REAL,
  trial_cost_tokens INTEGER CHECK (trial_cost_tokens >= 0),
  expected_saving_30d_tokens INTEGER,
  measured_saving_30d_tokens INTEGER,
  trial_cost_minutes REAL CHECK (trial_cost_minutes >= 0),
  expected_saving_30d_minutes REAL,
  measured_saving_30d_minutes REAL,
  exempt_reason TEXT CHECK (exempt_reason IN ('safety', 'correctness'))               -- safety | correctness
);
