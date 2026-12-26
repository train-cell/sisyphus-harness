/** Channels and webhooks (plan §14, §13, §16.3) through the real server. WhatsApp is not built in this version: the page says that it is not
 * connected and why, and starts nothing. A phone is paired only when the person asks for its words, and it is listed only once a phone has
 * typed them, which no test can do. A webhook is added and taken away on the real routes; its secret is shown once. The states that a fresh
 * home does not have (a paired phone, a webhook with messages that wait) are answered by the route in their tests, and each says so. */
import type { Locator, Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** Presses Tab until the element has the focus. A keyboard user reaches each control this way; more than sixty presses is a control out of reach. */
async function tabTo(page: Page, target: Locator): Promise<void> {
  for (let press = 0; press < 60; press++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("the focus does not reach the control by Tab");
}

const PHONE = {
  device_id: "dev-kitchen",
  name: "Kitchen tablet",
  paired_at: "2026-12-20T09:00:00.000Z",
  acts_for_owner: false,
};

test.describe("channels and webhooks, in a fresh home", () => {
  // The steps of the webhook build on each other: it is added, shown once, reloaded, and taken away.
  test.describe.configure({ mode: "serial" });
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/channels`, await web.anotherCode());
  };

  test("WhatsApp is not connected, says why, warns about the account, and offers no button", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Channels and webhooks" }),
    ).toBeVisible();
    const whatsapp = page.getByRole("region", { name: "WhatsApp" });
    await expect(whatsapp).toContainText("Not connected");
    await expect(whatsapp).toContainText("WhatsApp is not part of this version yet");
    await expect(whatsapp).toContainText("WhatsApp may restrict an account that uses it.");
    await expect(whatsapp.getByRole("button")).toHaveCount(0);
  });

  test("pairing a phone says that it needs a home address here, and offers no button", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const phones = page.getByRole("region", { name: "Phones" });
    await expect(phones).toContainText("No phone is paired with this computer.");
    const pairing = page.getByRole("region", { name: "Pair a phone" });
    await expect(pairing).toContainText(
      "Pairing a phone gives it no right to a project or to publishing.",
    );
    await expect(pairing).toContainText("Pairing a phone needs an address on the home network.");
    await expect(pairing).toContainText("this server has no address there");
    await expect(pairing.getByRole("button")).toHaveCount(0);
    await expect(phones).toContainText("No phone is paired with this computer.");
  });

  test("when the server offers the pairing, the words are shown once, with the time they stop", async ({
    page,
    context,
  }) => {
    // The stage has no home address, and a real one would open a certificate on the LAN: so the server's answer is given here. The route
    // itself is tested with a home address in packages/bff/test/phone.test.ts and home.test.ts.
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/capabilities(\?|$)/, (route) =>
      route.fulfill({
        json: { ok: true, data: { api: "v1", available: [], unavailable: [], commands: [] } },
      }),
    );
    let asked = 0;
    await page.route(/\/api\/v1\/devices\/pair(\?|$)/, (route) => {
      asked += 1;
      return route.fulfill({
        status: 201,
        json: {
          ok: true,
          data: { words: "amber-quiet-river-stone", expires_at: "2026-12-26T10:02:00.000Z" },
        },
      });
    });
    await open(page);
    await settled(page);
    const pairing = page.getByRole("region", { name: "Pair a phone" });
    await pairing.getByRole("button", { name: "Make the words" }).click();
    await expect(pairing).toContainText("Type these words in the phone. They are shown once.");
    await expect(pairing.locator("code")).toHaveText("amber-quiet-river-stone");
    await expect(pairing).toContainText("Valid until");
    expect(asked).toBe(1);
    // The words are not a phone: the list stays as it was until a phone types them.
    await expect(page.getByRole("region", { name: "Phones" })).toContainText(
      "No phone is paired with this computer.",
    );
  });

  test("a webhook with a wrong name is refused beside its name field, with the sentence of the server", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const adding = page.getByRole("region", { name: "Add a webhook" });
    await adding.getByLabel("Name", { exact: true }).fill("Bad Name");
    await adding.getByLabel("Event", { exact: true }).fill("order_created");
    await adding.getByRole("button", { name: "Add the webhook" }).click();
    await expect(
      adding.getByRole("alert").filter({ hasText: "NAME has small letters, digits and dashes" }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "Webhooks" })).not.toContainText("Bad Name");
  });

  test("a webhook is added, its secret is shown once and not after a reload, and it is listed with its address", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const adding = page.getByRole("region", { name: "Add a webhook" });
    await adding.getByLabel("Name", { exact: true }).fill("orders");
    await adding.getByLabel("Event", { exact: true }).fill("order_created");
    await adding.getByRole("button", { name: "Add the webhook" }).click();
    await expect(page.getByText("Added. Its secret is shown below once.")).toBeVisible();
    await expect(page.getByText(/^whsec_/)).toBeVisible();
    await expect(page.getByText("Shown once. Copy it now: it is not shown again.")).toBeVisible();

    await page.reload();
    await settled(page);
    await expect(page.getByText(/^whsec_/)).toHaveCount(0);
    const listed = page.getByRole("region", { name: "Webhooks" }).getByRole("listitem").filter({
      hasText: "orders",
    });
    await expect(listed).toContainText("/hooks/orders");
    await expect(listed).toContainText("order_created");
    await expect(listed).toContainText("Set");
  });

  test("a webhook is taken away with one yes", async ({ page, context }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const listed = page.getByRole("region", { name: "Webhooks" }).getByRole("listitem").filter({
      hasText: "orders",
    });
    await listed.getByRole("button", { name: "Take away" }).click();
    await page.getByRole("button", { name: "Yes, take it away" }).click();
    await expect(page.getByRole("region", { name: "Webhooks" })).toContainText(
      "No webhook is set up.",
    );
  });

  test("the page says Greek words for its heading and its parts", async ({ page, context }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    await expect(
      page.getByRole("heading", { level: 1, name: "Κανάλια και webhooks" }),
    ).toBeVisible();
    await expect(page.getByRole("region", { name: "WhatsApp" })).toContainText(
      "Δεν είναι συνδεδεμένο",
    );
  });
});

test.describe("channels and webhooks, with the states that a fresh home does not have", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/channels`, await web.anotherCode());
  };

  test("a paired phone is listed with what it may do, and taken away with its own yes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    // A phone can only be paired by typing the words on the phone itself, which no test can do: the list is answered by its route here.
    let gone = false;
    await page.route(/\/api\/v1\/devices(\?|\/|$)/, (route) => {
      if (route.request().method() === "DELETE") {
        gone = true;
        return route.fulfill({ json: { ok: true, data: { device_id: PHONE.device_id } } });
      }
      return route.fulfill({
        json: { ok: true, data: { devices: gone ? [] : [PHONE] } },
      });
    });
    await open(page);
    await settled(page);
    const phones = page.getByRole("region", { name: "Phones" });
    await expect(phones).toContainText("Kitchen tablet");
    await phones.getByRole("button", { name: "Look at the phones again" }).click();
    await expect(phones).toContainText("Kitchen tablet");
    await expect(phones).toContainText("Only reads");
    await phones.getByRole("button", { name: "Take away" }).click();
    await page.getByRole("button", { name: "Yes, take it away" }).click();
    await expect(phones).toContainText("No phone is paired with this computer.");
  });

  test("a webhook with messages that wait says how many, and its secret is set", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/webhooks(\?|$)/, (route) =>
      route.fulfill({
        json: {
          ok: true,
          data: {
            items: [
              {
                name: "orders",
                event: "order_created",
                secret: "webhook.orders",
                has_secret: true,
                waiting: 2,
              },
            ],
          },
        },
      }),
    );
    await open(page);
    await settled(page);
    const listed = page.getByRole("region", { name: "Webhooks" }).getByRole("listitem").filter({
      hasText: "orders",
    });
    await expect(listed).toContainText("2 waiting");
    await expect(listed).toContainText("Set");
  });
});

for (const [size, [width, height]] of Object.entries({
  narrow: [320, 800],
  phone: [390, 844],
  middle: [768, 1024],
  wide: [1440, 900],
} as const))
  for (const [theme, language] of [
    ["dark", "el"],
    ["light", "en"],
    ["dark", "en"],
    ["light", "el"],
  ] as const)
    test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      await prefers(context, { theme, language });
      const stage = await Stage.open();
      try {
        await stage.shop.scene([says(text("Γεια."))]);
        const web = await stage.web();
        await signIn(page, `${new URL(web.url).origin}/settings/channels`, await web.anotherCode());
        await settled(page);
        await expect(
          page.getByRole("heading", {
            level: 1,
            name: /^(?:Channels and webhooks|Κανάλια και webhooks)$/,
          }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-channels-${size}-${theme}-${language}`, true);
      } finally {
        await stage.close();
      }
    });

test("a webhook is added with the keyboard alone", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await prefers(context, { language: "en" });
  const stage = await Stage.open();
  try {
    await stage.shop.scene([says(text("Γεια."))]);
    const web = await stage.web();
    await signIn(page, `${new URL(web.url).origin}/settings/channels`, await web.anotherCode());
    await settled(page);
    await tabTo(page, page.getByLabel("Name", { exact: true }).first());
    await page.keyboard.type("orders");
    await page.keyboard.press("Tab");
    await page.keyboard.type("order_created");
    await tabTo(page, page.getByRole("button", { name: "Add the webhook" }));
    await page.keyboard.press("Enter");
    await expect(page.getByText("Added. Its secret is shown below once.")).toBeVisible();
  } finally {
    await stage.close();
  }
});
