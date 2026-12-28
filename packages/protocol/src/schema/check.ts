/**
 * Whether arguments fit the schema of a tool, as they are. The runtime checks the calls of the model. This check is for the
 * calls that it never sees: those of a script, of a tool that was loaded later, and after a hook changed something. Nothing
 * is bent until it fits.
 *
 * It knows the part of JSON Schema that tools use. `pattern` and `format` are left to the tool: the schema of a server is
 * the text of a stranger, and a pattern can be made so that it needs hours.
 */
import type { JsonValue } from "../reader.ts";

export type Schema = { readonly [key: string]: unknown } | boolean;

const MAX_PROBLEMS = 5;
/** A schema may name itself. Values are finite, so only a reference that leads nowhere can go deeper than this. */
const MAX_DEPTH = 64;
/** A schema of a stranger can have forms that name each other, so that a small value would need years. */
const MAX_STEPS = 100_000;

/** Why a value does not fit a word of its schema that is not measured here, or null. The answer never repeats the value. */
export type Measure = (
  schema: { readonly [key: string]: unknown },
  value: JsonValue,
) => string | null;

/**
 * What does not fit, one line for each place, or nothing. The lines name places and never repeat a value. `also`: whoever asks about a schema
 * that the person has written can measure one more word of it. Without it such a word is left alone, as in every call of a tool.
 */
export function problems(schema: Schema, value: JsonValue, also?: Measure): string[] {
  const found: string[] = [];
  look({ root: schema, found, work: { left: MAX_STEPS }, also }, schema, value, "", 0);
  return found;
}

interface Check {
  readonly root: Schema;
  readonly found: string[];
  readonly work: { left: number };
  readonly also: Measure | undefined;
}

function look(check: Check, schema: Schema, value: JsonValue, path: string, depth: number): void {
  if (check.found.length >= MAX_PROBLEMS || schema === true) return;
  const wrong = schema === false ? "is not allowed here" : mismatch(check, schema, value, depth);
  if (wrong !== null) say(check, path, wrong);
  if (wrong !== null || schema === false) return;
  const next = (inner: Schema) => look(check, inner, value, path, depth + 1);
  if (typeof schema.$ref === "string") next(resolve(check.root, schema.$ref) ?? true);
  const more = check.also?.(schema, value) ?? null;
  if (more !== null) say(check, path, more);
  if (typeof value === "string") sizes(check, schema, "Length", [...value].length, path);
  if (typeof value === "number") numbers(check, schema, value, path);
  if (Array.isArray(value)) items(check, schema, value, path, depth);
  else if (typeof value === "object" && value !== null) members(check, schema, value, path, depth);
  for (const inner of schemas(schema.allOf)) next(inner);
  const fits = (inner: Schema) => {
    const own: Check = { ...check, found: [] };
    look(own, inner, value, path, depth + 1);
    return own.found.length === 0;
  };
  const any = schemas(schema.anyOf);
  if (any.length > 0 && !any.some(fits)) say(check, path, "fits none of the allowed forms");
  const one = schemas(schema.oneOf);
  if (one.length > 0 && one.filter(fits).length !== 1)
    say(check, path, "must fit exactly one of the allowed forms");
  if (isSchema(schema.not) && fits(schema.not)) say(check, path, "has a form that is not allowed");
}

/** What makes every further look at this place useless, or null. */
function mismatch(
  check: Check,
  schema: Exclude<Schema, boolean>,
  value: JsonValue,
  depth: number,
): string | null {
  check.work.left -= 1;
  if (check.work.left < 0) return "has a schema that needs too long";
  if (depth > MAX_DEPTH) return "is nested too deeply";
  const { $ref, type } = schema;
  if (typeof $ref === "string" && resolve(check.root, $ref) === undefined)
    return "has a schema that cannot be read";
  if (type !== undefined && !hasType(type, value)) return `must be ${[type].flat().join(" or ")}`;
  if (schema.const !== undefined && !same(schema.const, value))
    return `must be ${JSON.stringify(schema.const)}`;
  if (Array.isArray(schema.enum) && !schema.enum.some((item) => same(item, value)))
    return `must be one of ${JSON.stringify(schema.enum).slice(0, 200)}`;
  return null;
}

function members(
  check: Check,
  schema: Exclude<Schema, boolean>,
  value: { readonly [key: string]: JsonValue },
  path: string,
  depth: number,
): void {
  const known = record(schema.properties);
  const required = Array.isArray(schema.required) ? schema.required : [];
  for (const name of required) {
    if (typeof name === "string" && !Object.hasOwn(value, name))
      say(check, join(path, name), "is missing");
  }
  sizes(check, schema, "Properties", Object.keys(value).length, path);
  const others = isSchema(schema.additionalProperties) ? schema.additionalProperties : true;
  const patterns = schema.patternProperties !== undefined;
  for (const [name, item] of Object.entries(value)) {
    const own = Object.hasOwn(known, name) ? known[name] : undefined;
    const place = join(path, name);
    if (isSchema(own)) look(check, own, item, place, depth + 1);
    // Which names a pattern means is not decided here, so such a member is left to the tool.
    else if (others === false && !patterns) say(check, place, "is not a known argument");
    else if (!patterns) look(check, others, item, place, depth + 1);
  }
}

function items(
  check: Check,
  schema: Exclude<Schema, boolean>,
  value: readonly JsonValue[],
  path: string,
  depth: number,
): void {
  sizes(check, schema, "Items", value.length, path);
  const first = schemas(schema.prefixItems);
  const rest = isSchema(schema.items) ? schema.items : true;
  value.forEach((item, index) => {
    look(check, first[index] ?? rest, item, `${path}[${index}]`, depth + 1);
  });
}

function sizes(
  check: Check,
  schema: Exclude<Schema, boolean>,
  what: "Length" | "Items" | "Properties",
  size: number,
  path: string,
): void {
  const word = { Length: "characters", Items: "items", Properties: "members" }[what];
  const [least, most] = [schema[`min${what}`], schema[`max${what}`]];
  if (typeof least === "number" && size < least)
    say(check, path, `needs at least ${least} ${word}`);
  if (typeof most === "number" && size > most) say(check, path, `may have ${most} ${word}`);
}

function numbers(
  check: Check,
  schema: Exclude<Schema, boolean>,
  value: number,
  path: string,
): void {
  const { minimum, maximum, exclusiveMinimum, exclusiveMaximum } = schema;
  if (typeof minimum === "number" && value < minimum)
    say(check, path, `must be at least ${minimum}`);
  if (typeof maximum === "number" && value > maximum)
    say(check, path, `must be at most ${maximum}`);
  if (typeof exclusiveMinimum === "number" && value <= exclusiveMinimum)
    say(check, path, `must be more than ${exclusiveMinimum}`);
  if (typeof exclusiveMaximum === "number" && value >= exclusiveMaximum)
    say(check, path, `must be less than ${exclusiveMaximum}`);
}

function hasType(type: unknown, value: JsonValue): boolean {
  return [type].flat().some((name) => {
    if (name === "null") return value === null;
    if (name === "array") return Array.isArray(value);
    if (name === "object")
      return typeof value === "object" && value !== null && !Array.isArray(value);
    if (name === "integer") return typeof value === "number" && Number.isInteger(value);
    return typeof value === name;
  });
}

/** A place in the same document. Nothing is fetched from anywhere else. */
export function resolve(root: Schema, reference: string): Schema | undefined {
  if (reference !== "#" && !reference.startsWith("#/")) return undefined;
  let place: unknown = root;
  for (const part of reference.split("/").slice(1)) {
    const name = decodeName(part);
    if (name === null || typeof place !== "object" || place === null) return undefined;
    if (!Object.hasOwn(place, name)) return undefined;
    place = (place as Record<string, unknown>)[name];
  }
  return isSchema(place) ? place : undefined;
}

function decodeName(part: string): string | null {
  try {
    return decodeURIComponent(part).replaceAll("~1", "/").replaceAll("~0", "~");
  } catch {
    // intentionally ignored: a reference that is not even written well leads nowhere, and the caller says so
    return null;
  }
}

export function isSchema(value: unknown): value is Schema {
  if (typeof value === "boolean") return true;
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

const schemas = (value: unknown): Schema[] => (Array.isArray(value) ? value.filter(isSchema) : []);

export function record(value: unknown): { readonly [name: string]: unknown } {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as { readonly [name: string]: unknown })
    : {};
}

function same(left: unknown, right: unknown): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

const join = (path: string, name: string): string => (path === "" ? name : `${path}.${name}`);

function say(check: Check, path: string, what: string): void {
  check.found.push(`${path === "" ? "the arguments" : path.slice(0, 200)}: ${what}`);
}
