/**
 * What a part has to show in the stage (plan H4: "Verify the integrated diff"): its own definition of done, and that nothing breaks which was
 * whole before it. A check of the task that failed before the part came says nothing about the part.
 */
import type { AcceptanceCheck, CheckResult } from "@harness/runtime";
import type { Judge } from "../crew/hands.ts";
import type { Stage } from "../stage/stage.ts";

/** Runs one command in the stage. */
export type RunCommand = (command: string, signal: AbortSignal) => Promise<CheckResult>;

export const commandsOf = (checks: readonly AcceptanceCheck[]): readonly string[] =>
  checks.flatMap(({ kind, target, required }) =>
    required && (kind === "command" || kind === "test") ? [target] : [],
  );

export function stageJudge(
  stage: Pick<Stage, "asAccepted">,
  whole: readonly string[],
  run: RunCommand,
): Judge {
  /** Commands of the whole task that fail with everything accepted so far. */
  const broken = new Set<string>();
  return async (done, signal) => {
    for (const command of done) {
      const { outcome, detail } = await run(command, signal);
      if (outcome !== "passed") return `${command}: ${detail}`;
    }
    for (const command of whole) {
      if (done.includes(command)) continue;
      const { outcome, detail } = await run(command, signal);
      if (outcome === "passed") {
        broken.delete(command);
        continue;
      }
      if (broken.has(command)) continue;
      const before = await stage.asAccepted(() => run(command, signal));
      if (before.outcome === "passed")
        return `${command} passed before this part came, and with it: ${detail}`;
      broken.add(command);
    }
    return null;
  };
}
