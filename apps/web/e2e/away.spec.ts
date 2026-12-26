/**
 * Away mode in the Studio (plan §13, Appendix C `POST /away`) through the real server and the real kernel. A debug build of the kernel has no
 * program that keeps a computer awake unless it is told one, so nothing here keeps the computer of whoever runs the tests awake, and the page
 * has to say so.
 */
import type { Page } from "@playwright/test";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const HOUR_MS = 3_600_000;

test.describe("away mode", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    web = await stage.web();
  });
  test.afterEach(() => stage.shop.at.owner.call("kernel.away_mode_set", { until_utc: null }));
  test.afterAll(() => stage.close());

  const mode = () => stage.shop.at.owner.call("kernel.away_mode_status", {});
  const open = async (page: Page) =>
    signIn(page, `${new URL(web.url).origin}/settings/away`, await web.anotherCode());

  test("is switched on after one question, with its end, its reason and its limits, and off with one press", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    const now = page.getByRole("region", { name: "Now" });
    await expect(now.getByText("Off", { exact: true })).toBeVisible();

    // Without a reason nothing is asked, and an amount that is none is said where it stands.
    const begin = page.getByRole("button", { name: "Switch it on" });
    await begin.click();
    await expect(page.getByText("Write one line first.")).toBeVisible();
    await page.getByLabel("Why").fill("at the office");
    await page.getByLabel("For how long").selectOption({ label: "4 hours" });
    const most = page.getByLabel("The most that this may cost, in dollars");
    await most.fill("a little");
    await expect(page.getByText("This is no amount.")).toBeVisible();
    await most.fill("0,50");

    await begin.click();
    const asks = page.getByRole("dialog", { name: /^Keep this computer awake until / });
    await expect(asks).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false });
    await isAccessible(page);
    await picture(page, "away-asks");
    const pressed = Date.now();
    await asks.getByRole("button", { name: "Switch away mode on" }).click();

    await expect(now.getByText(/^On, until /)).toBeVisible();
    const on = await mode();
    expect(on).toMatchObject({
      ...{ is_on: true, reason: "at the office", may_run: ["cron"], max_cost_usd: 0.5 },
    });
    const lasts = Date.parse(on.until_utc ?? "") - pressed;
    expect(lasts).toBeGreaterThan(3.9 * HOUR_MS);
    expect(lasts).toBeLessThan(4.2 * HOUR_MS);
    await expect(now.getByText("at the office")).toBeVisible();
    await expect(now.getByText("Scheduled jobs")).toBeVisible();
    await expect(now.getByText("$0.50")).toBeVisible();
    // The kernel of a test keeps nothing awake, and the page never says that it does.
    await expect(now.getByText(/^is not kept awake/)).toBeVisible();
    await expect(begin).toHaveCount(0);
    await isAccessible(page);
    await picture(page, "away-on");

    await now.getByRole("button", { name: "I am back: switch it off" }).click();
    await expect(now.getByText("Off", { exact: true })).toBeVisible();
    await expect(now.getByText("You have ended it.")).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false, ended: "person" });
  });

  test("shows in Greek what another program has switched on, and stands in the menu", async ({
    page,
    context,
  }) => {
    await stage.shop.at.owner.call("kernel.away_mode_set", {
      until_utc: new Date(Date.now() + HOUR_MS).toISOString(),
      may_run: ["cron", "trials"],
      max_tokens: 5_000,
      reason: "εκδρομή <b>δύο</b>",
    });
    await prefers(context, { language: "el", theme: "light" });
    await open(page);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Λειτουργία απουσίας");
    const now = page.getByRole("region", { name: "Τώρα" });
    await expect(now.getByText(/^Ανοιχτή, έως /)).toBeVisible();
    // The words of a person are words, whatever stands in them.
    await expect(now.getByText("εκδρομή <b>δύο</b>")).toBeVisible();
    await expect(
      now.getByText("Προγραμματισμένες δουλειές · Δοκιμές των δικών του αλλαγών"),
    ).toBeVisible();
    await expect(now.getByText("5.000")).toBeVisible();
    await isAccessible(page);
    await page.setViewportSize({ width: 320, height: 700 });
    await fitsIn(page);
    await picture(page, "away-on-greek-narrow", true);
  });

  test("a refusal of the kernel is said, and nothing is shown as done", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await page.getByLabel("Why").fill("a clock that is wrong");
    // The page believes that it is a month later, so the end that it asks for is too far away for the kernel.
    await page.clock.setFixedTime(Date.now() + 30 * 24 * HOUR_MS);
    await page.getByLabel("For how long").selectOption({ label: "1 hour" });
    await page.getByRole("button", { name: "Switch it on" }).click();
    const asks = page.getByRole("dialog", { name: /^Keep this computer awake until / });
    await asks.getByRole("button", { name: "Switch away mode on" }).click();
    await expect(asks.getByRole("alert")).toBeVisible();
    expect(await mode()).toMatchObject({ is_on: false });
    await expect(page.getByText(/^On, until /)).toHaveCount(0);
  });
});
