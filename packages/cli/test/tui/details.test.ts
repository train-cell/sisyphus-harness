/** `/details`: how much the lines tell, and the hour before each message; remembered in terminal.json (M1.9 f-terminal §7). */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import { UsageError } from "../../src/errors.ts";
import { blockLines, hourOf } from "../../src/tui/blocks.ts";
import { readTerminalSettings, rememberTerminal, TERMINAL_FILE } from "../../src/tui/settings.ts";
import { themeOf } from "../../src/tui/theme.ts";
import type { Block } from "../../src/tui/view.ts";
import { closeScreens, opened, settle, startClock } from "./support/screen.ts";

const theme = themeOf({ width: 80, colors: "none" });
const open = () => false;
const MOMENT = new Date(2026, 11, 28, 9, 5, 42).getTime();
const goal = (when?: number): Block => ({
  id: 1,
  rev: 1,
  kind: "person",
  how: "goal",
  text: "Γεια σου",
  ...(when === undefined ? {} : { at: when }),
});
const call = (summary: string, ms: number | null): Block => ({
  id: 2,
  rev: 1,
  kind: "call",
  tool: "read",
  summary,
  isInside: false,
  at: MOMENT,
  state: "done",
  code: null,
  ms,
});

const work = mkdtempSync(join(tmpdir(), "details-"));
afterAll(() => rmSync(work, { recursive: true, force: true }));

describe("/details more and less", () => {
  it("puts the hour and the minute before each message with more, and nothing with less", () => {
    expect(hourOf(MOMENT)).toBe("09:05");
    expect(blockLines(goal(MOMENT), theme, open, "more")[0]).toBe("09:05");
    expect(blockLines(goal(MOMENT), theme, open, "less")[0]).toBe("❯ Γεια σου");
  });

  it("has no hour for a message that has no time of its own", () => {
    expect(blockLines(goal(), theme, open, "more")[0]).toBe("❯ Γεια σου");
  });

  it("shows every line of a tool call with more, and its time even when it was short", () => {
    const summary = "read a.txt\nκαι το δεύτερο";
    const more = blockLines(call(summary, 400), theme, open, "more").join("\n");
    expect(more).toContain("read a.txt · και το δεύτερο");
    expect(more).not.toContain("…");
    expect(more).toContain("0.4 s");
    const less = blockLines(call(summary, 400), theme, open, "less").join("\n");
    expect(less).toContain("read a.txt …");
    expect(less).not.toContain("0.4 s");
  });
});

describe("what /details remembers in terminal.json", () => {
  it("writes its one setting and keeps the other keys of the file", async () => {
    const home = join(work, "keeps");
    await rememberTerminal(home, "details", "more");
    expect(JSON.parse(readFileSync(join(home, TERMINAL_FILE), "utf8"))).toEqual({
      details: "more",
    });
    writeFileSync(join(home, TERMINAL_FILE), JSON.stringify({ mouse: false }));
    await rememberTerminal(home, "details", "less");
    expect(JSON.parse(readFileSync(join(home, TERMINAL_FILE), "utf8"))).toEqual({
      mouse: false,
      details: "less",
    });
    const settings = await readTerminalSettings(home);
    expect(settings).toMatchObject({ details: "less", mouse: false });
  });

  it("reads the level that the file has, and refuses a level that is none", async () => {
    const home = join(work, "refuses");
    await rememberTerminal(home, "details", "more");
    expect((await readTerminalSettings(home)).details).toBe("more");
    writeFileSync(join(home, TERMINAL_FILE), JSON.stringify({ details: "many" }));
    await expect(readTerminalSettings(home)).rejects.toThrow(UsageError);
    await expect(readTerminalSettings(home)).rejects.toThrow(/details is less or more/);
  });

  it("is less when the file says nothing about it", async () => {
    expect((await readTerminalSettings(join(work, "nothing-here"))).details).toBe("less");
  });
});

describe("the screen with /details", () => {
  beforeEach(startClock);
  afterEach(closeScreens);

  it("draws the hour before a message as soon as the level is more, and without it again when it is less", async () => {
    // The clock is the test's own, so a second costs nothing, and on a busy computer the screen draws at longer intervals.
    const at = await opened();
    at.view.begins({ runId: "run-1", goal: "Γεια σου", contextWindow: null, startedAt: MOMENT });
    at.screen.changed();
    await settle(1_000);
    const hourLines = () =>
      at.terminal.screen.text.split("\n").filter((line) => /^\s*\d\d:\d\d\s*$/.test(line));
    expect(hourLines()).toHaveLength(0);
    at.view.details = "more";
    at.screen.changed();
    await settle(1_000);
    expect(hourLines()).toHaveLength(1);
    expect(at.terminal.screen.text).toContain("❯ Γεια σου");
    at.view.details = "less";
    at.screen.changed();
    await settle(1_000);
    expect(hourLines()).toHaveLength(0);
  });
});
