/** Pages of a real browser. A page that complains, or that talks to anybody but its server, fails its test. */
import { AxeBuilder } from "@axe-core/playwright";
import {
  type BrowserContext,
  test as base,
  expect,
  type Locator,
  type Page,
} from "@playwright/test";

export { expect };

/** What the browser says about an answer of the server that is no success. The page shows it in its own words. */
// A worker is fetched over the home-network certificate of the test, which no browser trusts; ignoreHTTPSErrors does not reach a worker.
// The page only tries to register its worker there, or the test keeps it from trying (`TRUSTING` in phone.ts), and the phone is tested on its
// own address for the worker.
const USUAL =
  /Failed to load resource|WebSocket connection|An SSL certificate error occurred when fetching the script|Service Worker registration blocked by Playwright/;
/** The same try, cut off by a new load of the page before the certificate was looked at. Only an https page of the tests cannot get its worker. */
const CUT_OFF = /An unknown error occurred when fetching the script/;

function watch(context: BrowserContext): string[] {
  const complaints: string[] = [];
  const guard = (page: Page) => {
    page.on("pageerror", (error) => complaints.push(`error: ${error.message}`));
    page.on("console", (message) => {
      const isUsual =
        USUAL.test(message.text()) ||
        (page.url().startsWith("https:") && CUT_OFF.test(message.text()));
      if (/error|warning/.test(message.type()) && !isUsual)
        complaints.push(`${message.type()}: ${message.text()}`);
    });
    const isOurs = (one: { url(): string }) => {
      if (new URL(one.url()).hostname !== "127.0.0.1") complaints.push(`request to ${one.url()}`);
    };
    page.on("request", isOurs);
    page.on("websocket", isOurs);
  };
  context.on("page", guard);
  return complaints;
}

export const test = base.extend<{ complaints: string[] }>({
  complaints: [
    async ({ context }, use) => {
      const complaints = watch(context);
      await use(complaints);
      expect(complaints).toEqual([]);
    },
    { auto: true },
  ],
});

export async function signIn(page: Page, url: string, code: string): Promise<void> {
  await page.goto(url);
  await page.getByRole("textbox", { name: /code|κωδικός/i }).fill(code);
  await page.keyboard.press("Enter");
  // On a narrow window the pages stand behind the menu.
  await expect(
    page
      .getByRole("navigation", { name: /studio/i })
      .or(page.getByRole("button", { name: /^(?:menu|μενού)$/i })),
  ).toBeVisible();
}

/** The choices of a person who was here before. */
export async function prefers(
  context: BrowserContext,
  {
    theme = "dark",
    language = "en",
    ...more
  }: { theme?: string; language?: string; order?: "name" | "weight" },
): Promise<void> {
  await context.addInitScript(
    // The empty page before the first one has no place to keep anything, and neither has a preview.
    (kept) => location.protocol === "http:" && self === top && localStorage.setItem("layout", kept),
    JSON.stringify({ theme, language, ...more }),
  );
}

/** Rules of WCAG 2.2 AA that a program can check. Not one finding is let through, whatever its weight. */
export async function isAccessible(page: Page, without: readonly string[] = []): Promise<void> {
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa", "best-practice"])
    .disableRules([...without])
    .analyze();
  expect(
    violations.map(({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html).join(" | ")}`),
  ).toEqual([]);
}

/** Nothing of the page stands outside of the window. Boxes that scroll inside of themselves are allowed. */
export async function fitsIn(page: Page): Promise<void> {
  const outside = await page.evaluate(() => {
    const { scrollWidth, clientWidth } = document.documentElement;
    if (scrollWidth <= clientWidth) return [];
    return [...document.querySelectorAll("body *")]
      .filter((one) => one.getBoundingClientRect().right > clientWidth)
      .map((one) => `${one.tagName} ${one.className}: ${one.textContent?.slice(0, 60)}`);
  });
  expect(outside).toEqual([]);
}

/** A picture for a person, when somebody has asked for them with PAGE_PICTURES=folder. */
export async function picture(page: Page, name: string, isWhole = false): Promise<void> {
  const folder = process.env.PAGE_PICTURES;
  if (folder === undefined) return;
  await page.screenshot({ path: `${folder}/${name}.png`, fullPage: isWhole });
}

/** Presses Tab until the place has the focus, the way a person who uses only the keys gets there. Gives up after many presses. */
export async function tabTo(page: Page, place: Locator): Promise<void> {
  for (let presses = 0; presses < 80; presses++) {
    if (await place.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("the keys did not reach the place");
}
