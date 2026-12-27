-- What a request was guessed to have in tokens, and what its provider has counted (chunk M5.6, plan H3 and H6). From these pairs the
-- program learns how many tokens a model without a tokenizer file really counts. Only numbers are here: no text, no digest of one, and no
-- name of a run or a session. The numbers 21 to 23 belong to other work.
CREATE TABLE token_pairs (
  pair_number INTEGER PRIMARY KEY AUTOINCREMENT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  model_version TEXT NOT NULL,
  -- NULL: the server does not say it.
  quantization TEXT,
  -- The plain guess for each kind of text in the request.
  greek_tokens INTEGER NOT NULL CHECK (greek_tokens >= 0),
  english_tokens INTEGER NOT NULL CHECK (english_tokens >= 0),
  code_tokens INTEGER NOT NULL CHECK (code_tokens >= 0),
  mixed_tokens INTEGER NOT NULL CHECK (mixed_tokens >= 0),
  tool_tokens INTEGER NOT NULL CHECK (tool_tokens >= 0),
  -- The plain upper bound of the whole request.
  bound_tokens INTEGER NOT NULL CHECK (bound_tokens >= 0),
  -- The whole input as the provider has counted it. NULL: it has refused the request because it was too long.
  reported_tokens INTEGER CHECK (reported_tokens > 0),
  -- The window of the model, when the run knew it.
  window_tokens INTEGER CHECK (window_tokens > 0),
  created_at TEXT NOT NULL
);
CREATE INDEX idx_token_pairs_model ON token_pairs(provider_id, model_id, pair_number);
