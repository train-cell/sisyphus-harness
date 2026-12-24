-- The kernel holds the measurement of a model (chunk M4.2, decision 0002 "What a model may do").

-- One row from the moment when a measurement begins. Without a receipt it still goes on, or it was broken off. Neither gives a right.
CREATE TABLE ability_exams (
  exam_number INTEGER PRIMARY KEY AUTOINCREMENT,
  exam_id TEXT NOT NULL UNIQUE,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  -- Null when the server named none. Then nobody knows which version it was, and the row speaks about every one.
  model_revision TEXT,
  quantization TEXT,
  began_at TEXT NOT NULL,
  receipt_number INTEGER UNIQUE,
  -- Of all the other columns, because SQLite does not notice a wrong bit.
  row_sha256 TEXT NOT NULL CHECK (length(row_sha256) = 64)
);

-- A receipt without a number here is older than this table. A program outside of the kernel made it, so it gives no level.
ALTER TABLE ability_receipts ADD COLUMN exam_number INTEGER;
