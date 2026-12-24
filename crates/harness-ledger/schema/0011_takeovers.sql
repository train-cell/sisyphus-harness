-- A run that took its task over from the failed run above it (chunk M2.3, decision D32). Every other run below a run is a helper of that one.
ALTER TABLE runs ADD COLUMN takes_over INTEGER NOT NULL DEFAULT 0 CHECK (takes_over IN (0, 1));
-- What has failed is taken over once.
CREATE UNIQUE INDEX idx_runs_takeover ON runs(parent_run_id) WHERE takes_over = 1;
