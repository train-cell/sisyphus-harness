/**
 * S:A9 (plan Appendix J5, "Visible to the user", gate M7), from start to end in one browser: the Studio shows the limits of the computer, the
 * level of each model with its evidence, why a change was not allowed, and the way back to the last good state.
 */
import { RULE } from "../../../packages/cli/test/support/changes.ts";
import { Limits, MEASURED_MS } from "./support/limits.ts";
import { expect, prefers, signIn, test } from "./support/pages.ts";

test("a person sees what the harness may do, why it was not let, and brings the last good state back", async ({
  page,
  context,
}) => {
  test.setTimeout(MEASURED_MS);
  const limits = await Limits.open("a9".repeat(32));
  try {
    const { shop, web } = limits;
    const live = () => limits.changes.live(RULE);
    const later = await live();
    await prefers(context, { language: "el" });
    await signIn(page, new URL("/learn", web.url).href, await web.anotherCode());
    const main = page.getByRole("main");
    const ways = main.getByRole("navigation", { name: "Σελίδες για τη μάθηση" });
    const part = (name: string) => page.getByRole("region", { name });

    // The limits of the computer, with the numbers of the kernel.
    await ways.getByRole("link", { name: "Ασφάλεια και όρια" }).click();
    const { limits: most } = await shop.at.owner.call("ability.hardware", {});
    const row = part("Τι σηκώνει αυτός ο υπολογιστής").getByRole("row", { name: /^Εργασίες/ });
    await expect(row.getByRole("cell").nth(1)).toHaveText(String(most.runs));

    // The level of the model, why it is that, and what it is made of.
    const levels = part("Τι μπορεί να αλλάξει κάθε μοντέλο");
    await expect(levels.getByRole("heading", { name: "here/weak:1b" })).toBeVisible();
    await expect(levels).toContainText("0: δεν αλλάζει τίποτα στο harness");
    const evidence = levels.getByRole("table", { name: /weak:1b/ });
    await expect(
      evidence.getByRole("row", { name: /^μικρές αλλαγές του harness 12 12/ }),
    ).toBeVisible();

    // Why the model was stopped: from the brake to the change, to the check that said no.
    await part("Φρένο").getByRole("link", { name: "ch-bad3" }).click();
    await expect(page).toHaveURL(/\/learn\/change\/ch-bad3$/);
    await expect(main).toContainText("Οι δοκιμές λένε όχι.");
    // And why another change was not allowed: its model had no level any more.
    await ways.getByRole("link", { name: "Πριν και μετά" }).click();
    await main.locator("li").filter({ hasText: "ch-late" }).getByRole("link").first().click();
    await expect(page).toHaveURL(/\/learn\/change\/ch-late$/);
    await expect(main).toContainText("την έγραψε μοντέλο που δεν έχει αυτό το δικαίωμα");
    await expect(main).toContainText("Το μοντέλο έχει επίπεδο 0 και χρειάζεται επίπεδο 1.");

    // The way back: first what will move, then the yes, then the word of the kernel, and the version is really the old one.
    await ways.getByRole("link", { name: "Ασφάλεια και όρια" }).click();
    const back = part("Τελευταία καλή κατάσταση");
    await back.getByRole("button", { name: "Πίσω στην τελευταία καλή κατάσταση" }).click();
    const dialog = page.getByRole("dialog");
    await expect(dialog).toContainText(RULE);
    expect(await live()).toBe(later);
    await dialog.getByRole("button", { name: "Ναι, να επιστρέψει" }).click();
    await expect(back.getByRole("status")).toContainText("επέστρεψε 1 κομμάτι");
    expect(await limits.status("lesson-later")).toBe("rolled_back");
    expect(await limits.status("lesson-good")).toBe("promoted");
    expect(await live()).not.toBe(later);

    // And the list of what changed says it as well.
    await ways.getByRole("link", { name: "Τι άλλαξε" }).click();
    await expect(main).toContainText("γύρισες στην τελευταία καλή κατάσταση");
  } finally {
    await limits.close();
  }
});
