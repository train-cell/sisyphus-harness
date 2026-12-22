# 0001 · One small dialect of JSON Schema for all contracts

**Context.** The 16 schemas in `schemas/` generate Rust, TypeScript and Python types, and all three
languages must accept and reject the same values with the same error code (plan §5, H2, M0.2). General
JSON Schema validators differ in error order, regular expressions, numbers and string length.

**Decision.** `schemas/*.schema.json` use JSON Schema Draft 2020-12, limited to the dialect below. We
generate the types, and each language has one small validator that reads the same schemas.

## Files

- `schemas/<name>.schema.json`, with `$schema`, `$id` = `https://harness.invalid/schemas/<name>.schema.json`,
  `title`, `description`, `x-version` (semantic version) and `$defs`. The root has no other keyword.
- Every type is one entry of `$defs`. Type names are PascalCase and unique over all 16 files.
- References: `#/$defs/Name` or `<file>.schema.json#/$defs/Name`. A reference stands alone (only
  `description` may stand next to it).

## Keywords

| For | Allowed |
|---|---|
| all | `type`, `description`, `default` (documentation only), `$ref` |
| null | `type: ["string", "null"]` (one type plus `"null"`) |
| string | `const`, `enum`, `minLength`, `maxLength`, `pattern`, `format: "date-time"` |
| integer, number | `const`, `minimum`, `maximum`, `exclusiveMinimum` |
| boolean | `const` |
| array | `items` (required), `minItems`, `maxItems`, `uniqueItems` |
| object | `properties` with `required` and `additionalProperties: false`; or a map: `additionalProperties: <schema>` without `properties`, optional `x-key-pattern` |
| any JSON | `{ "x-any": true }`; an object with free content is `{ "type": "object", "x-any": true }` |
| union | `oneOf: [refs]` with `x-discriminator: "kind"`; every variant has that property as a required string `const` |
| special error | `x-error: "ERR_UNKNOWN_PERMISSION"` or `"ERR_UNKNOWN_ACTION"` on an `enum` |

Anything else makes `scripts/codegen.py` fail. Patterns are written `^...$`, match the whole string, and
use only literals, `[...]` classes, groups, `|`, `?`, `*`, `+`, `{m,n}` and escaped punctuation. No `\d`,
`\w`, lookaround or back references, because the three regex engines disagree about them.

## Meaning

- A string's length is its number of Unicode code points.
- `integer` accepts a number without a fraction (`1` and `1.0`), from -(2^53-1) to 2^53-1. Outside that:
  `ERR_SCHEMA_RANGE`.
- `date-time` is UTC only: `YYYY-MM-DDTHH:MM:SS`, optionally `.` and 1 to 9 digits, then `Z`. The date must
  exist. Seconds go to 59.
- `null` is accepted only where the type says so. A missing optional field and `null` are different.

## Errors

A validator returns the **first** error as `{ code, path, message }`. `path` is a JSON pointer (RFC 6901).
The message is for people and may differ between languages; code and path may not.

Order: follow `$ref` → `type` → `const` → `enum` → length → `pattern` → `format` → range. Arrays: number of
items → each item in order → uniqueness. Objects: missing required fields in the order of `required` →
unknown fields in code point order → present fields in the order of `properties`. Maps: keys in code point
order, key pattern before value. Unions: object type → discriminator present → known variant → variant.

| Code | When | Path |
|---|---|---|
| `ERR_SCHEMA_TYPE` | wrong JSON type, or null where it is not allowed | the value |
| `ERR_SCHEMA_REQUIRED` | a required field or the discriminator is missing | the object |
| `ERR_SCHEMA_UNKNOWN_FIELD` | a field that the schema does not know | the field |
| `ERR_SCHEMA_CONST` | not the fixed value | the value |
| `ERR_SCHEMA_ENUM` | not in the list (`x-error` replaces this code) | the value |
| `ERR_SCHEMA_LENGTH` | string too short or too long | the value |
| `ERR_SCHEMA_PATTERN` | string or map key does not match | the value, or the map entry |
| `ERR_SCHEMA_FORMAT` | not a valid UTC time | the value |
| `ERR_SCHEMA_RANGE` | number too small or too large | the value |
| `ERR_SCHEMA_ITEMS` | too few or too many items | the array |
| `ERR_SCHEMA_UNIQUE` | the same item twice (deep comparison) | the second item |
| `ERR_SCHEMA_VARIANT` | unknown discriminator value | the discriminator |
| `ERR_SCHEMA_DEPTH` | nested deeper than 64 levels | the value |
| `ERR_UNKNOWN_TYPE` | the caller asks for a type that does not exist | empty |

Reading text has its own function with these codes: `ERR_JSON_SYNTAX`, `ERR_JSON_DUPLICATE_KEY` (after
unescaping the key), `ERR_JSON_NUMBER` (NaN, Infinity, or a number that overflows a double),
`ERR_JSON_DEPTH` (deeper than 64), `ERR_JSON_UNICODE` (a lone surrogate), `ERR_JSON_SIZE` (above the
caller's limit). Its path is empty.

## Interfaces

| | Rust `harness_protocol` | TypeScript `@harness/protocol` | Python `harness_protocol` |
|---|---|---|---|
| read text | `parse_strict(text, max_bytes) -> Result<Value, ContractError>` | `parseStrict(text, maxBytes?)` throws `ContractError` | `parse_strict(text, max_bytes)` raises `ContractError` |
| check | `validate("TaskContract", &value) -> Result<(), ContractError>` | `validate("TaskContract", value): ContractError \| null` | `validate("TaskContract", value) -> ContractError \| None` |
| typed | `decode::<TaskContract>(&value)` | `decode("TaskContract", value)` typed by the generated map | `decode(TaskContract, value)` |
| canonical | `canonical_json(&value) -> String` | `canonicalJson(value)` | `canonical_json(value)` |

`canonical_json` sorts keys by code point, uses no spaces, writes integers without a fraction, escapes only
what JSON requires, and is used for every digest. The same value gives the same bytes in all three languages.

## Examples

`schemas/examples/<name>/good/<case>.json` holds `{ "type": "TaskContract", "value": { … } }`.
`schemas/examples/<name>/bad/<case>.json` holds `{ "type": …, "expect": { "code": …, "path": … }, "value": … }`,
or `"text": "<raw JSON>"` instead of `value` for errors of the reader. With `text`, an optional `max_bytes`
sets the caller's limit for `ERR_JSON_SIZE`. Example files themselves are loaded with an ordinary JSON reader,
because a value for `ERR_SCHEMA_DEPTH` is nested deeper than `parse_strict` allows.

**Consequences.** Adding a keyword means changing three validators and their shared examples at once.
**Undo.** The schemas stay valid Draft 2020-12, so a general validator can replace ours.
