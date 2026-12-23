/**
 * What became of an effect whose outcome nobody knows (plan H1: a timeout is no proof of failure). The runtime never does
 * it again to find out. It looks, says what it saw, and goes on only when every open effect is known.
 */
import type { Clock } from "../clock.ts";
import type { EffectRef, RunStore } from "../kernel/run-store.ts";
import type { Journal } from "./journal.ts";
import type { ToolHost } from "./ports.ts";

export interface Fate {
  readonly effect: EffectRef;
  readonly seen: "applied" | "not_applied" | "unknown";
}

export interface Looker {
  readonly host: ToolHost;
  readonly store: RunStore;
  readonly journal: Journal;
  readonly clock: Clock;
  /** How long one look may take. */
  readonly graceMs: number;
}

/** Looks at every open effect of the run. The run moves on only when all of them are known. */
export async function lookAtOpenEffects(looker: Looker): Promise<readonly Fate[]> {
  const { openEffects } = await looker.store.account();
  const fates: Fate[] = [];
  for (const effect of openEffects) {
    const seen = await look(looker, effect);
    if (seen !== "unknown") await looker.store.reconcile(effect.effect_id);
    fates.push({ effect, seen });
  }
  if (fates.length > 0 && allKnown(fates)) {
    await looker.journal.event({
      type: "status",
      payload: {
        phase: "reconciled",
        effects: fates.map(({ effect, seen }) => ({ effect_id: effect.effect_id, seen })),
      },
      nextState: "running",
    });
  }
  return fates;
}

export const allKnown = (fates: readonly Fate[]): boolean =>
  fates.every((fate) => fate.seen !== "unknown");

/** For the model: one line for each effect. */
export function fateLines(fates: readonly Fate[]): string {
  const words = {
    applied: "it happened",
    not_applied: "it did not happen",
    unknown: "it is not known whether it happened",
  };
  return fates.map(({ effect, seen }) => `- ${effect.target}: ${words[seen]}`).join("\n");
}

/** One look, with its own time limit. It goes on after a cancel, because the receipt needs the answer. */
async function look(looker: Looker, effect: EffectRef): Promise<Fate["seen"]> {
  const { host, clock, graceMs } = looker;
  if (host.probe === undefined) return "unknown";
  const limit = new AbortController();
  let stopTimer = () => {};
  const late = new Promise<Fate["seen"]>((done) => {
    stopTimer = clock.after(graceMs, () => {
      limit.abort();
      done("unknown");
    });
  });
  try {
    return await Promise.race([host.probe(effect, limit.signal), late]);
  } catch {
    // A look that failed has seen nothing.
    return "unknown";
  } finally {
    stopTimer();
  }
}
