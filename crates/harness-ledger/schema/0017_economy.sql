-- Whether the changes of the harness pay for themselves (chunk M4.7, plan §10.5).

-- The newest event of all when a change went out of use, or its canary ended. What came later owes it nothing.
ALTER TABLE rollouts ADD COLUMN ended_through INTEGER;

-- While one of these has no end, the harness begins no trial by itself. The owner ends it, or a month that has saved more than it cost.
CREATE TABLE economy_pauses (
  pause_number INTEGER PRIMARY KEY AUTOINCREMENT,
  began_at TEXT NOT NULL,
  -- The month that was judged, with its numbers.
  month_json TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT CHECK (ended_by IN ('owner', 'paid')),
  CHECK ((ended_at IS NULL) = (ended_by IS NULL))
);
CREATE UNIQUE INDEX idx_economy_pauses_open ON economy_pauses((ended_at IS NULL)) WHERE ended_at IS NULL;

-- The owner wants one trial for this case, also during a pause. The trial takes the row away.
CREATE TABLE wished_trials (
  cluster_id TEXT PRIMARY KEY CHECK (length(cluster_id) BETWEEN 1 AND 128),
  wished_at TEXT NOT NULL
);
