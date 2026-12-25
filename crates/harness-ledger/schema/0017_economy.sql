-- Whether the changes of the harness pay for themselves (chunk M4.7, plan §10.5).

-- The newest event of all when a change went out of use, or its canary ended. What came later owes it nothing.
ALTER TABLE rollouts ADD COLUMN ended_through INTEGER;

-- While one of these has no end, the harness begins no trial by itself. The owner ends it, or two months that have paid for themselves.
CREATE TABLE economy_pauses (
  pause_number INTEGER PRIMARY KEY AUTOINCREMENT,
  began_at TEXT NOT NULL,
  -- The month that was judged, with its numbers.
  month_json TEXT NOT NULL,
  ended_at TEXT,
  ended_by TEXT CHECK (ended_by IN ('owner', 'paid')),
  -- The newest request and the newest event at the word of the owner. What was up to there does not count again. A time would not do: when the
  -- clock was years ahead, nothing would count for years.
  entries_through INTEGER,
  events_through INTEGER,
  CHECK ((ended_at IS NULL) = (ended_by IS NULL)),
  CHECK ((ended_by IS 'owner') = (entries_through IS NOT NULL AND events_through IS NOT NULL))
);
CREATE UNIQUE INDEX idx_economy_pauses_open ON economy_pauses((ended_at IS NULL)) WHERE ended_at IS NULL;

-- Requests with a number of tokens that is none, so that whoever names them need not read all requests.
CREATE INDEX idx_budget_unread ON budget_entries(run_id) WHERE typeof(tokens) != 'integer' OR tokens < 0;

-- The owner wants one trial for this case, also during a pause. The trial takes the row away. The trials of a case are counted whatever its
-- letters are, so its word is found the same way.
CREATE TABLE wished_trials (
  cluster_id TEXT PRIMARY KEY COLLATE NOCASE CHECK (length(cluster_id) BETWEEN 1 AND 128),
  wished_at TEXT NOT NULL
);
