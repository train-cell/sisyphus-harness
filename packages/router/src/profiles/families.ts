/**
 * What is known about the servers that offer models, as data in `defaults/profiles/families/`: how each is recognized, which question it
 * answers about a model, and what nobody can know from it. Without a number: a value that nobody has said is unknown, and it says why.
 */
import { readdirSync, readFileSync } from "node:fs";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseStrict } from "@harness/protocol";
import { RouterError } from "../errors.ts";

export const ASKS = ["ollama", "lm_studio", "llama_cpp", "list", "nothing"] as const;
export type Asks = (typeof ASKS)[number];

export const FACTS = ["revision", "quantization", "context_window"] as const;
export type FactName = (typeof FACTS)[number];

export interface Family {
  readonly family: string;
  readonly name: string;
  /** What the server writes as the owner of a model in its list. */
  readonly owned_by: readonly string[];
  readonly asks: Asks;
  readonly unknown: readonly { readonly what: FactName; readonly why: string }[];
  /** Where the documentation says so. */
  readonly source?: string;
}

const FOLDER = resolve(fileURLToPath(import.meta.url), "../../../../../defaults/profiles/families");
const MEMBERS = ["format", "family", "name", "owned_by", "asks", "unknown", "source"];

let known: ReadonlyMap<string, Family> | null = null;

export function families(): ReadonlyMap<string, Family> {
  known ??= readFamilies(FOLDER);
  return known;
}

export function readFamilies(folder: string): ReadonlyMap<string, Family> {
  const found = new Map<string, Family>();
  for (const file of readdirSync(folder).sort()) {
    if (!file.endsWith(".json")) continue;
    const family = familyIn(readFileSync(join(folder, file), "utf8"), basename(file, ".json"));
    found.set(family.family, family);
  }
  for (const name of ["local", "remote"])
    if (!found.has(name)) throw broken(name, "it is needed and not there");
  return found;
}

function familyIn(text: string, file: string): Family {
  const value = parseStrict(text) as { readonly [name: string]: unknown };
  const { format, family, name, owned_by, asks, unknown, source } = value;
  const other = Object.keys(value).find((member) => !MEMBERS.includes(member));
  if (other !== undefined) throw broken(file, `"${other}" means nothing`);
  if (format !== "model_family/1") throw broken(file, "format is not model_family/1");
  if (family !== file) throw broken(file, "family is not the name of the file");
  if (typeof name !== "string" || name === "") throw broken(file, "it has no name");
  if (!isTexts(owned_by)) throw broken(file, "owned_by is a list of texts");
  if (!ASKS.includes(asks as Asks)) throw broken(file, `asks is one of ${ASKS.join(", ")}`);
  if (!Array.isArray(unknown) || !unknown.every(isGap))
    throw broken(file, "unknown is a list of what and why");
  if (source !== undefined && typeof source !== "string") throw broken(file, "source is a text");
  return value as unknown as Family;
}

const isTexts = (value: unknown): boolean =>
  Array.isArray(value) && value.every((one) => typeof one === "string" && one !== "");

const isGap = (value: unknown): boolean => {
  const { what, why } = (value ?? {}) as { readonly [name: string]: unknown };
  return FACTS.includes(what as FactName) && typeof why === "string" && why !== "";
};

const broken = (file: string, why: string): RouterError =>
  new RouterError("ERR_FAMILY", `defaults/profiles/families/${file}.json: ${why}`);
