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

/**
 * Looks at every open effect of the run, at all of them in the time of one look. The run moves on only when all of them are
 * known. `mayStillHappen`: the tool was left behind and still works, so what has not happened yet is not known.
 */
export async function lookAtOpenEffects(
  looker: Looker,
  mayStillHappen = false,
): Promise<readonly Fate[]> {
  const { openEffects } = await looker.store.account();
  const fates = await Promise.all(
    openEffects.map(async (effect): Promise<Fate> => {
      const seen = await look(looker, effect);
      return { effect, seen: mayStillHappen && seen === "not_applied" ? "unknown" : seen };
    }),
  );
  for (const { effect, seen } of fates) {
    if (seen !== "unknown") await looker.store.reconcile(effect.effect_id);
  }
  if (fates.length > 0 && allKnown(fates)) {
    await reconciled(
      looker,
      fates.map(({ effect, seen }) => ({ effect_id: effect.effect_id, seen })),
    );
  }
  return fates;
}

/**
 * Closes effects that are known not to have happened: the tool was never called, or it says itself that it did nothing.
 * There is no state for that in the record, so they take the way of every effect that turned out in another way.
 */
export async function closeUndone(looker: Looker, effectIds: readonly string[]): Promise<void> {
  if (effectIds.length === 0) return;
  for (const id of effectIds) await looker.store.settle(id, "unknown");
  for (const id of effectIds) await looker.store.reconcile(id);
  await reconciled(
    looker,
    effectIds.map((effect_id) => ({ effect_id, seen: "not_applied" })),
  );
}

async function reconciled(
  { journal }: Looker,
  effects: readonly { readonly effect_id: string; readonly seen: Fate["seen"] }[],
): Promise<void> {
  await journal.event({
    type: "status",
    payload: { phase: "reconciled", effects },
    nextState: "running",
  });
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
  const late = Promise.withResolvers<Fate["seen"]>();
  const stopTimer = clock.after(graceMs, () => {
    limit.abort();
    late.resolve("unknown");
  });
  try {
    return await Promise.race([host.probe(effect, limit.signal), late.promise]);
  } catch {
    // A look that failed has seen nothing.
    return "unknown";
  } finally {
    stopTimer();
  }
}
