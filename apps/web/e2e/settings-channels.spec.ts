/** Channels and webhooks (plan §14, §13, §16.3) through the real server. WhatsApp has its own file
 * (`settings-whatsapp.spec.ts`); here it is only off, and starts nothing. A phone is paired only when the person asks for its words, and it is listed only once a phone has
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

  test("WhatsApp is off, says what comes first, warns about the account, and offers no pairing", async ({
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
    await expect(whatsapp).toContainText("Switched off");
    await expect(whatsapp).toContainText("To pair your phone, turn WhatsApp on first.");
    await expect(whatsapp).toContainText("WhatsApp may restrict an account that uses one.");
    await expect(whatsapp.getByRole("switch", { name: "Use WhatsApp" })).not.toBeChecked();
    await expect(whatsapp.getByRole("button")).toHaveCount(0);
  });

  test("pairing a phone is done on the Devices page, and the channels page leads there with a link", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const phones = page.getByRole("region", { name: "Phones" });
    await expect(phones).toContainText("No phone is connected to this computer.");
    const pairing = page.getByRole("region", { name: "Connect a phone" });
    await expect(pairing).toContainText(
      "The words that pair a phone are made on the Devices page, which also lists the phones that are paired.",
    );
    await expect(pairing.getByRole("button")).toHaveCount(0);
    await pairing.getByRole("link", { name: "Open Devices to connect a phone" }).click();
    await expect(page).toHaveURL(/\/settings\/devices$/);
    await settled(page);
    const devices = page.getByRole("region", { name: "Pair a phone" });
    await expect(devices).toContainText(
      "To pair a phone, this server needs an address on your home network.",
    );
    await expect(devices.getByRole("button")).toHaveCount(0);
    await expect(page.getByRole("region", { name: "Paired devices" })).toContainText(
      "No device is paired with this computer.",
    );
  });

  test("on the Devices page, when the server offers the pairing, the words are shown once with the time they stop, and then they go", async ({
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
          data: {
            words: "amber-quiet-river-stone",
            expires_at: new Date(Date.now() + 4_000).toISOString(),
            // The server does not know its address here, so the page shows the words and no picture.
            address: null,
          },
        },
      });
    });
    await signIn(page, `${new URL(web.url).origin}/settings/devices`, await web.anotherCode());
    await settled(page);
    const pairing = page.getByRole("region", { name: "Pair a phone" });
    await pairing.getByRole("button", { name: "Make the words" }).click();
    await expect(pairing).toContainText("Type these words in the phone. They are shown once.");
    await expect(pairing.locator("code")).toHaveText("amber-quiet-river-stone");
    await expect(pairing).toContainText("They count until");
    expect(asked).toBe(1);
    // Two minutes are four seconds here. Words that no longer count are not left on the page.
    await expect(pairing).toContainText("The time of these words is over. Make new ones.");
    await expect(pairing.locator("code")).toHaveCount(0);
    // The words are not a phone: the list stays as it was until a phone types them.
    await expect(page.getByRole("region", { name: "Paired devices" })).toContainText(
      "No device is paired with this computer.",
    );
  });

  test("a webhook with a wrong name, event or secret says what is wrong beside each field, and sends nothing", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const adding = page.getByRole("region", { name: "Add a webhook" });
    const sent: string[] = [];
    page.on("request", (request) => {
      if (request.method() === "POST" && request.url().endsWith("/webhooks"))
        sent.push(request.url());
    });
    await adding.getByLabel("Name", { exact: true }).fill("Bad Name");
    await adding.getByLabel("Event", { exact: true }).fill("Order-Created");
    await adding.getByLabel("Secret (optional)").fill("my-own-word");
    await adding.getByRole("button", { name: "Add the webhook" }).click();
    for (const said of [
      "Up to 40 small Latin letters, digits and dashes.",
      "Up to 64 small Latin letters, digits and _.",
      "A secret begins with whsec_",
    ])
      await expect(adding.getByRole("alert").filter({ hasText: said })).toBeVisible();
    expect(sent).toEqual([]);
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
    await expect(page.getByText("Added. Its secret is shown below, once.")).toBeVisible();
    await expect(page.getByText(/^whsec_/)).toBeVisible();
    await expect(page.getByText("Copy it now. It is not shown again.")).toBeVisible();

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

  test("a second webhook with the same name is refused beside its name, and one with an own secret promises none", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const adding = page.getByRole("region", { name: "Add a webhook" });
    const fill = async (name: string) => {
      await adding.getByLabel("Name", { exact: true }).fill(name);
      await adding.getByLabel("Event", { exact: true }).fill("order_created");
    };
    await fill("orders");
    await adding.getByRole("button", { name: "Add the webhook" }).click();
    await expect(
      adding.getByRole("alert").filter({ hasText: "There is a webhook with this name." }),
    ).toBeVisible();
    await fill("orders-two");
    await adding.getByLabel("Secret (optional)").fill(`whsec_${"A".repeat(43)}=`);
    await adding.getByRole("button", { name: "Add the webhook" }).click();
    await expect(adding).toContainText("Added, with the secret that you gave.");
    await expect(adding).not.toContainText("shown below");
    await expect(page.locator("body")).not.toContainText("whsec_A");
    const second = page
      .getByRole("region", { name: "Webhooks" })
      .getByRole("listitem")
      .filter({ hasText: "/hooks/orders-two" });
    await second.getByRole("button", { name: "Take away" }).click();
    await page.getByRole("button", { name: "Yes, take it away" }).click();
    await expect(second).toHaveCount(0);
    await expect(page.getByText("The webhook orders-two is taken away.")).toBeVisible();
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
      "There is no webhook yet.",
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
      "Για να συνδέσεις το τηλέφωνό σου, άνοιξε πρώτα το WhatsApp.",
    );
    const pairing = page.getByRole("region", { name: "Σύνδεση τηλεφώνου" });
    await expect(pairing).toContainText("στη σελίδα Συσκευές");
    await expect(pairing.getByRole("button")).toHaveCount(0);
    await expect(
      pairing.getByRole("link", { name: "Άνοιξε τις Συσκευές για να συνδέσεις τηλέφωνο" }),
    ).toBeVisible();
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
    await expect(phones).toContainText("It only reads");
    await phones.getByRole("button", { name: "Disconnect" }).click();
    await page.getByRole("button", { name: "Yes, disconnect it" }).click();
    await expect(phones).toContainText("No phone is connected to this computer.");
    await expect(phones.getByRole("status").first()).toHaveText("Kitchen tablet is disconnected.");
  });

  test("a webhook with messages that wait says how many, that its secret is set and which jobs it starts", async ({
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
                starts: ["Look at the orders", "Tell me"],
              },
              {
                name: "builds",
                event: "build_done",
                secret: "webhook.builds",
                has_secret: true,
                waiting: 0,
                starts: [],
              },
            ],
          },
        },
      }),
    );
    await open(page);
    await settled(page);
    const rows = page.getByRole("region", { name: "Webhooks" }).getByRole("listitem");
    const listed = rows.filter({ hasText: "/hooks/orders" });
    await expect(listed).toContainText("2 messages wait");
    await expect(listed).toContainText("Set");
    await expect(listed).toContainText("Look at the orders, Tell me");
    // Without a job the sender starts nothing, and the page says how one is made.
    await expect(rows.filter({ hasText: "/hooks/builds" })).toContainText(
      "No job yet. On the page “Scheduled jobs”, write as its time: when build_done happens",
    );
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
    await expect(page.getByText("Added. Its secret is shown below, once.")).toBeVisible();
  } finally {
    await stage.close();
  }
});
