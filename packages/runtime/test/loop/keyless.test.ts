/** The words of a model without the keys that the kernel keeps (plan Appendix B, "Redaction"), asked of the real kernel. */
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { stopKernelAt } from "../../../protocol/test/client/support/real-kernel.ts";
import { KernelRunStore } from "../../src/kernel/kernel-store.ts";
import { answerWithoutKeys, KeylessText, withoutKeys } from "../../src/loop/keyless.ts";
import { type KernelHome, kernelHome, submit } from "../support/kernel-run.ts";

const KEY = ["demoZq81", "Lm3Rt5Yv".repeat(3)].join("");
const STARS = /\*+/gu;
let at: KernelHome;
/** The store of a run, as the loop has it. */
let keeper: KernelRunStore;

beforeAll(async () => {
  at = await kernelHome();
  await at.owner.call("trust.secret_set", { name: "demo-key", value: KEY });
  const { grant } = await submit(at.system, "run-keyless");
  keeper = await KernelRunStore.connect({ appHome: at.home, grant });
});
afterAll(async () => {
  await keeper.close();
  at.system.close();
  at.owner.close();
  await stopKernelAt(at.home);
});

/** Everything that was given out of these pieces, in the order in which it came. */
async function given(...pieces: readonly string[]): Promise<string[]> {
  const text = new KeylessText(keeper);
  const seen: string[] = [];
  for (const [nth, piece] of pieces.entries())
    seen.push(await text.next(piece, nth === pieces.length - 1));
  expect(text.isHolding).toBe(false);
  return seen;
}

describe("a text that comes in pieces", () => {
  it("has no part of a key, wherever it is cut, and everything else in its order", async () => {
    for (let cut = 1; cut < KEY.length; cut += 1) {
      const seen = await given(`πριν ${KEY.slice(0, cut)}`, `${KEY.slice(cut)} μετά`, " τέλος");
      expect(seen.join("").replace(STARS, "*"), `cut at ${cut}`).toBe("πριν * μετά τέλος");
    }
  });

  it("has every piece as it came when there is no key in it, and at last also an end that begins like one", async () => {
    expect(await given("ένα ", "δύο ", "τρία")).toEqual(["ένα ", "δύο ", "τρία"]);
    const seen = await given("ένα dem", "", "");
    expect(seen.join("")).toBe("ένα dem");
  });

  it("has no part of a key either when an order to a terminal stands in it, wherever that is and wherever it is cut", async () => {
    const red = "\u001b[31m";
    for (let at = 1; at < KEY.length; at += 1) {
      const [first, rest] = [KEY.slice(0, at), KEY.slice(at)];
      const ways = [
        [`πριν ${first}${red}${rest} μετά`],
        [`πριν ${first}`, `${red}${rest} μετά`],
        [`πριν ${first}${red}`, `${rest} μετά`],
        [`πριν ${first}`, red, `${rest} μετά`],
        [`πριν ${first}\u001b`, `[3`, `1m${rest} μετά`],
      ];
      for (const [nth, pieces] of ways.entries()) {
        const seen = (await given(...pieces)).join("");
        expect(seen.replace(STARS, "*"), `at ${at}, way ${nth}`).toBe("πριν * μετά");
      }
    }
  });

  it("has no part of a key when a rarer order is cut in two in the middle of it", async () => {
    const [first, rest] = [KEY.slice(0, 11), KEY.slice(11)];
    const link = "\u001b]8;;https://a.example/x\u0007";
    for (const order of ["\u001b(B", "\u001b[4:3m", "\u001b[?25l", "\u009b31m", link])
      for (let cut = 1; cut < order.length; cut += 1) {
        const pieces = [`πριν ${first}${order.slice(0, cut)}`, `${order.slice(cut)}${rest} μετά`];
        const seen = (await given(...pieces)).join("").replace(STARS, "*");
        expect(seen, `${JSON.stringify(order)}, cut at ${cut}`).toBe("πριν * μετά");
      }
  });

  it("keeps its orders where they hide no key", async () => {
    const said = ["ένα \u001b[31mδύο", " τρία\u001b[", "0m τέσσερα\u001b"];
    expect((await given(...said)).join("")).toBe(said.join(""));
  });

  it("is cut for the kernel when it is long, in no letter and in no key", async () => {
    const before = "α".repeat(499_990);
    const long = `${before}${KEY}${"β".repeat(499_960)}😀${"γ".repeat(10)}`;
    const seen = await withoutKeys(keeper, long);
    expect(seen.length).toBeGreaterThan(900_000);
    expect(seen.replace(STARS, "*") === long.replace(KEY, "*")).toBe(true);
  });
});

describe("a whole answer", () => {
  const answer = (content: AssistantMessage["content"]) =>
    ({ role: "assistant", content }) as AssistantMessage;

  it("has no key in what is said, in what is thought and in the record of a call", async () => {
    const { content } = await answerWithoutKeys(
      keeper,
      answer([
        { type: "thinking", thinking: `Το ${KEY} ίσως`, thinkingSignature: `{"summary":"${KEY}"}` },
        { type: "text", text: `Είναι ${KEY}.` },
        {
          type: "toolCall",
          id: "c1",
          name: "write",
          arguments: { path: "a", [KEY]: [{ in: KEY }] },
        },
      ]),
    );
    expect(JSON.stringify(content)).not.toContain(KEY);
    // A signature is for the words that were signed.
    expect(content[0]).toEqual({
      type: "thinking",
      thinking: expect.stringMatching(/^Το \*+ ίσως$/u),
    });
    expect(content[1]).toMatchObject({ text: expect.stringMatching(/^Είναι \*+\.$/u) });
    expect(content[2]).toMatchObject({ id: "c1", name: "write", arguments: { path: "a" } });
  });

  it("has no part of a key when an order to a terminal stands in it", async () => {
    const cut = `${KEY.slice(0, 12)}\u001b[0m${KEY.slice(12)}`;
    const { content } = await answerWithoutKeys(
      keeper,
      answer([
        { type: "thinking", thinking: `Το ${cut} ίσως` },
        { type: "text", text: `Είναι ${cut}.` },
        { type: "text", text: "Είναι \u001b[1mέντονο." },
      ]),
    );
    expect(content).toEqual([
      { type: "thinking", thinking: expect.stringMatching(/^Το \*+ ίσως$/u) },
      { type: "text", text: expect.stringMatching(/^Είναι \*+\.$/u) },
      { type: "text", text: "Είναι \u001b[1mέντονο." },
    ]);
  });

  it("is the same one when it has no key", async () => {
    const whole = answer([
      { type: "thinking", thinking: "Ίσως", thinkingSignature: "signed" },
      { type: "text", text: "Ναι." },
    ]);
    expect(await answerWithoutKeys(keeper, whole)).toBe(whole);
  });
});
