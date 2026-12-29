/** What a person sees when a limit comes near: a line at 70 and at 85 percent, the same line in the receipt, and it later in `inspect` (plan §14). */
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { nearText } from "../src/show/near.ts";
import { flat, switchOff, switchOn } from "./support/team.ts";
import { twoModels } from "./support/two-models.ts";
import { Workshop } from "./support/workshop.ts";
import { Opened } from "./tui/support/desk.ts";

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

const used = (turn: object, prompt_tokens: number) => ({
  ...turn,
  usage: { dialect: "openai", prompt_tokens, completion_tokens: 0, cached_tokens: 0 },
});
const reads = (prompt_tokens: number) =>
  used(calls(call("r", "read"), args({ path: "a.txt" })), prompt_tokens);
const done = (prompt_tokens: number) => used(says(text("Έτοιμο.")), prompt_tokens);
const MOST = ["--max-tokens", "200000"];

describe("a limit that comes near for several agents together", () => {
  afterEach(() => switchOff(shop, "planned"));

  it("is said by the run that leads them, while they work, in the receipt and in the record", async () => {
    await shop.scene([done(100)]);
    await switchOn(shop, "planned");
    const good = says(text('Κοίταξα.\n{"verdict": "good", "findings": []}'));
    // None of them comes near the limit alone.
    await twoModels(
      shop,
      [reads(45_000), done(30_000)],
      [used(says(text("Διάβασέ το.")), 100_000), used(good, 10)],
    );
    const ran = await shop.cli(["run", "Διάβασε.", ...MOST, "--plan-first"]);
    expect(ran.exit, ran.err).toBe(0);
    const of85 = "87% of the tokens of this run are used: 175,000 of 200,000";
    const all = flat(ran);
    // Once when it was so, which is before the review began, and once below the result.
    expect(all.split("72% of the tokens of this run are used: 145,000 of 200,000")).toHaveLength(2);
    expect(all.split(of85)).toHaveLength(3);
    const places = ["72% of the tokens", of85, "the work is reviewed"].map((one) =>
      all.indexOf(one),
    );
    expect(places).toEqual(places.toSorted((a, b) => a - b));
    expect(all.lastIndexOf(of85)).toBeGreaterThan(all.indexOf("succeeded"));
    const later = await shop.cli(["inspect", "last", "--json"]);
    expect(later.json()).toMatchObject({
      near_limits: [
        { limit: "run", what: "tokens", step: 85, percent: 87, spent: 175_000, most: 200_000 },
      ],
    });
  });
});

describe("a limit that comes near", () => {
  it("is said while the run works, once for each step, and again in the receipt", async () => {
    await shop.scene([reads(70_000), reads(71_000), reads(30_000), done(100)]);
    const ran = await shop.cli(["run", "Διάβασε.", ...MOST]);
    expect(ran.exit, `${ran.out}${ran.err}`).toBe(0);
    const all = `${ran.out}${ran.err}`;
    const of70 = "70% of the tokens of this run are used: 141,000 of 200,000";
    const of85 = "85% of the tokens of this run are used: 171,000 of 200,000";
    expect(all.split(of70)).toHaveLength(2);
    // Once when it was so, and once below the result.
    expect(all.split(of85)).toHaveLength(3);
    expect(all.lastIndexOf(of85)).toBeGreaterThan(all.indexOf("succeeded"));
  });

  it("stands in the record, so that inspect has it in the receipt too", async () => {
    await shop.scene([reads(150_000), done(100)]);
    const ran = await shop.cli(["run", "Διάβασε.", ...MOST, "--json"]);
    const { run_id, near_limits } = ran.json() as { run_id: string; near_limits: unknown };
    expect(near_limits).toEqual([
      { limit: "run", what: "tokens", step: 70, percent: 75, spent: 150_000, most: 200_000 },
    ]);
    const told = await shop.cli(["inspect", run_id]);
    expect(told.out).toContain("75% of the tokens of this run are used");
    const later = await shop.cli(["inspect", run_id, "--json"]);
    expect(later.json()).toMatchObject({ near_limits });
  });

  it("is nothing when the run stays far from it, and the answer for a program says so too", async () => {
    await shop.scene([done(100)]);
    const ran = await shop.cli(["run", "Διάβασε.", ...MOST, "--json"]);
    expect(ran.json()).toMatchObject({ near_limits: [] });
    expect(ran.err).not.toContain("% of");
  });

  it("is said in Greek to whoever has Greek, and fits a narrow terminal", async () => {
    await shop.scene([reads(150_000), done(100)]);
    const ran = await shop.cli(["run", "Διάβασε.", ...MOST, "--plain"], {
      env: { ...shop.env, LANG: "el_GR.UTF-8" },
      columns: 40,
    });
    const all = `${ran.out}${ran.err}`;
    expect(all.replace(/\s+/g, " ")).toContain(
      "Έχει χρησιμοποιηθεί το 75% των tokens αυτής της εκτέλεσης: 150.000 από 200.000",
    );
    const greek = all.split("\n").filter((line) => /[α-ω]{3}/.test(line));
    expect(greek.length).toBeGreaterThan(3);
    expect(greek.filter((line) => [...line].length > 40)).toEqual([]);
  });

  it("is a line of the conversation on the screen, and a line of its receipt", async () => {
    await shop.scene([reads(750_000), done(100)]);
    const at = new Opened(shop);
    open.push(at);
    await at.desk.open();
    await at.desk.submit("Διάβασε.");
    const said = "75% of the tokens of this run are used: 750,000 of 1,000,000";
    expect(at.lines).toContain(`note: ${said}`);
    expect(at.of("receipt").at(-1)?.near).toEqual([said]);
  });
});

describe("the words", () => {
  const near = { step: 70, percent: 72, spent: 0.72, most: 1 } as const;
  it("name the limit of the owner, and money as money", () => {
    const say = (limit: "run" | "provider" | "day" | "month", language: "en" | "el") =>
      nearText({ limit, what: "money", ...near }, language);
    expect([say("day", "en"), say("month", "en"), say("provider", "en")]).toEqual([
      "72% of the money that you allow for a day is used: $0.72 of $1.00",
      "72% of the money that you allow for a month is used: $0.72 of $1.00",
      "72% of the money that you allow this provider for a day is used: $0.72 of $1.00",
    ]);
    expect(say("day", "el")).toBe(
      "Έχει χρησιμοποιηθεί το 72% των χρημάτων που επιτρέπεις για μια μέρα: $0,72 από $1,00",
    );
  });
});
