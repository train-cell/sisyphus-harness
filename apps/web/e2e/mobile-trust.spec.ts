/**
 * A phone that does not trust the certificate of the computer (plan Appendix C "Home-LAN mode"): it gets the warning of its browser, and whoever goes
 * past that warning can neither pair the phone nor use its microphone, and reads why. The browser, the listener and its certificate are real,
 * and the certificate is one that no browser trusts. `ignoreHTTPSErrors` does what the person does who presses "go on all the same".
 */
import type { BrowserContext } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers, Browser as Signed } from "../../../packages/bff/test/support/web.ts";
import { expect, isAccessible, picture, prefers, test } from "./support/pages.ts";
import { homeOf, phoneIn, TRUSTING, wordsFor } from "./support/phone.ts";

const VIEW = { viewport: { width: 390, height: 844 } };
const SAID = {
  en: "This phone does not trust the certificate of the computer",
  el: "Αυτό το τηλέφωνο δεν εμπιστεύεται το πιστοποιητικό του υπολογιστή",
};
const FORM = {
  en: { words: "The four words", pair: "Pair phone" },
  el: { words: "Οι τέσσερις λέξεις", pair: "Σύνδεση τηλεφώνου" },
};

/** As a person has chosen it on the phone before. */
const speaks = (context: BrowserContext, language: "en" | "el") =>
  context.addInitScript((kept) => {
    if (location.protocol.startsWith("http")) localStorage.setItem("phone.language", kept);
  }, language);

test.describe("a phone that does not trust the certificate", () => {
  test.use({ ...VIEW, ignoreHTTPSErrors: true, serviceWorkers: "allow" });
  let lab: Lab;
  let server: WebServer;
  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate("127.0.0.1");
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  const devices = async (): Promise<number> => {
    const studio = await Signed.signIn(server);
    return (await studio.read<{ devices: unknown[] }>("/devices")).devices.length;
  };

  test("is warned by its browser, and without going past that it sees no page", async ({
    browser,
  }) => {
    const context = await browser.newContext({ ...VIEW, ignoreHTTPSErrors: false });
    const phone = await context.newPage();
    await expect(phone.goto(`${homeOf(server)}/m/`)).rejects.toThrow(/ERR_CERT_AUTHORITY_INVALID/);
    await context.close();
  });

  for (const language of ["en", "el"] as const)
    test(`is not paired when the person has gone past the warning, and reads why: ${language}`, async ({
      context,
      browser,
    }) => {
      const before = await devices();
      const words = await wordsFor(server, true);
      await speaks(context, language);
      const phone = await context.newPage();
      const sent: string[] = [];
      phone.on("request", (request) => sent.push(`${request.method()} ${request.url()}`));
      await phone.goto(`${homeOf(server)}/m/`);
      await expect(phone.getByRole("alert").filter({ hasText: SAID[language] })).toBeVisible();
      await phone.getByLabel(FORM[language].words).fill(words);
      await expect(phone.getByRole("button", { name: FORM[language].pair })).toBeDisabled();
      // The key of the keyboard sends a form too.
      await phone.getByLabel(FORM[language].words).press("Enter");
      await phone.waitForTimeout(500);
      expect(sent.filter((one) => one.includes("/devices/pair/redeem"))).toEqual([]);
      expect(await devices()).toBe(before);
      await isAccessible(phone);
      await picture(phone, `mobile-untrusted-${language}`);
      await phone.close();

      // Nobody has used the words up: a phone that trusts the certificate is paired with the same ones.
      const trusting = await browser.newContext({ ...VIEW, ...TRUSTING });
      await speaks(trusting, language);
      const other = await trusting.newPage();
      await other.goto(`${homeOf(server)}/m/`);
      await other.getByLabel(FORM[language].words).fill(words);
      await other.getByRole("button", { name: FORM[language].pair }).click();
      await expect(other.locator("nav.tabs")).toBeVisible();
      expect(await devices()).toBe(before + 1);
      await trusting.close();
    });

  test("hears it at the address without its last sign too", async ({ context }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.goto(`${homeOf(server)}/m`);
    await expect(phone.getByRole("alert").filter({ hasText: SAID.en })).toBeVisible();
    await expect(phone.getByRole("button", { name: FORM.en.pair })).toBeDisabled();
    await phone.close();
  });

  for (const [language, said] of [
    ["en", "This is the address of the computer itself"],
    ["el", "Αυτή είναι η διεύθυνση του ίδιου του υπολογιστή"],
  ] as const)
    test(`reads at the address of the computer itself that no phone is paired there: ${language}`, async ({
      context,
    }) => {
      await speaks(context, language);
      const page = await context.newPage();
      // The browser asks for the worker itself, so the request is one of the context.
      const worker = context.waitForEvent("response", (one) => one.url().endsWith("/sw.js"));
      await page.goto(`${server.origin}/m`);
      await expect(page.getByText(said)).toBeVisible();
      await expect(page.getByRole("button", { name: FORM[language].pair })).toBeDisabled();
      const came = await worker;
      expect([new URL(came.url()).pathname, came.status()]).toEqual(["/m/sw.js", 200]);
      await isAccessible(page);
      await page.close();
    });

  test("gives the page no microphone, also when it was paired before", async ({
    context,
    browser,
  }) => {
    const trusting = await browser.newContext({ ...VIEW, ...TRUSTING });
    await prefers(trusting, { language: "en" });
    const paired = await phoneIn(trusting, server, "Phone of before");
    const token = await paired.evaluate(() => sessionStorage.getItem("phone.token"));
    expect(token).not.toBeNull();
    // stands in: the certificate of the computer is another one now. The cookie and the word of the page are those of the paired phone.
    await context.addCookies(await trusting.cookies());
    await context.addInitScript((kept) => {
      if (location.protocol === "https:") sessionStorage.setItem("phone.token", kept ?? "");
    }, token);
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.goto(`${homeOf(server)}/m/`);
    await phone.getByRole("button", { name: "Voice" }).click();
    await expect(phone.getByText(SAID.en)).toBeVisible();
    await expect(phone.getByRole("button", { name: "Hold to speak" })).toBeDisabled();
    // Everything that needs no microphone works on.
    await expect(phone.getByRole("button", { name: "Status" })).toBeEnabled();
    await trusting.close();
  });
});
