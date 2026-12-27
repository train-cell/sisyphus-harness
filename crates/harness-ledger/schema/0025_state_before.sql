-- The state that a part of the harness had before the one that it has now (chunk M7.4, plan §10.7). Without it nobody can say that a part
-- came back on a day: the table knew only since when it is as it is. NULL: it has had no other state, or an older program wrote its account.
ALTER TABLE organ_metrics ADD COLUMN state_before TEXT
  CHECK (state_before IN ('active', 'lazy', 'stale', 'archived', 'disabled'));
