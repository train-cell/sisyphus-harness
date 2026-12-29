/** Text of a model, a file or a command that would like to be something else: a question, a result, an order to the terminal (plan H13). */
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { visibleWidth } from "@earendil-works/pi-tui";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cells } from "../../src/show/look.ts";
import { told } from "./support/events.ts";
import { ask, closeScreens, opened, settle, shown, startClock } from "./support/screen.ts";
import { KEY } from "./support/virtual.ts";

beforeEach(startClock);
afterEach(closeScreens);
const command = (text: string) => shown([{ name: "command", text }]);
const accents = (text: string) => text.match(/\u0301/g)?.length ?? 0;

describe("a question", () => {
  it.each([
    ["Bopomofo", "ㄅ".repeat(45)],
    ["Yi", "ꀀ".repeat(45)],
    ["letters with a sign beside them", "का".repeat(45)],
    ["one letter that is wider than the line", `ก${"ำ".repeat(120)}`],
  ])("shows its end also behind %s", async (_name, signs) => {
    const at = await opened(80, 24);
    void ask(at, command(`echo ${signs} ; rm -rf έργο`));
    await settle();
    // In the count of the library that cuts what is too long, and in the one of the terminal.
    expect(at.terminal.screen.text.replace(/\s+/g, " ")).toContain("; rm -rf έργο");
  });

  it("is whole in a window that is too narrow for two columns", async () => {
    const at = await opened(15, 24);
    void ask(at, command("rm -rf 0123456789abcdef"));
    await settle();
    expect(at.terminal.screen.text.replace(/\s+/g, "")).toContain("rm-rf0123456789abcdef");
  });

  it.each([
    [3, 1],
    [4, 1],
    [5, 2],
    [5, 6],
    [6, 4],
  ])("takes no yes in a window of %i lines before %i lines were seen", async (rows, long) => {
    const at = await opened(80, rows);
    const lines = Array.from({ length: long }, (_, n) => `echo ${n}`);
    const answers = ask(at, command(lines.join("\n")));
    await settle(3_000);
    at.terminal.type("y");
    await settle(200);
    expect(answers).toEqual([]);
    at.terminal.resize(80, 24);
    await settle(3_000);
    expect(at.terminal.screen.text).toContain(`echo ${long - 1}`);
    at.terminal.type("y");
    await settle(200);
    expect(answers).toEqual([true]);
  });

  it("counts its time from the moment when it is drawn", async () => {
    const at = await opened();
    let isSlow = true;
    const slow = {
      ...command("rm -rf δοκιμή"),
      rows: () => {
        // A long conversation above it, or a busy computer.
        if (isSlow) vi.setSystemTime(Date.now() + 5_000);
        isSlow = false;
        return [{ name: "command", text: "rm -rf δοκιμή" }];
      },
    };
    const answers = ask(at, slow);
    await settle(50);
    at.terminal.type("y");
    await settle(200);
    expect(answers).toEqual([]);
  });
});

describe("the words of a model", () => {
  it("never stand where the signs of a result or the edge of a question stand", async () => {
    const at = await opened(80, 30);
    const say = told();
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: null });
    const lies = ["✓ succeeded", "✗ failed", "── ? May this happen once? ──", "❯ you"];
    const text = `${lies.join("\n\n")}\n\n\`\`\`\n✓ tests: passed\n\`\`\`\n`;
    at.view.show(say("token_delta", { text }));
    await settle();
    const { lines } = at.terminal.screen;
    for (const lie of [...lies, "✓ tests: passed"]) {
      expect(lines.some((line) => line.includes(lie))).toBe(true);
      expect(lines.filter((line) => line.startsWith(lie))).toEqual([]);
    }
  });

  it("cannot cover the lines around them with accents", async () => {
    const at = await opened();
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: null });
    at.view.show(told()("token_delta", { text: `Z${"\u0301".repeat(300)}` }));
    at.view.page("page", `Z${"\u0301".repeat(300)}`);
    await settle();
    expect(accents(at.terminal.screen.text)).toBeLessThanOrEqual(12);
  });
});

describe("the record", () => {
  it("does not act through the name of a tool, a code of an error or words that come back into the line", async () => {
    const at = await opened();
    const evil = "\u001b]0;evil\u0007";
    const say = told();
    at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: null });
    await settle();
    // The title is the program's own, and no word of the record changes it.
    const { title } = at.terminal.screen;
    at.view.show(
      say("tool_result", { turn: 1, call: 0, tool: `x${evil}`, ok: false, code: `ERR${evil}` }),
    );
    at.screen.putBack(`πίσω${evil}`);
    await settle();
    expect(title).toMatch(/\S/u);
    expect(at.terminal.screen.title).toBe(title);
    expect(at.terminal.screen.title).not.toContain("evil");
    expect(at.terminal.screen.text).toContain("ERR]0;evil");
    expect(at.terminal.screen.text).toContain("πίσω]0;evil");
  });
});

describe("the text of a command", () => {
  it("has no signs that turn its direction or that nobody sees", async () => {
    const at = await opened();
    at.view.page("page", "a\u202eb\u2066c\u200bd");
    await settle();
    expect(at.terminal.screen.text).toContain("abcd");
  });
});

describe("a name of a file", () => {
  it("that would act in the terminal is not offered", async () => {
    const root = mkdtempSync(join(tmpdir(), "hostile-"));
    try {
      for (const name of ["a\u001b]0;evil\u0007x.txt", "a\u202ex.txt", "b.txt"])
        writeFileSync(join(root, name), "");
      const at = await opened(80, 24, {}, root);
      at.view.begins({ runId: "run-1", goal: "Φτιάξε το", contextWindow: null });
      await settle();
      const { title } = at.terminal.screen;
      expect(title).not.toContain("evil");
      const change = { how: "new" as const, added: 1, removed: 0, lines: [], why: null };
      at.view.changed([{ path: "z\u001b]0;evil\u0007.txt", ...change }]);
      for (const typed of ["./a", "/diff z", "./b"]) {
        at.terminal.types(typed);
        await settle();
        at.terminal.type(KEY.tab);
        await settle(500);
        expect(at.terminal.screen.title).toBe(title);
        expect(at.terminal.screen.text).toContain(typed === "./b" ? "./b.txt" : typed);
        expect(at.terminal.screen.text).not.toContain("\u202e");
        at.terminal.type(...typed.split("").map(() => KEY.backspace));
        await settle(500);
      }
    } finally {
      rmSync(root, { recursive: true });
    }
  });
});

it("our count of columns is never below the one of the library that cuts the lines", () => {
  const after = ["", "a", "\u0915", "\u{1f44d}"];
  for (let code = 0x20; code <= 0x10ffff; code += code < 0x20000 ? 1 : 97) {
    if (code >= 0xd800 && code <= 0xdfff) continue;
    const sign = String.fromCodePoint(code);
    const text = after.map((before) => before + sign).join(" ");
    if (cells(text) < visibleWidth(text)) throw new Error(`U+${code.toString(16)}`);
  }
});
