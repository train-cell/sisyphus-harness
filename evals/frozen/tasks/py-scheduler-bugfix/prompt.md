A job that is due exactly every_minutes after its last run should run now. is_due in scheduler/core.py uses a strict comparison, so a job runs one minute late. Fix it in that file only.
