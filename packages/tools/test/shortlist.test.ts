/**
 * The flag `tools.shortlist` (plan §11.6 E2): the few tools whose words fit the task come before the first request. The kernel, the run and
 * the catalog are the real ones: the tools of the program beyond the core.
 */
import { afterEach, describe, expect, it } from "vitest";
import { ALL_OFF, type ToolSettings } from "../src/settings.ts";
import { closeKernelWorlds, kernelWorld } from "./support/kernel-world.ts";

afterEach(closeKernelWorlds);

const FILES = {
  "shop/money.py": "def round_up(value):\n    return int(value + 0.5)\n",
  "shop/invoice.py":
    "from shop.money import round_up\n\n\ndef total(price):\n    return round_up(price)\n",
};
const ENGLISH = "Say who uses the function round_up, over one hop, before I change it.";
const GREEK = "Πες μου ποιος καλεί τη round_up, πριν την αλλάξω.";
const ON = { ...ALL_OFF, deferral: true, shortlist: true };

const open = (goal: string, settings: ToolSettings = ON) =>
  kernelWorld(FILES, { goal }, { settings, code: { format: "anchored" } });
/** What the run gives the model before its first answer. */
const said = async (world: Awaited<ReturnType<typeof open>>) => await world.tools.steering()();

describe("the shortlist", { timeout: 120_000 }, () => {
  it("gives the tools that fit the task before the words of the user, once, and they can be called at once", async () => {
    const world = await open(ENGLISH);
    const [first = "", ...rest] = await world.tools.steering(async () => ["και κάτι ακόμα"])();
    expect(first).toContain('"name":"code_impact"');
    expect(first).toContain("(only reads, by code_intel, at most 120 s)");
    expect(rest).toEqual(["και κάτι ακόμα"]);
    expect(await said(world)).toEqual([]);
    expect(world.tools.shortlisted).toContain("code_impact");
    // The model has seen the definition, so it needs neither the search nor the load.
    const done = await world.call("tool_search", {
      ...{ call: "code_impact", arguments: { symbols: ["round_up"] } },
    });
    expect(done.text).toContain("shop/invoice.py:5 total");
    expect(done.ok).toBe(true);
  });

  it("does not let a tool be called that it has not shown", async () => {
    const world = await open(GREEK);
    await said(world);
    const early = await world.call("tool_search", {
      ...{ call: "code_impact", arguments: { symbols: ["round_up"] } },
    });
    expect(early).toMatchObject({ ok: false, code: "ERR_TOOL_NOT_LOADED" });
  });

  it("finds nothing for a task in Greek, because the words of the tools are English", async () => {
    const world = await open(GREEK);
    expect(await said(world)).toEqual([]);
    expect(world.tools.shortlisted).toEqual([]);
  });

  it("changes nothing of what the model gets with every request", async () => {
    const [plain, listed] = [await open(ENGLISH, { ...ON, shortlist: false }), await open(ENGLISH)];
    await said(listed);
    expect(JSON.stringify(listed.tools.tools)).toBe(JSON.stringify(plain.tools.tools));
  });

  it.each([
    ["it is off", { ...ON, shortlist: false }],
    ["the tools are shown in full anyway", { ...ON, deferral: false }],
  ])("says nothing when %s", async (_why, settings) => {
    const world = await open(ENGLISH, settings);
    expect(await said(world)).toEqual([]);
    expect(world.tools.shortlisted).toEqual([]);
  });

  it("is three tools at most, and leaves out the ones that do not fit into the room", async () => {
    const goal =
      "Which name of a function, file or symbol of the project do I use, and how does this run stand?";
    const wide = await open(goal);
    await said(wide);
    expect(wide.tools.shortlisted).toHaveLength(3);
    const narrow = await open(goal, { ...ON, outputBytes: 1_100 });
    const text = String((await said(narrow))[0]);
    expect(narrow.tools.shortlisted.length).toBeLessThan(3);
    expect(Buffer.byteLength(text)).toBeLessThanOrEqual(1_100);
  });
});
