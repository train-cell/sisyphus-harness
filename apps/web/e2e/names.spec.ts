/** The name of a conversation in the Studio: given on the page of a run, shown in every list, and the same one as in the terminal. */
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let [first, second] = ["", ""];
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Έτοιμο.")), says(text("Done."))]);
  const run = async (goal: string) => {
    const said = await stage.shop.cli(["run", "--json", "--no-check", goal]);
    expect(said.exit, said.screen).toBe(0);
    return (said.json() as { run_id: string }).run_id;
  };
  first = await run("Μέτρα τα αρχεία του έργου");
  second = await run("Say which files are the longest");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;
const named = async (words: string) =>
  (await stage.shop.cli(["sessions", "--json"])).out.includes(words);

test("a conversation gets its name on the page of a run, and every list shows it", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "dark" });
  await signIn(page, `${origin()}/runs/${first}`, await web.anotherCode());
  const strip = page.getByRole("main");
  await expect(strip.getByText("χωρίς όνομα")).toBeVisible();
  await strip.getByRole("button", { name: "Δώσε όνομα στη συνομιλία" }).click();
  const field = page.getByRole("textbox", { name: "Όνομα της συνομιλίας" });
  await expect(field).toBeFocused();
  await isAccessible(page);
  await picture(page, "name-dialog-el");
  await field.fill("  Καταμέτρηση   αρχείων ");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(strip.getByText("Καταμέτρηση αρχείων")).toBeVisible();
  // Whoever pressed the button is at it again, and it says what it does now.
  await expect(strip.getByRole("button", { name: "Άλλαξε το όνομα της συνομιλίας" })).toBeFocused();
  await picture(page, "name-run-el");
  expect(await named("Καταμέτρηση αρχείων")).toBe(true);

  await page.goto(`${origin()}/history`);
  const line = page.getByRole("main").getByRole("link", { name: /Μέτρα τα αρχεία/ });
  await expect(line).toContainText("Καταμέτρηση αρχείων");
  await expect(
    page.getByRole("main").getByRole("link", { name: /Say which files/ }),
  ).not.toContainText("Καταμέτρηση");
  await picture(page, "name-history-el");
  await page.getByRole("textbox", { name: "Λέξεις" }).fill("Μέτρα");
  await page.getByRole("button", { name: "Δείξε αυτές τις εκτελέσεις" }).click();
  await expect(page.getByRole("listitem").filter({ hasText: "Καταμέτρηση" })).toBeVisible();
  await page.getByRole("link", { name: "Οι εκτελέσεις αυτής της συνομιλίας" }).click();
  await expect(page.getByRole("heading", { name: "Οι εκτελέσεις μιας συνομιλίας" })).toBeVisible();
  await expect(page.getByRole("button", { name: "Άλλαξε το όνομα της συνομιλίας" })).toBeVisible();
});

test("a name of the terminal is there too, another one with it is refused, and it can go away", async ({
  page,
  context,
}) => {
  const other = await stage.shop.cli(["inspect", second, "--json"]);
  const id = /"session_id":\s*"([^"]+)"/u.exec(other.out)?.[1] ?? "";
  expect((await stage.shop.cli(["sessions", "name", id, "Longest", "files"])).exit).toBe(0);
  await prefers(context, { language: "en", theme: "light" });
  await page.setViewportSize({ width: 320, height: 800 });
  await signIn(page, `${origin()}/runs/${second}`, await web.anotherCode());
  await expect(page.getByRole("main").getByText("Longest files")).toBeVisible();
  await fitsIn(page);
  await isAccessible(page);
  await picture(page, "name-run-narrow-en");

  await page.goto(`${origin()}/runs/${first}`);
  await page.getByRole("button", { name: /^(?:Give a|Change the) name/ }).click();
  const field = page.getByRole("textbox", { name: "Name of the conversation" });
  await field.fill("longest FILES");
  await page.getByRole("button", { name: "Keep the name" }).click();
  await expect(page.getByRole("alert")).toContainText("Another conversation has this name");
  await expect(field).toHaveValue("longest FILES");
  await fitsIn(page);
  await isAccessible(page);
  await picture(page, "name-refused-narrow-en");
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto(`${origin()}/runs/${second}`);
  await page.getByRole("button", { name: "Change the name of the conversation" }).click();
  await page.getByRole("button", { name: "Take the name away" }).click();
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.getByRole("main").getByText("no name")).toBeVisible();
  expect(await named("Longest files")).toBe(false);
});
