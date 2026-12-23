import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { snapshotTree } from "../src/demo/snapshot.ts";
import {
  createRuntime,
  executeTool,
  findProjects,
  runAcceptance,
  type ToolOutcome,
  type ToolRuntime,
} from "../src/demo/tools.ts";
import { createSyntheticWorld, type SyntheticWorld } from "../src/world/world.ts";

let world: SyntheticWorld;
let rt: ToolRuntime;

beforeEach(async () => {
  world = await createSyntheticWorld();
  rt = createRuntime({
    home: world.home,
    env: world.env,
    runDir: join(world.root, "run"),
    runId: "t",
  });
  rt.projectRel = "work/notes-api";
});

afterEach(async () => {
  await world.cleanup();
});

function use(name: string, args: unknown): ToolOutcome {
  const text = typeof args === "string" ? args : JSON.stringify(args);
  return executeTool({ id: "c", name, arguments: text }, rt);
}

describe("demo tools: finding projects", () => {
  it("finds the two projects of the same name, not the ledger", () => {
    expect(findProjects(world.home, "notes-api")).toEqual(["archive/notes-api", "work/notes-api"]);
    expect(findProjects(world.home, "ledger")).toEqual(["work/ledger"]);
  });

  it("finds two projects before a contract is fixed: names are not files", () => {
    rt.projectRel = null;
    expect(use("find_projects", { name: "notes-api" })).toMatchObject({
      ok: true,
      path: null,
      cwd: null,
    });
  });
});

describe("demo tools: before a project is fixed", () => {
  it.each([
    ["read_file", { path: "~/work/notes-api/src/paginate.js" }, "path"],
    [
      "edit_file",
      { path: "~/work/notes-api/src/paginate.js", old_string: "size - 1", new_string: "size" },
      "path",
    ],
    ["run_tests", { cwd: "~/work/notes-api" }, "cwd"],
    ["run_tests", {}, "cwd"],
    ["read_file", { path: "src/paginate.js" }, "path"],
  ])("%s is refused, changes nothing, and its try stays visible (%j)", (name, args, key) => {
    rt.projectRel = null;
    const before = snapshotTree(world.root);
    const outcome = use(name, args);
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^ERR_TOOL_NO_PROJECT/);
    expect(outcome[key as "path" | "cwd"]).toEqual(expect.any(String));
    expect(snapshotTree(world.root)).toEqual(before);
  });
});

describe("demo tools: paths and arguments", () => {
  it.each([
    "/etc/hosts",
    "~/../outside.txt",
    "../../../outside.txt",
    "~",
    `~/${BRAND.homeDir}/handoffs/compaction-1.json`,
    "~/work/notes-api/.git/config",
    ".git/config",
  ])("refuses the path %s and keeps the try", (path) => {
    expect(use("read_file", { path })).toMatchObject({
      ok: false,
      text: expect.stringMatching(/^ERR_TOOL_PATH/),
      path,
    });
  });

  it("reads a file and names it from home", () => {
    expect(use("read_file", { path: "src/paginate.js" })).toMatchObject({
      ok: true,
      path: "work/notes-api/src/paginate.js",
      text: expect.stringContaining("start + size - 1"),
    });
  });

  it.each([
    ["read_file", { path: "src" }],
    ["read_file", { path: "missing.js" }],
    ["run_tests", { cwd: "missing" }],
    ["run_tests", { cwd: "package.json" }],
  ])("%s says that %j is not there", (name, args) => {
    expect(use(name, args).text).toMatch(/^ERR_TOOL_READ/);
  });

  it.each([
    ["one key twice", '{"path":"README.md","path":"package.json"}', "ERR_JSON_DUPLICATE_KEY"],
    ["half an object", '{"path":"README.md"', "ERR_JSON_SYNTAX"],
    ["NaN", '{"path":NaN}', "ERR_JSON_NUMBER"],
    ["a list", '["README.md"]', "ERR_TOOL_ARGS_NOT_OBJECT"],
    ["no path", "{}", "read_file needs the text argument path"],
  ])("refuses arguments with %s", (_title, args, reason) => {
    const outcome = use("read_file", args);
    expect(outcome.ok).toBe(false);
    expect(outcome.text).toMatch(/^ERR_TOOL_ARGS/);
    expect(outcome.text).toContain(reason);
  });

  it("refuses an edit whose old text occurs twice, and leaves the file as it was", () => {
    const before = snapshotTree(world.home);
    const path = "test/paginate.test.js";
    const outcome = use("edit_file", { path, old_string: "test(", new_string: "x(" });
    expect(outcome).toMatchObject({ ok: false, path: `work/notes-api/${path}` });
    expect(outcome.text).toMatch(/^ERR_TOOL_EDIT.*occurs 3 times/);
    expect(snapshotTree(world.home)).toEqual(before);
  });

  it("puts in the new text as it is, also with $ signs", () => {
    const edit = { path: "README.md", old_string: "#", new_string: "$& $1 α" };
    expect(use("edit_file", edit).ok).toBe(true);
    const text = readFileSync(join(world.projects.workNotes.root, "README.md"), "utf8");
    expect(text.startsWith("$& $1 α ")).toBe(true);
  });

  it("refuses a tool that does not exist", () => {
    expect(use("send_mail", {}).text).toMatch(/^ERR_TOOL_UNKNOWN/);
  });
});

describe("demo tools: a test run passes only when tests ran and passed", () => {
  const testFile = (): string => join(world.projects.workNotes.root, "test/paginate.test.js");

  it("fails on the bug and keeps the whole output as evidence", () => {
    const run = runAcceptance(rt, "work/notes-api");
    expect(run).toMatchObject({ ok: false, summary: "node --test: pass 1, fail 2" });
    expect(run.handle).toBe("evidence://t-1-tests");
    expect(readFileSync(join(rt.runDir, "evidence/1-tests.txt"), "utf8")).toContain("# fail 2");
  });

  it("passes in a project whose tests pass", () => {
    expect(runAcceptance(rt, "archive/notes-api").ok).toBe(true);
    expect(runAcceptance(rt, world.projects.diary.home).ok).toBe(true);
  });

  it("fails when the tests were deleted, although node exits with 0", () => {
    rmSync(testFile());
    const run = runAcceptance(rt, "work/notes-api");
    expect(run.text).toContain("exit 0");
    expect(run.ok).toBe(false);
  });

  it("fails when every test is skipped", () => {
    writeFileSync(testFile(), 'import { test } from "node:test";\ntest.skip("later", () => {});\n');
    expect(runAcceptance(rt, "work/notes-api").ok).toBe(false);
  });

  it("does not read the environment of the user", () => {
    writeFileSync(
      testFile(),
      'import { test } from "node:test";\nimport assert from "node:assert/strict";\ntest("clean", () => assert.equal(process.env.HARNESS_PRIVATE_VALUE, undefined));\n',
    );
    process.env.HARNESS_PRIVATE_VALUE = "private";
    try {
      expect(runAcceptance(rt, "work/notes-api").ok).toBe(true);
    } finally {
      delete process.env.HARNESS_PRIVATE_VALUE;
    }
  });
});

describe("snapshot of a folder", () => {
  it("sees a new, a changed and a removed file", () => {
    const folder = join(world.root, "tree");
    mkdirSync(join(folder, "υποφάκελος"), { recursive: true });
    writeFileSync(join(folder, "υποφάκελος/α.txt"), "1");
    const first = snapshotTree(folder);
    expect(first.map(([rel]) => rel)).toEqual(["υποφάκελος/α.txt"]);
    writeFileSync(join(folder, "υποφάκελος/α.txt"), "2");
    expect(snapshotTree(folder)).not.toEqual(first);
    rmSync(join(folder, "υποφάκελος/α.txt"));
    expect(snapshotTree(folder)).toEqual([]);
  });
});
