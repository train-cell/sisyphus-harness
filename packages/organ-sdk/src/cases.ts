/**
 * The plugin's own cases, in `cases.json`. `negative` lists inputs that the plugin must refuse, each with the code it must refuse
 * with. `positive` lists inputs that it must accept, with the answer when that is to be compared. The inputs are data: the kit gives
 * them to the entry of the plugin, in the sandbox.
 */
import { parseStrict } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import { MOST_BYTES, type PluginFile } from "./files.ts";

export const CASES_FILE = "cases.json";

export interface NegativeCase {
  readonly case_id: string;
  readonly input: unknown;
  readonly refuse: string;
}

export interface PositiveCase {
  readonly case_id: string;
  readonly input: unknown;
  /** What the plugin must answer. Without it, any answer that is no refusal will do. */
  readonly answer?: unknown;
}

export interface PluginCases {
  readonly negative: readonly NegativeCase[];
  readonly positive: readonly PositiveCase[];
}

/** A code that a plugin refuses with: capital letters, digits and underscores, after `ERR_`. */
const CODE = /^ERR_[A-Z0-9_]+$/;
/** An ID stands in the report, so it holds nothing that a report should not show. */
const ID = /^[\p{L}\p{N}][\p{L}\p{N}_.-]{0,63}$/u;

/** A JSON text with its object keys in order, so the same input has the same text. */
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (typeof value === "object" && value !== null) {
    const keys = Object.keys(value).sort();
    return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

const MOST_CASES = 100;
const LISTS = ["negative", "positive"];
const MEMBERS = {
  negative: ["case_id", "input", "refuse"],
  positive: ["case_id", "input", "answer"],
};

function objectOf(value: unknown, what: string): Record<string, unknown> {
  if (typeof value === "object" && value !== null && !Array.isArray(value))
    return value as Record<string, unknown>;
  throw new OrganError("ERR_CASES", `${what} must be an object`);
}

/** Refuses a member that nobody reads: a misspelled `answer` would never be compared, and nobody would notice. */
function onlyMembers(value: Record<string, unknown>, known: readonly string[], what: string): void {
  const other = Object.keys(value).find((key) => !known.includes(key));
  if (other !== undefined)
    throw new OrganError(
      "ERR_CASES",
      `${what} has a member that is not one of ${known.join(", ")}`,
    );
}

/** Reads the `cases.json` of a plugin. One without it has no cases, and the checks say so. A malformed file is refused. */
export function loadCases({ files }: { readonly files: readonly PluginFile[] }): PluginCases {
  const file = files.find((one) => one.path === CASES_FILE);
  if (file === undefined) return { negative: [], positive: [] };
  let parsed: unknown;
  try {
    parsed = parseStrict(new TextDecoder().decode(file.bytes), MOST_BYTES);
  } catch {
    // intentionally ignored: the refusal below names the file, and the text is not echoed
    throw new OrganError("ERR_CASES", `${CASES_FILE} is not strict JSON`);
  }
  const whole = objectOf(parsed, CASES_FILE);
  onlyMembers(whole, LISTS, CASES_FILE);
  const { negative, positive } = whole;
  if (!Array.isArray(negative) || !Array.isArray(positive))
    throw new OrganError("ERR_CASES", `${CASES_FILE} needs the lists negative and positive`);
  if (negative.length + positive.length > MOST_CASES)
    throw new OrganError("ERR_CASES", `${CASES_FILE} has more than ${MOST_CASES} cases`);
  const ids = new Set<string>();
  const read = (item: unknown, list: keyof typeof MEMBERS) => {
    const value = objectOf(item, "a case");
    const { case_id: id, input } = value;
    if (typeof id !== "string" || !ID.test(id))
      throw new OrganError("ERR_CASES", "every case needs a case_id of letters, digits and _ . -");
    if (ids.has(id)) throw new OrganError("ERR_CASES", `the case_id ${id} is used twice`);
    ids.add(id);
    onlyMembers(value, MEMBERS[list], `the case ${id}`);
    if (input === undefined) throw new OrganError("ERR_CASES", `the case ${id} has no input`);
    return { case_id: id, input, value };
  };
  return {
    negative: negative.map((item): NegativeCase => {
      const { case_id, input, value } = read(item, "negative");
      const { refuse } = value;
      if (typeof refuse !== "string" || !CODE.test(refuse))
        throw new OrganError("ERR_CASES", `the case ${case_id} must name the code it refuses with`);
      return { case_id, input, refuse };
    }),
    positive: positive.map((item): PositiveCase => {
      const { case_id, input, value } = read(item, "positive");
      return "answer" in value ? { case_id, input, answer: value.answer } : { case_id, input };
    }),
  };
}
