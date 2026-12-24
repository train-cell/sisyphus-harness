-- The index of the memory vault (chunk M3.1). The Markdown files are the notes. These two tables are made from them and can be
-- made again at any time, so what they held is dropped here and read in again.
DROP TABLE memory_notes;
DROP TABLE memory_fts;

CREATE TABLE memory_notes (
  note_id TEXT PRIMARY KEY CHECK (length(note_id) BETWEEN 1 AND 128),
  fts_id INTEGER NOT NULL UNIQUE,  -- the row of memory_fts, which finds nothing by the ID of a note without reading everything
  rel_path TEXT NOT NULL UNIQUE,
  project_id TEXT NOT NULL,
  layer TEXT NOT NULL CHECK (layer IN ('working', 'episodic', 'semantic', 'procedural')),
  title TEXT NOT NULL,
  about TEXT,                      -- what the note answers, such as "port of the API"; two answers are a conflict
  about_key TEXT,                  -- the same, folded
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),  -- over everything that a person confirms
  source_sha256 TEXT NOT NULL CHECK (length(source_sha256) = 64),    -- over the file, to see that it changed
  analyzer TEXT NOT NULL,          -- the version of the folding rules
  valid_from TEXT NOT NULL,
  file_valid_to TEXT,              -- the end that the file itself names
  file_reason TEXT,
  replaces_json TEXT NOT NULL,     -- the notes that this one corrects
  derived_json TEXT NOT NULL,      -- the notes that this one was made from
  is_held INTEGER NOT NULL CHECK (is_held IN (0, 1)),  -- the file asks to wait for a person
  pinned INTEGER NOT NULL DEFAULT 0,
  ai_visible INTEGER NOT NULL DEFAULT 1,
  tags_json TEXT NOT NULL,
  origin_id TEXT NOT NULL,
  evidence_json TEXT NOT NULL,
  confidence REAL NOT NULL CHECK (confidence >= 0 AND confidence <= 1),
  rejected_reason TEXT,
  -- What follows from the decisions and from the other notes of the project. Only memory::settle writes these four.
  probation INTEGER NOT NULL DEFAULT 1,
  valid_to TEXT,
  expired_reason TEXT,
  replaced_by TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX idx_memory_project ON memory_notes(project_id, layer);
CREATE INDEX idx_memory_about ON memory_notes(project_id, about_key);

CREATE VIRTUAL TABLE memory_fts USING fts5(
  note_id UNINDEXED,
  project_id UNINDEXED,
  layer UNINDEXED,
  title,
  body,
  tags,
  exact_terms,                     -- identifiers, paths and codes, unchanged except case
  body_original UNINDEXED,         -- the body as written: never matched, and the passage of a hit is cut from it
  tokenize='unicode61 remove_diacritics 2'
);
-- A forgotten note leaves no words behind in the index.
INSERT INTO memory_fts (memory_fts, rank) VALUES ('secure-delete', 1);

-- What was decided about a claim. These rows are no index: they outlive a rebuild, and they name the claim by its digest, so
-- another text, layer or project is another claim and waits again. The latest row counts. The note is named only so that a forget
-- finds the decisions about its earlier texts.
CREATE TABLE memory_decisions (
  decision_id INTEGER PRIMARY KEY,
  project_id TEXT NOT NULL,
  content_sha256 TEXT NOT NULL CHECK (length(content_sha256) = 64),
  note_id TEXT NOT NULL,
  decision TEXT NOT NULL CHECK (decision IN ('confirmed', 'rejected')),
  decided_by TEXT NOT NULL CHECK (decided_by IN ('owner', 'system', 'sessions')),
  sessions_json TEXT NOT NULL,     -- the sessions in which the claim was seen, when they decided
  decided_at TEXT NOT NULL
);
CREATE INDEX idx_memory_decisions ON memory_decisions(project_id, content_sha256);
CREATE INDEX idx_memory_decisions_note ON memory_decisions(note_id);
CREATE TRIGGER memory_decisions_stay BEFORE UPDATE ON memory_decisions
BEGIN SELECT RAISE(ABORT, 'a decision about a note never changes'); END;
