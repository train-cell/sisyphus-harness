/** `check-changes --most`, `--files` and `--stack`. The project, git, the kernel, its index of the code and the runs are real, and the model is played. */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
beforeEach(async () => {
  await shop.scene([found()]);
});
afterEach(closeReplays);
afterAll(() => shop.close());

const put = (name: string, content: string) => {
  mkdirSync(dirname(shop.inProject(name)), { recursive: true });
  writeFileSync(shop.inProject(name), content);
};
const commit = (words: string) => {
  shop.git("add", "--all");
  shop.git("commit", "--quiet", "--message", words);
};
const found = (...findings: object[]) => says(text(JSON.stringify({ findings })));
const finding = (more: object = {}) => ({
  ...{ file: "a.txt", line: 1, severity: "high", what: "It is wrong" },
  ...{ effect: "It breaks", repair: "Take it out", ...more },
});
const heard = (server: Awaited<ReturnType<Workshop["scene"]>>) =>
  server.player.requests.map(({ request }) => request.messages.map((one) => one.text).join("\n"));

describe("check-changes --most", () => {
  it("shows the heaviest findings, says how many more there are, and forgets none of them in its exit code", async () => {
    await shop.scene([
      found(
        finding({ severity: "low", what: "Small" }),
        finding({ severity: "medium", what: "Middle" }),
        finding({ severity: "low", what: "Smaller" }),
      ),
    ]);
    put("a.txt", "νέο\n");
    const said = await shop.cli(["check-changes", "--most", "1", "--json"]);
    const told = JSON.parse(said.out);
    expect(told.findings.map(({ what }: { what: string }) => what)).toEqual(["Middle"]);
    expect(told.not_shown).toBe(2);
    expect(said.exit).toBe(1);
  });

  it("says it to a person in one line, and refuses a number that shows nothing", async () => {
    await shop.scene([found(finding(), finding({ what: "Another" }))]);
    put("a.txt", "νέο\n");
    const said = await shop.cli(["check-changes", "--most", "1"]);
    expect(said.out).toContain("One more finding is not shown, none of them heavier than these.");
    const none = await shop.cli(["check-changes", "--most", "0"]);
    expect([none.exit, none.err]).toEqual([
      2,
      expect.stringContaining("--most is a number from 1"),
    ]);
  });
});

describe("check-changes --files", () => {
  it("names first what most other files use, then the rest, and last what a program has written", async () => {
    put("src/zone.ts", "export const size = () => 1;\n");
    put("src/side.ts", "export const other = () => 2;\n");
    put("src/one.ts", 'import { size } from "./zone.ts";\nexport const one = () => size();\n');
    put("src/two.ts", 'import { size } from "./zone.ts";\nexport const two = () => size();\n');
    put(
      "src/three.ts",
      'import { other } from "./side.ts";\nexport const three = () => other();\n',
    );
    put("pnpm-lock.yaml", "a: 1\n");
    put("made.txt", "a\n");
    put(".gitattributes", "made.txt linguist-generated\n");
    commit("before");
    put("src/zone.ts", "export const size = () => 3;\n");
    put("src/side.ts", "export const other = () => 4;\n");
    put("src/one.ts", 'import { size } from "./zone.ts";\nexport const one = () => size() + 1;\n');
    put("pnpm-lock.yaml", "a: 2\n");
    put("made.txt", "b\n");
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    expect(said.exit, said.err).toBe(0);
    const { files, unknown } = JSON.parse(said.out);
    expect(unknown).toBeNull();
    expect(
      files.map(({ file, place, users }: Record<string, unknown>) => [file, place, users]),
    ).toEqual([
      ["src/zone.ts", "used", 2],
      ["src/side.ts", "used", 1],
      ["src/one.ts", "alone", 0],
      ["made.txt", "made", null],
      ["pnpm-lock.yaml", "made", null],
    ]);
    const shown = await shop.cli(["check-changes", "--files"]);
    expect(shown.out.split("\n")[0]).toMatch(/^src\/zone\.ts +used by 2 other files$/u);
  });

  it("puts a file that is gone and that others still use at the top, and leaves no task behind", async () => {
    put("src/core.ts", "export const size = () => 1;\n");
    put("src/one.ts", 'import { size } from "./core.ts";\nexport const one = () => size();\n');
    put("README.md", "words\n");
    commit("before");
    rmSync(shop.inProject("src/core.ts"));
    put("README.md", "other words\n");
    const said = await shop.cli(["check-changes", "--files"]);
    expect(said.out.split("\n")[0]).toMatch(/^src\/core\.ts +gone; used by one other file$/u);
    const history = JSON.parse((await shop.cli(["history", "--json"])).out);
    expect(JSON.stringify(history)).not.toContain("Say who uses the files");
    // A rewind gives way to every open run of the project, and there is none.
    const { runs } = await shop.at.system.call("run.list", { open: true, limit: 100 });
    expect(runs).toEqual([]);
  });

  it("asks nobody when nothing is changed", async () => {
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    expect([said.exit, JSON.parse(said.out)]).toEqual([0, { files: [], unknown: null }]);
  });
});

describe("check-changes --stack", () => {
  const stacked = () => {
    shop.git("branch", "-M", "main");
    shop.git("switch", "--quiet", "-c", "low");
    put("a.txt", "low\n");
    commit("low");
    shop.git("switch", "--quiet", "-c", "high");
    put("b.txt", "high\n");
    commit("high");
  };

  it("reads each branch by itself, the lowest first, with nothing in it of the others", async () => {
    const server = await shop.scene([
      found(finding({ what: "Below" })),
      found(finding({ file: "b.txt", what: "Above", severity: "low" })),
    ]);
    stacked();
    put("c.txt", "not committed\n");
    const said = await shop.cli(["check-changes", "--stack", "--json"]);
    const { base, parts } = JSON.parse(said.out);
    expect(base).toBe("main");
    expect(
      parts.map((one: { branch: string; below: string; findings: { what: string }[] }) => [
        one.branch,
        one.below,
        one.findings.map(({ what }) => what),
      ]),
    ).toEqual([
      ["low", "main", ["Below"]],
      ["high", "low", ["Above"]],
    ]);
    expect(said.exit).toBe(1);
    const [first = "", second = ""] = heard(server);
    expect(first).toContain("+low");
    expect(first).not.toContain("+high");
    expect(second).toContain("+high");
    expect(second).not.toContain("+low");
    expect(second).toContain('the part of the branch "high"');
    // What is not committed belongs to no branch, neither its text nor its name.
    expect(`${first}${second}`).not.toMatch(/not committed|New files that git does not know yet/u);
  });

  it("names a branch that was merged from the side, and reads it with the one above", async () => {
    const server = await shop.scene([found(), found()]);
    stacked();
    shop.git("switch", "--quiet", "-c", "side", "main");
    put("side.txt", "side\n");
    commit("side");
    shop.git("switch", "--quiet", "high");
    shop.git("merge", "--quiet", "--no-edit", "side");
    const said = await shop.cli(["check-changes", "--stack", "main"]);
    expect(said.err).toContain("side: in no line with the others");
    expect(said.out).toContain("low, on main");
    expect(said.out).toContain("high, on low");
    expect(heard(server)[1]).toContain("+side");
    expect(said.exit).toBe(0);
  });

  it("says that there is none, and refuses what it cannot be with", async () => {
    shop.git("branch", "-M", "main");
    const none = await shop.cli(["check-changes", "--stack"]);
    expect([none.exit, none.out]).toEqual([0, "No branch lies between main and the work here.\n"]);
    for (const words of [["--staged"], ["--files"]]) {
      const said = await shop.cli(["check-changes", "--stack", ...words]);
      expect([said.exit, said.err]).toEqual([
        2,
        expect.stringContaining("--stack is about commits"),
      ]);
    }
    const wrong = await shop.cli(["check-changes", "main..high"]);
    expect([wrong.exit, wrong.err]).toEqual([2, expect.stringContaining("name one branch")]);
  });
});
