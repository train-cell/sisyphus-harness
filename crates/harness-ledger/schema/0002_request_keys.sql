-- The first answer of each write whose repeat rule is a same key (decision 0002, "Repeats"). One row per method and
-- key. A repeat with the same key and the same request reads this row; a repeat with other content is refused.
CREATE TABLE request_keys (
  method TEXT NOT NULL CHECK (length(method) BETWEEN 1 AND 128),
  request_key TEXT NOT NULL CHECK (length(request_key) BETWEEN 1 AND 2048),
  request_sha256 TEXT NOT NULL CHECK (length(request_sha256) = 64),
  answer_json TEXT NOT NULL,
  recorded_utc TEXT NOT NULL,
  PRIMARY KEY (method, request_key)
);
