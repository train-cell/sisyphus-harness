/**
 * An answer read aloud (plan H15 "a text answer with optional speech", §13), in the Studio with the real program: nothing sounds before a press,
 * the owner's switch counts, a second press ends it, and a browser that reads no Ogg gets the other form. stands in: the speech program that the
 * owner installs. It gives seconds of silence, and the browser is mute, so no test makes a sound.
 */
import { fileURLToPath } from "node:url";
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

const SPEECH = fileURLToPath(
  new URL("../../../packages/gateways/test/support/speech-stand-in.mjs", import.meta.url),
);
const SLOWLY = { timeout: 30_000 };
test.use({ launchOptions: { args: ["--mute-audio"] } });

test.describe("an answer read aloud", () => {
  test.describe.configure({ mode: "serial" });
  let stage: Stage;
  let web: Web;
  let run = "";
  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Όλα τα τεστ είναι πράσινα."))]);
    const APP_VOICE_PROGRAM = JSON.stringify({
      command: [process.execPath, SPEECH],
      env: { STAND_IN_SAY: "silence", STAND_IN_SECONDS: "4" },
    });
    web = await stage.webAs({ APP_VOICE_PROGRAM }, "--print-code", "--port", "0");
    const said = await stage.shop.cli(["run", "Πώς πάνε τα τεστ;", "--mode", "plan", "--json"]);
    run = (said.json() as { run_id: string }).run_id;
  });
  test.afterAll(() => stage.close());

  /** The forms that the page has asked for, one after the other. */
  const asked: string[] = [];
  const open = async (page: Page, at: string) => {
    asked.length = 0;
    page.on("request", (request) => {
      if (request.url().endsWith("/voice/speak"))
        asked.push((request.postDataJSON() as { form: string }).form);
    });
    await signIn(page, `${new URL(web.url).origin}${at}`, await web.anotherCode());
  };

  test("while the switch is off the page says so, and the voice page turns it on", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page, `/runs/${run}`);
    const read = page.getByRole("button", { name: "Read it aloud" });
    await expect(read).toHaveCount(1);
    expect(asked).toEqual([]);
    await read.click();
    await expect(
      page.getByText("The voice for answers is switched off. You turn it on in the settings"),
    ).toBeVisible(SLOWLY);
    await isAccessible(page);

    await page.goto(`${new URL(web.url).origin}/settings/voice`);
    const toggle = page.getByRole("switch", { name: "Read answers aloud" });
    await expect(toggle).not.toBeChecked();
    await toggle.click();
    await expect(toggle).toBeChecked();
    // The test sentence goes the same way as an answer.
    await page.getByRole("button", { name: "Hear it" }).click();
    await expect(page.getByRole("button", { name: "Stop the voice" })).toBeVisible();
    await page.getByRole("button", { name: "Stop the voice" }).click();
    await expect(page.getByRole("button", { name: "Hear it" })).toBeVisible();
    await isAccessible(page);
    await fitsIn(page);
  });

  test("a press reads the answer to its end, and a press while it reads ends it", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "el" });
    await open(page, `/runs/${run}`);
    const read = page.getByRole("button", { name: "Διάβασέ το δυνατά" });
    const stop = page.getByRole("button", { name: "Σταμάτα τη φωνή" });
    await read.click();
    await expect(stop).toBeVisible();
    // The first form is not one that this browser reads, so it has asked for the other one, and that one plays.
    await expect.poll(() => asked, SLOWLY).toEqual(["ogg", "wav"]);
    const begun = Date.now();
    await expect(read).toBeVisible(SLOWLY);
    // Four seconds of silence have played, and nobody has pressed.
    expect(Date.now() - begun).toBeGreaterThan(2_000);

    await read.click();
    await expect.poll(() => asked.length, SLOWLY).toBe(4);
    await expect(page.getByText("Ο υπολογιστής ετοιμάζει τον ήχο.")).toHaveCount(0);
    await stop.click();
    await expect(read).toBeVisible({ timeout: 1_000 });
  });
});
