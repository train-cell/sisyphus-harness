/**
 * `config/terminal.json` for the keys and for the line at the bottom (extras §3): what the person may set, and what is refused with the
 * place in the file. A wrong file stops the program before its screen opens, so nothing starts half right.
 */
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Editor } from "@earendil-works/pi-tui";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays } from "../../../runtime/test/support/replay.ts";
import { UsageError } from "../../src/errors.ts";
import { MessageLine } from "../../src/tui/screen/line.ts";
import { DEFAULTS, keyName, readTerminalSettings } from "../../src/tui/settings.ts";
import { helpText } from "../../src/tui/slash.ts";
import { activityLine, budgetLine, headLine } from "../../src/tui/strip.ts";
import { themeOf } from "../../src/tui/theme.ts";
import { Workshop } from "../support/workshop.ts";
import { Opened } from "./support/desk.ts";

let home = "";
beforeEach(async () => {
  home = await mkdtemp(join(tmpdir(), "keys-"));
  await mkdir(join(home, "config"));
});
afterEach(() => rm(home, { recursive: true, force: true }));

const settingsOf = async (value: unknown) => {
  await writeFile(join(home, "config", "terminal.json"), JSON.stringify(value), "utf8");
  return readTerminalSettings(home);
};
const refused = async (value: unknown, says: string) => {
  const failed = settingsOf(value);
  await expect(failed).rejects.toThrow(UsageError);
  await expect(failed).rejects.toThrow(says);
  await expect(failed).rejects.toThrow("config/terminal.json");
};

describe("the keys of the interface", () => {
  it("has the keys that the screen has today, when nothing is set", () => {
    expect(DEFAULTS.keys).toEqual({
      cancel: "escape",
      suspend: "ctrl+z",
      changes: "ctrl+o",
      leave: "ctrl+d",
      editor: "ctrl+g",
      earlier: "ctrl+r",
      speak: "ctrl+t",
    });
  });

  it("leaves a key to the act that an older file gives it to: the act that came later has none then", async () => {
    const file = await settingsOf({ keys: { cancel: "ctrl+g", changes: "ctrl+r" } });
    expect(file.keys).toMatchObject({
      cancel: "ctrl+g",
      editor: "",
      changes: "ctrl+r",
      earlier: "",
    });
    expect(keyName(file.keys.editor)).toBe("no key");
    // Whoever names both has made a mistake, and hears of it.
    await refused({ keys: { cancel: "ctrl+g", editor: "ctrl+g" } }, "cancel and editor");
  });

  it("takes another key for an act that has one today", async () => {
    const file = await settingsOf({ keys: { cancel: "ctrl+x" } });
    expect(file.keys).toMatchObject({ cancel: "ctrl+x", changes: "ctrl+o" });
  });

  it("refuses an act that has no key today, with the acts that it may name", async () => {
    await refused({ keys: { fly: "ctrl+f" } }, '"fly" is no act');
  });

  it("refuses two acts with one key, and names both", async () => {
    await refused({ keys: { cancel: "ctrl+x", leave: "ctrl+x" } }, "cancel and leave");
  });

  it.each(["ctrl+nope", "ctrl+", "F5", "x", "Ctrl+X", "", 7, null])(
    "refuses %j, which is no key",
    async (key) => {
      await refused({ keys: { cancel: key } }, `${JSON.stringify(key)} is no key for cancel`);
    },
  );

  it.each([
    ["ctrl+h", "Backspace"],
    ["ctrl+i", "Tab"],
    ["ctrl+j", "a new line"],
    ["ctrl+m", "Enter"],
    ["ctrl+c", "it always stops the task and leaves the program"],
  ])("refuses %s, and says what it is already: %s", async (key, says) => {
    await refused({ keys: { changes: key } }, `${key} cannot be the key for changes`);
    await refused({ keys: { changes: key } }, says);
  });
});

describe("the line at the bottom", () => {
  it("shows the facts in the order of the file", async () => {
    const file = await settingsOf({ line: ["model", "tokens", "money", "time", "branch", "mode"] });
    expect(file.line).toEqual(["model", "tokens", "money", "time", "branch", "mode"]);
  });

  it("shows every fact the line has today, in the order it has them, when nothing is set", () => {
    expect(DEFAULTS.line).toEqual([
      "project",
      "branch",
      "mode",
      "background",
      "model",
      "locality",
      "tokens",
      "money",
      "turn",
      "time",
      "context",
    ]);
  });

  it("hides a fact that the file leaves out, and keeps the rest in the order of the file", async () => {
    const file = await settingsOf({ line: ["mode", "model"] });
    expect(file.line).toEqual(["mode", "model"]);
  });

  it("refuses a fact that the screen does not have, and a fact twice", async () => {
    await refused({ line: ["model", "colour"] }, '"colour" is no fact of the line');
    await refused({ line: ["model", "model"] }, "model twice");
  });
});

describe("the keys that the screen answers to", () => {
  // stands in: the editor of the terminal library, which these keys do not reach.
  const editorOf = () => {
    const sent: string[] = [];
    const editor = {
      focused: false,
      handleInput: (data: string) => {
        sent.push(data);
      },
      getText: () => "",
      getExpandedText: () => "",
      isShowingAutocomplete: () => false,
      setText: () => undefined,
      addToHistory: () => undefined,
      render: () => [],
      invalidate: () => undefined,
    };
    return { editor, sent };
  };
  const meansOf = () => {
    const count = { stops: 0, suspends: 0, changes: 0, leaves: 0, writes: 0, earlier: 0 };
    const means = {
      question: () => null,
      choice: () => null,
      isWorking: () => true,
      stop: () => {
        count.stops += 1;
        return true;
      },
      queue: () => undefined,
      toggleChanges: () => {
        count.changes += 1;
      },
      leave: () => {
        count.leaves += 1;
      },
      suspend: () => {
        count.suspends += 1;
      },
      write: () => {
        count.writes += 1;
      },
      earlier: () => {
        count.earlier += 1;
      },
      say: () => undefined,
      hold: () => undefined,
    };
    return { count, means };
  };

  it("answers to the key that the file gives for stopping, and not to the one it had", () => {
    const { count, means } = meansOf();
    const { editor, sent } = editorOf();
    const line = new MessageLine(editor as unknown as Editor, means, {
      ...DEFAULTS.keys,
      cancel: "ctrl+x",
    });
    line.handleInput("\x1b");
    expect(count.stops).toBe(0);
    // Escape is then a letter of the line: the editor has it.
    expect(sent).toEqual(["\x1b"]);
    line.handleInput("\x18");
    expect(count.stops).toBe(1);
  });

  it("stops the task also with a list of names open: the first press closes the list, as Esc does", () => {
    const { count, means } = meansOf();
    const { editor, sent } = editorOf();
    let isOpen = true;
    const listed = {
      ...editor,
      isShowingAutocomplete: () => isOpen,
      handleInput: (data: string) => {
        sent.push(data);
        // This is the only key with which the library closes its list.
        if (data === "\x1b") isOpen = false;
      },
    };
    const line = new MessageLine(listed as unknown as Editor, means, {
      ...DEFAULTS.keys,
      cancel: "ctrl+x",
    });
    line.handleInput("\x18");
    line.handleInput("\x18");
    expect([sent, count.stops]).toEqual([["\x1b"], 1]);
  });

  it("keeps the keys that the program has when the file sets none", () => {
    const { count, means } = meansOf();
    const { editor } = editorOf();
    const line = new MessageLine(editor as unknown as Editor, means);
    line.handleInput("\x1b");
    expect(count.stops).toBe(1);
    line.handleInput("\x0f");
    expect(count.changes).toBe(1);
    line.handleInput("\x07");
    line.handleInput("\x12");
    expect([count.writes, count.earlier]).toEqual([1, 1]);
  });

  it("means nothing by an act that has no key", () => {
    const { count, means } = meansOf();
    const { editor, sent } = editorOf();
    const keys = { ...DEFAULTS.keys, editor: "", earlier: "" };
    const line = new MessageLine(editor as unknown as Editor, means, keys);
    for (const key of ["\x07", "\x12", "a"]) line.handleInput(key);
    expect([count.writes, count.earlier, sent.at(-1)]).toEqual([0, 0, "a"]);
  });
});

describe("the facts that the strip shows", () => {
  const place = {
    project: "app",
    branch: "main",
    mode: "ask" as const,
    model: "work/big",
    isLocal: true,
    isBackground: false,
  };
  const theme = themeOf({ width: 120, colors: "none" });

  it("shows the facts that the file names, in the order of the file, and no others", () => {
    const line = headLine(place, theme, ["model", "project"]);
    expect(line).toContain("work/big");
    expect(line).toContain("app");
    expect(line.indexOf("work/big")).toBeLessThan(line.indexOf("app"));
    expect(line).not.toContain("main");
    expect(line).not.toContain("ask");
  });

  it("shows every fact of the line when the file names none", () => {
    expect(headLine(place, theme)).toContain("main");
  });

  it("never leaves a warning out: a model elsewhere, and no model", () => {
    const only = ["project"] as const;
    expect(headLine({ ...place, isLocal: false }, theme, only)).toContain("NOT on this computer");
    expect(headLine({ ...place, model: null }, theme, only)).toContain("no model");
    expect(headLine(place, theme, only)).not.toContain("on this computer");
  });

  it.each([
    [600_000, "again in 10 min"],
    [540_001, "again in 10 min"],
    [60_000, "again in 1 min"],
    [59_001, "again in 60 s"],
    [0, "again in 1 s"],
    [7_200_000, "again in 2 h"],
    [5_400_000, "again in 1 h 30 min"],
  ])(
    "says %i ms before the same words begin once more: %s, whatever the file names",
    (againMs, says) => {
      const spent = { turns: 1, tokens: 1, cost: 0, isCostKnown: true, isCounted: true };
      const caps = { max_tokens: 10, max_turns: 6, max_wall_ms: 60_000, max_cost_usd: 1 };
      const given = { spent, caps, elapsedMs: 0, hasPrice: false, context: null };
      const line = budgetLine({ ...given, againMs }, theme, ["turn"]);
      expect(line).toContain("turn 1 of 6");
      expect(line.endsWith(says) || line.includes(`${says} `)).toBe(true);
      expect(budgetLine(given, theme, ["turn"])).not.toContain("again");
    },
  );

  it("names the key of the person where the screen says how a task is stopped", () => {
    const given = { activity: "works", elapsedMs: 0, frame: 0, isStill: true, stopKey: "Ctrl-X" };
    expect(activityLine({ ...given, how: "here" }, theme)).toContain("Ctrl-X stops it");
    expect(activityLine({ ...given, how: "stopping" }, theme)).toContain("Ctrl-X again leaves");
    const help = helpText(100, { ...DEFAULTS.keys, cancel: "ctrl+x", changes: "ctrl+t" });
    expect(help).toMatch(/^Ctrl-X +stop the task/mu);
    expect(help).toMatch(/^Ctrl-T +open or close what was changed/mu);
    expect(help).not.toMatch(/^(Esc|Ctrl-O) /mu);
  });

  it("shows the budget facts that the file names, in its order", () => {
    const spent = { turns: 3, tokens: 12_345, cost: 0.02, isCostKnown: true, isCounted: true };
    const caps = { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 2_700_000, max_cost_usd: 1 };
    const line = budgetLine(
      { spent, caps, elapsedMs: 125_000, hasPrice: true, context: null },
      theme,
      ["turn", "tokens"],
    );
    expect(line).toContain("turn 3 of 60");
    expect(line).toContain("12.3k tokens");
    expect(line).not.toContain("$0.02");
    expect(line.indexOf("turn 3")).toBeLessThan(line.indexOf("12.3k"));
  });
});

describe("/keys", () => {
  let shop: Workshop;
  beforeAll(async () => {
    shop = await Workshop.open();
  });
  afterEach(closeReplays);
  afterAll(() => shop.close());

  it("shows the keys of the screen, and the file where they are set", async () => {
    const one = new Opened(shop);
    await one.desk.open();
    await one.desk.submit("/keys");
    const page = one.of("page").find((block) => block.title === "keys");
    expect(page?.text).toContain("Esc  stops the task");
    expect(page?.text).toContain("Ctrl-O  opens or closes what was changed");
    expect(page?.text).toContain("config/terminal.json");
    await one.desk.close(5_000);
    await one.kernel.close();
  });
});
