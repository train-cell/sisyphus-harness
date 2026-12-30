/** The question of a run on the screen: what it says, and which key counts as an answer (plan §6.2, H12, H13). */
import type { ApprovalQuestion } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { everySign } from "../../src/show/signs.ts";
import { Answering, HOLD_MS, type Key, SETTLE_MS } from "../../src/tui/answering.ts";
import { rowsOf, rowsOfAsk, type Shown, withRow } from "../../src/tui/question.ts";
import { QuestionBox } from "../../src/tui/screen/box.ts";
import { asSigns, onlyColors } from "../../src/tui/signs.ts";
import { themeOf } from "../../src/tui/theme.ts";

const press = (text: string): Key => ({ name: null, text });
const named = (name: NonNullable<Key["name"]>): Key => ({ name, text: null });

/** A person with a clock. `quietFor`: since the last key before the question. */
function asked(quietFor = 60_000, hasAlways = false) {
  let now = 1_000_000;
  const answering = new Answering({ now: () => now, lastKeyAt: now - quietFor, hasAlways });
  return {
    answering,
    wait: (ms: number) => {
      now += ms;
    },
    take: (key: Key, hasDraft = false) => answering.take(key, hasDraft),
  };
}

describe("a key at the question", () => {
  it.each([
    ["y", "yes"],
    ["Y", "yes"],
    ["1", "yes"],
    ["υ", "yes"],
    ["n", "no"],
    ["2", "no"],
    ["l", "closer"],
    ["3", "closer"],
    ["λ", "closer"],
  ])("%s means %s, when the person has had time to see it", (letter, meaning) => {
    const { answering, wait, take } = asked();
    wait(SETTLE_MS);
    if (meaning === "closer") expect(take(press(letter))).toBe("closer");
    else {
      expect(take(press(letter))).toBe("held");
      wait(HOLD_MS);
      expect(answering.held()).toBe(meaning);
    }
  });

  it.each(["a", "A", "4", "α"])("%s means always, and only where that is an answer", (letter) => {
    const { answering, wait, take } = asked(60_000, true);
    expect(take(press(letter))).toBe("early");
    wait(SETTLE_MS + 500);
    expect(take(press(letter))).toBe("held");
    wait(HOLD_MS);
    expect(answering.held()).toBe("always");
    const other = asked();
    other.wait(SETTLE_MS);
    expect(other.take(press(letter))).toBe("message");
  });

  it("that was typed before the question could be seen is no answer", () => {
    const { answering, wait, take } = asked();
    wait(SETTLE_MS - 1);
    expect(take(press("y"))).toBe("early");
    wait(HOLD_MS);
    expect(answering.held()).toBeNull();
  });

  it("of somebody who is writing goes on into the message", () => {
    const { wait, take } = asked(100);
    expect(take(press("y"))).toBe("message");
    wait(200);
    expect(take(press("n"))).toBe("message");
    // Long after the box came, but in the middle of a word.
    wait(200);
    expect(take(press("1"))).toBe("message");
  });

  it("belongs to the message as long as one is begun, until Tab brings the question to the front", () => {
    const { answering, wait, take } = asked();
    wait(10_000);
    expect(take(press("y"), true)).toBe("message");
    wait(10_000);
    expect(take(named("tab"), true)).toBe("front");
    wait(SETTLE_MS);
    expect(take(press("y"), true)).toBe("held");
    wait(HOLD_MS);
    expect(answering.held()).toBe("yes");
  });

  it("is no answer when more comes with it, as from a paste without marks", () => {
    const { answering, wait, take } = asked();
    wait(10_000);
    expect(take(press("y"))).toBe("held");
    wait(2);
    expect(take(press("e"))).toBe("message");
    expect(answering.released).toBe("y");
    wait(HOLD_MS);
    expect(answering.held()).toBeNull();
    expect(take(press("yes\n"))).toBe("message");
  });

  it("is no answer when it is Enter, and pasted text never is one", () => {
    const { answering, wait, take } = asked();
    wait(10_000);
    expect(take(named("enter"))).toBe("hint");
    expect(take(named("paste"))).toBe("message");
    wait(HOLD_MS);
    expect(answering.held()).toBeNull();
    expect(take(named("enter"), true)).toBe("message");
  });

  it("is not guessed: ν is the key of n and the first letter of ναι", () => {
    const { wait, take } = asked();
    wait(10_000);
    expect(take(press("ν"))).toBe("hint");
  });

  it("scrolls, and any other letter begins a message", () => {
    const { wait, take } = asked();
    wait(10_000);
    expect(take(named("down"))).toBe("down");
    expect(take(named("pageUp"))).toBe("pageUp");
    expect(take(named("down"), true)).toBe("message");
    expect(take(press("w"))).toBe("message");
  });
});

const question = (command: unknown, more: object = {}): ApprovalQuestion =>
  ({
    short_code: "ABCD-EFGH",
    approval: {
      approval_id: "ap-1",
      run_id: "run-1",
      kind: "run_command",
      summary: "rm -rf …",
      payload: {
        request: { command, folder: "/Users/example/έργο" },
        sandbox: { tools: ["/opt/homebrew"], path: ["/opt/homebrew"] },
        wall_ms: 90_000,
      },
      payload_sha256: "a".repeat(64),
      target: "/Users/example/έργο",
      scopes: ["fs_write", "network:example.com"],
      policy_version: "1.0.0",
      expires_at_utc: "2026-01-01T13:00:00.000Z",
      base_revision: "0123456789abcdef0123456789abcdef01234567",
      issuer: { kind: "worker", id: "run-1" },
      decision_revision: 2,
      ...more,
    },
  }) as unknown as ApprovalQuestion;

describe("the words of the question", () => {
  const now = Date.parse("2026-01-01T12:00:00.000Z");
  const textIn = (rows: ReturnType<typeof rowsOf>, name: string) =>
    rows.find((row) => row.name === name)?.text;

  it("are the whole command, folder, rights, scope, revision and end", () => {
    const long = `echo ${"α".repeat(3_000)} && rm -rf build`;
    const rows = rowsOf(question({ shell: long }), {
      reason: "the rules ask about it",
      scope: ["src", "docs"],
      now,
      isClose: false,
    });
    expect(textIn(rows, "command")).toBe(long);
    expect(textIn(rows, "folder")).toBe("/Users/example/έργο");
    expect(textIn(rows, "rights")).toBe("fs_write, network:example.com");
    expect(textIn(rows, "with")).toBe("/opt/homebrew");
    expect(textIn(rows, "at most")).toBe("1 min 30 s");
    expect(textIn(rows, "run scope")).toBe("src, docs");
    expect(textIn(rows, "revision")).toBe("2, at the commit 0123456789ab");
    expect(textIn(rows, "ends")).toMatch(/in 60 min 0 s$|in 1 h 0 min$/);
    expect(textIn(rows, "why")).toBe("the rules ask about it");
  });

  it("say that a command which lives from the network has none, in the language of the person, and only of such a one", () => {
    const context = { reason: "", scope: ["."], now, isClose: false };
    const install = { command: { shell: "npm install" } };
    const asked = (request: object, more: object = {}) =>
      question(null, {
        payload: {
          request: { permission: "process_exec", tool_class: "shell", ...request },
          ...more,
        },
      });
    expect(textIn(rowsOf(asked(install), context), "network")).toBe(
      "none, also after a yes. In your own terminal nothing holds the command back, so read it first",
    );
    expect(textIn(rowsOf(asked(install), { ...context, language: "el" }), "δίκτυο")).toBe(
      "κανένα, ούτε μετά από ναι. Στο δικό σου τερματικό τίποτα δεν κρατά την εντολή, γι' αυτό διάβασέ την πρώτα",
    );
    // A program of a server starts outside of the sandbox, and there it has one.
    for (const other of [
      asked({ command: { shell: "npm test" } }),
      asked(install, { server: { name: "x" } }),
      asked({ ...install, permission: "remote_shell", target: "box" }),
    ])
      expect(textIn(rowsOf(other, context), "network")).toBeUndefined();
    const ofHook = {
      ...{ tool: "bash", summary: "bash: npm install", reason: "", inKernel: false },
      request: { permission: "process_exec", tool_class: "shell", ...install },
    } as never;
    expect(textIn(rowsOfAsk(ofHook, ["."]), "network")).toMatch(/^none, /);
    expect(textIn(rowsOfAsk(ofHook, ["."], "el"), "δίκτυο")).toMatch(/^κανένα, /);
  });

  it("show signs that nobody would see, and never let them act", () => {
    const rows = rowsOf(question({ shell: "echo hi\u001b[2K\r\u202erm\u200b x\nls\t-l" }), {
      reason: "",
      scope: ["."],
      now,
      isClose: false,
    });
    expect(textIn(rows, "command")).toBe("echo hi␛[2K␍‹U+202E›rm‹U+200B› x␊\nls␉-l");
  });

  it("show signs that only look like a space, and pictures in their parts", () => {
    const shell = "rm\u00a0-rf ma\u200din \u3164❤\ufe0f";
    const shown = "rm‹U+00A0›-rf ma‹U+200D›in ‹U+3164›❤‹U+FE0F›";
    const context = { reason: "", scope: ["."], now, isClose: false };
    expect(textIn(rowsOf(question({ shell }), context), "command")).toBe(shown);
    const asked = { tool: "write", summary: `write ${shell}`, reason: "", request: null };
    expect(textIn(rowsOfAsk({ ...asked, inKernel: false } as never, ["."]), "what")).toBe(
      `write ${shown}`,
    );
  });

  it("have the whole record for whoever looks closer", () => {
    const context = { reason: "", scope: ["."], now, isClose: true };
    const issuer = { kind: "system", id: "system" };
    const rows = rowsOf(question({ argv: ["rm", "a b", "Ωμέγα"] }, { issuer }), context);
    expect(textIn(rows, "command")).toBe('rm "a b" Ωμέγα');
    expect(textIn(rows, "record")).toContain('"folder": "/Users/example/έργο"');
    expect(textIn(rows, "digest")).toBe("a".repeat(64));
    expect(textIn(rows, "asked by")).toBe("system");
  });

  it("have what would change above the record, and a yes counts after the whole of both", () => {
    const box = new QuestionBox({
      shown: {
        ...{ runId: "run-1", change: null, text: "the first line of the change" },
        rows: (at, isClose) =>
          rowsOf(question({ argv: ["ls"] }), { reason: "", scope: ["."], now: at, isClose }),
      },
      theme: (width) => themeOf({ width, colors: "none" }),
      // stands in: the height of a terminal, so that the box has more lines than room.
      room: () => 14,
      hasDraft: () => false,
    });
    box.render(80);
    expect(box.isRead).toBe(true);
    box.closer();
    const above = box.render(80).join("\n");
    expect(above).toContain("the first line of the change");
    expect(above.indexOf("the first line of the change")).toBeLessThan(above.indexOf("record"));
    expect(box.isRead).toBe(false);
    for (let page = 0; page < 9; page += 1) {
      box.scroll("pageDown");
      box.render(80);
    }
    expect(box.isRead).toBe(true);
  });

  it("have the whole record and the offer of the third answer once, above what would change", () => {
    const context = { reason: "", scope: ["."] };
    // stands in: the task, which hands the rows of the kernel's question to the box with the moment of now.
    const rows: Shown["rows"] = (now, isClose) =>
      rowsOf(question({ argv: ["ls"] }), { ...context, now, isClose });
    const offer = { name: "always", text: "may run ls here from now on" };
    const box = new QuestionBox({
      shown: {
        ...{ runId: "run-1", change: null, text: "the first line of the change", always: true },
        rows: withRow(rows, offer),
      },
      theme: (width) => themeOf({ width, colors: "none" }),
      // stands in: the height of a terminal in which everything has room.
      room: () => 200,
      hasDraft: () => false,
    });
    box.render(100);
    box.closer();
    const seen = box.render(100).join("\n");
    expect(seen.split(offer.text)).toHaveLength(2);
    for (const { name, text } of rows(Date.now(), true)) {
      expect(seen).toContain(name);
      if (name === "asked by" || name === "digest") expect(seen).toContain(text);
    }
    const change = seen.indexOf("the first line of the change");
    expect(seen.indexOf(offer.text)).toBeLessThan(change);
    expect(change).toBeLessThan(seen.indexOf("asked by"));
  });
});

describe("signs", () => {
  it("stand for everything that a terminal would obey", () => {
    const all = Array.from({ length: 0x20 }, (_, code) => String.fromCodePoint(code)).join("");
    const shown = asSigns(`${all}\u007f\u009b\u2028\ufeff\u{e0041}`);
    // biome-ignore lint/suspicious/noControlCharactersInRegex: only the end of a line may be left
    expect(shown.replaceAll("\n", "")).not.toMatch(/[\u0000-\u001f\u007f-\u009f\u2028\ufeff]/);
    expect(shown).toContain("␀");
    expect(shown).toContain("‹U+009B›");
    expect(asSigns("Καλημέρα, ἄνθρωπε 漢字 e\u0301")).toBe("Καλημέρα, ἄνθρωπε 漢字 e\u0301");
  });

  it("leave a text whole that needs them, and an action never", () => {
    const usual = "👨‍👩‍👧 ❤️ می‌خواهم «\u00a0oui\u00a0»";
    expect(asSigns(usual)).toBe(usual);
    expect(asSigns("ma\u200din")).toBe("ma‹U+200D›in");
    expect(everySign("❤️ «\u00a0oui")).toBe("❤‹U+FE0F› «‹U+00A0›oui");
  });

  it("stand for accents that no language writes on one letter, and leave the ones of Greek", () => {
    const greek = "ᾅ".normalize("NFD");
    const shown = asSigns(`Z${"\u0301".repeat(300)} ${greek}`);
    expect(shown).toMatch(/^Z\u0301{6}(?:‹U\+0301›){294} /);
    expect(shown.endsWith(` ${greek}`)).toBe(true);
  });

  it("leave colors in the text of a command, and nothing else that acts", () => {
    const text = "\u001b[31mred\u001b[39m \u001b[2J\u001b]0;title\u0007 a\tb\r\n";
    expect(onlyColors(text)).toBe("\u001b[31mred\u001b[39m [2J]0;title a  b\n");
  });
});
