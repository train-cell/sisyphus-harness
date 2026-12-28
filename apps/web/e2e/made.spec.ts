/** The files that a run itself wrote, on its page: by name, with their size, and one press away. Also one that has gone since. */

import { rmSync } from "node:fs";
import { writes } from "../../../packages/cli/test/support/workshop.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let run = "";
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([
    writes("αναφορές/εβδομάδα.md", "# Η εβδομάδα\n\nΌλα πήγαν καλά.\n"),
    writes("out/numbers.csv", "a,b\n1,2\n", "c2"),
    writes("gone.txt", "for a moment\n", "c3"),
    says(text("Έγραψα τρία αρχεία και το ποτέ.md.")),
  ]);
  const said = await stage.shop.cli([
    ...["run", "--json", "--no-check", "-m", "accept-edits"],
    "Γράψε την αναφορά",
  ]);
  expect(said.exit, said.screen).toBe(0);
  run = (said.json() as { run_id: string }).run_id;
  rmSync(stage.shop.inProject("gone.txt"));
  web = await stage.web();
});
test.afterAll(() => stage.close());

test("each file that the run wrote stands there by name with its size, and opens", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "dark" });
  const at = `${new URL(web.url).origin}/runs/${run}`;
  await signIn(page, at, await web.anotherCode());
  const list = page.getByRole("region", { name: "Αρχεία που έγραψε η εκτέλεση" });
  const lines = list.getByRole("listitem");
  await expect(lines).toHaveCount(3);
  await expect(lines.nth(0)).toContainText("αναφορές/εβδομάδα.md");
  await expect(lines.nth(0)).toContainText("νέο");
  await expect(lines.nth(1)).toContainText("out/numbers.csv");
  await expect(lines.nth(1)).toContainText("8 B");
  await expect(lines.nth(2)).toContainText("δεν υπάρχει πια");
  await expect(lines.nth(2).getByRole("link")).toHaveCount(0);
  await isAccessible(page);
  await picture(page, "made-el");
  await page.setViewportSize({ width: 320, height: 800 });
  // A narrow window shows one part at a time, and first what the run does.
  await page.getByRole("tab", { name: /^Αλλαγές/ }).click();
  await expect(lines).toHaveCount(3);
  await fitsIn(page);
  await picture(page, "made-narrow-el");
  await list.getByRole("link", { name: "out/numbers.csv" }).click();
  await expect(page.getByRole("region", { name: "out/numbers.csv", exact: true })).toContainText(
    "1,2",
  );
});
