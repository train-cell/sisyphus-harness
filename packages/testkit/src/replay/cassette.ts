/**
 * Cassette: scripted model turns, checked when they are loaded (plan §11.3, H4). A turn says what the
 * fake model sends back. The JSON file uses snake_case; the loaded value uses camelCase.
 */
import { readFileSync } from "node:fs";
import { parseStrict } from "@harness/protocol";
import { TestkitError } from "../errors.ts";

export const CASSETTE_VERSION = 1;
export const USAGE_DIALECTS = ["openai", "anthropic", "gemini", "local"] as const;
export type UsageDialect = (typeof USAGE_DIALECTS)[number];
export const FINISH_WORDS = ["stop", "tool_use", "length", "cut"] as const;
const LAST_ROLES = ["user", "assistant", "tool"] as const;
const MAX_DELAY_MS = 600_000;
const MAX_TEXT = 1_000_000;
const MAX_COUNT = 1_000_000_000;

/** Count fields of each dialect: the names a real provider uses in its usage report. */
export const USAGE_FIELDS: Readonly<
  Record<UsageDialect, { required: string[]; optional: string[] }>
> = {
  openai: {
    required: ["prompt_tokens", "completion_tokens"],
    optional: ["cached_tokens", "reasoning_tokens"],
  },
  anthropic: {
    required: ["input_tokens", "output_tokens"],
    optional: ["cache_read_input_tokens", "cache_creation_input_tokens"],
  },
  gemini: {
    required: ["promptTokenCount", "candidatesTokenCount"],
    optional: ["cachedContentTokenCount", "thoughtsTokenCount"],
  },
  // A local server that reports only the two totals: it has no cache numbers at all.
  local: { required: ["prompt_tokens", "completion_tokens"], optional: [] },
};

export type Chunk =
  | { type: "text"; text: string; delayMs: number }
  | { type: "thinking"; text: string; delayMs: number }
  | { type: "tool_call"; id: string; name: string; delayMs: number }
  | { type: "tool_args"; text: string; delayMs: number };

export type Finish =
  | { kind: "stop" | "tool_use" | "length" | "cut" }
  | { kind: "error"; status: number; retryAfterMs: number | null; message: string };

export interface When {
  /** Request number in this run, counted from 1. */
  turn: number | null;
  lastRole: (typeof LAST_ROLES)[number] | null;
  /** Text that the last message holds, or that any tool result holds. Both Unicode forms fit. */
  contains: string | null;
  /** Text that the system prompt holds, where a run writes what it has learned. Both Unicode forms fit. */
  systemContains: string | null;
}

export interface UsageSpec {
  dialect: UsageDialect;
  counts: Record<string, number>;
}

export interface Turn {
  index: number;
  when: When | null;
  chunks: Chunk[];
  finish: Finish;
  usage: UsageSpec | null;
}

export interface Price {
  currency: "USD";
  inputPerMtok: number;
  cachedInputPerMtok: number;
  outputPerMtok: number;
  asOf: string;
}

export interface Cassette {
  name: string;
  description: string | null;
  model: { id: string; provider: string };
  price: Price | null;
  turns: Turn[];
}

type Json = Record<string, unknown>;

function fail(code: string, path: string, message: string): never {
  throw new TestkitError(code, `${message} at ${path || "/"}`, path);
}

function asObject(value: unknown, path: string, code: string, allowed: readonly string[]): Json {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail(code, path, "must be an object");
  }
  const found = value as Json;
  for (const key of Object.keys(found)) {
    if (!allowed.includes(key)) fail(code, `${path}/${key}`, `unknown field ${key}`);
  }
  return found;
}

function asArray(value: unknown, path: string, code: string): unknown[] {
  if (!Array.isArray(value)) fail(code, path, "must be a list");
  return value;
}

function asText(value: unknown, path: string, code: string, max: number): string {
  if (typeof value !== "string") fail(code, path, "must be text");
  if (value.length > max) fail(code, path, `text is longer than ${max} characters`);
  return value;
}

function asCount(value: unknown, path: string, code: string, max: number): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 0 || value > max) {
    fail(code, path, `must be a whole number from 0 to ${max}`);
  }
  return value;
}

function delayOf(item: Json, path: string): number {
  if (item.delay_ms === undefined) return 0;
  return asCount(item.delay_ms, `${path}/delay_ms`, "ERR_CASSETTE_CHUNK", MAX_DELAY_MS);
}

function chunkOf(value: unknown, path: string): Chunk {
  const code = "ERR_CASSETTE_CHUNK";
  const item = asObject(value, path, code, ["type", "text", "id", "name", "delay_ms"]);
  const delayMs = delayOf(item, path);
  switch (item.type) {
    case "text":
    case "thinking":
    case "tool_args": {
      const text = asText(item.text, `${path}/text`, code, MAX_TEXT);
      return { type: item.type, text, delayMs };
    }
    case "tool_call": {
      const id = asText(item.id, `${path}/id`, code, 256);
      const name = asText(item.name, `${path}/name`, code, 128);
      if (id.length === 0 || name.length === 0) fail(code, path, "id and name must not be empty");
      return { type: "tool_call", id, name, delayMs };
    }
    default:
      return fail(code, `${path}/type`, "must be text, thinking, tool_call or tool_args");
  }
}

function whenOf(value: unknown, path: string): When {
  const fields = ["turn", "last_role", "contains", "system_contains"];
  const item = asObject(value, path, "ERR_CASSETTE_WHEN", fields);
  const turn =
    item.turn === undefined
      ? null
      : asCount(item.turn, `${path}/turn`, "ERR_CASSETTE_WHEN", MAX_COUNT);
  let lastRole: When["lastRole"] = null;
  if (item.last_role !== undefined) {
    if (!LAST_ROLES.includes(item.last_role as (typeof LAST_ROLES)[number])) {
      fail("ERR_CASSETTE_WHEN", `${path}/last_role`, "must be user, assistant or tool");
    }
    lastRole = item.last_role as When["lastRole"];
  }
  const textOf = (name: "contains" | "system_contains") =>
    item[name] === undefined
      ? null
      : asText(item[name], `${path}/${name}`, "ERR_CASSETTE_WHEN", MAX_TEXT);
  return {
    turn,
    lastRole,
    contains: textOf("contains"),
    systemContains: textOf("system_contains"),
  };
}

function finishOf(value: unknown, path: string): Finish {
  if (typeof value === "string") {
    if (!(FINISH_WORDS as readonly string[]).includes(value)) {
      fail("ERR_CASSETTE_FINISH", path, "must be stop, tool_use, length, cut or an error object");
    }
    return { kind: value as "stop" | "tool_use" | "length" | "cut" };
  }
  const item = asObject(value, path, "ERR_CASSETTE_FINISH", ["error"]);
  const error = asObject(item.error, `${path}/error`, "ERR_CASSETTE_FINISH", [
    "status",
    "retry_after_ms",
    "message",
  ]);
  const status = asCount(error.status, `${path}/error/status`, "ERR_CASSETTE_FINISH", 599);
  if (status < 400)
    fail("ERR_CASSETTE_FINISH", `${path}/error/status`, "must be an HTTP error from 400 to 599");
  const retryAfterMs =
    error.retry_after_ms === undefined
      ? null
      : asCount(
          error.retry_after_ms,
          `${path}/error/retry_after_ms`,
          "ERR_CASSETTE_FINISH",
          MAX_DELAY_MS,
        );
  const message =
    error.message === undefined
      ? status === 429 || status >= 500
        ? "the provider returned an error"
        : // Clients take the text above for a passing fault and try again. These errors stay.
          "the provider refused the request"
      : asText(error.message, `${path}/error/message`, "ERR_CASSETTE_FINISH", 500);
  return { kind: "error", status, retryAfterMs, message };
}

function usageOf(value: unknown, path: string): UsageSpec {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    fail("ERR_CASSETTE_USAGE", path, "must be an object with a dialect");
  }
  const item = value as Json;
  const dialect = item.dialect;
  if (!(USAGE_DIALECTS as readonly unknown[]).includes(dialect)) {
    fail(
      "ERR_CASSETTE_USAGE",
      `${path}/dialect`,
      `dialect must be one of ${USAGE_DIALECTS.join(", ")}`,
    );
  }
  const spec = USAGE_FIELDS[dialect as UsageDialect];
  const allowed = [...spec.required, ...spec.optional];
  const counts: Record<string, number> = {};
  for (const key of Object.keys(item)) {
    if (key === "dialect") continue;
    if (!allowed.includes(key))
      fail("ERR_CASSETTE_USAGE", `${path}/${key}`, `${dialect} has no field ${key}`);
    counts[key] = asCount(item[key], `${path}/${key}`, "ERR_CASSETTE_USAGE", MAX_COUNT);
  }
  for (const key of spec.required) {
    if (counts[key] === undefined) fail("ERR_CASSETTE_USAGE", path, `${dialect} needs ${key}`);
  }
  const cached = counts.cached_tokens ?? counts.cachedContentTokenCount;
  const prompt = counts.prompt_tokens ?? counts.promptTokenCount;
  if (cached !== undefined && prompt !== undefined && cached > prompt) {
    fail("ERR_CASSETTE_USAGE", path, "cached tokens are more than the prompt tokens");
  }
  return { dialect: dialect as UsageDialect, counts };
}

function turnOf(value: unknown, path: string, index: number): Turn {
  const item = asObject(value, path, "ERR_CASSETTE_FIELD", ["when", "chunks", "finish", "usage"]);
  const chunks = asArray(item.chunks ?? [], `${path}/chunks`, "ERR_CASSETTE_CHUNK").map(
    (chunk, number) => chunkOf(chunk, `${path}/chunks/${number}`),
  );
  let open = false;
  chunks.forEach((chunk, number) => {
    if (chunk.type !== "tool_args") open = chunk.type === "tool_call";
    if (chunk.type === "tool_args" && !open) {
      fail(
        "ERR_CASSETTE_CHUNK",
        `${path}/chunks/${number}`,
        "tool arguments must follow their tool call directly",
      );
    }
  });
  if (item.finish === undefined)
    fail("ERR_CASSETTE_FINISH", `${path}/finish`, "every turn needs a finish");
  const finish = finishOf(item.finish, `${path}/finish`);
  if (finish.kind === "error" && chunks.length > 0)
    fail(
      "ERR_CASSETTE_CHUNK",
      `${path}/chunks`,
      "an HTTP error has no content; use the finish cut for an answer that breaks off",
    );
  return {
    index,
    when: item.when === undefined ? null : whenOf(item.when, `${path}/when`),
    chunks,
    finish,
    usage: item.usage === undefined ? null : usageOf(item.usage, `${path}/usage`),
  };
}

function priceOf(value: unknown): Price {
  const item = asObject(value, "/price", "ERR_CASSETTE_PRICE", [
    "currency",
    "input_per_mtok",
    "cached_input_per_mtok",
    "output_per_mtok",
    "as_of",
  ]);
  if (item.currency !== "USD") fail("ERR_CASSETTE_PRICE", "/price/currency", "only USD is known");
  const rate = (key: string): number => {
    const number = item[key];
    if (typeof number !== "number" || !Number.isFinite(number) || number < 0) {
      fail("ERR_CASSETTE_PRICE", `/price/${key}`, "must be a finite price, zero or more");
    }
    return number;
  };
  const asOf = asText(item.as_of, "/price/as_of", "ERR_CASSETTE_PRICE", 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(asOf))
    fail("ERR_CASSETTE_PRICE", "/price/as_of", "must be YYYY-MM-DD");
  return {
    currency: "USD",
    inputPerMtok: rate("input_per_mtok"),
    cachedInputPerMtok: rate("cached_input_per_mtok"),
    outputPerMtok: rate("output_per_mtok"),
    asOf,
  };
}

/** Check a parsed cassette value. Throws a TestkitError with a stable code and the place of the problem. */
export function parseCassette(input: unknown): Cassette {
  const root = asObject(input, "", "ERR_CASSETTE_FIELD", [
    "cassette_version",
    "name",
    "description",
    "model",
    "price",
    "turns",
  ]);
  if (root.cassette_version !== CASSETTE_VERSION) {
    fail("ERR_CASSETTE_VERSION", "/cassette_version", `must be ${CASSETTE_VERSION}`);
  }
  const model = asObject(root.model, "/model", "ERR_CASSETTE_FIELD", ["id", "provider"]);
  const turns = asArray(root.turns, "/turns", "ERR_CASSETTE_FIELD");
  if (turns.length === 0)
    fail("ERR_CASSETTE_FIELD", "/turns", "a cassette needs at least one turn");
  return {
    name: asText(root.name, "/name", "ERR_CASSETTE_FIELD", 200),
    description:
      root.description === undefined
        ? null
        : asText(root.description, "/description", "ERR_CASSETTE_FIELD", 2000),
    model: {
      id: asText(model.id, "/model/id", "ERR_CASSETTE_FIELD", 200),
      provider: asText(model.provider, "/model/provider", "ERR_CASSETTE_FIELD", 200),
    },
    price: root.price === undefined ? null : priceOf(root.price),
    turns: turns.map((turn, index) => turnOf(turn, `/turns/${index}`, index)),
  };
}

/** Read a cassette file. Duplicate keys and invalid numbers are refused by the strict reader. */
export function readCassetteText(text: string): Cassette {
  return parseCassette(parseStrict(text));
}

export function loadCassette(path: string): Cassette {
  let text: string;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new TestkitError("ERR_CASSETTE_READ", `the cassette file cannot be read: ${path}`);
  }
  return readCassetteText(text);
}
