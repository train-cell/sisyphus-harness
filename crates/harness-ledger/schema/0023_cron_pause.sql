-- Who paused a job, and when (chunk M6.5, row R35). Both are NULL for a job that runs, and for one that was paused before this was written down.
ALTER TABLE cron_jobs ADD COLUMN paused_utc TEXT;
ALTER TABLE cron_jobs ADD COLUMN paused_by TEXT CHECK (paused_by IN ('owner', 'program', 'failures'));
