-- The runs that the observer of the self-upgrade engine has read (chunk M4.1, plan §10.1 step 1). The highest place is where it goes on,
-- so nothing is read twice and nothing is left out after a stop. Everything here points at other rows: no word of a run is copied, and
-- no digest of one.
CREATE TABLE observed_runs (
  seq INTEGER PRIMARY KEY,         -- the seq_id of the event with which the run ended
  run_id TEXT NOT NULL UNIQUE REFERENCES runs(run_id),
  project_id TEXT,
  -- The first observed run of the project that was asked for the same thing. The run itself when it is the first one, and NULL for a
  -- follow-up: what `go on` asks for depends on the conversation.
  request_of TEXT,
  -- The first observed run of the project that took the same steps. NULL when this one took too few to be a way of working.
  work_of TEXT,
  work_steps INTEGER NOT NULL DEFAULT 0 CHECK (work_steps >= 0)
);
CREATE INDEX idx_observed_project ON observed_runs(project_id, seq);
