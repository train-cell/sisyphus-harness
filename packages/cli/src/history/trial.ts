/**
 * What is set aside for the trial of a change (plan §10.6): the most that it may use, and until when. The engine keeps it in runs of its own, whose
 * names say which change they are for (`python/harness_evolve/propose/runs.py`). Without it nobody can try the change, at night or by hand.
 */
import { createHash } from "node:crypto";
import { type AnyChange, isLesson, standingOf } from "@harness/bff/wire";
import type { KernelClient } from "@harness/protocol";
import { localTime } from "../show/look.ts";
import { idOf } from "./about.ts";
import type { Language } from "./language.ts";
import type { Words } from "./words.ts";

type System = Pick<KernelClient, "call">;

export interface SetAside {
  readonly tokens: number;
  /** Null: nobody knows what its model costs. */
  readonly usd: number | null;
  readonly until: string;
}

/**
 * The conversation of the runs that ask for a trial. The kernel counts them as work of a job, and they stand open for as long as the trial takes.
 */
export const ENGINE_SESSION = "evolve-engine";
/** The states in which a change can still wait for its trial, or be in the middle of it. */
const ON_TRIAL: ReadonlySet<string> = new Set(["staged", "evaluating"]);
/** What waits for a trial. A lesson of the person waits for the person, and for no trial. */
export const waitsForTrial = (one: AnyChange): boolean =>
  !isLesson(one) && ON_TRIAL.has(standingOf(one));

/** How one of these stands, wherever it is named: it waits for its trial, or nothing is set aside and nobody can try it. */
export const trialWords = (one: AnyChange, aside: ReadonlyMap<string, SetAside>, words: Words) =>
  aside.has(idOf(one)) ? words.waitsForTrial : words.waitsForNothing;

/** For each of these changes what is set aside for it. One that is missing here cannot be tried. */
export async function setAsideFor(
  system: System,
  changes: readonly AnyChange[],
): Promise<ReadonlyMap<string, SetAside>> {
  const wanted = new Set(changes.filter(waitsForTrial).map(idOf));
  const found = new Map<string, SetAside>();
  if (wanted.size === 0) return found;
  const open = { session_id: ENGINE_SESSION, open: true, limit: 500 };
  const { runs } = await system.call("run.list", open);
  for (const { run_id } of runs) {
    const id = `cand-${createHash("sha256").update(run_id).digest("hex").slice(0, 32)}`;
    if (!wanted.has(id)) continue;
    const { contract } = await system.call("run.get", { run_id });
    const { max_tokens: tokens, max_cost_usd: usd = null } = contract.caps;
    const { deadline_utc: until } = contract;
    // The engine writes both into every contract of its own.
    if (tokens === undefined || until === undefined) continue;
    found.set(id, { tokens, usd, until });
  }
  return found;
}

/** Whether somebody can try it, in one line. */
export function trialText(set: SetAside | undefined, language: Language, words: Words): string {
  if (set === undefined) return words.noTrial;
  const tokens = set.tokens.toLocaleString(language === "el" ? "el-GR" : "en-US");
  const dollars = set.usd === null || set.usd === 0 ? null : set.usd.toFixed(2);
  return words.trialWaits(tokens, dollars, localTime(set.until));
}
