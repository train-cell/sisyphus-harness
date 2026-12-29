/** Waits until the computer has room for a measurement, and says for what (plan Appendix J1). */
import { setTimeout as pause } from "node:timers/promises";
import { BRAND } from "@harness/protocol";

/** What the kernel says background work waits for. */
export const ROOM_WORDS: Readonly<Record<string, string>> = {
  foreground: "one of your runs works",
  memory: "memory is short",
  memory_unknown: "the system does not say how much memory is free",
  load: "other programs keep the processor busy",
  load_unknown: "the system does not say how busy the processor is",
  gpu: "a model or another program uses the graphics processor",
  battery: "the battery is low",
  battery_unknown: "the system does not say how full the battery is",
  heat: "the computer is hot",
  loaded_model: "another model is in the memory of the model server",
};
/** The measurement itself does this, so it cannot wait until it is over. */
const OWN_WORK = new Set(["load", "gpu", "heat"]);

export interface Wait {
  /** `background_waits_for` of the kernel. */
  readonly ask: () => Promise<readonly string[]>;
  readonly say: (text: string) => void;
  readonly signal: AbortSignal;
  readonly everyMs?: number;
  /** The command that waits, for the hint how to go on without it. */
  readonly command?: string;
  /** True between two parts of the measurement. */
  readonly isOwnWork?: boolean;
}

export async function waitForRoom(wait: Wait): Promise<void> {
  const { ask, say, signal, everyMs = 2_000, isOwnWork = false } = wait;
  const { command = "bench hardware" } = wait;
  let last = "";
  for (;;) {
    signal.throwIfAborted();
    const reasons = (await ask()).filter((reason) => !(isOwnWork && OWN_WORK.has(reason)));
    if (reasons.length === 0) return;
    const why = reasons.map((reason) => ROOM_WORDS[reason] ?? reason).join(", and ");
    if (why !== last)
      say(`Waiting, because ${why}. Without waiting: ${BRAND.command} ${command} --now`);
    last = why;
    await pause(everyMs, undefined, { signal });
  }
}
