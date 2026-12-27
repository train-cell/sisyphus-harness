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
import { DEFAULTS, readTerminalSettings } from "../../src/tui/settings.ts";
import { budgetLine, headLine } from "../../src/tui/strip.ts";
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
    });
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

  it("refuses a key that a terminal cannot send", async () => {
    await refused({ keys: { cancel: "ctrl+nope" } }, '"ctrl+nope" is no key');
  });

  it("refuses ctrl+c for any act: it always ends the program", async () => {
    await refused({ keys: { cancel: "ctrl+c" } }, "ctrl+c");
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
    const count = { stops: 0, suspends: 0, changes: 0, leaves: 0 };
    const means = {
      question: () => null,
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

  it("keeps the keys that the program has when the file sets none", () => {
    const { count, means } = meansOf();
    const { editor } = editorOf();
    const line = new MessageLine(editor as unknown as Editor, means);
    line.handleInput("\x1b");
    expect(count.stops).toBe(1);
    line.handleInput("\x0f");
    expect(count.changes).toBe(1);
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

  it("shows the budget facts that the file names, in its order", () => {
    const spent = { turns: 3, tokens: 12_345, cost: 0.02, isCostKnown: true, isCounted: true };
    const caps = { max_tokens: 1_000_000, max_turns: 60, max_wall_ms: 2_700_000, max_cost_usd: 1 };
    const line = budgetLine(
      { spent, caps, elapsedMs: 125_000, isLocal: false, context: null },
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
    expect(page?.text).toContain("escape");
    expect(page?.text).toContain("config/terminal.json");
    await one.desk.close(5_000);
    await one.kernel.close();
  });
});
