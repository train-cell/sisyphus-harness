/**
 * The validator (ADR 0001): one walk over the embedded schemas, stopping at the first error.
 *
 * The order of checks is the one of the decision record, so every language reports the same code and path.
 * Inside this file the first error is thrown as ContractError; validate returns it.
 */

import { compareCodePoints } from "./canonical.ts";
import { ContractError, type ErrorCode } from "./errors.ts";
import { isWellFormed, type JsonKind, kindOf } from "./kind.ts";
import { MAX_DEPTH } from "./reader.ts";
import { codePointLength, deepEqual, firstRepeated, isDateTime, SAFE_MAX } from "./rules.ts";
import { definitions, type SchemaNode } from "./schema.ts";

/** Null when the value is valid. Otherwise the first error, with its code and JSON pointer. */
export function validate(name: string, value: unknown): ContractError | null {
  const table = definitions();
  const node = table.get(name);
  if (node === undefined) {
    return new ContractError("ERR_UNKNOWN_TYPE", "", `there is no type ${name}`);
  }
  try {
    check(table, node, value, "", 0);
  } catch (error) {
    if (error instanceof ContractError) return error;
    throw error;
  }
  return null;
}

/** The JSON pointer step of a key: `~` and `/` are escaped (RFC 6901). */
export function escapePointer(key: string): string {
  return key.replace(/~/g, "~0").replace(/\//g, "~1");
}

function fail(code: ErrorCode, path: string, message: string): never {
  throw new ContractError(code, path, message);
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !isArray(value);
}

/** The JSON kind of the value. What JSON cannot hold is refused here, before any rule of the schema. */
function jsonKind(value: unknown, path: string): JsonKind {
  const kind = kindOf(value);
  if (kind === null) fail("ERR_SCHEMA_TYPE", path, "not a JSON value");
  if (!isWellFormed(value)) fail("ERR_JSON_UNICODE", path, "half a surrogate pair is not text");
  return kind;
}

function enter(kind: JsonKind, path: string, depth: number): void {
  if ((kind === "array" || kind === "object") && depth + 1 > MAX_DEPTH) {
    fail("ERR_SCHEMA_DEPTH", path, `nested deeper than ${MAX_DEPTH} levels`);
  }
}

function resolve(table: ReadonlyMap<string, SchemaNode>, reference: string): SchemaNode {
  const name = reference.split("/").pop() ?? "";
  const node = table.get(name);
  if (node === undefined) fail("ERR_UNKNOWN_TYPE", "", `there is no type ${name}`);
  return node;
}

function constCheck(node: SchemaNode, value: unknown, path: string): void {
  if (Object.hasOwn(node, "const") && !deepEqual(node.const, value)) {
    fail("ERR_SCHEMA_CONST", path, "not the fixed value");
  }
}

function check(
  table: ReadonlyMap<string, SchemaNode>,
  node: SchemaNode,
  value: unknown,
  path: string,
  depth: number,
): void {
  const reference = node.$ref;
  if (typeof reference === "string") {
    check(table, resolve(table, reference), value, path, depth);
    return;
  }
  if (node["x-any"] === true) {
    if (node.type === "object" && jsonKind(value, path) !== "object") {
      fail("ERR_SCHEMA_TYPE", path, "an object is expected");
    }
    free(value, path, depth);
    return;
  }
  if (Object.hasOwn(node, "oneOf")) {
    union(table, node, value, path, depth);
    return;
  }
  const declared = node.type;
  let kind: string;
  let nullable: boolean;
  if (typeof declared === "string") {
    kind = declared;
    nullable = false;
  } else if (isArray(declared)) {
    kind =
      declared.find(
        (option): option is string => typeof option === "string" && option !== "null",
      ) ?? "";
    nullable = true;
  } else {
    throw new Error("a schema node has no type");
  }
  const actual = jsonKind(value, path);
  if (actual === "null") {
    if (nullable) return;
    fail("ERR_SCHEMA_TYPE", path, "null is not allowed here");
  }
  if (kind === "integer") {
    if (!Number.isInteger(value)) fail("ERR_SCHEMA_TYPE", path, "a whole number is expected");
  } else if (actual !== kind) {
    fail("ERR_SCHEMA_TYPE", path, `${kind} is expected`);
  }
  enter(actual, path, depth);
  if (typeof value === "string") {
    string(node, value, path);
  } else if (typeof value === "number") {
    number(node, kind, value, path);
  } else if (typeof value === "boolean") {
    constCheck(node, value, path);
  } else if (isArray(value)) {
    array(table, node, value, path, depth);
  } else if (isRecord(value)) {
    record(table, node, value, path, depth);
  }
}

function string(node: SchemaNode, value: string, path: string): void {
  constCheck(node, value, path);
  const options = node.enum;
  if (isArray(options) && !options.includes(value)) {
    const named = node["x-error"];
    const code: ErrorCode =
      named === "ERR_UNKNOWN_PERMISSION" || named === "ERR_UNKNOWN_ACTION"
        ? named
        : "ERR_SCHEMA_ENUM";
    fail(code, path, "not one of the allowed values");
  }
  const length = codePointLength(value);
  const minimum = node.minLength;
  const maximum = node.maxLength;
  if (typeof minimum === "number" && length < minimum) fail("ERR_SCHEMA_LENGTH", path, "too short");
  if (typeof maximum === "number" && length > maximum) fail("ERR_SCHEMA_LENGTH", path, "too long");
  const pattern = node.pattern;
  if (typeof pattern === "string" && !matches(pattern, value)) {
    fail("ERR_SCHEMA_PATTERN", path, "does not match the pattern");
  }
  if (node.format === "date-time" && !isDateTime(value)) {
    fail("ERR_SCHEMA_FORMAT", path, "not a UTC date-time");
  }
}

function matches(pattern: string, text: string): boolean {
  return new RegExp(`^(?:${pattern})$`, "u").test(text);
}

function number(node: SchemaNode, kind: string, value: number, path: string): void {
  constCheck(node, value, path);
  if (kind === "integer" && Math.abs(value) > SAFE_MAX) {
    fail("ERR_SCHEMA_RANGE", path, "outside the safe integer range");
  }
  const minimum = node.minimum;
  const maximum = node.maximum;
  const exclusive = node.exclusiveMinimum;
  if (typeof minimum === "number" && value < minimum) fail("ERR_SCHEMA_RANGE", path, "too small");
  if (typeof maximum === "number" && value > maximum) fail("ERR_SCHEMA_RANGE", path, "too large");
  if (typeof exclusive === "number" && value <= exclusive)
    fail("ERR_SCHEMA_RANGE", path, "too small");
}

function array(
  table: ReadonlyMap<string, SchemaNode>,
  node: SchemaNode,
  items: readonly unknown[],
  path: string,
  depth: number,
): void {
  const minimum = node.minItems;
  const maximum = node.maxItems;
  if (typeof minimum === "number" && items.length < minimum)
    fail("ERR_SCHEMA_ITEMS", path, "too few items");
  if (typeof maximum === "number" && items.length > maximum)
    fail("ERR_SCHEMA_ITEMS", path, "too many items");
  const itemNode = node.items;
  if (!isRecord(itemNode)) throw new Error("an array schema has no items");
  // entries() visits holes too. A hole is undefined, which is not JSON.
  for (const [index, item] of items.entries()) {
    check(table, itemNode, item, `${path}/${index}`, depth + 1);
  }
  if (node.uniqueItems === true) {
    const later = firstRepeated(items);
    if (later !== null) fail("ERR_SCHEMA_UNIQUE", `${path}/${later}`, "the same item twice");
  }
}

function record(
  table: ReadonlyMap<string, SchemaNode>,
  node: SchemaNode,
  value: Record<string, unknown>,
  path: string,
  depth: number,
): void {
  const keys = Object.keys(value).sort(compareCodePoints);
  const properties = node.properties;
  if (!isRecord(properties)) {
    mapEntries(table, node, value, keys, path, depth);
    return;
  }
  const required = isArray(node.required) ? node.required : [];
  for (const name of required) {
    if (typeof name === "string" && !Object.hasOwn(value, name)) {
      fail("ERR_SCHEMA_REQUIRED", path, `${name} is missing`);
    }
  }
  const unknown = keys.find((key) => !Object.hasOwn(properties, key));
  if (unknown !== undefined) {
    fail("ERR_SCHEMA_UNKNOWN_FIELD", `${path}/${escapePointer(unknown)}`, "unknown field");
  }
  for (const [name, childNode] of Object.entries(properties)) {
    if (isRecord(childNode) && Object.hasOwn(value, name)) {
      check(table, childNode, value[name], `${path}/${escapePointer(name)}`, depth + 1);
    }
  }
}

function mapEntries(
  table: ReadonlyMap<string, SchemaNode>,
  node: SchemaNode,
  value: Record<string, unknown>,
  keys: readonly string[],
  path: string,
  depth: number,
): void {
  const pattern = node["x-key-pattern"];
  const valueNode = node.additionalProperties;
  if (!isRecord(valueNode)) throw new Error("a map schema has no value schema");
  for (const key of keys) {
    const child = `${path}/${escapePointer(key)}`;
    if (typeof pattern === "string" && !matches(pattern, key)) {
      fail("ERR_SCHEMA_PATTERN", child, "the key does not match");
    }
    check(table, valueNode, value[key], child, depth + 1);
  }
}

function union(
  table: ReadonlyMap<string, SchemaNode>,
  node: SchemaNode,
  value: unknown,
  path: string,
  depth: number,
): void {
  const kind = jsonKind(value, path);
  if (kind !== "object" || !isRecord(value)) {
    fail("ERR_SCHEMA_TYPE", path, "an object is expected");
  }
  enter(kind, path, depth);
  const discriminator = typeof node["x-discriminator"] === "string" ? node["x-discriminator"] : "";
  if (!Object.hasOwn(value, discriminator)) {
    fail("ERR_SCHEMA_REQUIRED", path, `${discriminator} is missing`);
  }
  const chosen = value[discriminator];
  const where = `${path}/${escapePointer(discriminator)}`;
  if (typeof chosen !== "string") fail("ERR_SCHEMA_TYPE", where, "a text is expected");
  const variants = isArray(node.oneOf) ? node.oneOf : [];
  for (const reference of variants) {
    const target = isRecord(reference) && typeof reference.$ref === "string" ? reference.$ref : "";
    const variant = resolve(table, target);
    const properties = variant.properties;
    const field: unknown = isRecord(properties) ? properties[discriminator] : undefined;
    const fixed = isRecord(field) ? field.const : undefined;
    if (fixed === chosen) {
      check(table, variant, value, path, depth);
      return;
    }
  }
  fail("ERR_SCHEMA_VARIANT", where, "not a known kind");
}

/** Any JSON. The only rule is the depth limit, applied in sorted key order. */
function free(value: unknown, path: string, depth: number): void {
  enter(jsonKind(value, path), path, depth);
  if (isArray(value)) {
    for (const [index, item] of value.entries()) free(item, `${path}/${index}`, depth + 1);
  } else if (isRecord(value)) {
    for (const key of Object.keys(value).sort(compareCodePoints)) {
      free(value[key], `${path}/${escapePointer(key)}`, depth + 1);
    }
  }
}
