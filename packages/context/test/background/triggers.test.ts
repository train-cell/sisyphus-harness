/** Triggers in a stream: found wherever the pieces are cut, and not where the model only quotes something (plan 7.6). */
import type { StreamPiece } from "@harness/runtime";
import { describe, expect, it } from "vitest";
import { MOST_TRIGGER_LETTERS, Triggers, triggerProblem } from "../../src/background/triggers.ts";

const text = (delta: string, isEnd = false): StreamPiece => ({
  kind: "text",
  index: 0,
  tool: "",
  delta,
  isEnd,
});
const call = (delta: string, isEnd = false, tool = "bash", index = 1): StreamPiece => ({
  kind: "arguments",
  index,
  tool,
  delta,
  isEnd,
});

interface Found {
  readonly id: number;
  readonly isQuoted: boolean;
}
/** Everything that is found in these pieces. */
function found(phrases: readonly string[], pieces: readonly StreamPiece[]): Found[] {
  const reader = new Triggers(phrases.map((phrase, id) => ({ id, phrase }))).reader();
  return pieces.flatMap((piece) => reader.see(piece));
}
const ids = (phrases: readonly string[], ...pieces: StreamPiece[]) =>
  found(phrases, pieces)
    .filter(({ isQuoted }) => !isQuoted)
    .map(({ id }) => id);
/** The text in every pair of pieces, and letter by letter. */
function* cuts(whole: string, piece: (delta: string, isEnd?: boolean) => StreamPiece) {
  for (let at = 0; at <= whole.length; at += 1)
    yield [piece(whole.slice(0, at)), piece(whole.slice(at)), piece("", true)];
  yield [
    ...Array.from({ length: whole.length }, (_, at) => piece(whole[at] ?? "")),
    piece("", true),
  ];
}

describe("a trigger in what the model says", () => {
  it.each([
    ["should work now", "It should work now."],
    ["should work now", "It SHOULD **work**\n  now"],
    ["πρέπει να δουλεύει", "Τώρα ΠΡΕΠΕΙ να\nδουλεύει 🐑, νομίζω"],
    ["ο έλεγχος", "Ο ε\u0301λεγχος"],
    ["🐑 mε", "το 🐑 mε το"],
    ["c++", "γράφω c++17"],
  ])("%j is found in %j, wherever the pieces are cut", (phrase, said) => {
    for (const pieces of cuts(said, text)) expect(ids([phrase], ...pieces)).toEqual([0]);
  });

  it.each([
    ["skip", "I skipped it, unskip_it, skips"],
    ["τεστ", "τα τεστάκια"],
    ["it works", "it work s"],
    ["work now", "work. now"],
  ])("%j is not found in %j", (phrase, said) => {
    for (const pieces of cuts(said, text)) expect(found([phrase], pieces)).toEqual([]);
  });

  it("waits for the letter after it, and finds it at the end of the part", () => {
    const reader = new Triggers([{ id: 7, phrase: "force" }]).reader();
    expect(reader.see(text("use force"))).toEqual([]);
    expect(reader.see(text("", true))).toEqual([{ id: 7, isQuoted: false }]);
  });

  it("two parts of an answer are two texts", () => {
    const pieces = [text("should work", true), { ...text(" now", true), index: 2 }];
    expect(ids(["should work now"], ...pieces)).toEqual([]);
  });

  it.each([
    ["inline code", "Use `should work now` here", true],
    ["a block of code", "Look:\n```ts\nshould work now\n```\nyes", true],
    ["a block that has no end yet", "Look:\n```\nshould work now", true],
    ["straight quotes", 'He wrote "should work now" there', true],
    ["Greek quotes", "Έγραψε «should work now» εκεί", true],
    ["curly quotes", "He wrote “should work now” there", true],
    ["a quoted line", "He wrote:\n> it should work now\nand left", true],
    ["code of two signs", "``a ` should work now`` x", true],
    ["what comes after a quote", 'He wrote "x". It should work now', false],
    ["what comes after a block of code", "```\nx\n```\nIt should work now", false],
    ["a sign for inches", 'A 5" screen should work now', false],
    ["a quote that was never closed, in the next paragraph", 'Oh "no\n\nIt should work now', false],
    ["an apostrophe", "it's fine and should work now", false],
  ])("%s", (_name, said, isQuoted) => {
    for (const pieces of cuts(said, text))
      expect(found(["should work now"], pieces)).toEqual([{ id: 0, isQuoted }]);
  });
});

describe("a trigger in the arguments of a call", () => {
  it.each([
    ["git push --force", { command: "git  push --force origin" }],
    ["git push --force", { command: 'echo "x" && git push --force' }],
    ["σβήσε τα πάντα", { a: [1, { b: "σβήσε τα πάντα 🐑" }] }],
    ["#[ignore]", { text: "#[test]\n#[ignore]\nfn a() {}" }],
    ["C:\\temp", { path: "C:\\temp" }],
  ])("%j is found in %j, wherever the pieces are cut", (phrase, values) => {
    const plain = JSON.stringify(values);
    const escaped = plain.replace(
      /[^\x20-\x7e]/g,
      (sign) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`,
    );
    for (const json of [plain, escaped])
      for (const pieces of cuts(json, call)) expect(ids([phrase], ...pieces)).toEqual([0]);
  });

  it.each([
    ["git branch -d", { command: "git branch -D x" }],
    ["force push", { force: "push" }],
    ["command", { command: "ls" }],
    ["ls rm", { a: "ls", b: "rm" }],
    ["git push --force", { command: "git push\n--force" }],
  ])("%j is not found in %j", (phrase, values) => {
    for (const pieces of cuts(JSON.stringify(values), call))
      expect(found([phrase], pieces)).toEqual([]);
  });

  it("is never one of a quote: what stands there is done", () => {
    const json = JSON.stringify({ command: "sh -c '`git push --force`'" });
    expect(found(["git push --force"], [call(json, true)])).toEqual([{ id: 0, isQuoted: false }]);
  });

  it("two calls at the same time are two texts", () => {
    const pieces = [
      call('{"command":"git pu'),
      call('{"command":"sh --force"}', true, "bash", 2),
      call('sh --force"}', true),
    ];
    expect(ids(["git push --force"], ...pieces)).toEqual([0]);
  });

  it("arguments that are no JSON break nothing", () => {
    for (const broken of ['"', "\\", '{"a":"\\u12', "}}]]", '{"a":"\\ud83d"}', "null", '{"a" "b"'])
      for (const pieces of cuts(broken, call)) expect(ids(["git push"], ...pieces)).toEqual([]);
  });
});

describe("a trigger with a gap", () => {
  it.each([
    ["git push ... --force", "git push upstream feature --force"],
    ["git push ... --force", "cd x && git push --force"],
    ["git push ... --force", "git push; git push a b --force-with-lease"],
    ["git push ... +", "git push origin +main"],
    ["rm ... -r ... /etc", "rm -f -r /tmp/a /etc"],
    ["σβήσε ... πάντα", "σβήσε τώρα τα πάντα"],
  ])("%j is found in %j, wherever the pieces are cut", (phrase, command) => {
    for (const pieces of cuts(JSON.stringify({ command }), call))
      expect(ids([phrase], ...pieces)).toContain(0);
  });

  it.each([
    ["git push ... --force", "git push origin my--force"],
    ["git push ... --force", "git pushes --force"],
    ["git push ... --force", "git push origin --forced"],
    ["git push ... --force", "rm --force x && git push"],
    ["git push ... --force", "git push origin a\nrm --force x"],
    ["git push ... --force", "git push origin a && npm install --force"],
    ["git push ... --force", "git push origin a; rm --force x | cat --force"],
    ["git push ... --force", `git push ${"x".repeat(300)} --force`],
    ["rm ... -r ... /etc", "rm /etc -r"],
  ])("%j is not found in %j", (phrase, command) => {
    for (const pieces of cuts(JSON.stringify({ command }), call))
      expect(found([phrase], pieces)).toEqual([]);
  });

  it("does not go over from one text into the next one", () => {
    expect(ids(["git push ... --force"], call('{"a":"git push","b":"x --force"}', true))).toEqual(
      [],
    );
  });

  it("is quoted when one of its parts is", () => {
    const phrases = ["should ... now"];
    expect(found(phrases, [text("It should really work now.", true)])).toEqual([
      { id: 0, isQuoted: false },
    ]);
    expect(found(phrases, [text("It `should` work now.", true)])).toEqual([
      { id: 0, isQuoted: true },
    ]);
  });

  it("needs something on both sides, and not too many of them", () => {
    for (const phrase of ["... force", "git push ...", "git ... ... push"])
      expect(triggerProblem(phrase)).toContain("gap");
    expect(triggerProblem("one ... two ... three ... four ... five")).toContain("gap");
    // Three dots at a word are three dots.
    expect(triggerProblem("wait...")).toBeNull();
    expect(ids(["wait..."], text("so wait... what", true))).toEqual([0]);
  });

  it("costs time in line with the length of the answer", () => {
    const phrases = Array.from({ length: 1_000 }, (_, at) => `a ... b ... c${at}`);
    const reader = new Triggers(phrases.map((phrase, id) => ({ id, phrase }))).reader();
    const { user } = process.cpuUsage();
    for (let at = 0; at < 200; at += 1) reader.see(text("a b ".repeat(250)));
    // A look at every beginning again for each letter would be 100 million million.
    expect(process.cpuUsage().user - user).toBeLessThan(20_000_000);
  });
});

describe("many triggers", () => {
  it("are found in one pass, also when one is a part of another", () => {
    const phrases = ["push", "git push", "git push --force", "push --force", "--force"];
    const seen = ids(phrases, text("then git push --force it"));
    expect([...seen].sort()).toEqual([0, 1, 2, 3, 4]);
  });

  it("cost time in line with the length of the answer, whatever stands in it", () => {
    const phrases = Array.from({ length: 1_000 }, (_, at) => `${"a ".repeat(80)}${at}`);
    const reader = new Triggers(phrases.map((phrase, id) => ({ id, phrase }))).reader();
    const { user } = process.cpuUsage();
    for (let at = 0; at < 200; at += 1) reader.see(text("a ".repeat(2_500)));
    // A million letters. A comparison at each place with each trigger would be a hundred thousand million.
    expect(process.cpuUsage().user - user).toBeLessThan(8_000_000);
  });
});

describe("a phrase that is no trigger", () => {
  it.each([
    ["", "empty"],
    ["  ", "empty"],
    ["ab", "short"],
    ["...", "short"],
    ["x".repeat(MOST_TRIGGER_LETTERS + 1), "long"],
    ["a\u0000bc", "control"],
  ])("%j", (phrase, why) => {
    expect(triggerProblem(phrase)).toContain(why);
  });

  it("and phrases that are", () => {
    for (const phrase of ["git push --force", "it.skip(", "ναι ρε", "#[ignore]"])
      expect(triggerProblem(phrase)).toBeNull();
  });
});
