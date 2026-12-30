/**
 * A picture goes along with a message of the Studio and of the phone: pasted, dropped or chosen, to a new task and to one that works. The program,
 * the kernel, the maker of pictures and the browser are real, and what the model hears is looked at.
 */
import { Buffer } from "node:buffer";
import type { Locator, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import { type PageInside, pageInside } from "../../../packages/cli/test/support/page-inside.ts";
import { says, text } from "../../../packages/runtime/test/support/replay.ts";
import { writePng } from "../../../packages/tools/src/files/picture/png.ts";
import {
  expect,
  fitsIn,
  isAccessible,
  picture,
  prefers,
  signIn,
  tabTo,
  test,
} from "./support/pages.ts";
import { phoneIn, TRUSTING, wordsFor } from "./support/phone.ts";
import { Stage, type Web } from "./support/stage.ts";

type Scene = Awaited<ReturnType<Stage["shop"]["scene"]>>;
let stage: Stage;
let web: Web;
let inside: PageInside;
let model: Scene;
/** The first answer of the model has no end before this is called, so the task works while more is said to it. */
let go: () => void = () => undefined;

test.beforeEach(async () => {
  stage = await Stage.open();
  const held = new Promise<void>((done) => {
    go = done;
  });
  model = await stage.shop.scene(
    [says(text("Κοιτάζω"), text(".", 1)), says(text("Τη βλέπω.")), says(text("Κι αυτήν."))],
    { sleep: () => held },
  );
  stage.shop.sees(2_000);
});
test.afterEach(async () => {
  go();
  await inside?.close();
  await stage.close();
});

const shot = (width: number, height: number, [red, green, blue]: readonly number[]) => {
  const data = new Uint8Array(width * height * 4).fill(255);
  for (let at = 0; at < data.length; at += 4) data.set([red ?? 0, green ?? 0, blue ?? 0], at);
  return Buffer.from(writePng({ width, height, data }));
};
const AMBER = shot(320, 200, [214, 158, 46]);
const BLUE = shot(90, 160, [70, 110, 190]);
const heard = () =>
  model.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));

/** As the browser gives it to a page: a picture that is pasted, or dropped. No clipboard of a person is touched. */
async function comes(
  place: Locator,
  how: "paste" | "drop" | "dragover",
  files: readonly { name: string; type: string; bytes: Buffer }[],
  words = "",
): Promise<boolean> {
  const given = files.map(({ bytes, ...one }) => ({ ...one, letters: bytes.toString("base64") }));
  return place.evaluate(
    (element, { how, given, words }) => {
      const data = new DataTransfer();
      for (const { name, type, letters } of given)
        data.items.add(
          new File([Uint8Array.from(atob(letters), (one) => one.charCodeAt(0))], name, { type }),
        );
      if (words !== "") data.setData("text/plain", words);
      const more = { bubbles: true, cancelable: true };
      return element.dispatchEvent(
        how === "paste"
          ? new ClipboardEvent("paste", { ...more, clipboardData: data })
          : new DragEvent(how, { ...more, dataTransfer: data }),
      );
    },
    { how, given, words },
  );
}
const png = (bytes: Buffer, name = "shot.png") => ({ name, type: "image/png", bytes });

const WORDS = {
  en: {
    ...{ task: "Task", begin: "Begin", add: "Add a picture", send: "Send" },
    ...{ one: "Picture 1, 320 × 200", two: "Picture 2, 90 × 160", out: "Take picture 1 out" },
    ...{ going: "Pictures that go along", tell: "Tell the run something" },
    kind: "Only a PNG or JPEG picture can go along.",
    unseen: "The model gets no pictures, so this one was not added.",
    steered: "Sent. The run reads it after the step that it does now.",
  },
  el: {
    ...{ task: "Εργασία", begin: "Ξεκίνα", add: "Βάλε εικόνα", send: "Στείλε" },
    ...{ one: "Εικόνα 1, 320 × 200", two: "Εικόνα 2, 90 × 160", out: "Βγάλε την εικόνα 1" },
    ...{ going: "Εικόνες που πάνε μαζί", tell: "Πες κάτι στην εκτέλεση" },
    kind: "Μαζί πάει μόνο εικόνα PNG ή JPEG.",
    unseen: "Το μοντέλο δεν παίρνει εικόνες, γι' αυτό δεν μπήκε.",
    steered: "Στάλθηκε.",
  },
} as const;

const opensStudio = async (page: Page) => {
  web = await stage.web();
  // The browser hands a choice of files to the test only while somebody listens. Whoever begins to listen together with the key can come too late.
  page.on("filechooser", () => {});
  await signIn(page, web.url, web.code);
};
/** Chosen with the keys alone. */
async function chooses(page: Page, button: Locator, files: Parameters<typeof png>[0][]) {
  await tabTo(page, button);
  const [chooser] = await Promise.all([
    page.waitForEvent("filechooser"),
    page.keyboard.press("Enter"),
  ]);
  expect(chooser.isMultiple()).toBe(true);
  await chooser.setFiles(
    files.map((buffer, nth) => ({ name: `${nth}.png`, mimeType: "image/png", buffer })),
  );
}

for (const language of ["en", "el"] as const) {
  test(`the Studio takes pictures to a new task and to one that works, also with the keys alone and in a narrow window (${language})`, async ({
    page,
    context,
  }) => {
    const words = WORDS[language];
    await prefers(context, { language, theme: language === "el" ? "light" : "dark" });
    await opensStudio(page);
    const field = page.getByRole("textbox", { name: words.task });
    await field.fill("Τι δείχνει;");
    await chooses(page, page.getByRole("button", { name: words.add }), [AMBER]);
    const row = page.getByRole("list", { name: words.going });
    await expect(row.getByRole("img", { name: words.one })).toBeVisible();
    // The points of the picture are really drawn.
    expect(
      await row.getByRole("img").evaluate((canvas) => {
        const drawn = (canvas as HTMLCanvasElement).getContext("2d");
        return [...(drawn?.getImageData(20, 20, 1, 1).data ?? [])];
      }),
    ).toEqual([214, 158, 46, 255]);
    await comes(field, "drop", [png(BLUE)]);
    await expect(row.getByRole("img", { name: words.two })).toBeVisible();
    await isAccessible(page);
    await picture(page, `pictures-new-${language}`);
    await page.setViewportSize({ width: 320, height: 800 });
    await fitsIn(page);
    await row.scrollIntoViewIfNeeded();
    await picture(page, `pictures-new-narrow-${language}`);
    // One press takes it out, and the focus is where the person goes on.
    await tabTo(page, page.getByRole("button", { name: words.out }));
    await page.keyboard.press("Enter");
    await expect(row.getByRole("listitem")).toHaveCount(1);
    await expect(field).toBeFocused();
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.getByRole("button", { name: words.begin, exact: true }).click();
    await expect.poll(() => heard().length).toBe(1);
    expect(heard()[0]).toMatch(/Τι δείχνει; \[picture 1: 90 × 160 · [0-9a-f]{12}\]/u);
    expect(heard()[0]?.split("[image]")).toHaveLength(2);

    // The run works. A picture that is pasted goes to it, without a word.
    const say = page.getByRole("textbox", { name: words.tell });
    await comes(say, "paste", [png(AMBER)]);
    await expect(row.getByRole("img", { name: words.one })).toBeVisible();
    await isAccessible(page);
    await picture(page, `pictures-works-${language}`);
    await page.getByRole("button", { name: words.send, exact: true }).click();
    await expect(page.getByText(words.steered)).toBeVisible();
    await expect(row).toHaveCount(0);
    go();
    await expect.poll(() => heard().length).toBe(2);
    expect(heard()[1]).toMatch(/\[picture 1: 320 × 200 · [0-9a-f]{12}\]/u);
    expect(heard()[1]?.split("[image]")).toHaveLength(3);
  });
}

test("the Studio says why a picture is not there, keeps the words, and lets none open in the place of the page", async ({
  page,
}) => {
  const words = WORDS.en;
  await opensStudio(page);
  const field = page.getByRole("textbox", { name: words.task });
  await field.fill("Look at this");
  await comes(field, "drop", [{ name: "a.txt", type: "text/plain", bytes: Buffer.from("a") }]);
  await expect(page.getByRole("alert").filter({ hasText: words.kind })).toBeVisible();
  // A file that only says that it is a picture.
  await comes(field, "paste", [png(Buffer.from("no picture"))]);
  await expect(page.getByText("This picture cannot be read.")).toBeVisible();
  // Words with a picture of them beside, as a table gives them, are words: the browser puts them in itself.
  expect(await comes(field, "paste", [png(AMBER)], "one two")).toBe(true);
  // Beside the field the browser would leave the page for the picture.
  expect(await comes(page.locator("body"), "dragover", [png(AMBER)])).toBe(false);
  expect(await comes(page.locator("body"), "drop", [png(AMBER)])).toBe(false);
  await expect(page.getByRole("list", { name: words.going })).toHaveCount(0);

  const nine = Array.from({ length: 9 }, (_, nth) => png(shot(20 + nth, 20, [nth, 0, 0])));
  await comes(field, "drop", nine);
  await expect(page.getByText("8 pictures go along with one message at most.")).toBeVisible();
  await expect(page.getByRole("list", { name: words.going }).getByRole("listitem")).toHaveCount(8);
  // One is thrown away on the computer meanwhile. Nothing begins without it.
  const { rm } = await import("node:fs/promises");
  await rm(`${stage.shop.at.home}/pasted`, { recursive: true });
  await page.getByRole("button", { name: words.begin, exact: true }).click();
  await expect(page.getByText("A picture is not kept any more.")).toBeVisible();
  await expect(field).toHaveValue("Look at this");
  expect(heard()).toEqual([]);
});

test("a picture that is taken out while the next one is made ready stays out", async ({ page }) => {
  const words = WORDS.en;
  // The browser needs its time to draw the look of the second one.
  await page.addInitScript(() => {
    const draw = window.createImageBitmap.bind(window);
    let drawn = 0;
    const wait = new Promise<void>((done) => Object.assign(window, { drawNow: done }));
    window.createImageBitmap = (async (...given: Parameters<typeof draw>) => {
      drawn += 1;
      if (drawn === 2) {
        Object.assign(window, { isDrawing: true });
        await wait;
      }
      return draw(...given);
    }) as typeof window.createImageBitmap;
  });
  await opensStudio(page);
  const field = page.getByRole("textbox", { name: words.task });
  const row = page.getByRole("list", { name: words.going });
  await comes(field, "drop", [png(AMBER)]);
  await expect(row.getByRole("img", { name: words.one })).toBeVisible();
  await comes(field, "drop", [png(BLUE)]);
  await page.waitForFunction(() => "isDrawing" in window);
  await page.getByRole("button", { name: words.out }).click();
  await expect(row).toHaveCount(0);
  await page.evaluate(() => (window as unknown as { drawNow: () => void }).drawNow());
  await expect(row.getByRole("img", { name: /90 × 160/u })).toBeVisible();
  await expect(row.getByRole("listitem")).toHaveCount(1);
});

test("the Studio says before the message goes that the model gets no pictures, and how that is switched on", async ({
  page,
}) => {
  stage.shop.sees(null);
  await opensStudio(page);
  const field = page.getByRole("textbox", { name: WORDS.en.task });
  await comes(field, "paste", [png(AMBER)]);
  const why = page.getByRole("alert").filter({ hasText: WORDS.en.unseen });
  await expect(why).toContainText("models add PROVIDER MODEL --picture TOKENS");
  await isAccessible(page);
  await page.setViewportSize({ width: 320, height: 800 });
  await fitsIn(page);
  await why.scrollIntoViewIfNeeded();
  await picture(page, "pictures-unseen");
});

test.describe("the phone", () => {
  test.use({ ...TRUSTING, viewport: { width: 320, height: 800 }, hasTouch: true });

  for (const language of ["en", "el"] as const)
    test(`takes a picture to a run that works and to the next one (${language})`, async ({
      context,
    }) => {
      const words = WORDS[language];
      const run = await stage.begins("Αρχή");
      await expect.poll(() => heard().length).toBe(1);
      inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
      const phone = await phoneIn(context, inside.server, "Picture phone");
      phone.on("filechooser", () => {});
      if (language === "el") await phone.getByRole("button", { name: "Ελληνικά" }).tap();
      await phone.getByRole("button", { name: language === "el" ? "Συζήτηση" : "Chat" }).click();
      const [chooser] = await Promise.all([
        phone.waitForEvent("filechooser"),
        phone.getByRole("button", { name: words.add }).tap(),
      ]);
      await chooser.setFiles([
        { name: "a.png", mimeType: "image/png", buffer: AMBER },
        { name: "b.png", mimeType: "image/png", buffer: BLUE },
      ]);
      const row = phone.getByRole("list", { name: words.going });
      await expect(row.getByRole("img", { name: words.two })).toBeVisible();
      // At the end of the page no control lies behind the tabs.
      await phone.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
      await isAccessible(phone);
      await fitsIn(phone);
      await picture(phone, `pictures-phone-${language}`);
      await phone.getByRole("button", { name: words.out }).tap();
      // The button that was pressed is gone, and the focus is not lost with it.
      await expect(phone.getByLabel(language === "el" ? "Μήνυμα" : "Message")).toBeFocused();
      await expect(row.getByRole("img", { name: /90 × 160/u })).toBeVisible();
      const send = phone.getByRole("button", {
        name: language === "el" ? "Αποστολή" : "Send",
        exact: true,
      });
      await send.tap();
      await expect(
        phone.getByText(
          language === "el"
            ? "Η εκτέλεση το διαβάζει μετά το βήμα που κάνει τώρα."
            : "The run reads it after the step that it does now.",
        ),
      ).toBeVisible();
      await expect(row).toHaveCount(0);
      go();
      await expect.poll(() => heard().length).toBe(2);
      expect(heard()[1]).toMatch(/\[picture 1: 90 × 160 · [0-9a-f]{12}\]/u);
      expect(heard()[1]).toContain("[image]");
      expect(run).not.toBe("");
      await phone.close();
    });

  test("keeps nothing of a picture that was not sent, once somebody has signed out", async ({
    context,
  }) => {
    go();
    await stage.begins("Αρχή");
    inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
    const phone = await phoneIn(context, inside.server, "Leaving phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    const row = phone.getByRole("list", { name: WORDS.en.going });
    await comes(phone.getByLabel("Message"), "paste", [png(AMBER)]);
    await expect(row.getByRole("listitem")).toHaveCount(1);
    await phone.getByRole("button", { name: "Sign out", exact: true }).click();
    await phone.getByRole("button", { name: "Yes, sign out" }).click();
    // Somebody else pairs it in the same open page.
    await phone.getByLabel("The four words").fill(await wordsFor(inside.server, true));
    await phone.getByLabel("Name of this phone").fill("Other phone");
    await phone.getByRole("button", { name: "Pair phone" }).click();
    await phone.getByRole("button", { name: "Chat" }).click();
    await expect(phone.getByLabel("Message")).toBeVisible();
    await expect(row).toHaveCount(0);
    await phone.close();
  });

  for (const isMade of [true, false])
    test(`gives nobody else a picture that is still on its way when somebody signs out (${isMade ? "made" : "refused"})`, async ({
      context,
    }) => {
      go();
      await stage.begins("Αρχή");
      inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
      const phone = await phoneIn(context, inside.server, "Leaving phone");
      let asked = 0;
      const slow = Promise.withResolvers<void>();
      const isThere = Promise.withResolvers<number>();
      const later = Promise.withResolvers<void>();
      await phone.route("**/api/v1/pictures", async (route) => {
        asked += 1;
        const isFirst = asked === 1;
        if (asked === 3) await later.promise;
        // The server has made it ready and its answer is on a slow line, or the server hears of it when that person is gone, and says no.
        if (isFirst && !isMade) await slow.promise;
        const answer = await route.fetch();
        if (isFirst && isMade) await slow.promise;
        await route.fulfill({ response: answer });
        if (isFirst) isThere.resolve(answer.status());
      });
      await phone.getByRole("button", { name: "Chat" }).click();
      await comes(phone.getByLabel("Message"), "paste", [png(AMBER), png(BLUE)]);
      await expect.poll(() => asked).toBe(1);
      await phone.getByRole("button", { name: "Sign out", exact: true }).click();
      await phone.getByRole("button", { name: "Yes, sign out" }).click();
      await phone.getByLabel("The four words").fill(await wordsFor(inside.server, true));
      await phone.getByLabel("Name of this phone").fill("Other phone");
      await phone.getByRole("button", { name: "Pair phone" }).click();
      await phone.getByRole("button", { name: "Chat" }).click();
      const field = phone.getByLabel("Message");
      const row = phone.getByRole("list", { name: WORDS.en.going });
      const send = phone.getByRole("button", { name: "Send", exact: true });
      // One of the next person does not wait for the ones of the first.
      await comes(field, "paste", [png(shot(40, 40, [9, 9, 9]))]);
      await expect(row.getByRole("img", { name: /40 × 40/u })).toBeVisible();
      slow.resolve();
      expect(await isThere.promise).toBe(isMade ? 201 : 401);
      // The third one that is sent is of the next person too: the second one of the first person never was.
      await comes(field, "paste", [png(shot(50, 50, [9, 9, 9]))]);
      await expect.poll(() => asked).toBe(3);
      await expect(send).toBeDisabled();
      later.resolve();
      await expect(row.getByRole("img", { name: /50 × 50/u })).toBeVisible();
      await expect(row.getByRole("listitem")).toHaveCount(2);
      expect(asked).toBe(3);
      await expect(send).toBeEnabled();
      await phone.close();
    });

  test("says that the model gets none, without a word of the computer", async ({ context }) => {
    stage.shop.sees(null);
    go();
    await stage.begins("Αρχή");
    await expect.poll(() => heard().length).toBe(1);
    inside = await pageInside(stage.shop, { page: await readPage(PAGE_FOLDER) });
    const phone = await phoneIn(context, inside.server, "Blind phone");
    await phone.getByRole("button", { name: "Chat" }).click();
    await comes(phone.getByLabel("Message"), "paste", [png(AMBER)]);
    await expect(phone.getByRole("alert").filter({ hasText: WORDS.en.unseen })).toBeVisible();
    await expect(phone.getByText("--picture")).toHaveCount(0);
    await phone.close();
  });
});
