/**
 * Gate M2, clause 3 (plan §18, M2): waiting agents make zero model calls (plan §8.3, M2.3 R3).
 *
 * Two parts of one task run at the same time on one model of this computer. That model has one place for its requests, so the second
 * part waits for it. The model server of the test counts every request it gets: while the first part holds the place, the second part
 * must not send one. Only the real command, the real kernel and the real processes take part; the model is played over HTTP.
 */
import { afterAll, beforeAll, expect, it } from "vitest";
import { args, call, closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { flat, switchOn } from "../support/team.ts";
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

const use = (input: number, output: number) => ({
  usage: { dialect: "openai", prompt_tokens: input, completion_tokens: output, cached_tokens: 0 },
});
const done = (words: string) => ({ ...says(text(words)), ...use(500, 20) });
/** A write whose arguments take a moment, so the model holds its answer until the test lets it go on. */
const write = (path: string, content: string, id = "c1") => ({
  chunks: [call(id, "write"), { ...args({ path, text: content }), delay_ms: 1 }],
  finish: "tool_use",
  ...use(300, 10),
});

it("a part that waits for the one place of its model sends no request while the other part holds it", async () => {
  const thinking = new Thinking();
  const { small, large } = await twoModels(
    shop,
    [
      write("one/x.txt", "1\n"),
      done("Το πρώτο μέρος είναι έτοιμο."),
      write("two/x.txt", "2\n"),
      done("The second part is done."),
    ],
    UNASKED,
    { takesTime: thinking },
  );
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

  // The first request is held by the model until the test lets it go on.
  await until(async () => small.player.requests.length > 0);
  // The lead takes the second part only after the first part has its first answer, so that part waits and sends nothing.
  // A request that was sent would be recorded within a few milliseconds of the start. The window is only a bound for this check.
  await new Promise((next) => setTimeout(next, 2_000));
  const whileWaiting = small.player.requests.length;

  // Let everything go on, then the whole run ends.
  for (let at = 0; at < 50; at += 1) thinking.goOn();
  const ran = await running;
  expect(ran.exit, flat(ran)).toBe(0);
  const seen = small.player.requests.slice(0, whileWaiting).map((one) => ({
    turn: one.turnIndex,
    matched: one.matched,
    last: JSON.stringify(one.request.messages.at(-1)).slice(0, 220),
  }));
  expect(whileWaiting, JSON.stringify(seen, null, 1)).toBe(1);
  expect(large.player.requests).toHaveLength(0);
  // Both parts come together on a branch of their own, as in the other tests of parts.
  const branch =
    shop
      .git("branch", "--format=%(refname:short)")
      .split("\n")
      .find((name) => name !== "" && name !== "main") ?? "";
  expect(shop.git("show", `${branch}:one/x.txt`)).toBe("1\n");
  expect(shop.git("show", `${branch}:two/x.txt`)).toBe("2\n");
}, 300_000);
