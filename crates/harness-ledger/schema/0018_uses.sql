-- What the harness used in real work (plan §4 rule 6, §10.7).

-- How often a flag changed what a run did, by day. The figure of 30 days in `feature_flags` was never written; it is counted from here.
CREATE TABLE flag_uses (
  flag_id TEXT NOT NULL CHECK (length(flag_id) BETWEEN 1 AND 128),
  model_id TEXT NOT NULL CHECK (length(model_id) BETWEEN 1 AND 512),
  -- Days since 1970 in UTC.
  day INTEGER NOT NULL,
  times INTEGER NOT NULL CHECK (times > 0),
  PRIMARY KEY (flag_id, model_id, day)
) WITHOUT ROWID;
