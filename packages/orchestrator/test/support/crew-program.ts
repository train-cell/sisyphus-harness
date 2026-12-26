/**
 * A crew as a program of its own, so that a test can kill it. It reads what to do from its standard input. Where it is told to hold, it says
 * so and stands still, and the test ends it there with SIGKILL.
 */
import { text } from "node:stream/consumers";
import { KernelClient } from "@harness/protocol";
import type { NewEvent } from "@harness/runtime";
import { type CrewOrder, HOLDS, Leader, leads } from "./assembly.ts";

const { desk, holdAt, given } = JSON.parse(await text(process.stdin)) as CrewOrder;
const { appHome } = desk;
const system = await KernelClient.connect({ appHome, as: "system" });
const owner = await KernelClient.connect({ appHome, as: "owner" });
let gone = 0;
const hold = async ({ payload }: NewEvent, isWritten: boolean): Promise<void> => {
  if (holdAt === null || isWritten !== (holdAt.isWritten ?? false)) return;
  if ((payload.change ?? payload.phase) !== holdAt.change || payload.card !== holdAt.card) return;
  gone += 1;
  if (gone <= (holdAt.after ?? 0)) return;
  process.stdout.write(`${HOLDS}\n`);
  // Held by a timer, because a program with nothing to wait for would end.
  await new Promise((done) => setTimeout(done, 600_000));
};
const never = new AbortController().signal;
if (given !== undefined) await leads(desk, { system, owner }, given, () => undefined, never);
else {
  const leader = await Leader.begin(desk, { system, owner }, () => undefined, hold);
  await (await leader.crew([], 4, never)).work();
  await leader.close();
}
system.close();
owner.close();
