-- The way of an accepted change into use, and the brake (chunk M4.4, plan §10.1 steps 8 to 11, §10.4, Appendix J4).

-- Made with the key of the kernel, so nobody else can write down that the gate has said something. A word without it is none.
ALTER TABLE gate_decisions ADD COLUMN decision_mark TEXT;

-- One row for each candidate that the gate has accepted, or that is a lesson of a person, from its first step on.
CREATE TABLE rollouts (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  -- Who says the last word: the harness alone, or the owner.
  decided_by TEXT NOT NULL CHECK (decided_by IN ('automatic', 'owner')),
  -- The word of the gate that it goes on. NULL for a lesson of a person, which the gate never sees.
  decision_sha256 TEXT CHECK (decision_sha256 IS NULL OR length(decision_sha256) = 64),
  -- The lowest level of all models that wrote a part of it: when it began, and then when it came into use. 2 when no model did.
  level INTEGER NOT NULL CHECK (level IN (0, 1, 2)),
  pilot_project_id TEXT,
  approved_at TEXT,
  -- Made with the key of the kernel, so nobody else can write down that the owner has said yes.
  approval_mark TEXT,
  shadow_at TEXT,
  canary_at TEXT,
  -- The sessions that were there before the canary. An older one takes no part in it.
  sessions_before INTEGER,
  promoted_at TEXT,
  -- The sessions that were there when it came into use. They go on with the version that they have (plan §4 rule 1).
  sessions_there INTEGER,
  -- What the last look at the sessions has shown, as numbers, and the newest event of all that it knew.
  look_json TEXT,
  looked_through INTEGER
);

-- Why somebody takes a change back, written before another version is put in its place. It belongs to that one switch: when the program is
-- stopped in between, the change stays in use, and whoever takes it back later has a reason of their own.
CREATE TABLE undos (
  candidate_id TEXT PRIMARY KEY REFERENCES evolution_candidates(candidate_id),
  -- The version that comes back. The digest of an empty list when the part goes away.
  to_sha256 TEXT NOT NULL CHECK (length(to_sha256) = 64),
  reason TEXT NOT NULL,
  -- It goes only because that change goes, which came before it.
  goes_with TEXT REFERENCES evolution_candidates(candidate_id)
);

-- Which version a session has while a change is in its canary. It is decided once for each session and does not change.
CREATE TABLE session_versions (
  session_id TEXT NOT NULL REFERENCES sessions(session_id),
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  arm TEXT NOT NULL CHECK (arm IN ('old', 'new')),
  decided_at TEXT NOT NULL,
  PRIMARY KEY (session_id, candidate_id)
);
CREATE INDEX idx_session_versions_candidate ON session_versions(candidate_id, session_id);

-- What the new version would have chosen while the old one did the work. Codes and numbers, never words of a conversation.
CREATE TABLE shadow_choices (
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  run_id TEXT NOT NULL REFERENCES runs(run_id),
  what TEXT NOT NULL,
  old_choice TEXT NOT NULL,
  new_choice TEXT NOT NULL,
  noted_at TEXT NOT NULL,
  PRIMARY KEY (candidate_id, run_id, what)
);

-- How changes have ended, in their order. A clock that somebody sets back changes nothing in it.
CREATE TABLE change_ends (
  end_number INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  -- 'undone' went together with a change before it, and 'taught' is a lesson of a person. Both count for nobody.
  outcome TEXT NOT NULL CHECK (outcome IN ('promoted', 'failed', 'undone', 'taught')),
  ended_at TEXT NOT NULL
);
CREATE INDEX idx_change_ends_candidate ON change_ends(candidate_id);

-- Who may go on after too many failed changes. Without a model it is everybody.
CREATE TABLE brake_releases (
  release_number INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT,
  model_id TEXT,
  -- The newest end at that moment. What comes later counts again.
  through INTEGER NOT NULL,
  why TEXT NOT NULL CHECK (why IN ('owner', 'measured')),
  released_at TEXT NOT NULL,
  CHECK ((provider_id IS NULL) = (model_id IS NULL))
);

-- States of all live parts that have passed the full suites, or that were there before the first change.
CREATE TABLE good_states (
  state_number INTEGER PRIMARY KEY AUTOINCREMENT,
  state_id TEXT NOT NULL UNIQUE,
  why TEXT NOT NULL CHECK (why IN ('first', 'drift_check', 'owner')),
  items_json TEXT NOT NULL,          -- artifact ID -> digest of its live version
  items_sha256 TEXT NOT NULL CHECK (length(items_sha256) = 64),
  -- The newest end that this state contains.
  through INTEGER NOT NULL,
  experiment_id TEXT,
  made_at TEXT NOT NULL
);

-- How the live parts compared with a good state. The same two states are compared once: whoever could do it until it says yes would get a yes
-- by luck.
CREATE TABLE drift_checks (
  state_id TEXT NOT NULL REFERENCES good_states(state_id),
  live_sha256 TEXT NOT NULL CHECK (length(live_sha256) = 64),
  experiment_id TEXT NOT NULL,
  verdict TEXT NOT NULL CHECK (verdict IN ('fine', 'worse', 'undecided')),
  code TEXT NOT NULL,
  -- For the owner, in English, and the difference in success. Below zero is worse.
  reason TEXT NOT NULL,
  difference REAL,
  decided_at TEXT NOT NULL,
  PRIMARY KEY (state_id, live_sha256)
);

-- The way back to one of them, written before the first part moves.
CREATE TABLE restores (
  restore_id TEXT PRIMARY KEY,
  state_id TEXT NOT NULL REFERENCES good_states(state_id),
  why TEXT NOT NULL CHECK (why IN ('owner', 'drift_check')),
  plan_json TEXT NOT NULL,
  result_json TEXT,
  begun_at TEXT NOT NULL,
  ended_at TEXT
);
