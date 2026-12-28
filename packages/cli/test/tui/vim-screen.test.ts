/** `/vim`: the keys of vim on the whole screen, beside a question and a task, and what the program remembers of them (f-more-2 §1). */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { DEFAULTS, readTerminalSettings, TERMINAL_FILE } from "../../src/tui/settings.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";
import { Terminal } from "./support/pty.ts";
import { ask, closeScreens, HERE, opened, settle, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

describe("the keys of vim on the screen", () => {
  beforeEach(startClock);
  afterEach(closeScreens);
  const vim = async () => {
    const at = await opened();
    at.view.vim = true;
    return at;
  };

  it("are there from the moment that the person wants them, and gone when not", async () => {
    const at = await opened();
    at.terminal.types("ένα δύο");
    at.view.vim = true;
    at.terminal.type(KEY.esc);
    at.terminal.types("0dw");
    await settle();
    expect(at.terminal.screen.text).toContain("─ normal ─");
    expect(at.terminal.screen.text).not.toContain("ένα");
    at.view.vim = false;
    at.terminal.types("dw");
    await settle();
    expect(at.terminal.screen.text).toContain("dwδύο");
    expect(at.terminal.screen.text).not.toContain("normal");
    expect(at.said).toEqual([]);
  });

  it("Tab brings no names while the keys are commands", async () => {
    const at = await vim();
    at.terminal.types("α /hel");
    at.terminal.type(KEY.esc);
    await settle(300);
    at.terminal.types("$");
    await settle(300);
    const before = at.terminal.screen.text;
    at.terminal.type("\t");
    await settle(300);
    expect(at.terminal.screen.text).toBe(before);
  });

  it("Esc leaves a task alone while words are written, and Ctrl-C stops it from both", async () => {
    const at = await vim();
    at.desk.task = HERE;
    at.terminal.types("κι άλλο");
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.said).toEqual([]);
    at.terminal.type("\u0003");
    await settle(300);
    expect(at.said).toEqual(["stop: stops"]);
  });

  it("a question is answered as before, and Esc on an empty line is for the question", async () => {
    const at = await vim();
    const answers = ask(at);
    await settle(2_000);
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.terminal.screen.text).not.toContain("─ normal");
    // With words in the line Esc is for them first, as without a question.
    at.terminal.types("όχι τώρα");
    at.terminal.type(KEY.esc);
    await settle(300);
    expect(at.terminal.screen.text).toContain("─ normal");
    const others = await vim();
    const said = ask(others);
    await settle(2_000);
    others.terminal.types("y");
    await settle(2_000);
    expect(said).toEqual([true]);
    expect(answers).not.toEqual([true]);
  });
});

describe("/vim", () => {
  let shop: Workshop;
  const open: Opened[] = [];
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(async () => {
    for (const { desk, kernel } of open.splice(0)) {
      await desk.close(5_000);
      await kernel.close();
    }
    await closeReplays();
  });
  afterAll(() => shop.close());
  const file = () => join(shop.at.home, TERMINAL_FILE);

  it("turns them on and off, and the program remembers it beside what the file has", async () => {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), '{"banner":false}');
    const one = new Opened(shop);
    open.push(one);
    await one.desk.open();
    expect(one.view.vim).toBe(false);
    await one.desk.submit("/vim");
    expect(one.view.vim).toBe(true);
    expect(one.lines.join("\n")).toContain("Esc goes to the commands");
    expect(await readTerminalSettings(shop.at.home)).toEqual({
      ...DEFAULTS,
      banner: false,
      vim: true,
    });
    await one.desk.submit("/vim off");
    expect(one.view.vim).toBe(false);
    await one.desk.submit("/vim off");
    expect(one.view.vim).toBe(false);
    await one.desk.submit("/vim on");
    await one.desk.submit("/vim perhaps");
    expect(one.lines.join("\n")).toContain("/vim takes on or off");
    expect(JSON.parse(readFileSync(file(), "utf8"))).toEqual({ banner: false, vim: true });
  });

  it("the real program begins with them when the file says so, and sends what the commands have left", async () => {
    mkdirSync(dirname(file()), { recursive: true });
    writeFileSync(file(), '{"vim":true,"banner":false}');
    const { player } = await shop.scene([says(text("Κατάλαβα."))]);
    const terminal = new Terminal(shop);
    try {
      await terminal.sees("replay-model");
      terminal.type("λάθος Πρόσεξε αυτό");
      await terminal.sees("Πρόσεξε αυτό");
      terminal.type(KEY.esc);
      await terminal.sees("─ normal ─");
      terminal.type("0δς");
      await terminal.seesNot("λάθος");
      terminal.type(KEY.enter);
      await terminal.sees("Κατάλαβα.");
      writeFileSync(file(), '{"vim":false,"banner":false}');
      terminal.type("/reload", KEY.enter);
      await terminal.sees("vim: true → false");
      terminal.type("ένα");
      terminal.type(KEY.esc);
      // Esc and a key that comes at once with it are one key with Alt.
      await new Promise((resolve) => setTimeout(resolve, 300));
      terminal.type("0δς");
      await terminal.sees("ένα0δς");
      expect(terminal.text).not.toContain("─ normal");
      const said = player.requests[0]?.request.messages.map((message) => message.text).join("\n");
      expect(said).toContain("Πρόσεξε αυτό");
      expect(said).not.toContain("λάθος");
    } finally {
      await terminal.close();
    }
  });

  it("the file takes true or false and nothing else", async () => {
    writeFileSync(file(), '{"vim":"on"}');
    await expect(readTerminalSettings(shop.at.home)).rejects.toThrow("vim is true or false");
  });
});
