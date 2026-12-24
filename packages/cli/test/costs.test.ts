/** What a person sees of the costs: each task, the cache, what is unknown, and what each source adds to the prompt (plan §8.5, H8). */
import { mkdirSync, writeFileSync } from "node:fs";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, replay, says, text } from "../../runtime/test/support/replay.ts";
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

  it("count every try and divide by the finished ones, and local work costs no money", async () => {
    await shop.scene([writes("β.txt", "δύο\n"), says(text("Έγινε.")), says(text("Τίποτα."))]);
    const check = ["-m", "accept-edits", "--check", "test -f β.txt"];
    expect((await shop.cli(["run", "Γράψε το β.txt", ...check])).exit).toBe(0);
    expect((await shop.cli(["run", "Τι κάνει το a.txt;"])).exit).toBe(0);
    const { report, shared, adds } = await costs();
    expect([report.all.tries, report.all.verified]).toEqual([2, 1]);
    expect(report.all.usd).toEqual({ sum: 0, unknown: 0 });
    expect(report.groups).toHaveLength(2);
    expect(shared).toEqual({ tokens: 0, usd: 0 });
    expect(adds.map(({ source }) => source)).toEqual(["core", "code_intel", "project words"]);
    const shown = await shop.cli(["costs"]);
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
