/**
 * The owner's limits on the page (plan §14, J1, R62): the kernel reads config/limits.json, and this route shows each limit with what is
 * used and held of it. The kernel is real and the file is the person's own, written in the home of the test.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { BudgetView } from "../src/wire.ts";
import { Lab } from "./support/lab.ts";
import { Browser, dataOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const limitsFile = (): string => join(lab.at.home, "config", "limits.json");
const writeLimits = (text: string) => {
  mkdirSync(dirname(limitsFile()), { recursive: true });
  writeFileSync(limitsFile(), text);
};

describe("the budget of the owner", () => {
  it("without a file nothing may cost money, and no limit is set by the owner", async () => {
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const view = await browser.read<BudgetView>("/budget");
    expect(view.state).toBe("read");
    const day = view.rows.find(({ scope }) => scope === "day");
    expect(day).toMatchObject({ set_by: "default", limit_usd: 0, limit_tokens: null });
    expect(view.rows.every(({ set_by }) => set_by === "default")).toBe(true);
    // Nothing is used yet: the numbers are zero, and a limit that is none has no left figure.
    expect(day).toMatchObject({ used_tokens: 0, held_tokens: 0, used_usd: 0, left_usd: 0 });
    expect(view.rows.find(({ scope }) => scope === "turn")).toMatchObject({
      used_tokens: null,
      left_tokens: null,
    });
  });

  it("shows each limit of the file with the owner's mark, with what is left of it", async () => {
    writeLimits(
      JSON.stringify({
        day: { max_cost_usd: 2.5 },
        providers: { "local-qwen": { max_tokens: 100_000 } },
      }),
    );
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const view = await browser.read<BudgetView>("/budget");
    const day = view.rows.find(({ scope }) => scope === "day");
    expect(day).toMatchObject({ set_by: "owner", limit_usd: 2.5, left_usd: 2.5 });
    const provider = view.rows.find(
      ({ scope, name }) => scope === "provider" && name === "local-qwen",
    );
    expect(provider).toMatchObject({
      set_by: "owner",
      limit_tokens: 100_000,
      used_tokens: 0,
      left_tokens: 100_000,
    });
    expect(view.trials.map(({ name }) => name)).toEqual([
      "max_per_cluster",
      "cooldown_hours",
      "max_per_day",
      "max_days",
    ]);
  });

  it("stops the work when the file cannot be read, and says why", async () => {
    writeLimits("{ this is not json");
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const view = await browser.read<BudgetView>("/budget");
    expect(view.state).toBe("unreadable");
    expect(view.file).toBe("config/limits.json");
    expect(view.reason).toContain("config/limits.json cannot be used");
    expect(view.rows).toEqual([]);
  });

  it("the file is read again on each request, so a fixed file counts at once", async () => {
    writeLimits(JSON.stringify({ day: { max_cost_usd: 0 } }));
    const server = await lab.serve();
    const browser = await Browser.signIn(server);
    const view = dataOf<BudgetView>(await browser.get("/budget"));
    expect(view.state).toBe("read");
    expect(view.rows.find(({ scope }) => scope === "day")).toMatchObject({
      set_by: "owner",
      limit_usd: 0,
    });
  });
});
