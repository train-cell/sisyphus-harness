/**
 * Where `check-changes` ends or holds back: too many branches, too many files, an index that does not answer, a reader that fails in the middle of a
 * stack. The project, git, the kernel, its index and the runs are real, and the model is played.
 */
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { NO_WORK, ownSession } from "../src/work/account.ts";
import { demoServerIn } from "./support/mcp-stand-in.ts";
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
  ...{ file: "b0.txt", line: 1, severity: "high", what: "It is wrong" },
  ...{ effect: "It breaks", repair: "Take it out", ...more },
});
const branches = (count: number) => {
  for (let at = 0; at < count; at += 1) {
    shop.git("switch", "--quiet", "-c", `part-${at}`);
    put(`b${at}.txt`, `${at}\n`);
    commit(`part ${at}`);
  }
};
/** The name that the order has in the kernel for this project (`weight.ts`). */
const nameHere = () =>
  `changes-order-${createHash("sha256").update(shop.root).digest("hex").slice(0, 16)}`;

describe("a stack", () => {
  it("of more than ten branches is refused before anybody pays", async () => {
    const server = await shop.scene([found()]);
    branches(11);
    const said = await shop.cli(["check-changes", "--stack"]);
    expect([said.exit, said.err]).toEqual([
      2,
      expect.stringContaining("11 branches lie between main and the work here"),
    ]);
    expect(server.player.requests).toHaveLength(0);
  });

  it("begins at the branch that the other place names, whatever it is called", async () => {
    shop.git("branch", "-M", "trunk");
    shop.git("update-ref", "refs/remotes/origin/trunk", "HEAD");
    shop.git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
    branches(1);
    const said = await shop.cli(["check-changes", "--stack", "--json"]);
    expect(JSON.parse(said.out)).toMatchObject({
      base: "origin/trunk",
      parts: [{ branch: "part-0", below: "origin/trunk" }],
    });
  });

  it.each([
    ["the reader of a later branch says nothing that can be read", [says(text("Fine."))]],
    [
      "the reader of a later branch fails",
      Array(9).fill(calls(call("c1", "read"), args({ path: "nowhere.txt" }))),
    ],
  ])("says what was found already when %s, because it was paid for", async (_what, later) => {
    await shop.scene([found(finding()), ...later]);
    branches(2);
    const said = await shop.cli(["check-changes", "--stack"]);
    expect(said.err).toContain("part-0, on main");
    expect(said.err).toContain("It is wrong");
    // A finding has the exit code 1, and here not all was read.
    expect(said.exit).toBeGreaterThan(2);
    expect(said.out).toBe("");
  });
});

describe("the order of the files", () => {
  it("does not count a file as its own user", async () => {
    // A line outside of any function, which the index names as a place of its own.
    const starts = "down(3);\n";
    const down = (end: number) =>
      `export const down = (n: number): number => (n < ${end} ? 0 : down(n - 1));\n`;
    put("src/loop.ts", down(1) + starts);
    commit("before");
    put("src/loop.ts", down(2) + starts);
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    expect(JSON.parse(said.out).files).toMatchObject([{ file: "src/loop.ts", users: 0 }]);
  });

  it("knows who uses the code also when a new file of the change is no code", async () => {
    put("src/one.ts", 'import { size } from "./zone.ts";\nexport const one = () => size();\n');
    commit("before");
    put("notes.txt", "new words\n");
    put("empty.ts", "");
    put("src/zone.ts", "export const size = () => 1;\n");
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    const { files, unknown } = JSON.parse(said.out);
    expect(unknown).toBeNull();
    expect(files.map(({ file, users }: Record<string, unknown>) => [file, users])).toEqual([
      ["src/zone.ts", 1],
      ["empty.ts", 0],
      ["notes.txt", 0],
    ]);
  });

  it("asks about a hundred files at most, and says of how many nobody has asked", async () => {
    const names = Array.from({ length: 101 }, (_, at) => `n${String(at).padStart(3, "0")}.txt`);
    for (const name of names) put(name, "1\n");
    const said = await shop.cli(["check-changes", "--files", "--json"]);
    const { files, unknown } = JSON.parse(said.out);
    expect(unknown).toBe("one more file was not asked about");
    expect(files.filter(({ users }: { users: number | null }) => users === null)).toHaveLength(1);
    expect(said.err).toContain("one more file was not asked about");
  }, 60_000);

  it("is shown without the users when somebody else holds the index, and says why", async () => {
    put("a.txt", "δύο\n");
    const locks = [{ kind: "project" as const, name: nameHere() }];
    await shop.at.system.call("guards.acquire_lock", { locks, owner: "another", wait_ms: 1_000 });
    const said = await shop.cli(["check-changes", "--files"]);
    await shop.at.system.call("guards.release_lock", { locks, owner: "another" });
    expect(said.exit).toBe(0);
    expect(said.out).toMatch(/^a\.txt +nobody has said who uses it$/mu);
    expect(said.err).toContain("! nobody could say of all files who uses them: ");
  }, 60_000);

  it("ends what a killed command has left open", async () => {
    const [name, run_id] = [nameHere(), "changes-left-open"];
    await ownSession(shop.at.system, name, name);
    await shop.at.system.call("run.submit", {
      ...{ command_id: `${run_id}.submit`, origin_id: "eval_run" },
      contract: {
        ...{ ...NO_WORK, run_id, session_id: name, goal: "Say who uses the files of a change." },
        project: { project_id: name, root: shop.root, display_name: "changes" },
        acceptance_checks: [
          {
            ...{ check_id: "order", kind: "person", description: "a person reads the change" },
            ...{ target: "check-changes", required: true },
          },
        ],
        tool_classes: ["read", "search"],
      },
    });
    const open = async () =>
      (await shop.at.system.call("run.list", { open: true, limit: 100 })).runs.length;
    expect(await open()).toBe(1);
    put("a.txt", "δύο\n");
    expect((await shop.cli(["check-changes", "--files"])).exit).toBe(0);
    expect(await open()).toBe(0);
  });
});

it("starts no server of tools for a look, also when the person allows all that asks", async () => {
  const demo = demoServerIn(shop.root, shop.at.home);
  commit("a server");
  put("a.txt", "δύο\n");
  const said = await shop.cli(["check-changes"], {
    isTerminal: true,
    replies: [["Allow this once?", "y"]],
  });
  expect(said.exit, said.err).toBe(0);
  expect(demo.methods()).toEqual([]);
});
