/** The keys of vim in the line for words (f-more-2 §1), on the real editor of the screen: what each key leaves in the line, and where the cursor stands. */
import { Editor, type TUI } from "@earendil-works/pi-tui";
import { beforeEach, describe, expect, it } from "vitest";
import { type KeyMeanings, MessageLine } from "../../src/tui/screen/line.ts";

const plain = (text: string) => text;
const LOOK = {
  borderColor: plain,
  selectList: {
    ...{ selectedPrefix: plain, selectedText: plain, description: plain, scrollInfo: plain },
    noMatch: plain,
  },
};
const ESC = "\u001b";
const ENTER = "\r";

let editor: Editor;
let line: MessageLine;
let sent: string[];
let stops: number;
let isWorking: boolean;
let rewinds: number;

const open = (isVim = true) => {
  const terminal = { rows: 40, columns: 80 };
  editor = new Editor({ requestRender: () => {}, terminal } as unknown as TUI, LOOK);
  sent = [];
  editor.onSubmit = (text) => sent.push(text);
  // stands in: the screen around the line. `vim-screen.test.ts` has the whole one, and the real program in a real terminal.
  const means: KeyMeanings = {
    question: () => null,
    choice: () => null,
    isWorking: () => isWorking,
    isVim: () => isVim,
    stop: () => {
      if (isWorking) stops += 1;
      return isWorking;
    },
    queue: (text) => sent.push(`later: ${text}`),
    toggleChanges: () => {},
    leave: () => {},
    suspend: () => {},
    write: () => {},
    earlier: () => {},
    rewind: () => {
      rewinds += 1;
    },
    say: () => {},
    hold: () => {},
  };
  line = new MessageLine(editor, means);
  line.render(80);
};
beforeEach(() => {
  [stops, rewinds, isWorking] = [0, 0, false];
  open();
});

/** Each sign is a key of its own, and `<x>` a named one. */
const type = (keys: string) => {
  for (const key of keys.match(/<[a-z]+>|./gsu) ?? []) {
    const named: Record<string, string> = { "<esc>": ESC, "<enter>": ENTER, "<nl>": "\n" };
    line.handleInput(named[key] ?? key);
  }
};
/** The line with `|` before the cursor. */
const seen = () => {
  const { line: at, col } = editor.getCursor();
  return editor
    .getLines()
    .map((text, index) => (index === at ? `${text.slice(0, col)}|${text.slice(col)}` : text))
    .join("\n");
};
/** The line is typed, its cursor goes to the first sign, and then come the keys. */
const after = (text: string, keys: string) => {
  open();
  type(text.replaceAll("\n", "<nl>"));
  type("<esc>gg0");
  type(keys);
  return seen();
};
const isNormal = () => /─ normal\b/u.test(line.render(80)[0] ?? "");

describe("the modes", () => {
  it("begin with writing, and Esc goes to the commands and stops nothing", () => {
    isWorking = true;
    type("dw");
    expect([seen(), isNormal()]).toEqual(["dw|", false]);
    type("<esc>");
    expect([seen(), isNormal(), stops]).toEqual(["d|w", true, 0]);
    // The second one is what Esc always is.
    type("<esc>");
    expect(stops).toBe(1);
    type("a!");
    expect([seen(), isNormal()]).toEqual(["dw!|", false]);
  });

  it("without the setting every key is as before", () => {
    open(false);
    isWorking = true;
    type("dw<esc>");
    expect([seen(), stops, isNormal()]).toEqual(["dw|", 1, false]);
  });

  it("Enter sends from both, and the next words are written at once", () => {
    type("ένα<esc><enter>δύο<enter>");
    expect(sent).toEqual(["ένα", "δύο"]);
    expect(isNormal()).toBe(false);
  });

  it("two Esc on an empty line are still what `/rewind` offers", async () => {
    type("<esc>");
    expect(rewinds).toBe(0);
    type("<esc>");
    await new Promise((resolve) => setTimeout(resolve, 100));
    type("<esc>");
    expect(rewinds).toBe(1);
  });

  it("a command, a file or a line for the shell can begin at once in an empty line", () => {
    for (const sign of ["/", "@", "!"]) {
      open();
      type(`<esc>${sign}x`);
      expect([seen(), isNormal()]).toEqual([`${sign}x|`, false]);
    }
  });

  it("shows how much of a command is there, and Esc drops it and nothing else", () => {
    isWorking = true;
    type("ένα δύο<esc>2d");
    expect(line.render(80)[0]).toContain("─ normal 2d ─");
    type("<esc>");
    expect([stops, seen()]).toEqual([0, "ένα δύ|ο"]);
    type("x");
    expect(seen()).toBe("ένα δ|ύ");
  });

  it("a line that is gone begins with writing: with Tab for later, with Ctrl-C, and when a list of names is open Esc closes it first", async () => {
    isWorking = true;
    type("για μετά<esc>");
    line.handleInput("\t");
    expect([sent, isNormal()]).toEqual([["later: για μετά"], false]);
    isWorking = false;
    type("άλλο<esc>");
    line.handleInput("\t");
    expect([seen(), isNormal()]).toEqual(["άλλ|ο", true]);
    line.handleInput("\u0003");
    expect([seen(), isNormal()]).toEqual(["|", false]);
    editor.setAutocompleteProvider({
      getSuggestions: async () => ({ items: [{ value: "/mode", label: "/mode" }], prefix: "/" }),
      applyCompletion: (lines, cursorLine, cursorCol) => ({ lines, cursorLine, cursorCol }),
    });
    type("/");
    for (let left = 50; left > 0 && !editor.isShowingAutocomplete(); left -= 1)
      await new Promise((resolve) => setTimeout(resolve, 20));
    expect(editor.isShowingAutocomplete()).toBe(true);
    type("<esc>");
    expect([editor.isShowingAutocomplete(), isNormal()]).toEqual([false, false]);
    type("<esc>");
    expect(isNormal()).toBe(true);
  });

  it("the other keys of the editor still work, and Backspace and the blank only move", () => {
    type("abc<esc>");
    line.handleInput("\u007f");
    expect(seen()).toBe("a|bc");
    line.handleInput("\u001b[D");
    expect(seen()).toBe("|abc");
    type(" ");
    expect(seen()).toBe("a|bc");
    // Behind the last sign no command has anything under it.
    line.handleInput("\u0005");
    expect(seen()).toBe("ab|c");
  });

  it("no number makes a line that fills the memory", () => {
    type("a<esc>x99999999999p");
    expect(editor.getText()).toHaveLength(999);
  });

  it("what is pasted goes in as it is, and is no command", () => {
    type("ab<esc>");
    line.handleInput(`${ESC}[200~dd${ESC}[201~`);
    expect(editor.getText()).toBe("addb");
  });
});

describe("moving", () => {
  it.each([
    ["ένα δύο", "l", "έ|να δύο"],
    ["ένα δύο", "3lh", "έν|α δύο"],
    ["ένα δύο", "$", "ένα δύ|ο"],
    ["ένα δύο", "$l", "ένα δύ|ο"],
    ["ένα δύο", "$0", "|ένα δύο"],
    ["  a b", "$^", "  |a b"],
    ["one two.three four", "w", "one |two.three four"],
    ["one two.three four", "ww", "one two|.three four"],
    ["one two.three four", "2W", "one two.three |four"],
    ["one two.three four", "$b", "one two.three |four"],
    ["one two.three four", "$bb", "one two.|three four"],
    ["one two.three four", "$2B", "one |two.three four"],
    ["one two.three four", "e", "on|e two.three four"],
    ["one two.three four", "2E", "one two.thre|e four"],
    ["a(b)c(d)", "f(", "a|(b)c(d)"],
    ["a(b)c(d)", "2f(", "a(b)c|(d)"],
    ["a(b)c(d)", "f(;", "a(b)c|(d)"],
    ["a(b)c(d)", "f(;,", "a|(b)c(d)"],
    ["a(b)c(d)", "t)", "a(|b)c(d)"],
    ["a(b)c(d)", "t);", "a(b)c(|d)"],
    ["a(b)c(d)", "$F(", "a(b)c|(d)"],
    ["a(b)c(d)", "$T(", "a(b)c(|d)"],
    ["a(b)c(d)", "fz", "|a(b)c(d)"],
    ["one\ntwo\nthree", "j", "one\n|two\nthree"],
    ["one\ntwo\nthree", "lljj", "one\ntwo\nth|ree"],
    ["one\ntwo\nthree", "G", "one\ntwo\n|three"],
    ["one\ntwo\nthree", "Ggg", "|one\ntwo\nthree"],
    ["one\ntwo\nthree", "Gk", "one\n|two\nthree"],
    ["one\n\ntwo", "w", "one\n|\ntwo"],
    ["one\n\ntwo", "ww", "one\n\n|two"],
    ["one\n\ntwo", "Gb", "one\n|\ntwo"],
    ["👩‍👩‍👧 ά b", "l", "👩‍👩‍👧| ά b"],
  ])("%j, %s: %j", (text, keys, expected) => {
    expect(after(text, keys)).toBe(expected);
  });

  it("k in the first line brings what was sent before, and j what came after it", () => {
    editor.addToHistory("πρώτο");
    editor.addToHistory("δεύτερο");
    type("<esc>k");
    expect(editor.getText()).toBe("δεύτερο");
    type("k");
    expect(editor.getText()).toBe("πρώτο");
    type("j");
    expect(editor.getText()).toBe("δεύτερο");
  });
});

describe("changing", () => {
  it.each([
    ["ένα δύο", "x", "|να δύο"],
    ["ένα δύο", "3x", "| δύο"],
    ["ένα δύο", "$x", "ένα δ|ύ"],
    ["ένα δύο", "$X", "ένα δ|ο"],
    ["ένα δύο τρία", "dw", "|δύο τρία"],
    ["ένα δύο τρία", "2dw", "|τρία"],
    ["ένα δύο τρία", "d2w", "|τρία"],
    ["ένα δύο τρία", "$db", "ένα δύο |α"],
    ["ένα δύο τρία", "wD", "ένα| "],
    ["ένα δύο τρία", "wd$", "ένα| "],
    ["ένα δύο τρία", "wd0", "|δύο τρία"],
    ["ένα δύο τρία", "de", "| δύο τρία"],
    ["ένα\nδύο", "dw", "|\nδύο"],
    ["a(b, c)d", "dt(", "|(b, c)d"],
    ["a(b, c)d", "df(", "|b, c)d"],
    ["a(b, c)d", "3ldi(", "a(|)d"],
    ["a(b, c)d", "3lda(", "a|d"],
    ["f(g(x), [y])", "5ldib", "f(g(|), [y])"],
    ["f(g(x), [y])", "9ldi[", "f(g(x), [|])"],
    ['say "one two" now', 'di"', 'say "|" now'],
    ['say "one two" now', '6lda"', "say |now"],
    ["ένα δύο τρία", "wdiw", "ένα | τρία"],
    ["ένα δύο τρία", "wdaw", "ένα |τρία"],
    ["ένα δύο", "wdaw", "έν|α"],
    ["one.two three", "daW", "|three"],
    ["one\ntwo\nthree", "dd", "|two\nthree"],
    ["one\ntwo\nthree", "jdd", "one\n|three"],
    ["one\ntwo\nthree", "Gdd", "one\n|two"],
    ["one\ntwo\nthree", "2dd", "|three"],
    ["one\ntwo\nthree", "dj", "|three"],
    ["one\ntwo\nthree", "Gdk", "|one"],
    ["one\ntwo\nthree", "dG", "|"],
    ["one\ntwo\nthree", "Gdgg", "|"],
    ["one", "dd", "|"],
    ["one\ntwo", "jdj", "one\n|two"],
    ["one\ntwo", "dk", "|one\ntwo"],
    ["one\ntwo", "J", "one| two"],
    ["one\n   two\nx", "3J", "one two| x"],
    ["abc", "rz", "|zbc"],
    ["abc", "2rz", "z|zc"],
    ["abc", "5rz", "|abc"],
    ["aBc", "3~", "Ab|C"],
    ["one two", "ywP", "one| one two"],
    ["one two", "ywwP", "one one| two"],
    ["ab", "xp", "b|a"],
    ["ab", "x3p", "baa|a"],
    ["one\ntwo", "yyp", "one\n|one\ntwo"],
    ["one\ntwo", "yyjp", "one\ntwo\n|one"],
    ["one\ntwo", "ddp", "two\n|one"],
    ["one\ntwo", "jyyggP", "|two\none\ntwo"],
    ["one two", "wyiw0P", "tw|oone two"],
    ["one two", "p", "|one two"],
  ])("%j, %s: %j", (text, keys, expected) => {
    expect(after(text, keys)).toBe(expected);
    expect(isNormal()).toBe(true);
  });

  it.each([
    ["ένα δύο", "cwΧ", "Χ| δύο"],
    ["ένα δύο τρία", "2cwΧ", "Χ| τρία"],
    ["ένα δύο", "wCΧ", "ένα Χ|"],
    ["ένα δύο", "sΧ", "Χ|να δύο"],
    ["ένα\nδύο", "SΧ", "Χ|\nδύο"],
    ["ένα\nδύο", "jccΧ", "ένα\nΧ|"],
    ["ένα δύο", "wiΧ", "ένα Χ|δύο"],
    ["ένα δύο", "waΧ", "ένα δΧ|ύο"],
    ["  ένα", "$IΧ", "  Χ|ένα"],
    ["ένα δύο", "AΧ", "ένα δύοΧ|"],
    ["ένα\nδύο", "oΧ", "ένα\nΧ|\nδύο"],
    ["ένα\nδύο", "jOΧ", "ένα\nΧ|\nδύο"],
    ['say "one"', 'ci"Χ', 'say "Χ|"'],
  ])("%j, %s: %j, and writing goes on", (text, keys, expected) => {
    expect(after(text, keys)).toBe(expected);
    expect(isNormal()).toBe(false);
  });

  it("u takes back one change after the other, whatever it was, and then what was typed", () => {
    expect(after("one two\nthree four", "dwjdd")).toBe("|two");
    type("u");
    expect(editor.getText()).toBe("two\nthree four");
    type("u");
    expect(editor.getText()).toBe("one two\nthree four");
    type("ggcwnew words<esc>");
    expect(editor.getText()).toBe("new words two\nthree four");
    type("u");
    expect(editor.getText()).toBe("one two\nthree four");
    type("ddggp2u");
    expect(editor.getText()).toBe("one two\nthree four");
  });

  it("the letters of a Greek keyboard are the keys at their places, and a sign to look for is what it is", () => {
    expect(after("ένα δύο τρία", "δς")).toBe("|δύο τρία");
    expect(after("ένα δύο τρία", "ςΔ")).toBe("ένα| ");
    expect(after("ένα δύο τρία", "φδχ")).toBe("ένα |ύο τρία");
    expect(after("ένα δύο", "ψςΧ")).toBe("Χ| δύο");
    expect(isNormal()).toBe(false);
  });
});

describe("what was pasted", () => {
  const long = Array.from({ length: 30 }, (_, at) => `line ${at}`).join("\n");
  const paste = (text: string) => line.handleInput(`${ESC}[200~${text}${ESC}[201~`);

  it("is one sign for every command, and what is around it can change without losing it", () => {
    type("one ");
    paste(long);
    type(" two");
    expect(editor.getText()).toMatch(/^one \[paste #1 \+30 lines\] two$/u);
    type("<esc>0dwAx<esc>");
    expect(editor.getExpandedText()).toBe(`${long} twox`);
    type("0x");
    expect(editor.getText()).toBe("| twox".replace("|", ""));
    type("u");
    expect(editor.getExpandedText()).toBe(`${long} twox`);
  });

  it("is one sign also when it is a picture, so that no half of its mark is left, and can be put elsewhere", () => {
    const mark = "[picture 1: 40 × 30]";
    expect(after(`a ${mark} b`, "wx")).toBe("a | b");
    expect(after(`a ${mark} b`, "wlX")).toBe("a | b");
    expect(after(`a ${mark} b`, "wdw")).toBe("a |b");
    expect(after(`a ${mark} b`, "wdwp")).toBe(`a b${mark}| `);
    expect(after(`a ${mark} b`, "wr.")).toBe("a |. b");
    expect(after(`a ${mark} b`, "w~")).toBe(`a |${mark} b`);
    expect(after(`a ${mark} b`, "wdi[")).toBe(`a |${mark} b`);
  });

  it("is no bracket and has no letters for a command", () => {
    type("[a ");
    paste(long);
    type(" b]<esc>0fbdi[");
    expect(editor.getText()).toBe("[]");
    type("u0lll~");
    expect(editor.getExpandedText()).toBe(`[a ${long} b]`);
    type("0f#");
    expect(seen().startsWith("|[a ")).toBe(true);
    // On the mark itself the brackets are those around it.
    type("llldi[");
    expect(editor.getText()).toBe("[]");
  });

  it("and u takes away what was pasted while the keys were commands", () => {
    type("ab<esc>");
    paste("cd");
    expect(editor.getText()).toBe("acdb");
    type("xu");
    expect(editor.getText()).toBe("acdb");
    type("u");
    expect(editor.getText()).toBe("ab");
  });

  it("is not put back as the mark that stood for it", () => {
    paste(long);
    type(" two<esc>ddp");
    expect(editor.getText()).toBe("");
    type("u");
    expect(editor.getExpandedText()).toBe(`${long} two`);
  });
});
