/** Hooks as an owner makes and approves them, with the real command and the real kernel. */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HookEvent } from "@harness/hooks";
import { expect } from "vitest";
import { flat } from "./team.ts";
import type { Workshop } from "./workshop.ts";

/**
 * A hook at any event. `answer` is a function of JavaScript that gets the arguments of the event. It is in the folder of the hook, so the
 * yes of the owner holds for it too.
 */
export async function hookAt(
  shop: Workshop,
  { id, event, security = true }: { id: string; event: HookEvent; security?: boolean },
  answer: string,
): Promise<void> {
  const folder = join(shop.at.home, "hooks", id);
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, "guard.mjs"),
    `import { readFileSync } from "node:fs";
const { arguments: given } = JSON.parse(readFileSync(0, "utf8"));
const answer = (${answer})(given);
process.stdout.write(JSON.stringify(answer));
`,
  );
  const manifest = {
    ...{ hook_id: id, event, priority: 10, security, timeout_ms: 5000 },
    command: ["node", "guard.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
  const yes = await shop.cli(["hooks", "approve", id, "--yes"]);
  expect(yes.exit, flat(yes)).toBe(0);
}

/** A hook that decides whether an agent may begin. */
export const guardAtStart = (shop: Workshop, id: string, answer: string): Promise<void> =>
  hookAt(shop, { id, event: "SubagentStart" }, answer);
