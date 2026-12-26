/**
 * The plugin's own cases, in `cases.json`. `negative` lists inputs that the plugin must refuse, each with the code it must refuse
 * with. `positive` lists inputs that it must accept. The inputs are data: the kit gives them to the entry of the plugin, in the sandbox.
 */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { OrganError } from "./errors.ts";

export interface NegativeCase {
  readonly case_id: string;
  readonly input: unknown;
  readonly refuse: string;
}

export interface PositiveCase {
  readonly case_id: string;
  readonly input: unknown;
}

export interface PluginCases {
  readonly negative: readonly NegativeCase[];
  readonly positive: readonly PositiveCase[];
}

/** A code that a plugin refuses with: capital letters, digits and underscores, after `ERR_`. */
const CODE = /^ERR_[A-Z0-9_]+$/;

/** A JSON text with its object keys in order, so the same input has the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/** Reads `cases.json` of the folder. A folder without it has no cases, and the checks say so. A malformed file is refused. */
export function loadCases(folder: string): PluginCases {
  const path = join(folder, "cases.json");
  if (!existsSync(path)) return { negative: [], positive: [] };
  let value: unknown;
  try {
    value = JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // intentionally ignored: the refusal below names the file, and the text is not echoed
    throw new OrganError("ERR_CASES", "cases.json is not JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw new OrganError(
      "ERR_CASES",
      "cases.json must be an object with the lists negative and positive",
    );
  const { negative, positive } = value as Record<string, unknown>;
  if (!Array.isArray(negative) || !Array.isArray(positive))
    throw new OrganError("ERR_CASES", "cases.json needs the lists negative and positive");
  const ids = new Set<string>();
  const idOf = (item: unknown): string => {
    if (
      typeof item !== "object" ||
      item === null ||
      typeof (item as { case_id?: unknown }).case_id !== "string"
    )
      throw new OrganError("ERR_CASES", "every case needs a case_id");
    const id = (item as { case_id: string }).case_id;
    if (ids.has(id)) throw new OrganError("ERR_CASES", `the case_id ${id} is used twice`);
    ids.add(id);
    return id;
  };
  const negatives = negative.map((item): NegativeCase => {
    const id = idOf(item);
    const { input, refuse } = item as { input?: unknown; refuse?: unknown };
    if (typeof refuse !== "string" || !CODE.test(refuse))
      throw new OrganError("ERR_CASES", `the case ${id} must name the code it refuses with`);
    return { case_id: id, input, refuse };
  });
  const positives = positive.map(
    (item): PositiveCase => ({ case_id: idOf(item), input: (item as { input?: unknown }).input }),
  );
  return { negative: negatives, positive: positives };
}
