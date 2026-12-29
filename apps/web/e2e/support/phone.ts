/** A phone in a real browser, and the server that it is paired with. */
import type { BrowserContext, Page } from "@playwright/test";
import type { WebServer } from "../../../../packages/bff/src/server.ts";
import { dataOf, Browser as Signed } from "../../../../packages/bff/test/support/web.ts";
import { expect } from "./pages.ts";

/**
 * stands in: a phone that trusts the certificate of the computer. No browser trusts the one that a test makes, and it says so by giving the page
 * no worker (`trust.ts` of the phone). These pages ask for none. The phone that does not trust it is in `mobile-trust.spec.ts`.
 */
export const TRUSTING = { ignoreHTTPSErrors: true, serviceWorkers: "block" } as const;

/** The home-network address of the server, which the tests need in order to open the phone's page. */
export function homeOf(server: WebServer): string {
  if (server.homeOrigin === null) throw new Error("this server has no home-network listener");
  return server.homeOrigin;
}

/** The four words of a phone, made the way the Devices page makes them. */
export async function wordsFor(server: WebServer, acting: boolean): Promise<string> {
  const studio = await Signed.signIn(server);
  const made = dataOf<{ words: string }>(
    await studio.change("POST", "/devices/pair", { acts_for_owner: acting }),
  );
  return made.words;
}

/** The phone types the words and a name. It is paired once the tabs of the page stand there. `at`: another address of the same server. */
export async function pairPhone(
  page: Page,
  server: WebServer,
  words: string,
  name: string,
  greek = false,
  at = homeOf(server),
): Promise<void> {
  // The labels of the pairing page, as the word table gives them in each language.
  const labels = greek
    ? { words: "Οι τέσσερις λέξεις", name: "Όνομα αυτού του τηλεφώνου", pair: "Σύνδεση τηλεφώνου" }
    : { words: "The four words", name: "Name of this phone", pair: "Pair phone" };
  await page.goto(`${at}/m/`);
  await page.getByLabel(labels.words).fill(words);
  await page.getByLabel(labels.name).fill(name);
  await page.getByRole("button", { name: labels.pair }).click();
  await expect(page.locator("nav.tabs")).toBeVisible();
}

/** A phone that is paired, and what it may do. */
export async function phoneIn(
  context: BrowserContext,
  server: WebServer,
  name: string,
  acting = true,
): Promise<Page> {
  const phone = await context.newPage();
  await pairPhone(phone, server, await wordsFor(server, acting), name);
  return phone;
}

/** The controls that a finger would miss: smaller than 44 points in one direction. */
export const smallControls = (phone: Page): Promise<string[]> =>
  phone.evaluate(() =>
    [...document.querySelectorAll<HTMLElement>("button, a[href], input, textarea, select, summary")]
      .filter((one) => one.offsetParent !== null)
      .map((one) => ({ one, box: one.getBoundingClientRect() }))
      .filter(({ box }) => box.width > 0 && (box.width < 44 || box.height < 44))
      .map(
        ({ one, box }) =>
          `${one.tagName} "${one.textContent}" ${Math.round(box.width)}x${Math.round(box.height)}`,
      ),
  );
