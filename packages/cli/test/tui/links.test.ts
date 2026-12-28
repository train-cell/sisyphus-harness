/** Clickable file names (OSC 8) in our own lines, only where the terminal can show them; never on the model's text (M1.9 f-terminal §6). */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { describe, expect, it } from "vitest";
import { UsageError } from "../../src/errors.ts";
import { blockLines, changesLines } from "../../src/tui/blocks.ts";
import type { FileChange } from "../../src/tui/changes.ts";
import { linksOn, readTerminalSettings } from "../../src/tui/settings.ts";
import { themeOf } from "../../src/tui/theme.ts";
import { View } from "../../src/tui/view.ts";

const theme = themeOf({ width: 80, colors: "none" });
const open = () => false;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape and the bell are what a link in a terminal is made of
const LINK = /\u001b\]8;;([^\u0007]*)\u0007([^\u001b]*)\u001b\]8;;\u0007/g;
const linksIn = (lines: readonly string[]) =>
  [...lines.join("\n").matchAll(LINK)].map(([, url, text]) => ({ url, text }));
const file = (path: string): FileChange => ({
  path,
  how: "changed",
  added: 1,
  removed: 0,
  lines: [],
  why: null,
});

describe("when the terminal can show links", () => {
  it("is decided by the file, and by the terminal when the file says auto", () => {
    expect(linksOn("on", {})).toBe(true);
    expect(linksOn("off", { TERM_PROGRAM: "iTerm.app" })).toBe(false);
    expect(linksOn("auto", { TERM_PROGRAM: "iTerm.app" })).toBe(true);
    expect(linksOn("auto", { TERM_PROGRAM: "WezTerm" })).toBe(true);
    expect(linksOn("auto", { KITTY_WINDOW_ID: "1" })).toBe(true);
    expect(linksOn("auto", { VTE_VERSION: "7000" })).toBe(true);
    expect(linksOn("auto", { VTE_VERSION: "4000" })).toBe(false);
    expect(linksOn("auto", { TERM_PROGRAM: "Apple_Terminal" })).toBe(false);
    expect(linksOn("auto", {})).toBe(false);
  });

  it("refuses a value of links that is none of the three", async () => {
    const home = mkdtempSync(join(tmpdir(), "links-"));
    try {
      expect((await readTerminalSettings(home)).links).toBe("auto");
      mkdirSync(join(home, "config"), { recursive: true });
      writeFileSync(join(home, "config", "terminal.json"), JSON.stringify({ links: "maybe" }));
      await expect(readTerminalSettings(home)).rejects.toThrow(UsageError);
      await expect(readTerminalSettings(home)).rejects.toThrow(/links is auto, on or off/);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});

describe("the file names of /changes", () => {
  it("are links to the file, with the name as the text, when the folder is known", () => {
    const lines = changesLines([file("src/a.ts")], theme, open, "/r");
    expect(linksIn(lines)).toEqual([{ url: pathToFileURL("/r/src/a.ts").href, text: "src/a.ts" }]);
  });

  it("are plain text without a folder, so that nothing is written where the terminal may not show it", () => {
    expect(linksIn(changesLines([file("src/a.ts")], theme, open, null))).toEqual([]);
    expect(linksIn(changesLines([file("src/a.ts")], theme, open))).toEqual([]);
  });

  it("show the name in plain letters too, so that a width is the same with or without the link", () => {
    const linked = changesLines([file("src/a.ts")], theme, open, "/r")[1] ?? "";
    const plain = changesLines([file("src/a.ts")], theme, open)[1] ?? "";
    expect(linked.replace(LINK, "$2")).toBe(plain);
  });
});

describe("the screen's view of a run's changes", () => {
  it("keeps the folder of the changes only when the screen says links are on", () => {
    const off = new View();
    off.changed([file("src/a.ts")], "/r");
    const offBlock = off.blocks.find((block) => block.kind === "changes");
    expect(offBlock?.kind === "changes" && offBlock.root).toBeNull();

    const on = new View();
    on.links = true;
    on.changed([file("src/a.ts")], "/r");
    const onBlock = on.blocks.find((block) => block.kind === "changes");
    expect(onBlock?.kind === "changes" && onBlock.root).toBe("/r");
  });
});

describe("the model's text", () => {
  it("never becomes a link, even where links are on", () => {
    const text = { id: 3, rev: 1, kind: "text", text: "Δες το src/a.ts", isOpen: false } as const;
    expect(blockLines(text, theme, open).join("\n")).not.toContain("\u001b]8;");
  });
});
