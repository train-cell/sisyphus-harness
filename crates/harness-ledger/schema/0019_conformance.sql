-- What the kit for plugins has found (chunk M5.1, plan §12, H3, decision D50).

-- Every receipt, in its order. The newest one about a candidate counts, and only for the version and the kit that stand in it.
CREATE TABLE conformance_receipts (
  receipt_number INTEGER PRIMARY KEY AUTOINCREMENT,
  candidate_id TEXT NOT NULL REFERENCES evolution_candidates(candidate_id),
  receipt_json TEXT NOT NULL,        -- contract ConformanceReceipt
  receipt_sha256 TEXT NOT NULL CHECK (length(receipt_sha256) = 64),
  checked_at TEXT NOT NULL
);
CREATE INDEX idx_conformance_candidate ON conformance_receipts(candidate_id, receipt_number);
