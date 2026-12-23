/** Off until approved, pinned by digest, and never forgotten when it guards something (plan §6.1 Ring 2B, §12). */
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvalsPath, approveHook, readApprovals, withdrawHook } from "../src/approvals.ts";
import { withRule } from "../src/rule.ts";
import { HookSet, listHooks } from "../src/set.ts";
import { readHook } from "../src/source.ts";
import { AT, approve, newFolder, removeFolders, SCRIPT, writeHook } from "./support/folder.ts";

let home: string;
let folder: string;
beforeEach(() => {
  [home, folder] = [newFolder(), newFolder()];
});
afterEach(removeFolders);

const open = () => HookSet.open({ appHome: home, folders: [folder] });
const rules = () => join(home, "config", "rules.toml");
const states = async () =>
  Object.fromEntries(
    (await listHooks({ appHome: home, folders: [folder] })).map((one) => [one.hook_id, one.state]),
  );

describe("a hook", () => {
  it("does nothing until the owner approves it, and again after the approval is taken back", async () => {
    const place = writeHook(folder, "guard");
    expect((await open()).hooks).toEqual([]);
    expect(await states()).toEqual({ guard: "off" });
    await approve(home, place);
    const [hook] = (await open()).hooks;
    expect(hook).toMatchObject({ manifest: { hook_id: "guard" }, problem: null });
    expect(hook?.words).toContain(SCRIPT);
    expect(await states()).toEqual({ guard: "ready" });
    await withdrawHook(home, "guard");
    expect((await open()).hooks).toEqual([]);
    expect(await states()).toEqual({ guard: "off" });
  });

  it("is blocked by a clear message when its script or its manifest has changed", async () => {
    const place = writeHook(folder, "guard");
    await approve(home, place);
    const blocked = async () => {
      const [hook] = (await open()).hooks;
      expect(hook?.words).toBeNull();
      expect(await states()).toEqual({ guard: "blocked" });
      return hook?.problem;
    };
    writeHook(folder, "guard", {}, `${SCRIPT}// ένα γράμμα`);
    expect(await blocked()).toBe(`its files have changed since the owner approved them on ${AT}`);
    writeHook(folder, "guard", { security: false });
    expect(await blocked()).toContain("have changed");
    rmSync(join(place, "guard.mjs"));
    expect(await blocked()).toContain("the file guard.mjs is missing");
    writeFileSync(join(place, "hook.json"), "{}");
    expect(await blocked()).toContain("ERR_HOOK_MANIFEST");
    rmSync(place, { recursive: true });
    expect(await blocked()).toBe("its folder is missing");
    writeHook(folder, "guard");
    expect(await states()).toEqual({ guard: "ready" });
  });

  it("still guards its event with the manifest that was approved, whatever the new one says", async () => {
    await approve(home, writeHook(folder, "guard", { tool_pattern: "edit" }));
    writeHook(folder, "guard", { event: "Stop", security: false });
    const set = await open();
    expect(await set.of("PreToolUse", "edit")).toHaveLength(1);
    expect(await set.of("PreToolUse", "read")).toEqual([]);
    expect(await set.of("Stop")).toEqual([]);
  });

  it("with the same ID in two folders is unusable", async () => {
    const other = newFolder();
    await approve(home, writeHook(folder, "guard"));
    writeHook(other, "guard");
    const set = await HookSet.open({ appHome: home, folders: [folder, other] });
    expect(set.hooks[0]?.problem).toContain("two folders");
  });

  it("that cannot be read is named in the list, and others go on", async () => {
    writeHook(folder, "broken", { event: "Never" });
    await approve(home, writeHook(folder, "good"));
    expect(await states()).toEqual({ broken: "broken", good: "ready" });
    expect((await open()).hooks).toHaveLength(1);
  });

  it("runs the text that was read, also when the file changes afterwards", async () => {
    await approve(home, writeHook(folder, "guard"));
    const set = await open();
    writeHook(folder, "guard", {}, "process.exit(1)");
    const [hook] = await set.of("PreToolUse", "edit");
    expect(hook?.words).toContain(SCRIPT);
  });
});

describe("a run that goes on", () => {
  it("loses a hook at once when its approval is taken back, and gets no new one", async () => {
    await approve(home, writeHook(folder, "a"));
    await approve(home, writeHook(folder, "b"));
    const set = await open();
    const ids = async () => (await set.of("PreToolUse", "edit")).map((one) => one.manifest.hook_id);
    expect(await ids()).toEqual(["a", "b"]);
    await withdrawHook(home, "a");
    expect(await ids()).toEqual(["b"]);
    await approve(home, writeHook(folder, "a"));
    await approve(home, writeHook(folder, "c"));
    expect(await ids()).toEqual(["b"]);
  });

  it("goes on with a hook that was approved again as it is, and stops at another version of it", async () => {
    await approve(home, writeHook(folder, "a"));
    await approve(home, writeHook(folder, "b"));
    const set = await open();
    const now = async () => (await set.of("PreToolUse", "edit")).map(({ problem }) => problem);
    await approve(home, writeHook(folder, "a"));
    expect(await now()).toEqual([null, null]);
    // The rule of the kernel is for the new text now, so the old one starts no more.
    await approve(home, writeHook(folder, "a", {}, `${SCRIPT}// νέο`));
    const problem = expect.stringContaining("start a new run");
    expect(await now()).toEqual([problem, null]);
    await approve(home, writeHook(folder, "a"));
    expect(await now()).toEqual([problem, null]);
    await withdrawHook(home, "a");
    expect(await now()).toEqual([null]);
  });

  it("starts no program of the system that would read a file of the project", async () => {
    const project = newFolder();
    const command = ["/usr/bin/perl", "guard.pl"];
    await approve(home, writeHook(folder, "a", { command }, null));
    const places = { appHome: home, folders: [folder], projectRoot: project };
    const set = await HookSet.open(places);
    const now = async () => (await set.of("PreToolUse", "edit")).map(({ words }) => words);
    expect(await now()).toEqual([command]);
    // The run writes it after its begin.
    writeFileSync(join(project, "guard.pl"), "print 1;");
    expect(await now()).toEqual([null]);
    const [hook] = (await HookSet.open(places)).hooks;
    expect(hook).toMatchObject({ words: null, problem: expect.stringContaining("guard.pl") });
  });

  it("starts a script also when the project has a file with its name", async () => {
    const project = newFolder();
    for (const name of ["guard.mjs", "strict"]) {
      writeFileSync(join(project, name), "process.exit(1)");
    }
    // Its text is pinned, and Node opens no file for it. So its words are only words.
    await approve(home, writeHook(folder, "a", { command: ["node", "guard.mjs", "strict"] }));
    const set = await HookSet.open({ appHome: home, folders: [folder], projectRoot: project });
    expect(await set.of("PreToolUse", "edit")).toMatchObject([{ problem: null }]);
  });

  it("keeps its hooks when the file of the approvals is damaged", async () => {
    await approve(home, writeHook(folder, "a"));
    const set = await open();
    writeFileSync(approvalsPath(home), "{");
    expect(await set.of("PreToolUse", "edit")).toHaveLength(1);
  });
});

describe("the order of the set", () => {
  it("is the priority and then the ID", async () => {
    for (const [id, priority] of [
      ["b", 5],
      ["a", 5],
      ["Z", 5],
      ["last", 999],
      ["x", 0],
    ] as const) {
      await approve(home, writeHook(folder, id, { priority }));
    }
    const all = await (await open()).of("PreToolUse", "edit");
    expect(all.map(({ manifest }) => manifest.hook_id)).toEqual(["x", "Z", "a", "b", "last"]);
  });
});

describe("the file of the approvals", () => {
  const damage: [string, (path: string) => void][] = [
    ["no JSON", (path) => writeFileSync(path, "{")],
    ["another version", (path) => writeFileSync(path, '{"version":2,"approved":[]}')],
    ["no list", (path) => writeFileSync(path, '{"version":1}')],
    ["an empty text", (path) => writeFileSync(path, "")],
    [
      "a wrong digest",
      (path) =>
        writeFileSync(path, readFileSync(path, "utf8").replace(/"sha256":"./, '"sha256":"G')),
    ],
    [
      "the same hook twice",
      (path) => {
        const { version, approved } = JSON.parse(readFileSync(path, "utf8"));
        writeFileSync(path, JSON.stringify({ version, approved: [...approved, ...approved] }));
      },
    ],
    ["others who can write it", (path) => chmodSync(path, 0o622)],
    [
      "a link in its place",
      (path) => {
        writeFileSync(`${path}.real`, readFileSync(path));
        rmSync(path);
        symlinkSync(`${path}.real`, path);
      },
    ],
  ];
  it.each(damage)("with %s starts no run", async (_name, act) => {
    await approve(home, writeHook(folder, "guard"));
    act(approvalsPath(home));
    await expect(open()).rejects.toMatchObject({ code: "ERR_HOOK_APPROVALS" });
  });

  it("belongs to the owner alone", async () => {
    await approve(home, writeHook(folder, "guard"));
    expect(statSync(approvalsPath(home)).mode & 0o777).toBe(0o600);
    expect(statSync(rules()).mode & 0o777).toBe(0o600);
    expect(statSync(join(home, "config")).mode & 0o777).toBe(0o700);
  });

  it("loses nothing when many hooks are approved at the same moment", async () => {
    const ids = Array.from({ length: 12 }, (_, index) => `hook-${index}`);
    await Promise.all(ids.map((id) => approve(home, writeHook(folder, id))));
    expect([...(await readApprovals(home)).keys()].sort()).toEqual([...ids].sort());
    expect(readFileSync(rules(), "utf8").match(/^\[\[command\]\]$/gm)).toHaveLength(12);
    expect(existsSync(`${approvalsPath(home)}.new`)).toBe(false);
  });

  it("says who is in the way when another change never ends", async () => {
    const place = writeHook(folder, "guard");
    mkdirSync(join(home, "config"));
    writeFileSync(`${rules()}.new`, "");
    await expect(approve(home, place)).rejects.toMatchObject({ code: "ERR_HOOK_BUSY" });
    expect((await open()).hooks).toEqual([]);
  });
});

describe("the rule for the kernel", () => {
  const OWN = `# δικοί μου κανόνες
version = 1
policy_version = "2.1.0"

[[command]]
id = "mine"
decision = "deny"
prefix = ["curl"]
reason = "όχι δίκτυο"
match = ["curl x"]
not_match = ["ls"]`;

  it("comes and goes, and the rules of the owner stay letter by letter", async () => {
    mkdirSync(join(home, "config"), { mode: 0o700 });
    writeFileSync(rules(), OWN, { mode: 0o600 });
    await approve(home, writeHook(folder, "a"));
    await approve(home, writeHook(folder, "b"));
    const both = readFileSync(rules(), "utf8");
    expect(both.startsWith(OWN)).toBe(true);
    await approve(home, writeHook(folder, "a", {}, `${SCRIPT}// νέο`));
    const changed = readFileSync(rules(), "utf8");
    expect(changed.match(/begin of the approved hook a/g)).toHaveLength(1);
    expect(changed).toContain("// νέο");
    await withdrawHook(home, "a");
    await withdrawHook(home, "b");
    expect(readFileSync(rules(), "utf8")).toBe(`${OWN}\n`);
  });

  it("is only for a script: a program of the system could read more words as orders", async () => {
    const place = writeHook(folder, "jq", { command: ["/usr/bin/jq", "-c", "."] }, null);
    await approve(home, place);
    expect(existsSync(rules())).toBe(false);
    expect(await states()).toEqual({ jq: "ready" });
  });

  it("that was cut by hand is not guessed at", () => {
    const text = "version = 1\n# begin of the approved hook a\n[[command]]\n";
    expect(() => withRule(text, "a", null)).toThrow("has lost its first or its last line");
  });

  it("is not written for a command that the kernel could not read", async () => {
    const command = ["node", "guard.mjs", ...Array.from({ length: 12 }, () => "x".repeat(4_000))];
    const source = await readHook(writeHook(folder, "long", { command }));
    await expect(approveHook(home, source, AT)).rejects.toMatchObject({ code: "ERR_HOOK_PROGRAM" });
    expect(existsSync(rules())).toBe(false);
  });
});
