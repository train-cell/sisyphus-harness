/**
 * What the curator has done in a night (plan §9.1, §9.3), as the engine writes it down in `evals/curator/<day>.json`
 * (`python/harness_evolve/night/curate.py`): the skills that nobody uses, and the notes that say something twice. With it stands what the night has
 * found and leaves to the person (plan §13, function 4): abilities that were missing, and plugins to put away or that say the same. The sentence is
 * empty when nothing is new since the night before, and then nobody hears of it.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteNight } from "@harness/bff";

export const CURATED = join("evals", "curator");
const NAME = /^\d{4}-\d{2}-\d{2}\.json$/;
const FORMAT = "curator/1";
/** All its sentences together. What is longer was not written by the engine. One message of the channel has room for 4,000. */
export const CURATED_SENTENCES = 3_000;

export interface Curated {
  /** When it looked last. */
  readonly at: string;
  readonly said: SiteNight["said"];
}

/** The nights of which there is a record, by their day. */
export function curatedNights(appHome: string): string[] {
  try {
    return readdirSync(join(appHome, CURATED))
      .filter((name) => NAME.test(name))
      .map((name) => name.slice(0, -".json".length));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

/** Null when there is nothing to tell. */
export function readCurated(appHome: string, night: string): Curated | null {
  let told: unknown;
  try {
    told = JSON.parse(readFileSync(join(appHome, CURATED, `${night}.json`), "utf8"));
  } catch (error) {
    // intentionally ignored: a record that is not there, or that is damaged, says nothing, and nothing is decided by it
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    throw error;
  }
  const { format, said, skills, notes, plugins, gaps } = membersOf(told);
  const { en, el } = membersOf(said);
  if (format !== FORMAT || !isText(en) || !isText(el)) return null;
  const parts = [skills, notes, plugins, gaps].map((part) => membersOf(part).at_utc);
  const at = parts.filter(isText).toSorted().at(-1);
  return {
    at: at ?? "",
    said: { en: en.slice(0, CURATED_SENTENCES), el: el.slice(0, CURATED_SENTENCES) },
  };
}

const isText = (value: unknown): value is string => typeof value === "string" && value !== "";
const membersOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
