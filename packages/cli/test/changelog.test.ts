/** `changelog` and `/changelog`: the newest part of CHANGELOG.md, the file that ships with the program (M1.9 f-terminal §9). */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CHANGELOG, newestPart } from "../src/commands/changelog.ts";
import { slashIn } from "../src/tui/slash.ts";
import { cli } from "./support/terminal.ts";

describe("the newest part of the changelog", () => {
  it("runs from its heading to the next heading of the same size, and no further", () => {
    const text = "# Changelog\n\nintro\n\n## Unreleased\n\n- one\n- two\n\n## 0.1.0\n\n- old\n";
    expect(newestPart(text)).toEqual({
      title: "Unreleased",
      text: "## Unreleased\n\n- one\n- two",
    });
  });

  it("has no signs of control and no sign that turns a text, whatever the file holds", () => {
    const { text } = newestPart("## Unreleased\n\n- a\u001b[2Jb\u202Ec\n");
    expect(text).not.toContain("\u001b");
    expect(text).not.toContain("\u202e");
    expect(text).toContain("- a");
  });

  it("is empty when the file has no heading", () => {
    expect(newestPart("just words\n")).toEqual({ title: "", text: "" });
  });
});

describe("changelog", () => {
  it("shows the newest part of the changelog that comes with the program, and no older one", async () => {
    const real = readFileSync(CHANGELOG, "utf8");
    const said = await cli(["changelog"]);
    expect(said.exit).toBe(0);
    expect(said.out.trimEnd()).toBe(newestPart(real).text);
    expect(said.out.split("\n").filter((line) => line.startsWith("## "))).toHaveLength(1);
  });

  it("gives one value with --json: the title and the text", async () => {
    const said = await cli(["changelog", "--json"]);
    expect(said.exit).toBe(0);
    expect(said.json()).toEqual(newestPart(readFileSync(CHANGELOG, "utf8")));
  });

  it("is also /changelog in the message line", () => {
    expect(slashIn("/changelog")).toMatchObject({ command: { name: "changelog" }, words: [] });
  });
});
