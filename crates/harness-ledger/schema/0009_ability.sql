-- What a model can do, as it was measured (chunk M2.1, plan Appendix J2 and J3).

-- One row for each measurement, the newest with the largest number. A result belongs to one exact model: another version or another
-- quantization is another model. There is no level here, because the kernel works it out from the receipt each time.
CREATE TABLE ability_receipts (
  receipt_number INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  quantization TEXT,
  receipt_json TEXT NOT NULL,
  measured_utc TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  -- Of the row in ability_lowered, or a lowering could vanish without anybody seeing it.
  lowered_sha256 TEXT
);
CREATE INDEX ability_receipts_model ON ability_receipts(provider_id, model_id, receipt_number);

-- A run proves something once. Its row stays when the receipt is removed, or an old success could be shown again.
CREATE TABLE ability_runs (
  run_id TEXT PRIMARY KEY REFERENCES runs(run_id),
  receipt_number INTEGER NOT NULL
);

-- The exercises of one seed show something once, in whatever version of the model. A seed stays when its receipt is removed.
CREATE TABLE ability_seeds (
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  seed TEXT NOT NULL,
  receipt_number INTEGER NOT NULL,
  PRIMARY KEY (provider_id, model_id, seed)
) WITHOUT ROWID;

-- What the owner has lowered. It belongs to one measurement, so only a newer one brings more.
CREATE TABLE ability_lowered (
  receipt_number INTEGER PRIMARY KEY REFERENCES ability_receipts(receipt_number) ON DELETE CASCADE,
  level INTEGER NOT NULL CHECK (level IN (0, 1)),
  reason TEXT NOT NULL CHECK (length(reason) BETWEEN 1 AND 1024),
  lowered_at TEXT NOT NULL
);
