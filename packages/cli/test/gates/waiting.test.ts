/**
 * Gate M2, clause 3 (plan §18, M2): waiting agents make zero model calls (plan §8.3, M2.3 R3).
 *
 * Two parts of one task run at the same time on one model of this computer. That model has one place for its requests, so one part waits
 * while the other one is answered. The model server of the test counts every request it gets, and it answers only when the test says so:
 * while one answer is on its way, no other request may come. Only the real command, the real kernel and the real processes take part; the
 * model is played over HTTP.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { args, call, closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { flat, partOf, runsIn, switchOn } from "../support/team.ts";
import type { Said } from "../support/terminal.ts";
import { Thinking, twoModels, UNASKED } from "../support/two-models.ts";
import { Workshop } from "../support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
  await shop.scene([says(text("Ναι."))]);
  await switchOn(shop, "parallel");
});
afterAll(async () => {
  await closeReplays();
  await shop.close();
});

/** An answer with a time waits until the test lets the model go on. */
const WAITS = 1;
const done = (words: string) => says(text(words, WAITS));
const write = (path: string, content: string) => ({
  chunks: [call("c1", "write"), { ...args({ path, text: content }), delay_ms: WAITS }],
  finish: "tool_use",
});
/** An agent that does not wait for its place sends its request within a few milliseconds. Longer is only slower, and shorter could miss it. */
const LOOK_MS = 2_000;

it("a part that waits for the one place of its model sends no request while the other part holds it", async () => {
  const thinking = new Thinking();
  const { small, large } = await twoModels(
    shop,
    [
      partOf("part-1", write("one/x.txt", "1\n")),
      partOf("part-1", done("Το πρώτο μέρος είναι έτοιμο.")),
      partOf("part-2", write("two/x.txt", "2\n")),
      partOf("part-2", done("The second part is done.")),
    ],
    UNASKED,
    { takesTime: thinking },
  );
  const { requests } = small.player;
  const parts = ["--part", "one: write one/x.txt", "--part", "two: write two/x.txt"];
  let ended: Said | null = null;
  const running = shop
    .cli(["run", "Δύο φάκελοι", "--mode", "accept-edits", ...parts])
    .then((said) => {
      ended = said;
      return said;
    });
  // Waits for a state. If the run ends before the state comes, the test fails with what the run said.
  const until = async (holds: () => Promise<boolean>) => {
    while (!(await holds())) {
      if (ended !== null) throw new Error(`the run ended before the state: ${flat(ended)}`);
      await new Promise((next) => setTimeout(next, 10));
    }
  };
  const working = async () =>
    (await runsIn(shop)).filter((one) => one.parent_run_id !== null && one.state === "running");

  const atOnce: number[] = [];
  for (let answered = 0; answered < 4; answered += 1) {
    await until(async () => requests.length > answered);
    // The second part begins after the first answer. From then on until one of them has its last answer, both want the place.
    if (answered === 1) await until(async () => (await working()).length === 2);
    await new Promise((next) => setTimeout(next, LOOK_MS));
    atOnce.push(requests.length - answered);
    thinking.goOn();
  }
  // More answers than there are requests, so that nothing hangs when somebody has not waited.
  for (let more = 0; more < 50; more += 1) thinking.goOn();
  const ran = await running;
  expect(ran.exit, flat(ran)).toBe(0);
  expect(atOnce, "requests that the model had at the same time").toEqual([1, 1, 1, 1]);
  expect([requests.length, large.player.requests.length]).toEqual([4, 0]);
  // Both parts come together on a branch of their own, as in the other tests of parts.
  const branch =
    shop
      .git("branch", "--format=%(refname:short)")
      .split("\n")
      .find((name) => name !== "" && name !== "main") ?? "";
  expect(shop.git("show", `${branch}:one/x.txt`)).toBe("1\n");
  expect(shop.git("show", `${branch}:two/x.txt`)).toBe("2\n");
}, 300_000);
