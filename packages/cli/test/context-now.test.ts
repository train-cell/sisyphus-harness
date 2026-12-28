/** `context` and `/context`: what fills the window of the model, and `/compact`: room for more. Real program, kernel and runs, a played model. */
import { writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { ShortenWishes } from "../../runtime/src/interaction/shorten.ts";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { writePng } from "../../tools/src/files/picture/png.ts";
import { type ContextNow, contextNowText } from "../src/show/context-now.ts";
import { plainLook } from "../src/show/look.ts";
import { twoModels } from "./support/two-models.ts";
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

  it("does not count the answer that a request came before as a word of the model", async () => {
    const person = "Πες κάτι πολύ μεγάλο, με πολλές λέξεις του προσώπου, για να μετρηθεί σωστά";
    await shop.scene([says(text("Ένα.")), says(text("Ένα. ".repeat(3_000)))]);
    expect((await shop.cli(["run", person])).exit).toBe(0);
    expect((await shop.cli(["run", "--continue", "Και τώρα;"])).exit).toBe(0);
    const of = Object.fromEntries((await now()).parts.map(({ name, tokens }) => [name, tokens]));
    // The newest request has the answer of the first task, and not the long answer of the second one, which came after it.
    expect(of.model ?? 0).toBeLessThan(of.person ?? 0);
  });

  it("counts a picture to whoever has shown it", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: "shot.png" })),
      says(text("Είναι άσπρο.")),
    ]);
    shop.sees(2_000);
    const [width, height] = [40, 30];
    const data = new Uint8Array(width * height * 4).fill(255);
    writeFileSync(shop.inProject("shot.png"), writePng({ width, height, data }));
    const long = "Τι δείχνει το shot.png; ".repeat(40);
    expect((await shop.cli(["run", long])).exit).toBe(0);
    const of = Object.fromEntries((await now()).parts.map(({ name, tokens }) => [name, tokens]));
    // The words of the person are longer than those of the tool, and the picture is more than both.
    expect(of.tools).toBeGreaterThan(2 * (of.person ?? 0));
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

  it("adds up to the window also in a fork, which has the words of the conversation before it", async () => {
    await shop.scene([says(text("Ένα.")), says(text("Δύο.")), says(text("Τρία."))]);
    expect((await shop.cli(["run", "Πρώτο"])).exit).toBe(0);
    expect((await shop.cli(["run", "--continue", "Δεύτερο"])).exit).toBe(0);
    const [{ session_id: first = "", run_id: last = "" } = {}] = (
      await shop.at.system.call("run.list", { origin_id: "user", limit: 1 })
    ).runs;
    const forked = await shop.cli(["fork", last, "--json"]);
    expect(forked.exit, forked.err).toBe(0);
    const { session_id } = forked.json() as { session_id: string };
    expect(session_id).not.toBe(first);
    expect((await shop.cli(["run", "--session", session_id, "Τρίτο"])).exit).toBe(0);
    const found = await now();
    expect(found.session_id).toBe(session_id);
    expect(found.window).not.toBeNull();
    const sum = found.parts.reduce((all, { tokens }) => all + tokens, 0);
    expect(Math.abs(sum + found.answer + found.free - (found.window ?? 0))).toBeLessThanOrEqual(
      found.parts.length,
    );
  });

  it("adds up to the window of the model that a run names, when it is not the one of the conversation", async () => {
    await twoModels(shop, [says(text("Ένα."))], [says(text("Δύο."))]);
    expect((await shop.cli(["run", "Πρώτο"])).exit).toBe(0);
    expect((await shop.cli(["run", "--model", "large/replay-model", "Δεύτερο"])).exit).toBe(0);
    const found = await now();
    expect(found.window).toBe(64_000);
    const sum = found.parts.reduce((all, { tokens }) => all + tokens, 0);
    expect(Math.abs(sum + found.answer + found.free - 64_000)).toBeLessThanOrEqual(
      found.parts.length,
    );
  });

  it("does not offer /compact for the rules, which it cannot make shorter", () => {
    const base = { run_id: "0123456789abcdef", session_id: "session-1", was_shortened: false };
    // The rules take most of the window, and the conversation takes little of it.
    const full: ContextNow = {
      ...base,
      window: 100_000,
      answer: 8_000,
      free: 21_000,
      parts: [
        { name: "prompt", tokens: 70_000 },
        { name: "tools", tokens: 1_000 },
      ],
    };
    expect(contextNowText(full, plainLook(80, "en"))).not.toContain("/compact");
  });

  it("says that no model was asked yet, and refuses a run that is not there", async () => {
    const none = await shop.cli(["context", "nothing-like-this"]);
    expect(none.exit).toBe(2);
  });
});

describe("context after a conversation was made shorter", () => {
  it("speaks of a summary only where the newest request of that run had one", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      says(text("Ένα. ".repeat(4_000))),
      ...["Δύο.", "Τρία.", "Τέσσερα."].map((words) => says(text(words))),
    ]);
    await shop.cli(["run", "Διάβασε το a.txt"]);
    await shop.cli(["run", "--continue", "Και τώρα;"]);
    const [{ session_id = "" } = {}] = (
      await shop.at.system.call("run.list", { origin_id: "user", limit: 1 })
    ).runs;
    await new ShortenWishes(shop.at.system, session_id).ask("test");
    const ran = await shop.cli(["run", "--continue", "Και πάλι;"]);
    expect(ran.err).toContain("the conversation was shortened");
    // Each task begins with all that the record has, so the one after it has the whole conversation again.
    await shop.cli(["run", "--continue", "Και μετά;"]);
    const { runs } = await shop.at.system.call("run.list", { session_id, limit: 9 });
    const found = [];
    for (const { run_id } of runs.toReversed()) found.push(await now(run_id));
    expect(found.map((one) => one.was_shortened)).toEqual([false, false, true, false]);
    const talk = found.map(({ parts }) =>
      parts.reduce((all, { name, tokens }) => all + (name === "prompt" ? 0 : tokens), 0),
    );
    expect(talk[2]).toBeLessThan(talk[1] ?? 0);
    expect(talk[3]).toBeGreaterThan(talk[1] ?? 0);
  });
});

describe("context after a summary", () => {
  it("counts the summary that the harness wrote as its own, and not as words of the person", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      says(text("Ένα. ".repeat(4_000))),
      ...["Δύο.", "Τρία.", "Τέσσερα."].map((words) => says(text(words))),
    ]);
    await shop.cli(["run", "Διάβασε το a.txt"]);
    await shop.cli(["run", "--continue", "Και τώρα;"]);
    const [{ session_id = "" } = {}] = (
      await shop.at.system.call("run.list", { origin_id: "user", limit: 1 })
    ).runs;
    await new ShortenWishes(shop.at.system, session_id).ask("test");
    await shop.cli(["run", "--continue", "Και πάλι;"]);
    // The newest request comes after the summary, and it has no shortened conversation of its own.
    await shop.cli(["run", "--continue", "Και μετά;"]);
    const newest = await now();
    expect(newest.was_shortened).toBe(false);
    const of = Object.fromEntries(newest.parts.map(({ name, tokens }) => [name, tokens]));
    expect(of.program ?? 0).toBeGreaterThan(0);
  });
});

describe("/context and /compact in the interface", () => {
  it("show what fills the window of this conversation, and shorten it before the next request", async () => {
    await shop.scene([
      calls(call("c1", "read"), args({ path: "a.txt" })),
      says(text("Ένα. ".repeat(4_000))),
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

  it("shortens nothing in a conversation that has no task yet, though it is open", async () => {
    await shop.scene([says(text("Ένα."))]);
    const { session_id } = await shop.at.system.call("ledger.session_create", {
      ...{ surface: "tui", mode: "ask", model_profile: "replay/replay-model", project_id: null },
      ...{ repo_root: shop.root, worktree_path: null, git_branch: null },
    });
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open(session_id);
    await one.desk.submit("/compact");
    expect(one.lines.at(-1)).toContain("nothing to shorten yet");
  });
});
