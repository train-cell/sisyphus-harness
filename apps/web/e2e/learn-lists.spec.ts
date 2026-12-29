/**
 * The lists of "Learn" and the analytics with something in them (plan §10.2, §10.5, §10.6, §15; M7.4 R7, R8, R9, R10, R17). A real kernel has
 * written each entry: refused changes, gaps with the signatures of the observer, cards of the radar, a trial that has cost something, and one
 * real task of this month. What the pages say is compared with what the terminal says about the same home.
 */
import type { Locator, Page } from "@playwright/test";
import { ruleId } from "../../../packages/cli/src/parts/rules.ts";
import {
  Changes,
  ruleOf,
  SWITCHES,
  switchesOf,
} from "../../../packages/cli/test/support/changes.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { settled, standsInEveryLook } from "./support/looks.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
/** A stranger has written it. It must come out as these very letters. */
const MARKUP = `<img src=x onerror="document.title='έτρεξε'"> Νέα έκδοση: 40% λιγότερα tokens`;

test.beforeAll(async () => {
  test.setTimeout(300_000);
  const shop = await Workshop.open({ keepsSecrets: true });
  stage = Stage.in(shop);
  await shop.scene([says(text("Έτοιμο."))]);
  const changes = await Changes.in(shop);
  const { system, owner } = shop.at;
  await changes.propose("ch-worse", SWITCHES, switchesOf({ "read.outline": true }));
  const worse = { check: "regression", state: "failed", code: "REJECT_REGRESSION" } as const;
  await changes.decide("ch-worse", "reject", "owner", [
    { ...worse, text: "3 of 40 tasks got worse", value: -0.075, needed: -0.05 },
  ]);
  await changes.propose("ch-unwanted", ruleId("no"), ruleOf("Γράφε σύντομα."));
  const no = { candidate_id: "ch-unwanted", reason: "Δεν τη χρειάζομαι." };
  await owner.call("promotion.reject", no);
  // The observer writes exactly these signatures (`python/harness_evolve/observe/diagnose.py`).
  const gap = (gap_signature: string, origin_id: "user" | "test" = "user") =>
    system.call("ledger.record_telemetry", {
      ...{ origin_id, session_hash: "a".repeat(64), model_id: "m", provider_id: "p" },
      ...{ kind: "capability_gap", gap_signature, artifact_versions: {}, metadata: {} },
    });
  for (const _ of [1, 2, 3]) await gap("tool:calendar");
  await gap("read:ERR_FILE_BINARY");
  await gap("code:ERR_CODE_SERVER_NONE");
  const card = { source_url: "https://example.com/changelog", summary: MARKUP };
  const { idea_id } = await system.call("ideas.add", {
    ...{ source_url: "https://example.com/old", summary: "Παλιά ιδέα", license: "MIT" },
  });
  await system.call("ideas.resolve", { idea_id, to: "rejected", reason: "δεν ταιριάζει" });
  await system.call("ideas.add", { ...card, source_version: "2.1.0" });
  await changes.spends("run-compare", 300);
  const said = await shop.cli(["run", "Πες έτοιμο", "--json"]);
  if (said.exit !== 0) throw new Error(said.screen);
  web = await stage.web();
});
test.afterAll(() => stage.close());

async function opens(page: Page, path: string, language = "en"): Promise<void> {
  await prefers(page.context(), { language });
  await signIn(page, new URL(path, web.url).href, await web.anotherCode());
  await settled(page);
}
const entry = (page: Page, id: string): Locator =>
  page
    .getByRole("main")
    .locator("li")
    .filter({ has: page.getByRole("heading", { level: 3 }) })
    .filter({ has: page.locator("code", { hasText: new RegExp(`^${id}$`) }) });
const row = (page: Page, name: RegExp) => page.getByRole("row", { name });

for (const path of ["refused", "gaps", "ideas", "money"])
  standsInEveryLook(`learn-${path}-full`, () => web, `/learn/${path}`);
standsInEveryLook("analytics-full", () => web, "/history/analytics");

test("each refused change stands with its reason: the one of the gate and the one of the person", async ({
  page,
}) => {
  await opens(page, "/learn/refused");
  await expect(entry(page, "ch-worse")).toContainText("Because: 3 of 40 tasks got worse");
  await expect(entry(page, "ch-unwanted")).toContainText("Δεν τη χρειάζομαι.");
  await expect(page.getByRole("main").getByRole("heading", { level: 3 })).toHaveCount(2);
});

test("a refused change says its reason in Greek as well", async ({ page }) => {
  await opens(page, "/learn/refused", "el");
  await expect(entry(page, "ch-worse")).toContainText("άλλες εργασίες έγιναν χειρότερες");
});

test("each gap says what was missing, how often, and in which time", async ({ page }) => {
  await opens(page, "/learn/gaps");
  await expect(page.getByRole("main")).toContainText("in the last 30 days");
  await expect(row(page, /^A tool that the harness does not have/)).toContainText("3 times");
  await expect(row(page, /^A tool that the harness does not have/)).toContainText("tool:calendar");
  await expect(row(page, /^Reading a file that is no text/)).toContainText("once");
  // `code` answers questions about code. It runs nothing, and what was missing is the program that knows the language.
  await expect(row(page, /^A program that knows the language of the code/)).toContainText("once");
  await expect(page.getByRole("main")).not.toContainText("Running code");
});

test("each card of the radar is a quotation with its source as text, its version and its end", async ({
  page,
}) => {
  await opens(page, "/learn/ideas");
  const cards = page
    .getByRole("main")
    .locator("li")
    .filter({ has: page.locator("blockquote") });
  await expect(cards).toHaveCount(2);
  // Both can be of the same moment, so each is found by its words and not by its place.
  const fresh = cards.filter({ hasText: "40% λιγότερα" });
  const old = cards.filter({ hasText: "Παλιά ιδέα" });
  await expect(fresh.locator("blockquote")).toHaveText(MARKUP);
  await expect(fresh).toContainText("New");
  await expect(fresh).toContainText("2.1.0");
  await expect(fresh.locator("code")).toHaveText("https://example.com/changelog");
  await expect(old).toContainText("Not adopted");
  await expect(old).toContainText("δεν ταιριάζει");
  await expect(cards.locator("img, a")).toHaveCount(0);
  await expect(page).not.toHaveTitle(/έτρεξε/);
});

test("the money page says what learning has spent and saved in 30 days, also while nothing waits", async ({
  page,
}) => {
  const { last_30_days: month, pause } = await stage.shop.at.owner.call("promotion.accounts", {
    limit: 1,
  });
  expect([pause, month.spent.tokens, month.saved.tokens]).toEqual([null, 300, 0]);
  await opens(page, "/learn/money");
  const days = page.getByRole("region", { name: "The last 30 days" });
  // Nobody has billed them, and that is not the same as free (plan §11.3).
  await expect(days).toContainText("300 tokens · price not known");
  await expect(days).toContainText("0 tokens · $0.00");
  await expect(days).toContainText("300 tokens more spent than saved");
});

test("a part of the kill switch that is off is named as the reason why nothing of it begins", async ({
  page,
}) => {
  const { owner } = stage.shop.at;
  await owner.call("guards.set_killswitch", { evolution_enabled: false });
  await opens(page, "/learn/money");
  const experiments = page.getByRole("region", { name: "Automatic experiments" });
  await expect(experiments).toContainText("Changes of parts that are there are switched off");
  await expect(experiments).not.toContainText("No automatic experiment waits.");
  await owner.call("guards.set_killswitch", { evolution_enabled: true });
});

test("the analytics are the terminal's account of the same month, number by number", async ({
  page,
}) => {
  interface Known {
    readonly sum: number;
    readonly unknown: number;
  }
  const told = (await stage.shop.cli(["costs", "--json"])).json() as {
    shared: { tokens: number | null };
    report: {
      all: { cacheShare: number | null };
      groups: {
        taskClass: string;
        tries: number;
        verified: number;
        output: Known;
        inputFresh: Known;
      }[];
    };
  };
  const [group] = told.report.groups;
  if (group === undefined) throw new Error("the terminal knows no task of this month");
  await opens(page, "/history/analytics");
  const costs = page.getByRole("region", { name: "Cost by kind of task" });
  const cells = costs
    .getByRole("row")
    .filter({ has: page.getByRole("rowheader", { name: group.taskClass.replaceAll("_", " ") }) })
    .getByRole("cell");
  const known = ({ sum, unknown }: Known) =>
    unknown === 0 ? sum.toLocaleString("en-GB") : "not measured";
  await expect(cells.nth(0)).toHaveText(String(group.tries));
  await expect(cells.nth(1)).toHaveText(String(group.verified));
  await expect(cells.nth(3)).toHaveText(known(group.output));
  // Nobody has finished a task here, so one that is finished has no price, and that is not a number that was not measured.
  if (group.verified === 0) await expect(cells.nth(5)).toHaveText("none");
  const share = told.report.all.cacheShare;
  await expect(page.getByRole("main")).toContainText(
    share === null
      ? "How much came from the cache of the provider is not known."
      : `${Math.round(share * 100)}% of what was read came from the cache of the provider.`,
  );
  const shared = told.shared.tokens ?? 0;
  expect(shared).toBeGreaterThanOrEqual(300);
  await expect(page.getByRole("main")).toContainText(
    `Work that belongs to no single task: ${shared.toLocaleString("en-GB")} tokens`,
  );
});

test("the time to the first word has its unit, and a kind of change its words", async ({
  page,
}) => {
  // stands in: the record of a slow model. The time of a recorded one is another one in each run.
  await page.route(/\/api\/v1\/record-numbers/, (route) =>
    route.fulfill({
      json: {
        ok: true,
        data: {
          recorded: {
            ...{ since: Date.now(), runs: 2, most_before: null, turns: 2 },
            ...{ ttft: { count: 2, sum: 1.5 }, tps: { count: 2, sum: 81 } },
            changes: { items: [{ ring: "ring_2a", verdict: "rejected", count: 2 }], newest: null },
          },
        },
      },
    }),
  );
  await opens(page, "/history/analytics");
  const main = page.getByRole("main");
  await expect(main).toContainText("0.8 s");
  await expect(main).toContainText("40.5");
  await expect(main).not.toContainText("ring_2a");
});
