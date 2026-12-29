/**
 * A run without a person, whose model asks again and again for what nobody can allow (seen live on 2026-12-28: 61 questions in 60 turns): what the
 * model hears, and that the run ends by itself long before its last turn.
 */
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const PLAIN = "nobody is here who could allow it";
const STOP = "Do what needs no yes, or end now and say what you could not do and why.";

/** Commands that need a yes, each another one. */
const asking = (many: number) =>
  Array.from({ length: many }, (_, at) => bash(`date -u +%Y-${at}`, `c-${at}`));
interface Ended {
  readonly terminal_state: string;
  readonly state_reason?: string;
}

it("ends after ten refusals in a row, and says why, what helps and how to change the number", async () => {
  const server = await shop.scene([...asking(14), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "Τρέξε κάτι", "--json"]);
  expect(ran.json() as Ended).toMatchObject({
    ...{ terminal_state: "failed", state_reason: "calls_refused" },
  });
  expect(server.player.requests).toHaveLength(10);
  // Questions without an answer: a person is needed.
  expect(ran.exit).toBe(3);

  await shop.modelSays([...asking(14), says(text("Έτοιμο."))]);
  const read = await shop.cli(["run", "Τρέξε κάτι"]);
  expect(read.out).toContain("✗ failed: calls refused");
  expect(read.out).toContain("flags set run.refused_calls");
  expect(read.err).toContain("10 questions of this run had no answer");
});

it("ends at the number of the person, also when a rule says no and nobody is asked", async () => {
  expect((await shop.cli(["flags", "set", "run.refused_calls", "2"])).exit).not.toBe(0);
  expect((await shop.cli(["flags", "set", "run.refused_calls", "4"])).exit).toBe(0);
  try {
    const outside = Array.from({ length: 6 }, (_, at) =>
      writes(`../έξω-${at}.txt`, "x", `w-${at}`),
    );
    const server = await shop.scene([...outside, says(text("Έτοιμο."))]);
    const ran = await shop.cli(["run", "Γράψε κάτι", "--mode", "accept-edits", "--json"]);
    expect((ran.json() as Ended).state_reason).toBe("calls_refused");
    expect(server.player.requests).toHaveLength(4);
    expect(ran.exit).toBe(4);
  } finally {
    await shop.cli(["flags", "set", "run.refused_calls", "10"]);
  }
});

it("goes on when somebody is here who says no each time, and when somebody may still answer", async () => {
  const replies = Array.from({ length: 12 }, () => ["Allow this once?", "n"] as const);
  await shop.scene([...asking(12), says(text("Έτοιμο."))]);
  const ran = await shop.cli(["run", "Τρέξε κάτι"], { isTerminal: true, columns: 120, replies });
  expect(ran.out).toContain("Έτοιμο.");
  expect(ran.exit).toBe(0);
});

it("tells the model after the fourth question that no other way gets a yes either", async () => {
  const asks = ["Y", "m", "d", "H", "M"].map((part) => bash(`date -u +%${part}`));
  const server = await shop.scene([...asks, says(text("Χωρίς ναι δεν γίνεται."))]);
  const ran = await shop.cli(["run", "Τρέξε κάτι"]);
  expect(ran.exit, ran.err).toBe(3);
  const heard = server.player.requests
    .map(({ request: { messages } }) => messages.at(-1)?.text ?? "")
    .slice(1);
  expect(heard).toHaveLength(5);
  for (const one of heard) expect(one).toContain(PLAIN);
  expect(heard.map((one) => one.includes(STOP))).toEqual([false, false, false, true, true]);
  // The same words each time: a repeated failure is still known as the same one.
  expect(heard[3]).toBe(heard[4]);
});
