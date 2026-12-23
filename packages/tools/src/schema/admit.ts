/**
 * Whether a tool may enter the registry (plan H4: "Validate tool schemas, source, permissions, deadlines and output limits
 * before use"). The definition of a tool can come from a server, so its size, its depth and its text are limited here.
 */
import { CORE, CORE_TOOLS } from "../core/names.ts";
import { ToolError } from "../errors.ts";
import type { Tool } from "../tool.ts";
import { isSchema, record, resolve, type Schema } from "./check.ts";

/** What every provider takes as the name of a tool. */
const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const SOURCE = /^[a-z][a-z0-9_]*(:[A-Za-z0-9_-]{1,64})?$/;
const TYPES = ["object", "array", "string", "number", "integer", "boolean", "null"];
const MAX_SCHEMA_BYTES = 64 << 10;
const MAX_SCHEMA_DEPTH = 24;
const MAX_DESCRIPTION = 8_000;

/** Throws `ERR_TOOL_INVALID` with the reason. */
export function admit(tool: Tool): void {
  const refuse = (why: string): never => {
    throw new ToolError("ERR_TOOL_INVALID", `the tool ${shown(tool.name)} ${why}`, "none");
  };
  if (!NAME.test(tool.name)) refuse("has a name that no provider takes");
  if (!SOURCE.test(tool.source)) refuse("does not say who made it");
  if (tool.source !== CORE && CORE_TOOLS.includes(tool.name))
    refuse("has the name of a direct tool");
  if (tool.description.trim() === "") refuse("has no description");
  if (tool.description.length > MAX_DESCRIPTION) refuse("has a description that is too long");
  const why = schemaProblem(tool.parameters);
  if (why !== null) refuse(why);
  for (const [name, value] of Object.entries(tool.limits ?? {})) {
    if (!Number.isSafeInteger(value) || value <= 0) refuse(`has no usable limit ${name}`);
  }
}

/** What is wrong with the schema of the arguments, or null. */
export function schemaProblem(schema: unknown): string | null {
  if (typeof schema !== "object" || schema === null || Array.isArray(schema))
    return "has no schema for its arguments";
  let text: string;
  try {
    text = JSON.stringify(schema);
  } catch {
    // intentionally ignored: a schema that is no JSON is the finding itself
    return "has a schema that is not JSON";
  }
  if (Buffer.byteLength(text) > MAX_SCHEMA_BYTES) return "has a schema that is too large";
  const root = schema as Exclude<Schema, boolean>;
  if (root.type !== "object") return "has a schema that is no object";
  return inner(root, root, 0);
}

/** Members of a schema that are schemas, lists of schemas, or schemas by name. */
const ONE = ["items", "additionalProperties", "not", "contains", "propertyNames"];
const LISTS = ["allOf", "anyOf", "oneOf", "prefixItems"];
const NAMED = ["properties", "$defs", "definitions", "patternProperties"];

function inner(root: Schema, schema: unknown, depth: number): string | null {
  if (!isSchema(schema)) return "has a part of its schema that is no schema";
  if (typeof schema === "boolean") return null;
  if (depth > MAX_SCHEMA_DEPTH) return "has a schema that is nested too deeply";
  const { type, required, $ref } = schema;
  if (type !== undefined && ![type].flat().every((name) => TYPES.includes(name as string)))
    return "has a type in its schema that JSON does not have";
  if (required !== undefined && !isNames(required)) return "has a list `required` without names";
  if ($ref !== undefined && (typeof $ref !== "string" || resolve(root, $ref) === undefined))
    return "has a reference in its schema that leads out of it or nowhere";
  const parts = [
    ...ONE.map((name) => schema[name]),
    ...LISTS.flatMap((name) => (Array.isArray(schema[name]) ? schema[name] : [schema[name]])),
    ...NAMED.flatMap((name) => (schema[name] === undefined ? [] : namedParts(schema[name]))),
  ];
  for (const part of parts) {
    const why = part === undefined ? null : inner(root, part, depth + 1);
    if (why !== null) return why;
  }
  return null;
}

const isNames = (value: unknown): boolean =>
  Array.isArray(value) && value.every((name) => typeof name === "string");

function namedParts(value: unknown): unknown[] {
  // What is not a set of names becomes a part that is no schema, and is refused as such.
  if (typeof value !== "object" || value === null || Array.isArray(value)) return [null];
  return Object.values(record(value));
}

/** A name of a stranger for a message: short, and nothing in it that a terminal obeys. */
export function shown(name: string): string {
  return JSON.stringify([...name].slice(0, 80).join(""));
}
