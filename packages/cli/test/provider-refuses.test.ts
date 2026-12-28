/** A provider that does not take the request of a run: the person reads its words, and what can be done now. */
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays } from "../../runtime/test/support/replay.ts";
import { cells } from "../src/show/look.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const refusal = (status: number, message: string) => ({
  chunks: [],
  finish: { error: { status, message } },
});
const flat = (text: string) => text.replace(/\s+/g, " ");

/** One task whose provider answers with this and nothing else. */
async function told(status: number, message: string, more: string[] = [], env = {}, columns = 100) {
  await shop.scene([refusal(status, message)]);
  const around = { env: { ...shop.env, ...env }, columns };
  return shop.cli(["run", "-m", "ask", "Τι κάνει;", ...more], around);
}

describe("a request that the provider does not take", () => {
  it("is told with the words of the provider, and with what helps when it is too long", async () => {
    const done = await told(400, "prompt is too long: 213462 tokens > 200000 maximum");
    const said = flat(done.out + done.err);
    expect(said).toContain(
      "✗ the provider refuses (HTTP 400): prompt is too long: 213462 tokens > 200000 maximum",
    );
    expect(said).toContain("✗ failed: request too large");
    expect(said).toContain("The conversation is longer than this model reads at once");
    expect(said).toContain("/compact");
    expect(said).toContain(`a model that reads more: ${BRAND.command} models`);
  });

  it("in Greek too", async () => {
    const said = flat(
      Object.values(await told(402, "Pay.", [], { LANG: "el_GR.UTF-8" })).join(" "),
    );
    expect(said).toContain("✗ ο πάροχος αρνείται (HTTP 402): Pay.");
    expect(said).toContain("ώσπου κάποιος να πληρώσει");
  });

  it("on a narrow terminal every word can be read, and no sign of it is obeyed", async () => {
    const words = `No model "x"\u001b[2J with ${["sk", "proj", "a1".repeat(15)].join("-")}, ask the owner of the account`;
    const done = await told(404, words, [], {}, 40);
    const all = done.out + done.err;
    expect(all).not.toContain("\u001b[2J");
    expect(all).not.toContain("a1a1a1");
    expect(flat(all)).toContain("ask the owner of the account");
    // The line about the model before the run is no part of this.
    const lines = all.split("\n").filter((line) => !line.startsWith("· replay/"));
    expect(lines.filter((line) => cells(line) > 40)).toEqual([]);
  });

  it("programs read the same words in the event, and the reason in the result", async () => {
    const done = await told(400, "Unknown parameter.", ["--jsonl"]);
    const lines = done.out
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));
    const refused = lines.map(({ payload }) => payload).filter((one) => one?.phase === "refused");
    expect(refused).toMatchObject([
      { status: 400, reason: "provider_refused", said: "Unknown parameter." },
    ]);
    expect(done.out).toContain('"state_reason":"provider_refused"');
    expect(done.out).not.toContain("asking again changes nothing");
  });
});
