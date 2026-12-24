-- A run that a person asks for, and the one execution of a job that runs (chunk M6.1, rows R22 and R27).

-- When a person asked for a run now. A run that begins clears it, so a yes is not lost while the job waits, runs or sleeps.
ALTER TABLE cron_jobs ADD COLUMN asked_utc TEXT;

-- The history of a job is never pruned, and every start asks whether the job runs. Only that one row is in here. The moment is in the index
-- too, because the history is asked for in its order, and SQLite would otherwise read all of it.
CREATE INDEX idx_cron_exec_running ON cron_executions(job_id, scheduled_utc) WHERE status = 'running';
