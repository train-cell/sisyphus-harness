/** The projects of the phone in the owner's file, and the name of one in front of a question to the memory (plan §13, functions 1 and 5). */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { memoryCommandOf } from "../../src/whatsapp/commands.ts";
import { ownerFileWith, ownerRulesOf } from "../../src/whatsapp/owner-rules.ts";

let home: string;
beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-projects-"));
});
afterEach(() => rmSync(home, { recursive: true, force: true }));

function ownerFile(content: unknown): void {
  const folder = join(home, "gateways", "whatsapp");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  writeFileSync(join(folder, "owner.json"), JSON.stringify(content), { mode: 0o600 });
  chmodSync(join(folder, "owner.json"), 0o600);
}

describe("the projects in the owner's file", () => {
  it("are none until the owner names one, and then exactly these", () => {
    expect(ownerRulesOf(home).projects).toEqual([]);
    ownerFile({ projects: ["/work/shop", "/work/notes"] });
    expect(ownerRulesOf(home).projects).toEqual(["/work/shop", "/work/notes"]);
  });

  it.each([
    ["a text", "/work/shop"],
    ["a folder that is not whole", ["work/shop"]],
    ["a way back up", ["/work/../private"]],
    ["a sign that nobody sees", ["/work/a\nb"]],
    ["a number", [7]],
    ["one twice", ["/work/shop", "/work/shop"]],
    ["too many", Array.from({ length: 51 }, (_, at) => `/work/${at}`)],
  ])("refuse %s, and then nothing of the file counts", (_name, projects) => {
    ownerFile({ projects });
    expect(() => ownerRulesOf(home)).toThrow(/ERR_OWNER_RULES[\s\S]*projects/);
  });

  it("are written beside every other line of the file, and an empty list leaves no line", () => {
    const rest = { owner: "15555550101", timezone: "Europe/Athens" };
    ownerFile({ ...rest, projects: ["/work/shop"] });
    expect(JSON.parse(ownerFileWith(home, { projects: ["/work/notes"] }).text)).toEqual({
      ...{ ...rest, projects: ["/work/notes"] },
    });
    expect(JSON.parse(ownerFileWith(home, { projects: undefined }).text)).toEqual(rest);
  });

  it("are not written over a file that is wrong, because its other lines would be lost", () => {
    ownerFile({ owner: "the owner" });
    expect(() => ownerFileWith(home, { projects: ["/work/shop"] })).toThrow(
      /ERR_OWNER_RULES[\s\S]*owner/,
    );
  });
});

describe("the owner's word for pictures in the file", () => {
  it("is no until it is yes, and nothing else is a yes", () => {
    expect(ownerRulesOf(home).allowsScreenshots).toBe(false);
    ownerFile({ allow_screenshots: true });
    expect(ownerRulesOf(home).allowsScreenshots).toBe(true);
    for (const allow_screenshots of ["true", 1, null, {}]) {
      ownerFile({ allow_screenshots });
      expect(() => ownerRulesOf(home)).toThrow(/ERR_OWNER_RULES[\s\S]*allow_screenshots/);
    }
  });
});

describe("a project in front of a question to its memory", () => {
  it("is read before /recall and /remember, and the words behind it stay whole", () => {
    expect(memoryCommandOf("#shop /recall the opening hours")).toEqual({
      ...{ tag: "#shop", command: { kind: "recall", query: "the opening hours" } },
    });
    expect(memoryCommandOf("#κήπος /remember πότισμα\nκάθε Δευτέρα")).toEqual({
      ...{ tag: "#κήπος", command: { kind: "remember", text: "πότισμα\nκάθε Δευτέρα" } },
    });
  });

  it("makes no command of anything else, so a tag never hides one", () => {
    for (const text of [
      "#shop /away on",
      "#shop approve SIS-1 ABCD-EFGH",
      "#shop /screenshot",
      "#shop fix /recall",
      "#shop /recall",
      "/recall #shop",
    ])
      expect(memoryCommandOf(text), text).toBeUndefined();
  });
});
