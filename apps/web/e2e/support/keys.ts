/** Whether the keyboard alone is enough for a page (plan H13). */
import { expect, type Page } from "@playwright/test";

/** Everything on the page that a person can use is reached with Tab, stands in the window then, and has a mark that shows it. */
export async function everythingIsReached(page: Page): Promise<void> {
  // One tab stop is enough for a group of choices: the arrow keys go through the group.
  const all = await page.getByRole("main").evaluate((main) => {
    const those = [
      ...main.querySelectorAll<HTMLElement>(
        "a[href], button:not([disabled]), input:not([disabled]), select, textarea, summary, [tabindex='0']",
      ),
    ].filter((one) => one.checkVisibility() && one.tabIndex >= 0);
    const groups = new Set<string>();
    return those
      .filter((one) => {
        if (!(one instanceof HTMLInputElement) || one.type !== "radio") return true;
        if (groups.has(one.name)) return false;
        groups.add(one.name);
        return true;
      })
      .map((one, at) => {
        one.dataset.stop = `${at}`;
        return one.outerHTML.slice(0, 120);
      });
  });
  await page.getByRole("main").focus();
  const seen = new Set<string>();
  const unseen: string[] = [];
  for (let press = 0; press < all.length + 5; press += 1) {
    await page.keyboard.press("Tab");
    const now = await page.evaluate(() => {
      const one = document.activeElement as HTMLElement | null;
      if (one === null || one.closest("main") === null) return null;
      const radio = one instanceof HTMLInputElement && one.type === "radio";
      const stop = radio
        ? document.querySelector<HTMLElement>(`input[name="${CSS.escape(one.name)}"][data-stop]`)
        : one;
      const { top, bottom } = one.getBoundingClientRect();
      // The mark can stand on what is around it, such as the box of a choice.
      const marked = [one, one.parentElement, one.closest("label")].some((it) => {
        if (it === null) return false;
        const { outlineStyle, outlineWidth, boxShadow } = getComputedStyle(it);
        return (outlineStyle !== "none" && outlineWidth !== "0px") || boxShadow !== "none";
      });
      return {
        stop: stop?.dataset.stop ?? "",
        isSeen: marked && bottom > 0 && top < innerHeight,
        html: one.outerHTML.slice(0, 120),
      };
    });
    if (now === null) break;
    seen.add(now.stop);
    if (!now.isSeen) unseen.push(now.html);
  }
  expect(all.filter((_, at) => !seen.has(`${at}`))).toEqual([]);
  expect(unseen).toEqual([]);
}
