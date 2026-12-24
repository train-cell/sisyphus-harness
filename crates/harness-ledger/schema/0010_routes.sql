-- What the router has decided, as the contract RouteDecision has it (chunk M2.2). No build has written this table before, so it is
-- made again with the members by which outcomes are counted. The use of the run is not here, because its receipt has it.
DROP TABLE route_decisions;

CREATE TABLE route_decisions (
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  step INTEGER NOT NULL CHECK (step >= 0),
  task_class TEXT NOT NULL,
  language TEXT,
  project_type TEXT,
  policy TEXT,
  -- The chosen route.
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_revision TEXT NOT NULL,
  decision_json TEXT NOT NULL,
  decided_utc TEXT NOT NULL,
  PRIMARY KEY (run_id, step)
);
CREATE INDEX idx_routes_time ON route_decisions(decided_utc);

-- The turn of the run to which an attempt belongs, for the limit of a turn. NULL: nobody said it, and the attempt stands alone.
ALTER TABLE budget_entries ADD COLUMN turn INTEGER CHECK (turn IS NULL OR turn >= 0);
CREATE INDEX idx_budget_day ON budget_entries(day_utc);
-- The model that the attempt asks. NULL: nobody said it, and then no request leaves through the kernel for this reservation.
ALTER TABLE budget_entries ADD COLUMN model_id TEXT;
-- When the kernel sent the one request that this reservation pays for. It is written before the request leaves.
ALTER TABLE budget_entries ADD COLUMN sent_utc TEXT;
