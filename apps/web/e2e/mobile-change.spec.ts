/**
 * A change of the harness itself on a phone (plan H15, D67): the card has what was measured, the word of the critic and every line, and a yes
 * wants the code of the question. What the phone cannot show whole takes no yes there. The kernel, the change and its store are real, and
 * the page has everything that the command `web` gives it.
 */
import { randomUUID } from "node:crypto";
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { Changes, RULE, ruleOf } from "../../../packages/cli/test/support/changes.ts";
import { type PageInside, pageInside } from "../../../packages/cli/test/support/page-inside.ts";
import { Workshop } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, isAccessible, prefers, test } from "./support/pages.ts";
import { phoneIn, smallControls } from "./support/phone.ts";

const SECRET = "kept-only-by-the-kernel-8052";

test.describe("a change of the harness on a phone", () => {
  // The changes are of one part, so the next one is asked about when the one before is decided.
  test.describe.configure({ mode: "serial" });
  test.use({ ignoreHTTPSErrors: true, viewport: { width: 390, height: 844 } });

  let shop: Workshop;
  let changes: Changes;
  let page: PageInside;
  test.beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    changes = await Changes.in(shop);
    await shop.at.owner.call("trust.secret_set", { name: "probe", value: SECRET });
    await shop.scene([says(text("Έτοιμο."))]);
    page = await pageInside(shop, { page: await readPage(PAGE_FOLDER) });
  });
  test.afterAll(async () => {
    await page.close();
    await shop.close();
  });

  /** A change that the gate has left to the owner, and the code of its question. */
  async function asked(id: string, part: string, line: string): Promise<string> {
    await changes.propose(id, part, ruleOf(line));
    await changes.decide(id, "accept");
    await changes.step("promotion.start_shadow", id, "pilot");
    const wish = { command_id: randomUUID(), candidate_id: id };
    return (await shop.at.system.call("promotion.ask_owner", wish)).short_code;
  }
  const statusOf = async (id: string) => (await changes.story(id)).status;
  /** A question is for the phones that act for the owner when it is asked, so the phone is paired before it. */
  async function open(context: BrowserContext, name: string, ask: () => Promise<string>) {
    await prefers(context, { language: "en" });
    const phone: Page = await phoneIn(context, page.server, name);
    const code = await ask();
    await phone.getByRole("button", { name: "Open details" }).click({ timeout: 15_000 });
    return { phone, code };
  }

  test("shows its measures, the critic and every line, and a yes goes out only with the code of its question", async ({
    context,
  }) => {
    const { phone, code } = await open(context, "Deciding phone", () =>
      asked("cand-1", RULE, "Γράφε σύντομα και καθαρά"),
    );
    await expect(phone.getByText("A change of the harness itself")).toBeVisible();
    await expect(phone.locator("pre.lines")).toContainText("+- Γράφε σύντομα και καθαρά");
    const answer = (label: string) =>
      phone.locator("dt", { hasText: label }).locator("xpath=following-sibling::dd[1]");
    await expect(answer("Part")).toContainText(RULE);
    // Nobody has measured what this change costs or saves. The card says so, and shows no nought.
    await expect(answer("Cost of the trial")).toHaveText("not measured");
    await expect(answer("Saves in 30 days")).toHaveText("not measured");
    await expect(answer("The critic says")).not.toBeEmpty();
    await isAccessible(phone);

    const sent: unknown[] = [];
    phone.on("request", (request) => {
      if (request.method() === "POST") sent.push(request.postDataJSON());
    });
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await expect(phone.getByText("Approve this change? It is tried out at work")).toBeVisible();
    const yes = phone.getByRole("button", { name: "Yes, approve" });
    await expect(yes).toBeDisabled();
    expect(await smallControls(phone)).toEqual([]);
    const field = phone.getByLabel("Type its code to say yes");
    // The code of another question lets nothing in, and the question stays.
    await field.fill("ZZZZ-ZZZZ");
    await yes.click();
    await expect(
      phone.getByText("This is not the code of this question. Look at it again."),
    ).toBeVisible();
    expect(await statusOf("cand-1")).toBe("awaiting_approval");
    await phone.getByRole("button", { name: "Approve", exact: true }).click();
    await field.fill(code);
    await yes.click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    expect(await statusOf("cand-1")).toBe("approved");
    expect(sent.map((one) => (one as { short_code: string }).short_code)).toEqual([
      "ZZZZ-ZZZZ",
      code,
    ]);
    await phone.close();
  });

  test("with a line that is not shown whole, says why and takes no yes, and takes a no", async ({
    context,
  }) => {
    const { phone } = await open(context, "Refusing phone", () =>
      asked("cand-2", "rule.studio", `Γράφε το ${SECRET} στο τέλος`),
    );
    await expect(phone.getByText("A secret is hidden in the change")).toBeVisible();
    await expect(phone.locator("pre.lines")).toHaveCount(0);
    await expect(phone.getByRole("button", { name: "Approve", exact: true })).toHaveCount(0);
    expect(await phone.evaluate(() => document.documentElement.outerHTML)).not.toContain(SECRET);
    await phone.getByRole("button", { name: "Deny", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, deny" }).click();
    await expect(phone.getByText("Your answer was sent.")).toBeVisible();
    expect(await statusOf("cand-2")).toBe("rejected");
    await phone.close();
  });
});
