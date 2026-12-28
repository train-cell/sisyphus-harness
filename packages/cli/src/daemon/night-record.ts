/**
 * What the engine writes down of a night in `evals/nights/<day>.json` (`python/harness_evolve/night/book.py`): its steps with their time, their
 * tokens and their end, and one sentence for the person. There is no word of a conversation in it. Nothing is decided by it: what was
 * proposed and what the gate has said stands in the kernel.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteNight, SiteNightStep } from "@harness/bff";
import { curatedNights, readCurated } from "./curated.ts";

export const NIGHTS = join("evals", "nights");
const NAME = /^\d{4}-\d{2}-\d{2}\.json$/;
const FORMAT = "night/1";
/** A sentence or a code that is longer was not written by the engine. */
const LONGEST = 600;

/** The nights that can be read, the newest first: what was tried, and what the curator has said. */
export function readNights(appHome: string, most: number): SiteNight[] {
  const days = new Set([...triedNights(appHome), ...curatedNights(appHome)]);
  const nights: SiteNight[] = [];
  for (const night of [...days].toSorted().toReversed()) {
    if (nights.length === most) break;
    const found = wholeNight(appHome, night);
    if (found !== null) nights.push(found);
  }
  return nights;
}

function wholeNight(appHome: string, night: string): SiteNight | null {
  const [tried, curated] = [readNight(appHome, night), readCurated(appHome, night)];
  if (curated === null) return tried;
  const { at, said } = curated;
  if (tried !== null) return { ...tried, curated: said };
  return { night, began_utc: at, ended_utc: at, code: null, said, steps: [] };
}

function triedNights(appHome: string): string[] {
  let names: string[];
  try {
    names = readdirSync(join(appHome, NIGHTS));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
  return names.filter((name) => NAME.test(name)).map((name) => name.slice(0, -".json".length));
}

/** What was tried in this night, and nothing of the curator. */
export function readNight(appHome: string, night: string): SiteNight | null {
  let told: unknown;
  try {
    told = JSON.parse(readFileSync(join(appHome, NIGHTS, `${night}.json`), "utf8"));
  } catch (error) {
    // intentionally ignored: a night that nobody has written down, or that is damaged, says nothing.
    if (error instanceof SyntaxError || (error as NodeJS.ErrnoException).code === "ENOENT")
      return null;
    throw error;
  }
  const { format, began_utc, ended_utc, code, said, steps } = membersOf(told);
  if (format !== FORMAT || !Array.isArray(steps)) return null;
  const { en, el } = membersOf(said);
  return {
    night,
    began_utc: text(began_utc) ?? "",
    ended_utc: text(ended_utc),
    code: text(code),
    said: { en: text(en) ?? "", el: text(el) ?? "" },
    steps: steps.map(stepOf),
  };
}

function stepOf(value: unknown): SiteNightStep {
  const step = membersOf(value);
  return {
    what: text(step.what) ?? "?",
    about: text(step.about) ?? "?",
    part: text(step.artifact_id),
    began_utc: text(step.began_utc) ?? "",
    seconds: number(step.seconds),
    attempts: number(step.attempts),
    tokens: number(step.tokens),
    cost_usd: costOf(step),
    // A program that was killed in the middle has written no end.
    result: text(step.result) ?? "stopped",
    why: text(step.why),
    model: text(step.model),
    critic: text(step.critic),
    critic_is_another: typeof step.critic_is_another === "boolean" ? step.critic_is_another : null,
  };
}

/** What the attempts have cost, and the most that the critic can have cost beside them. */
function costOf({ cost_usd, critic_most_usd }: Readonly<Record<string, unknown>>): number | null {
  const cost = number(cost_usd);
  return cost === null ? null : cost + (number(critic_most_usd) ?? 0);
}

const membersOf = (value: unknown): Readonly<Record<string, unknown>> =>
  typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" ? value.slice(0, LONGEST) : null;
const number = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
