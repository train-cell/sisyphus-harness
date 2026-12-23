-- Sealed approvals and trials (chunk M1.2). Appendix A has the table pending_approvals, which people and runs read. The
-- seal of an approval covers every member of its contract, so the record is kept here exactly as it was sealed.
CREATE TABLE sealed_approvals (
  approval_id TEXT PRIMARY KEY REFERENCES pending_approvals(approval_id),
  record_json TEXT NOT NULL,
  decision_revision INTEGER NOT NULL CHECK (decision_revision >= 0)
);

-- Wrong short codes, for the limit of tries. Only the last minutes are kept.
CREATE TABLE approval_tries (
  principal TEXT NOT NULL CHECK (length(principal) BETWEEN 1 AND 128),
  at_ms INTEGER NOT NULL
);
CREATE INDEX idx_approval_tries ON approval_tries(principal, at_ms);

-- One row. The count grows with every change of an approval, and state/approvals.mark holds the same count outside of this
-- file. A ledger that is behind its mark, or that is another file, came from a backup.
CREATE TABLE approval_mark (
  only_row INTEGER PRIMARY KEY CHECK (only_row = 1),
  lineage TEXT NOT NULL CHECK (length(lineage) = 32),
  changes INTEGER NOT NULL CHECK (changes >= 0)
);
INSERT INTO approval_mark (only_row, lineage, changes) VALUES (1, lower(hex(randomblob(16))), 0);

-- Every experiment on a part of the harness, written before it begins. The limits of plan 10.6 count these rows.
CREATE TABLE trials (
  trial_id TEXT PRIMARY KEY,
  cluster_id TEXT NOT NULL CHECK (length(cluster_id) BETWEEN 1 AND 128),
  artifact_id TEXT NOT NULL CHECK (length(artifact_id) BETWEEN 1 AND 128) COLLATE NOCASE,
  part TEXT NOT NULL CHECK (part IN ('evolution', 'growth')),
  origin_id TEXT NOT NULL,
  begun_at_ms INTEGER NOT NULL
);
CREATE INDEX idx_trials_cluster ON trials(cluster_id);
CREATE INDEX idx_trials_artifact ON trials(artifact_id, begun_at_ms);
CREATE INDEX idx_trials_time ON trials(begun_at_ms);
