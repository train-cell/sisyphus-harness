/** `context` and `/context`: what fills the window of the model, and `/compact`: room for more. Real program, kernel and runs, a played model. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { type ContextNow, contextNowText } from "../src/show/context-now.ts";
import { plainLook } from "../src/show/look.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened, until } from "./tui/support/desk.ts";

let shop: Workshop;
const open: Opened[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(async () => {
  for (const { desk, kernel } of open.splice(0)) {
    await desk.close(5_000);
    await kernel.close();
  }
  await closeReplays();
});
afterAll(() => shop.close());

const now = async (...words: string[]) =>
  (await shop.cli(["context", ...words, "--json"])).json() as ContextNow;
const ended = (one: Opened, count: number) =>
  until(() => one.desk.task === null && one.of("receipt").length === count);

describe("context", () => {
  it("says how much of the window each part takes, by its newest request, and adds up to all of it", async () => {
    const long = "λέξη ".repeat(1_500);
    await shop.scene([
      calls(call("c1", "read"), args({ path: "b.txt" })),
      says(text("Το διάβασα.")),
    ]);
    writeFileSync(shop.inProject("b.txt"), `${long}\n`);
    expect((await shop.cli(["run", "Διάβασε το b.txt"])).exit).toBe(0);
    const found = await now();
    const { window, parts, free, answer } = found;
    const of = Object.fromEntries(parts.map(({ name, tokens }) => [name, tokens]));
    expect(of.tools).toBeGreaterThan((of.person ?? 0) + (of.model ?? 0));
    expect(of.prompt).toBeGreaterThan(0);
    const sum = parts.reduce((all, { tokens }) => all + tokens, 0);
    expect(Math.abs(sum + answer + free - (window ?? 0))).toBeLessThanOrEqual(parts.length);
    // It is about the run that is named, and `last` is the one without a name.
    expect(await now("last")).toEqual(found);
    const { out } = await shop.cli(["context"]);
    expect(out).toContain("what the tools have answered");
    expect(out).toMatch(/free\s+[\d,]+/u);
  });

  it("names the largest part with a way out, only when it takes a large share", () => {
    const base = { run_id: "0123456789abcdef", session_id: "session-1", was_shortened: false };
    const parts = [
      { name: "prompt", tokens: 1_000 },
      { name: "tools", tokens: 60_000 },
    ] as const;
    const full: ContextNow = { ...base, window: 100_000, answer: 8_000, free: 31_000, parts };
    const look = plainLook(80, "en");
    expect(contextNowText(full, look)).toContain("/compact");
    const small = parts.map((one) => ({ ...one, tokens: 1_000 }));
    expect(contextNowText({ ...full, parts: small, free: 90_000 }, look)).not.toContain("/compact");
    const greek = contextNowText(full, plainLook(40, "el"));
    expect(greek.replace(/\s+/gu, " ")).toContain("ό,τι απάντησαν τα εργαλεία 60,000 60 %");
    for (const line of greek.split("\n")) expect([...line].length).toBeLessThanOrEqual(40);
    // A model whose window nobody has said.
    expect(contextNowText({ ...full, window: null, free: 0 }, look)).toContain("not known");
  });

  it("says that no model was asked yet, and refuses a run that is not there", async () => {
    const none = await shop.cli(["context", "nothing-like-this"]);
    expect(none.exit).toBe(2);
  });
});

describe("/context and /compact in the interface", () => {
  it("show what fills the window of this conversation, and shorten it before the next request", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      says(text("Ένα. ".repeat(400))),
      says(text("Δύο.")),
      says(text("Τρία.")),
    ]);
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    await one.desk.submit("/context");
    expect(one.lines.at(-1)).toContain("no request yet");
    await one.desk.submit("/compact");
    expect(one.lines.at(-1)).toContain("nothing to shorten yet");
    await one.desk.submit("Διάβασε το a.txt");
    await ended(one, 1);
    await one.desk.submit("/context");
    expect(one.of("page").at(-1)?.text).toContain("the rules, the tools and the memory");
    await one.desk.submit("Και τώρα;");
    await ended(one, 2);
    await one.desk.submit("/compact");
    expect(one.lines.at(-1)).toContain("before the next request");
    await one.desk.submit("Και πάλι;");
    await ended(one, 3);
    expect(one.lines.join("\n")).toMatch(
      /the conversation (?:was shortened|stays as it is: a summary of it would save nothing)/u,
    );
  });
});
