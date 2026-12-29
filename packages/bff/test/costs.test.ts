/**
 * What the costs of the month say on the page (plan §15; M7.4 R18): `GET /api/v1/costs` answers the terminal's own account of the month,
 * read only. The account is a port here: the test gives the view that the terminal gives for the same kernel.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Site, SiteCosts } from "../src/index.ts";
import type { RecordedNumbers } from "../src/metrics.ts";
import { Lab } from "./support/lab.ts";
import { ALL, Browser, codeOf } from "./support/web.ts";

let lab: Lab;
beforeAll(async () => {
  lab = await Lab.open();
});
afterAll(() => lab.close());

const counted = { sum: 0, unknown: 0 };
const group = (taskClass: string, tries: number) => ({
  taskClass,
  tries,
  verified: 0,
  inputFresh: counted,
  inputCached: counted,
  output: counted,
  usd: counted,
  unpriced: 0,
  wallMs: counted,
  cacheShare: null,
  usdPerVerified: null,
});
const month: SiteCosts = {
  since: "2026-12-01",
  report: {
    groups: [group("lesson", 2)],
    all: group("all", 2),
    allInUsdPerVerified: null,
  },
  isWhole: true,
  shared: { tokens: 0, usd: 0 },
  at_most_tokens: 0,
  later_day: null,
  limits: [],
  adds: null,
};

describe("the costs of the month", () => {
  it("answers the terminal's account of the month, and the page reads it only", async () => {
    const server = await lab.serve({
      // stands in: the site's costs answer, which the engine gives from the ledger; the test sets the month it checks here.
      ports: { ...lab.ports, site: { costsView: async () => month } as unknown as Site },
    });
    const browser = await Browser.signIn(server, ALL);
    const read = await browser.read<SiteCosts>("/costs");
    expect(read).toEqual(month);
    const changed = await browser.post("/costs", {});
    expect(changed.status).toBeGreaterThanOrEqual(400);
  });

  it("says that the costs cannot be read when the site has no account of them, and makes nothing up", async () => {
    const server = await lab.serve({
      ports: {
        ...lab.ports,
        // stands in: the site's costs answer, which the engine gives from the ledger; the test sets the month it checks here.
        site: {
          organsView: async () => ({ kind: "unavailable", reason: "no engine" }),
        } as unknown as Site,
      },
    });
    const browser = await Browser.signIn(server, ALL);
    const none = await browser.get("/costs");
    expect([none.status, codeOf(none)]).toEqual([501, "ERR_UNAVAILABLE"]);
  });
});

describe("the record numbers of this computer", () => {
  it("answers what the record has, read only", async () => {
    const recorded = {
      read_at: 1,
      since: 0,
      most_before: null,
      runs: 3,
      turns: 9,
      ttft: { count: 3, sum: 1.5 },
      tps: null,
      mape: null,
      recall: null,
      changes: { items: [], newest: null },
    } as unknown as RecordedNumbers;
    const server = await lab.serve({ ports: { ...lab.ports, recorded: async () => recorded } });
    const browser = await Browser.signIn(server, ALL);
    const read = await browser.read<{ recorded: RecordedNumbers | null }>("/record-numbers");
    expect(read).toEqual({ recorded });
  });

  it("answers null when nothing is read: a number nobody measured is not made up", async () => {
    const { recorded: _none, ...withoutRecorded } = lab.ports;
    const server = await lab.serve({ ports: withoutRecorded });
    const browser = await Browser.signIn(server, ALL);
    const read = await browser.read<{ recorded: RecordedNumbers | null }>("/record-numbers");
    expect(read).toEqual({ recorded: null });
  });
});
