# Contract schemas

The 18 files in this folder define every value that crosses a process boundary: JSON-RPC messages,
runs, artifacts, organs, hooks, context policy, tokenizer profiles, telemetry, memory notes, cron
jobs, evaluation receipts, change contracts, model profiles, arena runs, feature flags, the reuse
manifest, the measured ability of a computer and the places of the owner for commands. Each file is one area (`rpc.schema.json`,
`run.schema.json`, and so on). Each type is one entry of `$defs`. Type names are PascalCase and
unique over all files.

The generated Rust, TypeScript and Python types and the three validators will all read these files.
The files use the small dialect in `docs/decisions/0001-contract-dialect.md`. It is a
subset of JSON Schema Draft 2020-12: only the keywords listed there, and patterns that all three
regex engines read the same way.

## Examples

`examples/<name>/good/<case>.json` holds `{"type": "Type", "value": …}` and must validate.
`examples/<name>/bad/<case>.json` holds `{"type": …, "expect": {"code": …, "path": …}, "value": …}`,
or `"text": "<raw JSON>"` for the reader errors (`ERR_JSON_*`, path `""`). Each file in `bad` must
fail with exactly that code and path. Each folder has at least 3 good and 6 bad files. Every type
appears in a good file. Every error code of the decision record appears in a bad file.

A bad file that uses `text` may carry `max_bytes`, the limit for `ERR_JSON_SIZE`. An `ERR_SCHEMA_DEPTH`
example is a `value` nested deeper than 64 levels: an ordinary JSON reader loads the file, and the
validator reports the depth.

`text-cases.json` lists JSON texts with their canonical form or their reader error. It belongs to no
type. The tests of all three languages read it.

`ERR_UNKNOWN_TYPE` is the one bad example whose `type` does not exist. Its name is a typo on purpose.

## How to change a schema

1. Edit the file. Keep to the dialect; a new keyword needs a new decision record first.
2. Add one good example for each new case and one bad example for each new error the change can cause.
   Work out the expected code and path from the order rules in the decision record, by hand.
3. Update `x-version` by the rule below.
4. Run `source scripts/env.sh && scripts/check.sh`. It runs the schema tests in
   `python/tests/schemas`, the format checks and the codegen check.

## Version rule

`x-version` is a semantic version, `1.0.0` for now. Within a major version:

- Adding an optional field is allowed. It is a minor change.
- Never remove a field, rename it, make an optional field required, or tighten a constraint
  (shorter maximum, narrower pattern, smaller range, fewer enum values). Those need a new major
  version and a decision record.

## Conventions

- **Length** counts Unicode code points, not bytes or UTF-16 units. A Greek letter counts 1 and an
  emoji counts 1.
- **Null** is allowed only where the type says so (`["string", "null"]`). Null means "unknown" for a
  measured value such as `cost_usd` or `output_tokens`: nobody reported it, and zero would be a lie. An
  absent optional field and `null` are different values.
- **Limits.** A maximum is for what a person or a program declares. A measured value, such as a token count
  or a wall time, has no maximum of its own, because a record that cannot be written is lost. A receipt must
  always fit. Before you add a limit, ask whether a real run can produce more.
- **Names are not paths.** `ModelId` is what the provider calls the model. It can hold spaces, slashes and `..`,
  so never open it or build a path from it. `ToolName` is the name as the model calls it.
- **Scope of a run.** `ScopePath` is `.` (the whole project) or a `RelPath` of one file, or of one folder with
  everything below it. There are no globs: `src/*.py` is a file with a star in its name.
- **Optional or nullable.** An object or enum reference cannot be nullable in the dialect. Such a
  field is optional instead, and absent means "not present".
- **Counters** have a minimum of 0. Integers stay inside ±(2^53−1). A fraction in an integer field
  is `ERR_SCHEMA_TYPE`, not a range error.
- **Patterns** use only literals, `[...]` classes, groups, `|`, `?`, `*`, `+`, `{m,n}` and escaped
  punctuation. `RelPath` uses negated classes, so it rejects backslash, control characters up to U+009F (a
  line break or a terminal code could forge a second line in an approval) and a
  leading `.`, `..` or `.` segment without lookahead. A segment of three to 255 dots is allowed.
- **Cross-field rules** are not in the schemas. The descriptions name them, and
  `crates/harness-kernel/src/rules.rs` says for each one what keeps it, the kernel or a file beside it:
  an estimate's `low` is not above `high`, `upper_bound` is at least `tokens`, a compatibility `min`
  is not above `max`, a receipt says `passed` only when every check passed, a receipt that is not
  `succeeded` has a `state_reason`, a day exists (the pattern checks only its shape), `ci_low` is not above
  `ci_high`, a tokenizer profile says `exact` only when `tokenizer_file`, `tokenizer_sha256` and
  `chat_template_sha256` are all present, and a reuse source names a `commit` or a `version`.
- **Secrets.** No example holds a secret. `Handshake.session_token` is the only field that can carry
  a credential; examples never hold it, and the tests check both.
- **Free JSON** uses `{"x-any": true}`. Its content is not checked, except for the nesting depth. An
  object with free content is `{"type": "object", "x-any": true}`.

The tests in `python/tests/schemas/test_schemas.py` read these files without a validator. They check
the dialect, the references, the patterns, the parity of every SQL enum in `docs/PLAN.md` Appendix A
with its schema values, the examples, and the error-code coverage.
