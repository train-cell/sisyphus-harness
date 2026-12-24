-- The gate of a change (chunk M4.3, plan §10.3, §11.3, §11.4, H11).

-- The change that an experiment is the trial of. A change has one trial for good, so nobody can try until the numbers are good by chance.
-- NULL for an experiment of the arena that is about no change.
ALTER TABLE experiments ADD COLUMN candidate_id TEXT REFERENCES evolution_candidates(candidate_id);
CREATE UNIQUE INDEX idx_experiment_candidate ON experiments(candidate_id) WHERE candidate_id IS NOT NULL;

-- Which batch of unseen tasks a look was at. A look is counted over all experiments. NULL only in rows from before this migration.
ALTER TABLE validation_queries ADD COLUMN suite_sha256 TEXT;
CREATE INDEX idx_validation_batch ON validation_queries(split, suite_sha256);
CREATE INDEX idx_validation_candidate ON validation_queries(split, candidate_sha256);

-- The digest of the journal of a run, once it has ended. What the gate reads later has to be exactly that.
ALTER TABLE arena_runs ADD COLUMN journal_sha256 TEXT;

-- When the ledger heard of a run, by its own clock. `started_utc` is what the run says itself. NULL only in rows from before this migration.
ALTER TABLE arena_runs ADD COLUMN told_utc TEXT;

-- 1 when a trial was over before the gate had its last word, for a reason that is not about the change. The same change may come again.
ALTER TABLE evolution_candidates ADD COLUMN is_untried INTEGER NOT NULL DEFAULT 0 CHECK (is_untried IN (0, 1));

-- Every word that the gate has said, in its order. The newest one about a candidate counts.
CREATE TABLE gate_decisions (
  decision_number INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  decision_json TEXT NOT NULL,       -- contract GateDecision
  decision_sha256 TEXT NOT NULL CHECK (length(decision_sha256) = 64),
  decided_at TEXT NOT NULL
);
CREATE INDEX idx_gate_candidate ON gate_decisions(candidate_id, decision_number);

-- What the critic was asked, once for each trial. A no belongs to the version that it was said about, whatever trial it was asked in. The
-- letter under which it sees the new version was drawn by the kernel, and nobody hears it before the critic has answered.
CREATE TABLE critic_questions (
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  experiment_id TEXT NOT NULL REFERENCES experiments(experiment_id),
  candidate_sha256 TEXT NOT NULL,
  new_is TEXT NOT NULL CHECK (new_is IN ('A', 'B')),
  question_sha256 TEXT NOT NULL CHECK (length(question_sha256) = 64),
  -- The runs that were there before it. An older one cannot be an answer.
  runs_before INTEGER NOT NULL,
  asked_at TEXT NOT NULL,
  PRIMARY KEY (candidate_id, experiment_id)
);
CREATE INDEX idx_critic_version ON critic_questions(candidate_sha256);
