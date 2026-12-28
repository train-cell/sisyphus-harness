/** A run without a person: what the model hears when it asks again and again for what nobody can allow (seen live on 2026-12-28: 61 questions in 60 turns). */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const PLAIN = "nobody is here who could allow it";
const STOP = "Do what needs no yes, or end now and say what you could not do and why.";

it("tells the model after the fourth question that no other way gets a yes either", async () => {
  const asks = ["Y", "m", "d", "H", "M"].map((part) => bash(`date -u +%${part}`));
  const server = await shop.scene([...asks, says(text("Χωρίς ναι δεν γίνεται."))]);
  const ran = await shop.cli(["run", "Τρέξε κάτι"]);
  expect(ran.exit, ran.err).toBe(0);
  const heard = server.player.requests
    .map(({ request: { messages } }) => messages.at(-1)?.text ?? "")
    .slice(1);
  expect(heard).toHaveLength(5);
  for (const one of heard) expect(one).toContain(PLAIN);
  expect(heard.map((one) => one.includes(STOP))).toEqual([false, false, false, true, true]);
  // The same words each time: a repeated failure is still known as the same one.
  expect(heard[3]).toBe(heard[4]);
});
