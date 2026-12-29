/** Privacy (plan §16.3, H13) through the real server. The page shows what may send something out of this computer: the three switches, the
 * address and the key name of each model provider, the tool servers, the table of what may use the network and the eight things that are off
 * in a new profile. It changes nothing. */
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { SiteNetwork } from "@harness/bff/wire";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

/** Waits until the page has its data, not the loading words of the frame: a picture of the loading state proves nothing. */
async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

/** A value that stands for the key of a provider. Built from parts, so no file holds a word that looks like a key. */
const PROVIDER_KEY = ["planted", "provider", "value", "9c4e21"].join("-");

test.describe("privacy, with a provider's key set", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    // A provider that names its key, and has no model yet: the page shows the name of the key and whether it is set.
    const file = join(stage.shop.at.home, "config", "models.json");
    mkdirSync(join(stage.shop.at.home, "config"), { recursive: true });
    const current = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
    writeFileSync(
      file,
      JSON.stringify({
        ...current,
        providers: [
          ...(current.providers ?? []),
          {
            id: "planted",
            dialect: "openai",
            base_url: "http://127.0.0.1:9/v1",
            secret: "planted-access",
            models: [],
          },
        ],
      }),
    );
    const said = await stage.shop.cli(["key", "set", "planted-access"], {
      input: `${PROVIDER_KEY}\n`,
    });
    if (said.exit !== 0) throw new Error(said.screen);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  test("a provider's key is set, and its value reaches no page, no answer of the server and no console", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const seen: string[] = [];
    page.on("console", (message) => seen.push(message.text()));
    page.on("pageerror", (error) => seen.push(error.message));
    const answers: string[] = [];
    page.on("response", async (answer) => {
      // intentionally ignored: the stream of events ends with the page only, so its text cannot be read here. The other answers can.
      if (answer.url().includes("/api/v1/")) answers.push(await answer.text().catch(() => ""));
    });
    await signIn(page, `${new URL(web.url).origin}/settings/privacy`, await web.anotherCode());
    await settled(page);
    // The page says that the key is set. Its name is masked by the server, which takes stored secret names for secrets.
    await expect(page.getByText(/^Set, in /)).toBeVisible();
    await expect(page.locator("body")).not.toContainText(PROVIDER_KEY);
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.join("\n")).not.toContain(PROVIDER_KEY);
    expect(seen.join("\n")).not.toContain(PROVIDER_KEY);
  });
});

test.describe("privacy", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/privacy`, await web.anotherCode());
  };

  test("shows the three switches, and links to the overview where they are changed", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const switches = page.getByRole("region", { name: "Switches" });
    await expect(switches.getByText("Evolution")).toBeVisible();
    await expect(switches.getByText("Growth")).toBeVisible();
    await expect(switches.getByText("Automatic promotion")).toBeVisible();
    await expect(
      page.getByRole("main").getByRole("link", { name: "Change them on the overview" }),
    ).toHaveAttribute("href", "/settings");
  });

  test("lists the eight things that are off in a new profile, and where each one stands", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const eight = page.getByRole("region", { name: "Eight things that are off in a new profile" });
    await expect(eight.getByRole("listitem")).toHaveCount(8);
    const stands = (name: string) => eight.getByRole("listitem").filter({ hasText: name });
    await expect(stands("Analytics")).toContainText("Does not exist, so it cannot run");
    await expect(stands("messenger")).toContainText("Off, until you switch it on");
    // Paired phones exist (web --home-lan), so the page must not say that nothing of it is built.
    await expect(stands("a phone in your home network")).toContainText(
      "Off, until you switch it on",
    );
    await expect(page.getByRole("button", { name: /turn|change|switch/i })).toHaveCount(0);
  });

  test("the table of what may use the network has words for each part, and says what can leave this computer", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const answered = page.waitForResponse(/\/api\/v1\/network$/);
    await open(page);
    await settled(page);
    const table = page.getByRole("list", { name: "What may use the network" });
    const row = (name: string) =>
      table.getByRole("listitem").filter({ has: page.getByText(name, { exact: true }) });
    const { rows } = (await (await answered).json()).data as SiteNetwork;
    await expect(table.getByRole("listitem")).toHaveCount(rows.length);
    // A row without words of the page would show its key.
    for (const { id } of rows) await expect(table.getByText(id, { exact: true })).toHaveCount(0);
    for (const name of ["Tool servers at a web address", "Tool servers that are a program"])
      await expect(row(name)).toContainText("On nowNo");
    await expect(row("Your phone, over the home network")).toContainText("On nowNo");
    // The page is open, so its server works: the list does not say that nothing is on.
    await expect(row("This page")).toContainText("On nowYes");
    const nothing = page.getByText(
      "Nothing is on now that could send something out of this computer.",
    );
    await expect(nothing).toBeVisible();
    await expect(row("Radar of releases")).toContainText("On nowNo");
    const said = await stage.shop.cli(["flags", "set", "evolve.radar", "on"]);
    if (said.exit !== 0) throw new Error(said.screen);
    await page.reload();
    await settled(page);
    await expect(nothing).toHaveCount(0);
    await expect(
      page.getByText("On now, and it can send something out of this computer: Radar of releases."),
    ).toBeVisible();
    await expect(row("Radar of releases")).toContainText("On nowYes");
    const off = await stage.shop.cli(["flags", "set", "evolve.radar", "off"]);
    if (off.exit !== 0) throw new Error(off.screen);
  });

  for (const { language, title, set, now, broken } of [
    {
      ...{ language: "en", title: "Steps of a run for your own collector (OTLP)" },
      ...{ set: "Address set", now: "Only when you say yes to one run in the terminal" },
      broken: "The file is there, but it has no address that counts. Nothing can go.",
    },
    {
      ...{ language: "el", title: "Βήματα μιας εκτέλεσης για τον δικό σου συλλέκτη (OTLP)" },
      ...{
        set: "Διεύθυνση που ορίστηκε",
        now: "Μόνο όταν πεις ναι για μία εκτέλεση στο τερματικό",
      },
      broken:
        "Το αρχείο υπάρχει, αλλά δεν έχει διεύθυνση που να μετράει. Τίποτα δεν μπορεί να φύγει.",
    },
  ] as const)
    test(`says whether the export of traces is set, and to which host, ${language}`, async ({
      page,
      context,
    }) => {
      const file = join(stage.shop.at.home, "config", "telemetry.json");
      const row = page
        .getByRole("listitem")
        .filter({ has: page.getByText(title, { exact: true }) });
      const [no, none] = language === "en" ? ["No", "None"] : ["Όχι", "Καμία"];
      await prefers(context, { language });
      rmSync(file, { force: true });
      try {
        await open(page);
        await settled(page);
        await expect(row).toContainText(`${set}${none}`);
        await expect(row.getByText(no, { exact: true })).toBeVisible();

        const url = "https://otel.example:4318/v1/planted-path";
        writeFileSync(file, JSON.stringify({ otlp: { url } }), { mode: 0o600 });
        await page.reload();
        await settled(page);
        await expect(row).toContainText(`${set}otel.example:4318`);
        await expect(row).toContainText(now);
        await expect(page.locator("body")).not.toContainText("planted-path");

        const wrong = `https://x:${PROVIDER_KEY}@otel.example.com/v1/traces`;
        writeFileSync(file, JSON.stringify({ otlp: { url: wrong } }), { mode: 0o600 });
        await page.reload();
        await settled(page);
        await expect(row).toContainText(`${set}${broken}`);
        await expect(page.locator("body")).not.toContainText(/planted-|otel\.example/);
      } finally {
        rmSync(file, { force: true });
      }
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
        await open(page);
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Privacy|Απόρρητο)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-privacy-${size}-${theme}-${language}`, true);
      });
});
