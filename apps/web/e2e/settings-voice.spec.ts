/** The voice page (plan §13, docs/guides/VOICE.md). The engines come from the voice program's own `status`, which starts no engine and gives
 * no sound. The real part below asks the real program in a fresh home, where the default speech is the voice of the system. The mocked
 * part gives the states that a fresh home does not have (an engine that is missing, a program that cannot be asked). The test sentence is
 * spoken in `speak.spec.ts`; here nobody presses for it. No microphone is opened and no sound plays. */
import type { Page } from "@playwright/test";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { expect, fitsIn, isAccessible, picture, prefers, signIn, test } from "./support/pages.ts";
import { Stage, type Web } from "./support/stage.ts";

async function settled(page: Page): Promise<void> {
  await expect(page.getByText(/^(?:Loading…|Φορτώνει…)$/)).toHaveCount(0);
}

const answered = (data: unknown) => ({ ok: true, data });

test.describe("voice, with the program of this computer", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/voice`, await web.anotherCode());
  };

  test("the page says which voice speaks each language, from the program's own status", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Voice" })).toBeVisible();
    const speaking = page.getByRole("region", { name: "Speaking" });
    // The default speech of a fresh home is the voice of the system: it speaks both languages here.
    await expect(speaking).toContainText("English: system voice");
    await expect(speaking).toContainText("Greek: system voice");
    await expect(speaking).toContainText("Nobody checks whether the file of the model has changed");
  });

  test("with no hearing program, the page says so and says how to name one", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const hearing = page.getByRole("region", { name: "Understanding" });
    await expect(hearing).toContainText("No program for understanding voice notes is set up.");
    await expect(hearing).toContainText("config/voice.json");
  });

  test("the sound and its sandbox are said as they are, and the test sentence waits for a press", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await open(page);
    await settled(page);
    const sound = page.getByRole("region", { name: "Sound and sandbox" });
    await expect(sound).toContainText(/ffmpeg is (here|not here)/);
    await expect(sound).toContainText(/Sandbox: \S+\./);
    const test_ = page.getByRole("region", { name: "Test sentence" });
    await expect(test_.getByRole("button", { name: "Hear it" })).toBeVisible();
    // Both switches are off until the owner turns them on.
    for (const name of ["Understand voice notes", "Read answers aloud"])
      await expect(page.getByRole("switch", { name })).not.toBeChecked();
  });

  test("opening the page starts no program and sends nothing that changes", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    const changes: string[] = [];
    page.on("request", (request) => {
      if (request.method() !== "GET" && request.url().includes("/api/v1/voice"))
        changes.push(request.url());
    });
    await open(page);
    await settled(page);
    expect(changes).toEqual([]);
  });

  test("the words are Greek where the page is Greek", async ({ page, context }) => {
    await prefers(context, { language: "el" });
    await open(page);
    await settled(page);
    await expect(page.getByRole("heading", { level: 1, name: "Φωνή" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Μιλά" })).toContainText(
      "Ελληνικά: system voice",
    );
  });
});

test.describe("voice, with the states that a fresh home does not have", () => {
  let stage: Stage;
  let web: Web;

  test.beforeAll(async () => {
    stage = await Stage.open();
    await stage.shop.scene([says(text("Γεια."))]);
    web = await stage.web();
  });
  test.afterAll(() => stage.close());

  const open = async (page: Page) => {
    await signIn(page, `${new URL(web.url).origin}/settings/voice`, await web.anotherCode());
  };

  test("a hearing engine that is missing says what is missing, and a language with no voice says so", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/voice(\?|$)/, (route) =>
      route.fulfill({
        json: answered({
          hearing: [
            {
              name: "whisper.cpp",
              missing:
                "the program whisper-cli is not in /usr/bin, /usr/local/bin or /opt/homebrew/bin",
              license: "",
              is_checked: false,
            },
          ],
          speech: [
            {
              name: "piper",
              el: "no voice file for Greek",
              en: "",
              license: "MIT",
              is_checked: true,
            },
          ],
          ffmpeg: false,
          wall: "bwrap",
        }),
      }),
    );
    await open(page);
    await settled(page);
    const hearing = page.getByRole("region", { name: "Understanding" });
    await expect(hearing).toContainText("whisper.cpp");
    await expect(hearing).toContainText("the program whisper-cli is not in");
    const speaking = page.getByRole("region", { name: "Speaking" });
    await expect(speaking).toContainText("Greek: no program speaks it yet.");
    await expect(speaking).toContainText("English: piper");
    // What is missing for one language is said for that language, and the other one is there.
    await expect(speaking).toContainText("Greek: Missing: no voice file for Greek");
    await expect(speaking).toContainText("English: here.");
    await expect(speaking).toContainText("License: MIT");
    await expect(speaking).toContainText("is checked against its digest");
    await expect(page.getByRole("region", { name: "Sound and sandbox" })).toContainText(
      "ffmpeg is not here",
    );
    await expect(page.getByRole("region", { name: "Sound and sandbox" })).toContainText(
      "Sandbox: bwrap.",
    );
  });

  test("a program that cannot be asked says why, and no list is shown as if it were empty", async ({
    page,
    context,
  }) => {
    await prefers(context, { language: "en" });
    await page.route(/\/api\/v1\/voice(\?|$)/, (route) =>
      route.fulfill({
        status: 503,
        json: {
          ok: false,
          error: { code: "ERR_UNAVAILABLE", message: "the voice program is not in this copy" },
        },
      }),
    );
    await open(page);
    await settled(page);
    await expect(page.getByRole("region", { name: "Understanding" })).toContainText(
      "This is not available here.",
    );
    await expect(page.getByRole("region", { name: "Understanding" })).not.toContainText(
      "No program for understanding voice notes is set up.",
    );
  });
});

for (const [size, [width, height]] of Object.entries({
  narrow: [320, 800],
  phone: [390, 844],
  middle: [768, 1024],
  wide: [1440, 900],
} as const))
  for (const [theme, language] of [
    ["dark", "el"],
    ["light", "en"],
    ["dark", "en"],
    ["light", "el"],
  ] as const)
    test(`stands at ${width} pixels, ${theme}, ${language}`, async ({ page, context }) => {
      await page.setViewportSize({ width, height });
      await prefers(context, { theme, language });
      const stage = await Stage.open();
      try {
        await stage.shop.scene([says(text("Γεια."))]);
        const web = await stage.web();
        await signIn(page, `${new URL(web.url).origin}/settings/voice`, await web.anotherCode());
        await settled(page);
        await expect(
          page.getByRole("heading", { level: 1, name: /^(?:Voice|Φωνή)$/ }),
        ).toBeVisible();
        await isAccessible(page);
        await fitsIn(page);
        await picture(page, `settings-voice-${size}-${theme}-${language}`, true);
      } finally {
        await stage.close();
      }
    });
