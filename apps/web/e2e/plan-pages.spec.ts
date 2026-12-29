/** The pages that plan §14 names (docs/PLAN.md, the line that starts "**Pages:**"). Each name has an address in the table here. Every address is
 * opened, signed in, and must show the page of that name: its heading, and something that only this page has. */
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const PLAN = fileURLToPath(new URL("../../../docs/PLAN.md", import.meta.url));

/** The names of the list, without the brackets that explain them. The last item names two pages: logs and analytics. */
function namesOf(plan: string): string[] {
  const line = plan.split("\n").find((one) => one.startsWith("**Pages:**"));
  if (line === undefined) throw new Error("the plan has no Pages list in §14");
  return line
    .replace("**Pages:**", "")
    .trim()
    .replace(/\.$/, "")
    .split(", ")
    .flatMap((item) => (item === "logs and analytics" ? ["logs", "analytics"] : [item]))
    .map((item) => item.replace(/\s*\(.*\)$/, ""));
}

/** What a page shows and no other page does: its heading, and a sentence or a name that stands in its body. */
type Seen = readonly [heading: string, only: string];

/** Each name of the list with the addresses that show it. */
const ADDRESSES: Readonly<Record<string, Readonly<Record<string, Seen>>>> = {
  // The first page is the work of the studio. A run that is begun here shows its chat with the preview beside it.
  "chat and preview": { "/": ["έργο 1", "What should be done?"] },
  "memory explorer and project galaxy": {
    "/learn/memory": ["Memory", "What to look for"],
    "/learn/memory/map": ["Map", "The table is the same map in words."],
    "/learn/memory/inbox": ["Inbox", "Waiting for your yes"],
  },
  skills: { "/settings/skills": ["Skills", "Skills in use"] },
  hooks: { "/settings/hooks": ["Hooks", "This page starts no hook."] },
  "tokenizer and context": {
    "/settings/context": ["Context and tokenizer", "Which setting counts first"],
  },
  cron: { "/settings/jobs": ["Scheduled jobs", "No scheduled job yet."] },
  "channels and webhooks": {
    "/settings/channels": ["Channels and webhooks", "Add a webhook"],
  },
  models: { "/settings/models": ["Models and keys", "New default model"] },
  "profiles and MCP": {
    "/settings/profiles": ["Profiles", "No profile yet"],
    "/settings/tools": ["Tool servers", "Add a tool server"],
  },
  // The files of the project, and the files that the harness keeps for itself.
  files: {
    "/work/files": ["Files", "a.txt"],
    "/settings/files": ["Files", "Newest copy of the ledger"],
  },
  // The sessions side by side are the split workspace (plan §14, the split workspace).
  sessions: { "/work/split": ["Side by side", "Add a pane"] },
  logs: { "/settings/logs": ["Logs", "No trace yet."] },
  // The costs of this month by kind of task, read from the terminal's account (plan §15, `history-analytics.spec.ts`).
  analytics: { "/history/analytics": ["Analytics", "Nothing leaves this computer"] },
  // The evolution lab is the page of a change, before and after it (plan §11.4): the list to choose one from is at its address.
  "evolution lab": { "/learn/change": ["Before and after", "There is no change to look at"] },
  // What was missing in the runs, with the button that makes a tool for it (plan §10.7, `learn-grow.spec.ts` presses it), and the registry of the
  // plugins (`learn-parts.spec.ts`).
  "growth and missing capabilities": {
    "/learn/gaps": ["What was missing", "Make a tool for it"],
    "/learn/parts": ["Plugins in use", "not in use and archived"],
  },
  // The traces of the runs are behind the list of the runs: each one is the waterfall of a run (`waterfall.spec.ts` opens it).
  traces: { "/history": ["History", "The runs of this computer, the newest first."] },
};

/** Signs in on the first page, then goes to the address: the session goes with the page, so an address that is not there is seen as it is. */
async function visit(page: Page, web: Web, address: string): Promise<void> {
  const origin = new URL(web.url).origin;
  await signIn(page, `${origin}/`, await web.anotherCode());
  await page.goto(`${origin}${address}`);
}

const NOWHERE = "There is no such page";

test("every name of the list in plan §14 has an address, and no other name has one", () => {
  expect(Object.keys(ADDRESSES).sort()).toEqual([...namesOf(readFileSync(PLAN, "utf8"))].sort());
});

test.describe("the addresses of the list show pages", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  for (const [name, addresses] of Object.entries(ADDRESSES))
    for (const [address, [heading, only]] of Object.entries(addresses))
      test(`${name} at ${address} shows that page`, async ({ page, context }) => {
        await prefers(context, { language: "en" });
        await visit(page, web, address);
        // The frame has a heading of its own on every address, so a page is known by its own heading and by what only it shows.
        await expect(
          page.getByRole("heading", { level: 1, name: heading, exact: true }),
        ).toBeVisible();
        await expect(page.getByRole("main")).toContainText(only);
        await expect(page.getByText(NOWHERE)).toHaveCount(0);
        const said = await page.getByRole("main").innerText();
        const others = Object.values(ADDRESSES)
          .flatMap((addresses) => Object.entries(addresses))
          .filter(([other]) => other !== address);
        expect(others.filter(([, [, theirs]]) => said.includes(theirs))).toEqual([]);
      });

  test("no two pages of the list are known by the same sentence", () => {
    const all = Object.values(ADDRESSES).flatMap((addresses) => Object.values(addresses));
    const only = all.map(([, sentence]) => sentence);
    expect(new Set(only).size).toBe(only.length);
  });
});
