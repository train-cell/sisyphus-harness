/** A sign when it is the person's turn: a bell or the notice of the terminal, never in the first 30 seconds and never with text of a model (extras §2). */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { UsageError } from "../../src/errors.ts";
import { NOTICE_AFTER_MS, noticeOf } from "../../src/tui/notice.ts";
import { readTerminalSettings } from "../../src/tui/settings.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

const BELL = "\x07";
const ENGLISH = { LANG: "en_US.UTF-8" };
const shown = (over: Partial<Parameters<typeof noticeOf>[0]> = {}) =>
  noticeOf(
    {
      setting: "bell",
      elapsedMs: NOTICE_AFTER_MS + 1_000,
      isPlain: false,
      isJson: false,
      hasTerminal: true,
      env: ENGLISH,
      ...over,
    },
    "ended",
  );

describe("the sign when it is my turn", () => {
  it("is a bell only after the task has run for longer than 30 seconds", () => {
    expect(NOTICE_AFTER_MS).toBe(30_000);
    expect(shown({ elapsedMs: NOTICE_AFTER_MS })).toBe("");
    expect(shown({ elapsedMs: NOTICE_AFTER_MS + 1 })).toBe(BELL);
  });

  it("is never given in plain, in json, or without a terminal", () => {
    expect(shown({ isPlain: true })).toBe("");
    expect(shown({ isJson: true })).toBe("");
    expect(shown({ hasTerminal: false })).toBe("");
  });

  it("is never given when the setting says none", () => {
    expect(shown({ setting: "none" })).toBe("");
  });

  it("is the notice of the terminal with fixed words of ours for the terminal setting", () => {
    const sent = shown({ setting: "terminal" });
    expect(sent.startsWith("\x1b]9;")).toBe(true);
    expect(sent.endsWith(BELL)).toBe(true);
    expect(sent).toContain("Your turn");
    // The notice carries none of the words of a model or of a file: only what this program says.
    expect(sent).not.toMatch(/[<>"'`]/);
  });

  it("says a question waits in the words of the language of the person", () => {
    const greek = noticeOf(
      {
        setting: "terminal",
        elapsedMs: NOTICE_AFTER_MS + 1_000,
        isPlain: false,
        isJson: false,
        hasTerminal: true,
        env: { LANG: "el_GR.UTF-8" },
      },
      "waiting",
    );
    expect(greek).toContain("Η σειρά σου");
    expect(shown({ setting: "terminal" })).not.toBe(greek);
  });
});

describe("the setting of the notice in config/terminal.json", () => {
  let home = "";
  beforeEach(async () => {
    home = await mkdtemp(join(tmpdir(), "notice-"));
    await mkdir(join(home, "config"));
  });
  afterEach(() => rm(home, { recursive: true, force: true }));

  const settingsOf = async (text: string) => {
    await writeFile(join(home, "config", "terminal.json"), text, "utf8");
    return readTerminalSettings(home);
  };

  it("takes none, bell and terminal, and nothing else", async () => {
    for (const notice of ["none", "bell", "terminal"]) {
      expect((await settingsOf(JSON.stringify({ notice }))).notice).toBe(notice);
    }
    await expect(settingsOf(JSON.stringify({ notice: "loud" }))).rejects.toThrow(UsageError);
    await expect(settingsOf(JSON.stringify({ notice: "loud" }))).rejects.toThrow(
      "notice is none, bell or terminal",
    );
    await expect(settingsOf(JSON.stringify({ notice: true }))).rejects.toThrow(
      "notice is none, bell or terminal",
    );
  });

  it("is bell when nothing is said", async () => {
    expect((await settingsOf("{}")).notice).toBe("bell");
  });
});

describe("the sign that the desk gives the screen", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(closeReplays);
  afterAll(() => shop.close());

  it("is given when a task has ended, with how long it has run, once for that task", async () => {
    await shop.scene([says(text("Ένα."))]);
    let calls = 0;
    // stands in: a clock on which 40 seconds pass between the start of the task and its end.
    const one = new Opened(shop, { clock: () => (calls++ === 0 ? 0 : 40_000) });
    await one.desk.open();
    await one.desk.submit("Πες κάτι");
    expect(one.signs).toEqual([["ended", 40_000]]);
    await one.desk.close(5_000);
    await one.kernel.close();
  });
});
