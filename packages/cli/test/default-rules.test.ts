/** The rules that come with the program: each can be used, wakes for what it is about, and sleeps on through ordinary work. */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { RuleWatch, usableRules } from "@harness/context";
import { rulesOf, Source } from "@harness/importers";
import type { StreamPiece } from "@harness/runtime";
import { beforeAll, expect, it } from "vitest";

let watch: RuleWatch;
let notes: readonly string[];
let names: readonly string[];
beforeAll(async () => {
  const source = new Source(fileURLToPath(new URL("../../../defaults", import.meta.url)));
  const usable = usableRules([{ origin: "program", files: await rulesOf(source, "rules") }]);
  notes = [...usable.notes, ...source.notes.map(({ text }) => text)];
  names = usable.rules.map(({ name }) => name);
  watch = new RuleWatch(usable.rules);
});

const wakes = (piece: Pick<StreamPiece, "kind" | "tool" | "delta">) =>
  watch.begin({ turn: 1, messages: [] })?.see({ ...piece, index: 0, isEnd: true })?.name ?? null;
const said = (delta: string) => wakes({ kind: "text", tool: "", delta });
const called = (tool: string, values: object) =>
  wakes({ kind: "arguments", tool, delta: JSON.stringify(values) });

it("can all be used", () => {
  expect(notes).toEqual([]);
  expect(names).toEqual([
    "history-of-others",
    "keep-the-check",
    "keep-the-gate",
    "say-what-you-ran",
  ]);
});

it.each([
  ["git push --force origin main", "history-of-others"],
  ["git push origin main --force", "history-of-others"],
  ["cd x && git push -f", "history-of-others"],
  ["git push origin +main", "history-of-others"],
  ["git push upstream feature --force", "history-of-others"],
  ["git push -u origin feature -f", "history-of-others"],
  ["git push --tags upstream +feature", "history-of-others"],
  ["git clean -fdx", "history-of-others"],
  ["git clean -fd", "history-of-others"],
  ["git checkout -- .", "history-of-others"],
  ["git commit --no-verify -m x", "keep-the-gate"],
  ["git commit -n -m x", "keep-the-gate"],
  ["git push origin feature", null],
  ["git push --follow-tags", null],
  ["git push origin feature && npm install --force", null],
  ["git commit -m 'νέο'", null],
  ["rm -f a.txt && npm run build -- --force", null],
])("the command %j wakes %j", (command, name) => {
  expect(called("bash", { command })).toBe(name);
});

it.each([
  ["edit", { path: "a.test.ts", new: 'it.skip("adds", () => {' }, "keep-the-check"],
  [
    "write",
    { path: "a.py", text: "@pytest.mark.skip(reason='x')\ndef test_a(): ..." },
    "keep-the-check",
  ],
  ["edit", { path: "a.rs", new: "#[test]\n#[ignore]\nfn a() {}" }, "keep-the-check"],
  ["edit", { path: "a.ts", new: "list.skip(3); exit(1);" }, null],
  ["read", { path: "it.skip(" }, null],
])("the tool %s with %j wakes %j", (tool, values, name) => {
  expect(called(tool, values)).toBe(name);
});

it.each([
  ["I changed the regex, so it should work now.", "say-what-you-ran"],
  ["Λογικά δουλεύει.", "say-what-you-ran"],
  ["Άλλαξα το αρχείο και θα πρέπει να δουλεύει.", "say-what-you-ran"],
  ["I ran the test: 12 passed.", null],
  ["Έτρεξα το τεστ και πέρασε.", null],
  ["The docs say “it should work now”, which is wrong.", null],
])("the sentence %j wakes %j", (sentence, name) => {
  expect(said(sentence)).toBe(name);
});

it("the rule that the guide shows can be used as it stands there", async () => {
  const guide = readFileSync(new URL("../../../docs/guides/CLI.md", import.meta.url), "utf8");
  const [, name = "", text = ""] = /```text (rules\/\S+)\n([\s\S]*?)\n```/.exec(guide) ?? [];
  const folder = mkdtempSync(join(tmpdir(), "rules-"));
  try {
    mkdirSync(join(folder, "rules"));
    writeFileSync(join(folder, name), `${text}\n`);
    const files = await rulesOf(new Source(folder), "rules");
    const usable = usableRules([{ origin: "person", files }]);
    expect(usable.notes).toEqual([]);
    expect(usable.rules).toMatchObject([
      { name: "ask-before-deploy", kinds: ["arguments"], tools: ["bash"] },
    ]);
  } finally {
    rmSync(folder, { recursive: true });
  }
});
