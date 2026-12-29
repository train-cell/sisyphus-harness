/** `/s/ID`: a link to a conversation. It shows the newest run of it, and one that names nothing says so. It never does anything. */
import { readFileSync } from "node:fs";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

let stage: Stage;
let web: Web;
let session = "";
let newest = "";
test.beforeAll(async () => {
  stage = await Stage.open();
  await stage.shop.scene([says(text("Πρώτα.")), says(text("Έτοιμο.")), says(text("Άλλο."))]);
  const run = async (...words: string[]) => {
    const said = await stage.shop.cli(["run", "--json", "--no-check", ...words]);
    expect(said.exit, said.screen).toBe(0);
    return (said.json() as { run_id: string }).run_id;
  };
  const first = await run("Μέτρα τα αρχεία");
  const { session_id } = await stage.shop.at.system.call("run.get", { run_id: first });
  session = session_id;
  newest = await run("--session", session, "Και τα κρυφά");
  await run("Κάτι άλλο");
  web = await stage.web();
});
test.afterAll(() => stage.close());

const origin = () => new URL(web.url).origin;

test("opens the newest run of the conversation, also for who has to sign in first, and changes nothing", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "dark" });
  const sent: string[] = [];
  page.on("request", (request) => {
    if (request.method() !== "GET") sent.push(new URL(request.url()).pathname);
  });
  const { runs: before } = await stage.shop.at.system.call("run.list", { limit: 50 });
  await signIn(page, `${origin()}/s/${session}`, await web.anotherCode());
  await expect(page).toHaveURL(`${origin()}/runs/${newest}`);
  await expect(page.getByRole("main").getByText("Και τα κρυφά").first()).toBeVisible();
  const { runs: after } = await stage.shop.at.system.call("run.list", { limit: 50 });
  expect(after.length).toBe(before.length);
  // Signing in, and the ticket with which the page listens, are all that was sent.
  expect(sent.filter((path) => !path.startsWith("/api/v1/auth/"))).toEqual([]);
});

test("a link in the window of the desktop app leaves the words that somebody is writing", async ({
  page,
  context,
}) => {
  await prefers(context, { language: "el", theme: "dark" });
  await signIn(page, `${origin()}/`, await web.anotherCode());
  const field = page.getByRole("main").getByRole("textbox").first();
  await field.fill("Μισή πρόταση που");
  // stands in: the web view of the desktop app, which gives these words to the page that it shows (`Worker::go` of the window).
  const words = readFileSync(
    new URL("../../desktop/core/src/go.js", import.meta.url),
    "utf8",
  ).replace("PATH", `/s/${session}`);
  await page.evaluate(words);
  await expect(page).toHaveURL(`${origin()}/runs/${newest}`);
  await expect(page.getByRole("main").getByText("Και τα κρυφά").first()).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(`${origin()}/`);
  await expect(field).toHaveValue("Μισή πρόταση που");
});

for (const [language, unknown, damaged] of [
  ["el", "Δεν υπάρχει τέτοια συνομιλία εδώ", "Αυτός ο σύνδεσμος είναι χαλασμένος"],
  ["en", "There is no such conversation here", "This link is damaged"],
] as const)
  test(`says when a link names nothing or is damaged, ${language}`, async ({ page, context }) => {
    await prefers(context, { language, theme: "light" });
    await signIn(page, `${origin()}/s/session-0000`, await web.anotherCode());
    await expect(page.getByRole("heading", { name: unknown })).toBeVisible();
    await isAccessible(page);
    await page.setViewportSize({ width: 320, height: 640 });
    await fitsIn(page);
    await picture(page, `link-unknown-${language}`);
    for (const bad of ["", "/", "/%2e%2e%2fruns", "/a/b", "/%CE%B1", `/${"a".repeat(129)}`]) {
      const answer = await page.goto(`${origin()}/s${bad}`);
      expect(answer?.status(), bad).toBe(200);
      await expect(page.getByRole("heading", { name: damaged }), bad).toBeVisible();
    }
    await isAccessible(page);
  });
