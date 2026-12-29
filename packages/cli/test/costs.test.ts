/** What a person sees of the costs: each task, the cache, what is unknown, and what each source adds to the prompt (plan §8.5, H8). */
import { mkdirSync, writeFileSync } from "node:fs";
import { costReport } from "@harness/router";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
import { sharedOf } from "../src/commands/costs.ts";
import { costsText } from "../src/show/costs.ts";
import { limitText } from "../src/show/events.ts";
import { lookOf } from "../src/show/look.ts";
import { addedBy } from "../src/work/adds.ts";
import { Workshop, writes } from "./support/workshop.ts";

const PRICE = {
  ...{ input_per_mtok: 3, cached_input_per_mtok: 0.3, output_per_mtok: 15 },
  as_of: "2026-12-01",
};

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const costs = async () => (await shop.cli(["costs", "--json"])).json() as Costs;
interface Counted {
  readonly sum: number;
  readonly unknown: number;
}
interface Costs {
  readonly report: {
    readonly all: {
      readonly tries: number;
      readonly verified: number;
      readonly usd: Counted;
      readonly unpriced: number;
      readonly inputFresh: Counted;
      readonly usdPerVerified: number | null;
    };
    readonly groups: readonly { readonly taskClass: string }[];
  };
  readonly shared: { readonly tokens: number | null; readonly usd: number | null };
  readonly at_most_tokens: number;
  readonly adds: readonly { readonly source: string; readonly tokens: number }[];
}

describe("costs", () => {
  it("are none before the first task", async () => {
    await shop.scene([says(text("Ναι."))]);
    const none = await shop.cli(["costs"]);
    expect([none.exit, none.out]).toEqual([0, "No task has begun in this month.\n"]);
  });

  it("count every try and divide by the finished ones, and local work has no price and is never called free", async () => {
    await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγινε.")), says(text("Τίποτα."))]);
    const check = ["-m", "accept-edits", "--check", "test -f β.txt"];
    expect((await shop.cli(["run", "Γράψε το β.txt", ...check])).exit).toBe(0);
    expect((await shop.cli(["run", "Τι κάνει το a.txt;"])).exit).toBe(0);
    const { report, shared, adds } = await costs();
    expect([report.all.tries, report.all.verified]).toEqual([2, 1]);
    expect([report.all.usd, report.all.unpriced]).toEqual([{ sum: 0, unknown: 0 }, 2]);
    expect(report.all.usdPerVerified).toBeNull();
    expect(report.groups).toHaveLength(2);
    expect(shared).toEqual({ tokens: 0, usd: 0 });
    expect(adds.map(({ source }) => source)).toEqual(["core", "code_intel", "project words"]);
    const shown = await shop.cli(["costs"]);
    expect(shown.out).toContain("no price");
    expect(shown.out).toContain("a model on this computer did it. It takes power and time");
    expect(shown.out).not.toContain("$0");
    // This model does not say what it has read, and that is not taken for nothing.
    expect(report.all.inputFresh).toEqual({ sum: 0, unknown: 2 });
    expect(shown.out).toContain("How much came from the cache of the provider is not known.");
    expect(shown.out).toMatch(/The newest task had about [\d,]+ tokens at the beginning/);
    const why = await shop.cli(["explain", "last"]);
    expect(why.out).toMatch(/at the beginning of\s+every request/);
  });

  it("say what a model with a price has cost, and how much of it came from the cache", async () => {
    const usage = {
      ...{ dialect: "openai", prompt_tokens: 4_000, cached_tokens: 3_000 },
      completion_tokens: 100,
    };
    const { server } = await replay("openai", [{ ...says(text("Ναι.")), usage }]);
    const model = { id: "paid", context_window: 64_000, max_output_tokens: 4_096, price: PRICE };
    const provider = { id: "priced", dialect: "openai", base_url: `${server.url}/v1` };
    shop.models({ default: "priced/paid", providers: [{ ...provider, models: [model] }] });
    shop.limits({ day: { max_cost_usd: 5 } });
    const before = (await costs()).report.all;
    expect((await shop.cli(["run", "Τι κάνει;"])).exit).toBe(0);
    const { all } = (await costs()).report;
    expect(all.usd.sum - before.usd.sum).toBeCloseTo((1_000 * 3 + 3_000 * 0.3 + 100 * 15) / 1e6, 9);
    expect(all.usd.unknown).toBe(0);
    shop.limits({});
  });

  it("say how much of it is only the most that requests can have used", async () => {
    const before = (await costs()).at_most_tokens;
    const server = await shop.scene([says(text("Ναι."))]);
    await server.close();
    expect((await shop.cli(["run", "Τι κάνει;", "--prefer", "economy"])).exit).not.toBe(0);
    const { at_most_tokens } = await costs();
    expect(at_most_tokens).toBeGreaterThan(before);
    const { out } = await shop.cli(["costs"]);
    expect(out.replaceAll(/\s+/g, " ")).toContain(
      `${at_most_tokens.toLocaleString("en-US")} tokens of this month are of requests that did not say what they have used, and count with the most that it can be.`,
    );
  });
});

describe("the work that belongs to no single task", () => {
  const month = {
    ...{ reserved_tokens: 0, settled_tokens: 900, uncertain_tokens: 100, refunded_entries: 0 },
    ...{ cost_known_usd: 3, unknown_cost_entries: 0 },
  };
  const task = {
    ...{ attempts: 2, uncertain: 1, tokens: 600, uncertain_tokens: 100 },
    ...{ cost_usd: null, cost_usd_at_most: 2.5 },
  };

  it("has a cost when every uncertain request belongs to a task", () => {
    expect(sharedOf(month, [task])).toEqual({ tokens: 400, usd: 0.5 });
  });

  it("has an unknown cost when one of its own requests did not say what was used", () => {
    expect(sharedOf({ ...month, uncertain_tokens: 101 }, [task]).usd).toBeNull();
    expect(sharedOf({ ...month, reserved_tokens: 1 }, [task]).usd).toBeNull();
    // Nothing is left, so nothing can have been paid.
    const all = { ...task, cost_usd_at_most: 3 };
    expect(sharedOf({ ...month, uncertain_tokens: 101 }, [all]).usd).toBe(0);
  });

  it("has an unknown cost when a price is missing, here or in a task", () => {
    expect(sharedOf({ ...month, unknown_cost_entries: 1 }, [task]).usd).toBeNull();
    expect(sharedOf(month, [task, { ...task, cost_usd_at_most: null }]).usd).toBeNull();
  });
});

describe("a clock that once stood in the future", () => {
  const row = { taskClass: "question", isVerified: true, inputFresh: 1, inputCached: 0, output: 1 };
  const told = (later_day: string | null) => ({
    ...{ since: "2026-12-01", isWhole: true, at_most_tokens: 0, limits: [], adds: null },
    ...{ keys: [], report: costReport([{ ...row, wallMs: 1, usd: 0 }], null), later_day },
    shared: { tokens: null, usd: null },
  });

  it("is told with the way out, because the limits count all use since then", () => {
    const io = { stdout: {}, env: {} } as Parameters<typeof lookOf>[0];
    const shown = (day: string | null) =>
      costsText(told(day), lookOf(io, true)).replaceAll(/\s+/g, " ");
    expect(shown("2099-01-01")).toContain(
      "The clock of this computer once said 2099-01-01. Your limits count all use since then. If it was wrong, add that day to wrong_days in config/limits.json.",
    );
    expect(shown(null)).not.toContain("clock");
  });

  it("is not told twice where the file of the limits stands", () => {
    const usual = "today: no tokens are left";
    expect(limitText(usual)).toBe(`${usual}. What you allow stands in config/limits.json`);
    const later = `${usual}. The clock once said 2099-01-01. Add it to wrong_days in config/limits.json`;
    expect(limitText(later)).toBe(later);
  });
});

describe("what each source adds to the prompt", () => {
  const tool = (source: string, name: string, description: string) =>
    ({ source, name, description, parameters: { type: "object" } }) as never;

  it("names the program, each server, each skill and the words of the project, the largest first", () => {
    const added = addedBy({
      core: "x".repeat(400),
      tools: [
        tool("core", "read", "Reads"),
        tool("mcp:notes", "mcp__notes__find", "Βρες ".repeat(400)),
      ],
      deferred: [tool("mcp:maps", "mcp__maps__route", "Finds a way.")],
      skills: [{ name: "deploy", trigger: "when it goes out" }],
      words: [
        { source: "own words", text: "" },
        { source: "project words", text: "Γράφε σύντομα." },
      ],
    });
    expect(added.map(({ source }) => source)[0]).toBe("mcp:notes");
    expect(added.map(({ source }) => source).sort()).toEqual([
      "core",
      "mcp:maps",
      "mcp:notes",
      "project words",
      "skill:deploy",
    ]);
    expect(added.find(({ source }) => source === "core")?.tools).toBe(1);
    expect(added.every(({ tokens }) => tokens > 0)).toBe(true);
  });

  it("shows a skill of the project beside the program", async () => {
    await shop.scene([says(text("Ναι."))]);
    const folder = shop.inProject(".agents/skills/deploy");
    mkdirSync(folder, { recursive: true });
    const head = "---\nname: deploy\ndescription: Use when it goes out.\n---\n";
    writeFileSync(`${folder}/SKILL.md`, `${head}Do it.\n`);
    await shop.cli(["run", "Τι κάνει;"]);
    const { adds } = await costs();
    expect(adds.map(({ source }) => source)).toContain("skill:deploy");
  });
});
