/** `config/external.json` and `--give` (plan §8.6), without a kernel: what counts, and that everything else switches nothing on. */
import {
  chmodSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { NewCard } from "@harness/orchestrator";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { externalIn, readExternal, writeExternal } from "../src/team/external-file.ts";
import { givenOut } from "../src/team/give.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "σπίτι-"));
  mkdirSync(join(home, "config"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));
const place = () => join(home, "config", "external.json");
const CLAUDE = { program: "/opt/εργαλεία/claude", minutes: 20, agreed: "2026-12-24" };
const file = (claude: object) => JSON.stringify({ workers: { claude } });

describe("the file of the external workers", () => {
  it("switches nothing on when it is not there", async () => {
    expect((await readExternal(home)).size).toBe(0);
  });

  it("is written for this user alone, and read back as it was", async () => {
    await writeExternal(home, new Map([["claude", CLAUDE]]));
    expect(statSync(place()).mode & 0o777).toBe(0o600);
    expect([...(await readExternal(home))]).toEqual([["claude", CLAUDE]]);
  });

  it("does not count when somebody else can write it, or when it is a link", async () => {
    writeFileSync(place(), file(CLAUDE), { mode: 0o600 });
    chmodSync(place(), 0o622);
    await expect(readExternal(home)).rejects.toThrow("others can change it");
    rmSync(place());
    writeFileSync(join(home, "other.json"), file(CLAUDE), { mode: 0o600 });
    symlinkSync(join(home, "other.json"), place());
    await expect(readExternal(home)).rejects.toThrow("no regular file");
  });

  it.each<[string, RegExp]>([
    ["{", /no JSON/],
    ['{"workers": {}, "workers": {}}', /a name twice/],
    ["[]", /no object/],
    ['{"workers": {"gemini": {}}}', /"gemini", which nobody knows/],
    [file({ ...CLAUDE, program: "claude" }), /whole path/],
    [file({ ...CLAUDE, minutes: 0 }), /at most 60/],
    [file({ ...CLAUDE, minutes: 61 }), /at most 60/],
    [file({ ...CLAUDE, minutes: "5" }), /at most 60/],
    [file({ ...CLAUDE, agreed: "ναι" }), /day of the notice/],
    [file({ ...CLAUDE, api_key: "x" }), /"api_key", which nobody knows/],
  ])("refuses %s", (text, why) => {
    expect(() => externalIn(text)).toThrow(why);
  });
});

describe("--give", () => {
  const parts = ["part-1", "part-2"].map(
    (id): NewCard => ({ id, title: id, goal: "κάτι", scope: [id], done: [], after: [] }),
  );
  const give = (...give: string[]) => givenOut(parts, { options: { give } });

  it("names who does a part, and leaves the others to our own agents", () => {
    expect(give("part-2=codex")?.map(({ by }) => by)).toEqual([undefined, "codex"]);
    expect(give("part-1=claude", " part-2 = claude ")?.map(({ by }) => by)).toEqual([
      "claude",
      "claude",
    ]);
    expect(givenOut(parts, { options: {} })).toBe(parts);
    expect(givenOut(null, { options: {} })).toBeNull();
  });

  it.each<[string[], RegExp]>([
    [["claude"], /takes PART=NAME/],
    [["part-1=gemini"], /names are claude and codex/],
    [["part-3=claude"], /The parts are part-1, part-2/],
    [["part-1=claude", "part-1=codex"], /two workers/],
  ])("refuses %j", (wishes, why) => {
    expect(() => give(...wishes)).toThrow(why);
  });

  it("needs parts of the person", () => {
    expect(() => givenOut(null, { options: { give: ["part-1=claude"] } })).toThrow(/needs parts/);
  });
});
