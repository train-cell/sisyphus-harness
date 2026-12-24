/** How the page looks in each of its states: wide and narrow, dark and light, in both languages (plan H13, Appendix D). */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { bash, writes } from "../../../packages/cli/test/support/workshop.ts";
import { args, call, calls, says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let done = "";
let waits = "";

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex").slice(0, 12);
const LONG = "πολύ".repeat(80);

test.beforeAll(async () => {
  stage = await Stage.open();
  const { shop } = stage;
  await shop.scene([
    bash("cat a.txt AGENTS.md", "c1"),
    writes("οδηγίες.md", `# Οδηγίες\n\nΜία γραμμή.\n${LONG}\n`, "c2"),
    calls(
      call("c3", "write"),
      args({ path: "a.txt", digest: sha256("ένα\n"), text: "ένα\nδύο\n" }),
    ),
    says(
      text("Άλλαξα δύο αρχεία και έλεγξα το αποτέλεσμα.\n\n"),
      text(`Περισσότερα στο https://example.com/docs?id=1.\n<script>alert("x")</script>\n${LONG}`),
    ),
  ]);
  done = await stage.begins(
    "Συμπλήρωσε το a.txt με τη δεύτερη γραμμή, και γράψε σύντομες οδηγίες στα ελληνικά.",
    "--mode",
    "accept-edits",
    "--check",
    "grep δύο a.txt",
  );
  const { system } = shop.at;
  await expect
    .poll(async () => (await system.call("run.get", { run_id: done })).state)
    .toBe("succeeded");
  // Somebody else changes a file too, with a sign in it that nobody would see.
  writeFileSync(shop.inProject("access.js"), 'if (user !== "admin\u202e") stop();\n');
  await shop.modelSays([
    bash("printf 'τρία\\n' >> a.txt && git log --oneline | head -n 3 && cat a.txt", "c1"),
    says(text("Έτοιμο.")),
  ]);
  waits = await stage.begins(
    "Add the third line, and show me the last commits.",
    "--check",
    "true",
  );
  await shop.questionCode();
  web = await stage.web();
});
test.afterAll(() => stage.close());

const SIZES = { narrow: [390, 844], middle: [768, 1024], wide: [1440, 900] } as const;
const LOOKS = [
  ["dark", "el"],
  ["light", "en"],
  ["dark", "en"],
  ["light", "el"],
] as const;

test.describe("the page", () => {
  for (const [size, [width, height]] of Object.entries(SIZES))
    for (const [theme, language] of LOOKS)
      test(`stands in ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
        const name = (view: string) => `${size}-${theme}-${language}-${view}`;
        await page.setViewportSize({ width, height });
        await prefers(context, { theme, language });
        const address = new URL(web.url);
        await page.goto(address.origin);
        await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
        await isAccessible(page);
        await picture(page, name("1-sign-in"));
        await signIn(page, address.origin, await web.anotherCode());
        await expect(page.getByRole("listitem").first()).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, name("2-start"), true);
        for (const [view, run] of [
          ["3-waits", waits],
          ["4-done", done],
        ] as const) {
          await page.goto(`${address.origin}/runs/${run}`);
          await expect(page.getByRole("heading", { level: 1 })).toBeVisible();
          await expect(page.getByText(/^(?:Live|Ζωντανά|Complete|Πλήρες)/)).toBeVisible();
          if (view === "3-waits") await expect(page.getByRole("article")).toBeVisible();
          await isAccessible(page);
          await fitsIn(page);
          await picture(page, name(view), true);
          for (const [at, tab] of (await page.getByRole("tab").all()).entries()) {
            await tab.click();
            await expect(page.getByRole("tabpanel")).toBeVisible();
            await isAccessible(page);
            await fitsIn(page);
            await picture(page, name(`${view}-tab-${at}`), true);
          }
        }
      });
});
