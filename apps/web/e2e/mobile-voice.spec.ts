/**
 * Voice on the phone (plan H15 "Mobile"): hold and speak, a minute at most, the words to check in a field, and writing always possible. The
 * recorder of the page is real, and the browser makes the sound of its own stand-in microphone: no test opens the one of this computer.
 */
import type { BrowserContext, Page } from "@playwright/test";
import { PAGE_FOLDER, readPage } from "../../../packages/bff/src/page.ts";
import type { WebServer } from "../../../packages/bff/src/server.ts";
import type { Heard } from "../../../packages/bff/src/wire.ts";
import { testCertificate } from "../../../packages/bff/test/support/home.ts";
import { Lab } from "../../../packages/bff/test/support/lab.ts";
import { closeServers } from "../../../packages/bff/test/support/web.ts";
import { expect, isAccessible, prefers, test } from "./support/pages.ts";
import { homeOf, pairPhone, phoneIn, smallControls, wordsFor } from "./support/phone.ts";

const project = { id: "demo", name: "demo", branch: async () => "main" };
const HOLD = "Hold to speak";

test.use({
  ignoreHTTPSErrors: true,
  viewport: { width: 390, height: 844 },
  launchOptions: {
    args: [
      "--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1",
      // stands in: the microphone. The browser itself makes a beep each second, and asks the computer for no device.
      "--use-fake-device-for-media-stream",
      // stands in: the person who allows it. A browser without a window has nowhere to ask.
      "--use-fake-ui-for-media-stream",
    ],
  },
});

test.describe("voice on the phone", () => {
  let lab: Lab;
  let server: WebServer;
  /** What the voice program was given, and what it answers next. */
  const given: Uint8Array[] = [];
  let answer: Heard = {
    kind: "heard",
    text: "Read the notes, please.",
    language: "en",
    seconds: 1,
  };
  /** The runs that the terminal was asked to begin. */
  const begun: string[] = [];

  test.beforeAll(async () => {
    lab = await Lab.open();
    const { cert, key } = testCertificate();
    // stands in: the voice program of this computer, which needs a model that the owner downloads. It hears what the test says, and the
    // bytes that it is given are looked at below. `packages/cli/test/web/phone-site.test.ts` has the real way to such a program.
    const site = {
      hear: async (sound: Uint8Array) => {
        given.push(sound);
        return answer;
      },
    } as unknown as NonNullable<Lab["ports"]["site"]>;
    // stands in: the terminal that continues a session, which lives outside of this server.
    const continueRun = async (wish: { readonly session_id: string; readonly goal: string }) => {
      begun.push(wish.goal);
      return { run_id: `run-after-${begun.length}`, session_id: wish.session_id };
    };
    server = await lab.serve({
      page: await readPage(PAGE_FOLDER),
      ports: { ...lab.ports, project, continueRun, site },
      home: { address: "127.0.0.1", port: 0, cert, key },
    });
    await lab.run("run-voice");
  });
  test.afterAll(async () => {
    await closeServers();
    await lab.close();
  });

  async function open(context: BrowserContext, name: string): Promise<Page> {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, server, name);
    await phone.getByRole("button", { name: "Voice" }).click();
    return phone;
  }
  const talk = (phone: Page) => phone.locator("button.talk");

  test("while a finger holds the button it records, and the words come to a field and go nowhere until the person sends them", async ({
    context,
  }) => {
    const phone = await open(context, "Speaking phone");
    await isAccessible(phone);
    expect(await smallControls(phone)).toEqual([]);

    const before = [given.length, begun.length];
    await expect(talk(phone)).toHaveText(HOLD);
    await talk(phone).hover();
    await phone.mouse.down();
    await expect(talk(phone)).toHaveText("Let go to end");
    // Only the stand-in of the browser is there: no real microphone can be opened by these tests.
    const names = await phone.evaluate(async () =>
      (await navigator.mediaDevices.enumerateDevices())
        .filter((one) => one.kind === "audioinput")
        .map((one) => one.label),
    );
    expect(names.length).toBeGreaterThan(0);
    expect(names.filter((name) => !/fake/i.test(name))).toEqual([]);
    // The time and the picture go on while it records.
    await expect(phone.getByText("0:02 of 1:00")).toBeVisible();
    const tall = await phone.$$eval(".wave rect", (bars) =>
      Math.max(...bars.map((bar) => Number(bar.getAttribute("height")))),
    );
    expect(tall).toBeGreaterThan(1);
    await phone.mouse.up();
    const field = phone.getByLabel("Your message");
    await expect(field).toHaveValue("Read the notes, please.");
    await expect(phone.getByText("Read the words before you send them")).toBeVisible();
    expect([given.length, begun.length]).toEqual([(before[0] ?? 0) + 1, before[1]]);

    // What went to the computer is a WAV file with one channel of 16 bits, as long as the finger was down, and with a sound in it.
    const sound = given.at(-1) ?? new Uint8Array();
    const view = new DataView(sound.buffer, sound.byteOffset, sound.byteLength);
    expect(new TextDecoder().decode(sound.subarray(0, 4))).toBe("RIFF");
    expect(view.getUint32(4, true)).toBe(sound.byteLength - 8);
    expect([view.getUint16(20, true), view.getUint16(22, true)]).toEqual([1, 1]);
    const rate = view.getUint32(24, true);
    expect(rate).toBeGreaterThanOrEqual(16_000);
    expect(rate).toBeLessThan(32_000);
    const seconds = (sound.byteLength - 44) / 2 / rate;
    expect(seconds).toBeGreaterThan(1.9);
    expect(seconds).toBeLessThan(10);
    let loudest = 0;
    for (let at = 44; at < sound.byteLength; at += 2)
      loudest = Math.max(loudest, Math.abs(view.getInt16(at, true)));
    expect(loudest).toBeGreaterThan(1_000);

    // The person corrects a word, and only then the run begins, with the words as they stand there.
    await field.fill("Read the notes of today, please.");
    await phone.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      phone.getByText("Your message was sent. The run starts on the computer."),
    ).toBeVisible();
    expect(begun.at(-1)).toBe("Read the notes of today, please.");
    // The page goes to the conversation, where the answer comes.
    await expect(phone.getByRole("heading", { name: "Sessions" })).toBeVisible();
    await phone.close();
  });

  test("a tap begins and a second tap ends, by a finger and by the keyboard, and what was written before stays", async ({
    context,
  }) => {
    const phone = await open(context, "Tapping phone");
    const field = phone.getByLabel("Your message");
    await field.fill("First this.");
    await talk(phone).click();
    await expect(talk(phone)).toHaveText("Tap to end");
    await expect(phone.getByText("0:01 of 1:00")).toBeVisible();
    await talk(phone).click();
    await expect(field).toHaveValue("First this.\nRead the notes, please.");
    await talk(phone).focus();
    await phone.keyboard.press("Space");
    await expect(talk(phone)).toHaveText("Tap to end");
    await expect(phone.getByText("0:01 of 1:00")).toBeVisible();
    await phone.keyboard.press("Enter");
    await expect(field).toHaveValue(
      "First this.\nRead the notes, please.\nRead the notes, please.",
    );
    await phone.close();
  });

  test("a recording ends by itself after a minute", async ({ context }) => {
    test.setTimeout(180_000);
    const phone = await open(context, "Minute phone");
    const before = given.length;
    await talk(phone).click();
    await expect(phone.getByText("0:59 of 1:00")).toBeVisible({ timeout: 75_000 });
    await expect(phone.getByLabel("Your message")).toHaveValue("Read the notes, please.");
    const sound = given.at(-1) ?? new Uint8Array();
    expect(given).toHaveLength(before + 1);
    const rate = new DataView(sound.buffer, sound.byteOffset).getUint32(24, true);
    const seconds = (sound.byteLength - 44) / 2 / rate;
    expect(seconds).toBeGreaterThan(59);
    expect(seconds).toBeLessThanOrEqual(60);
    await phone.close();
  });

  test("each way in which voice does not work says so, and the field for writing stays", async ({
    context,
  }) => {
    const phone = await open(context, "Failing phone");
    const field = phone.getByLabel("Your message");
    for (const [next, said] of [
      [{ kind: "write", code: "ERR_VOICE_OFF" }, "Voice notes are switched off on the computer."],
      [{ kind: "write", code: "ERR_VOICE_SILENT" }, "No words were heard."],
      [{ kind: "write", code: "ERR_VOICE_NONE" }, "Voice does not work on the computer now."],
      [{ kind: "heard", text: " ", language: "en", seconds: 1 }, "No words were heard."],
    ] as const) {
      answer = next;
      await talk(phone).click();
      await expect(phone.getByText("0:01 of 1:00")).toBeVisible();
      await talk(phone).click();
      await expect(phone.getByRole("status").filter({ hasText: said })).toBeVisible();
      await expect(field).toHaveValue("");
      await expect(field).toBeEditable();
    }
    answer = { kind: "heard", text: "Read the notes, please.", language: "en", seconds: 1 };
    // Too short to say a word: nothing goes to the computer.
    const before = given.length;
    await talk(phone).evaluate(async (button) => {
      const key = (type: string) =>
        button.dispatchEvent(new KeyboardEvent(type, { key: " ", bubbles: true }));
      const frame = () => new Promise((done) => requestAnimationFrame(done));
      const says = (text: string) => button.textContent.includes(text);
      key("keydown");
      while (!says("Let go to end")) await frame();
      key("keyup");
      // A microphone that opened at once makes a tap of so short a press, and the next one ends it.
      while (says("Let go to end")) await frame();
      if (says("Tap to end")) key("keydown");
    });
    await expect(
      phone.getByRole("status").filter({ hasText: "That was too short." }),
    ).toBeVisible();
    expect(given).toHaveLength(before);
    await phone.close();
  });

  test("another tab lets go of the microphone at once and sends nothing", async ({ context }) => {
    const phone = await open(context, "Leaving phone");
    // The page's own way to the microphone is kept, and each track that it gets is remembered here.
    await phone.evaluate(() => {
      const kept: MediaStreamTrack[] = [];
      const get = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices);
      navigator.mediaDevices.getUserMedia = async (wish) => {
        const stream = await get(wish);
        kept.push(...stream.getTracks());
        return stream;
      };
      (window as unknown as { kept: MediaStreamTrack[] }).kept = kept;
    });
    const states = () =>
      phone.evaluate(() =>
        (window as unknown as { kept: MediaStreamTrack[] }).kept.map((one) => one.readyState),
      );
    const before = given.length;
    await talk(phone).click();
    await expect(phone.getByText("0:01 of 1:00")).toBeVisible();
    expect(await states()).toEqual(["live"]);
    await phone.getByRole("button", { name: "Status" }).click();
    await expect.poll(states).toEqual(["ended"]);
    expect(given).toHaveLength(before);
    await phone.close();
  });

  test("a person who says no to the microphone is told how to change it, and can write", async ({
    context,
  }) => {
    const phone = await open(context, "Refused phone");
    for (const [name, said] of [
      ["NotAllowedError", "This phone does not give the page its microphone."],
      ["NotFoundError", "No microphone was found."],
    ] as const) {
      // stands in: the answer of a phone whose person says no, and of one without a microphone. A browser without a window asks nobody.
      await phone.evaluate((why) => {
        navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("no", why));
      }, name);
      await talk(phone).click();
      await expect(phone.getByRole("status").filter({ hasText: said })).toBeVisible();
      await expect(talk(phone)).toHaveText(HOLD);
      await expect(phone.getByLabel("Your message")).toBeEditable();
    }
    await phone.close();
  });

  test("on an address without https the page says what is missing, offers no recording and still pairs and writes", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await context.newPage();
    await phone.addInitScript(() => {
      // stands in: a phone that opened the page at a plain address. The home listener speaks HTTPS alone, so the page of this computer is
      // opened, and the browser is told that it is not a safe place.
      Object.defineProperty(window, "isSecureContext", { value: false });
    });
    await phone.goto(`${homeOf(server)}/m/`);
    await expect(
      phone.getByText("This page is open without a secure address (https)"),
    ).toBeVisible();
    await pairPhone(phone, server, await wordsFor(server, true), "Plain phone");
    await phone.getByRole("button", { name: "Voice" }).click();
    await expect(
      phone.getByText("This page is open without a secure address (https)"),
    ).toBeVisible();
    await expect(talk(phone)).toBeDisabled();
    await expect(phone.getByLabel("Your message")).toBeEditable();
    await phone.close();
  });

  test("a phone that only reads has no microphone button, because its words would begin a run", async ({
    context,
  }) => {
    await prefers(context, { language: "en" });
    const phone = await phoneIn(context, server, "Reading voice phone", false);
    await phone.getByRole("button", { name: "Voice" }).click();
    await expect(phone.getByText("This phone only reads, so it sends no message")).toBeVisible();
    await expect(talk(phone)).toHaveCount(0);
    await expect(phone.getByRole("textbox")).toHaveCount(0);
    await isAccessible(phone);
    await phone.close();
  });
});
