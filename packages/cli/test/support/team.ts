/** Models that answer several agents, each one by the words that only it gets. */
import type { Said } from "./terminal.ts";
import type { Workshop } from "./workshop.ts";

/** Only for a request whose last message, a result of a tool or the system prompt has these words. Every request ends with the branch of its agent. */
export const at = (contains: string, turn: object) => ({ ...turn, when: { contains } });

/** The first try of a part. */
export const partOf = (card: string, turn: object, attempt = 1) =>
  at(`-${card}-${attempt}, at`, turn);

export type FlagName = "planned" | "parallel" | "scripted" | "critic" | "external";

export async function switchOn(shop: Workshop, ...names: readonly FlagName[]): Promise<void> {
  for (const name of names) {
    const { exit, err } = await shop.cli(["flags", "set", `orchestration.${name}`, "on"]);
    if (exit !== 0) throw new Error(err);
  }
}

export async function switchOff(shop: Workshop, ...names: readonly FlagName[]): Promise<void> {
  for (const name of names) await shop.cli(["flags", "set", `orchestration.${name}`, "off"]);
}

/** The text without its line breaks, because each line fits the width of a terminal. */
export const flat = ({ out, err }: Pick<Said, "out" | "err">): string =>
  `${err}\n${out}`.replaceAll(/\s+/g, " ");

export interface Lines {
  readonly run_id: string;
  readonly goal: string;
  readonly session_id: string;
  readonly parent_run_id: string | null;
  readonly state: string;
  readonly state_reason: string | null;
}

/** All runs of the kernel, the oldest first. */
export async function runsIn(shop: Workshop): Promise<readonly Lines[]> {
  const { runs } = await shop.at.system.call("run.list", { limit: 500 });
  return runs.toReversed();
}
