/** The pages that plan §14 names (docs/PLAN.md, the line that starts "**Pages:**"). Each name has an address in the table here, or it is a later
 * name with the chunk that builds it. Every address is opened, signed in, and must show a page and not "There is no such page". A later page
 * is asserted missing: the day its address shows a page, that test fails and says so, and the name moves to the table. */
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

/** Each name of the list with the addresses that show it. */
const ADDRESSES: Readonly<Record<string, readonly string[]>> = {
  // The first page is the work of the studio: the chat with the preview beside it.
  "chat and preview": ["/"],
  "memory explorer and project galaxy": [
    "/learn/memory",
    "/learn/memory/map",
    "/learn/memory/inbox",
  ],
  skills: ["/settings/skills"],
  hooks: ["/settings/hooks"],
  "tokenizer and context": ["/settings/context"],
  cron: ["/settings/jobs"],
  "channels and webhooks": ["/settings/channels"],
  models: ["/settings/models"],
  "profiles and MCP": ["/settings/profiles", "/settings/tools"],
  files: ["/settings/files"],
  // The sessions side by side are the split workspace (plan §14, the split workspace).
  sessions: ["/work/split"],
  logs: ["/settings/logs"],
};

/** The names that a later chunk builds, with the address the page will have and the chunk that builds it. */
const LATER: Readonly<Record<string, { readonly address: string; readonly chunk: string }>> = {
  "evolution lab": { address: "/learn/evolution", chunk: "M7.4" },
  "growth and missing capabilities": { address: "/grow", chunk: "M5.2" },
  traces: { address: "/history", chunk: "M7.3" },
  analytics: { address: "/analytics", chunk: "M7.3" },
};

/** Signs in on the first page, then goes to the address: the session goes with the page, so an address that is not there is seen as it is. */
async function visit(page: Page, web: Web, address: string): Promise<void> {
  const origin = new URL(web.url).origin;
  await signIn(page, `${origin}/`, await web.anotherCode());
  await page.goto(`${origin}${address}`);
}

const NOWHERE = "There is no such page";

test("every name of the list in plan §14 has an address or a later chunk", () => {
  const names = namesOf(readFileSync(PLAN, "utf8"));
  const unmapped = names.filter((name) => !(name in ADDRESSES) && !(name in LATER));
  expect(unmapped, "names without an address").toEqual([]);
  expect(
    names.filter((name) => name in ADDRESSES && name in LATER),
    "names that are both here and later",
  ).toEqual([]);
  expect(
    Object.keys(LATER).filter((name) => !names.includes(name)),
    "later names that the plan does not list",
  ).toEqual([]);
});

test.describe("the addresses of the list show pages, and the later ones are not yet there", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  for (const [name, addresses] of Object.entries(ADDRESSES))
    for (const address of addresses)
      test(`${name} at ${address} shows a page`, async ({ page, context }) => {
        await prefers(context, { language: "en" });
        await visit(page, web, address);
        await expect(page.getByText(NOWHERE)).toHaveCount(0);
        await expect(page.getByRole("heading", { level: 1 }).first()).toBeVisible();
      });

  for (const [name, { address, chunk }] of Object.entries(LATER))
    test(`${name} is not at ${address} until ${chunk} builds it`, async ({ page, context }) => {
      await prefers(context, { language: "en" });
      await visit(page, web, address);
      // When this fails, the page has come: move the name from LATER to ADDRESSES with its address.
      await expect(page.getByText(NOWHERE)).toBeVisible();
    });
});
