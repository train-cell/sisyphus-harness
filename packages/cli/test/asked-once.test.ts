/**
 * Whether the tokenizer of the model is there is asked once for each request (plan §7.3 H6, §19.9 round 3), however many texts are counted
 * for it. Not less often: a tokenizer that somebody finds during a run counts from the next request on. A real run over the real kernel.
 * stands in: the replay server, for a model, which would cost money.
 */
import { KernelClient } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, expect, it, vi } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { flat } from "./support/team.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await closeReplays();
});
afterAll(() => shop.close());

/** How often each request asked for the tokenizer, and how many texts were counted, in one task. */
async function askedIn(...words: string[]): Promise<{ looks: number[]; texts: number }> {
  // watches: what the run asks of the real kernel
  const asked = vi.spyOn(KernelClient.prototype, "call");
  const done = await shop.cli(["run", ...words]);
  expect(done.exit, flat(done)).toBe(0);
  const looks = [0];
  let texts = 0;
  for (const [method] of asked.mock.calls) {
    if (method === "tokenizer.list_profiles") looks[looks.length - 1] = (looks.at(-1) ?? 0) + 1;
    if (method === "tokenizer.count") texts += 1;
    // The context of a request is saved when it is ready.
    if (method === "ledger.save_turn_snapshot") looks.push(0);
  }
  asked.mockRestore();
  return { looks: looks.slice(0, -1), texts };
}

it("asks once for each request, and counts every text", async () => {
  await shop.scene([
    ...["c1", "c2", "c3"].map((id) => calls(call(id, "read"), args({ path: "a.txt" }))),
    says(text("Έχει μία γραμμή.")),
    says(text("Ναι.")),
  ]);
  const first = await askedIn("Διάβασε το a.txt τρεις φορές");
  expect(first.looks).toEqual([1, 1, 1, 1]);
  expect(first.texts).toBeGreaterThan(7);
  // The next task counts the whole conversation again, and asks as often as a short one.
  const next = await askedIn("--continue", "Σίγουρα;");
  expect(next.looks).toEqual([1]);
  expect(next.texts).toBeGreaterThan(7);
});
