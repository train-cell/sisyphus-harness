-- Jobs (chunk M1.8, plan §7.6 "Background jobs"): a command that goes on when the turn that began it is over. The command itself is in
-- its effect and in the command log of its run. The end of a job is told to its session once: the message is written in the same
-- transaction that ends the row.
CREATE TABLE jobs (
  job_id TEXT PRIMARY KEY,
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  project_id TEXT NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL CHECK (state IN ('running', 'ended', 'lost')),
  -- How it ended: {"end", "code", "duration_ms"}. NULL while it runs, and when it was lost.
  end_json TEXT,
  -- Its output so far, without stored secrets: [{"sha256", "bytes"}], in order.
  log_json TEXT NOT NULL DEFAULT '[]',
  effect_id TEXT NOT NULL,
  started_at TEXT NOT NULL,
  ended_at TEXT,
  CHECK ((state = 'running') = (ended_at IS NULL)),
  CHECK ((state = 'ended') = (end_json IS NOT NULL))
);
CREATE INDEX idx_jobs_session ON jobs(session_id);
CREATE INDEX idx_jobs_open ON jobs(state) WHERE state = 'running';
