/**
 * The live hooks of the store, when more than one program or person needs them at once (plan §12, point 4): twenty looks beside a run, an
 * edited live file, a hook that the owner has under the same ID, a yes that is taken back only for its own hook, a hook that is a script,
 * a run whose hook is put away, the terminal's count, and a copy that was killed in the middle.
 * stands in: in the test of a killed copy, a store that has no live part (it answers with an empty list), and a child process that waits for
 * a store that never answers, which the test kills by its own handle. Everything else is the kernel, the gate, the store and the hook program.
 */
import { spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readApprovals } from "@harness/hooks";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { writeLiveHooks } from "../../src/parts/live-hooks.ts";
import { fileFacts } from "../../src/tui/facts.ts";
import { hookFolders, hookFoldersLive } from "../../src/work/hook-places.ts";
import { Changes, folderTexts, HOOK_PLACE, TOOL_PACK } from "../support/changes.ts";
import { startedRunId } from "../support/open-run.ts";
import { bash, Workshop, writes } from "../support/workshop.ts";

const FIXTURES = fileURLToPath(new URL("./fixtures", import.meta.url));
const GUARD = join(FIXTURES, "guard-hook");
const ALIAS = join(FIXTURES, "guard-alias");
const SCRIPT = join(FIXTURES, "script-guard");
const ECHO = join(FIXTURES, "echo-pack");
const CHILD = join(FIXTURES, "hang-copy.mjs");
const HOOK = "grown-guard";
const GUARD_TEXT = readFileSync(join(GUARD, "guard.mjs"), "utf8");
/** The owner's own guard: it refuses δικό.txt, and not γ.txt. */
const OWN_GUARD = GUARD_TEXT.replace('input.includes("γ.txt")', 'input.includes("δικό.txt")');

const pause = (ms: number) => new Promise((done) => setTimeout(done, ms));

/** The copy of the live hooks, made the way the program makes it: beside the owner's folders, and with the names they have. */
const copyHooks = (shop: Workshop) =>
  writeLiveHooks(shop.at.system, shop.at.home, hookFolders(shop.at.home));

/** What the owner can see of the last run and of the hooks, for the words of a failure. */
const seen = async (shop: Workshop): Promise<string> =>
  `${(await shop.cli(["inspect", "last", "--turn", "2"])).out}\n${(await shop.cli(["hooks", "--json"])).out}`;

const modeOf = (path: string): number => statSync(path).mode & 0o777;

const hooksOf = async (shop: Workshop) =>
  ((await shop.cli(["hooks", "--json"])).json() as { hooks: { hook_id: string; state: string }[] })
    .hooks;
const stateOf = async (shop: Workshop, id: string) =>
  (await hooksOf(shop)).find(({ hook_id }) => hook_id === id)?.state;

/** A hook of the owner, in the folder of the owner, with the name of its ID. */
function ownHook(shop: Workshop, id: string, guard: string): void {
  const folder = join(shop.at.home, "hooks", id);
  mkdirSync(folder, { recursive: true });
  const manifest = {
    hook_id: id,
    event: "PreToolUse",
    priority: 10,
    security: true,
    timeout_ms: 20000,
    command: ["node", "guard.mjs"],
  };
  writeFileSync(join(folder, "hook.json"), JSON.stringify(manifest));
  writeFileSync(join(folder, "guard.mjs"), guard);
}

/** A command that must exit 0; when it does not, its words and what it printed are in the failure. */
async function must(shop: Workshop, words: string[]): Promise<void> {
  const done = await shop.cli(words);
  expect(done.exit, `${words.join(" ")}\n${done.out}${done.err}`).toBe(0);
}

/** One run that writes a file. Returns whether the file is there afterwards: a denied write does not land. */
async function writeOf(shop: Workshop, name: string): Promise<boolean> {
  rmSync(shop.inProject(name), { force: true });
  await shop.scene([writes(name, "x"), says(text("Έτοιμο."))]);
  await shop.cli(["run", "Γράψε", "-m", "accept-edits"]);
  return existsSync(shop.inProject(name));
}

async function waitFor<T>(look: () => T | undefined, ms: number): Promise<T> {
  const until = Date.now() + ms;
  for (;;) {
    const found = look();
    if (found !== undefined) return found;
    if (Date.now() > until) throw new Error("it did not come in time");
    await pause(50);
  }
}

afterEach(closeReplays);

describe("two programs at once: the copy of the live hooks, and a run", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    const changes = await Changes.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    await changes.tried("grown-guard-1", HOOK, folderTexts(GUARD), HOOK_PLACE);
    await must(shop, ["hooks", "approve", HOOK, "--yes"]);
  }, 600_000);
  afterAll(() => shop.close());

  it("twenty looks at once, beside a run whose hook is asked twenty times: no refusal and no error", async () => {
    const names = Array.from({ length: 20 }, (_, index) => `α${index}.txt`);
    for (const name of names) rmSync(shop.inProject(name), { force: true });
    await shop.scene([...names.map((name) => writes(name, "x")), says(text("Έτοιμο."))]);
    const run = shop.cli(["run", "Γράψε είκοσι", "-m", "accept-edits"]);
    const looks = await Promise.all(names.map(() => copyHooks(shop)));
    const done = await run;
    expect(done.exit, done.out + done.err).toBe(0);
    expect(names.filter((name) => !existsSync(shop.inProject(name)))).toEqual([]);
    expect(new Set(looks.map((folders) => JSON.stringify(folders))).size).toBe(1);
  }, 300_000);

  it("a live file that the owner has edited is a version of its own: the approved version stays as it was", async () => {
    const before = await copyHooks(shop);
    const approved = readFileSync(join(before[0] ?? "", HOOK, "guard.mjs"), "utf8");
    const live = join(shop.at.home, "store", "artifacts", HOOK, "live", "guard.mjs");
    const original = readFileSync(live, "utf8");
    writeFileSync(live, `${original}// ξένο\n`);
    try {
      const after = await copyHooks(shop);
      expect(after.filter((folder) => !before.includes(folder))).toHaveLength(1);
      expect(readFileSync(join(before[0] ?? "", HOOK, "guard.mjs"), "utf8")).toBe(approved);
      expect(await stateOf(shop, HOOK)).toBe("blocked");
    } finally {
      writeFileSync(live, original);
    }
    expect(await stateOf(shop, HOOK)).toBe("ready");
  }, 300_000);
});

describe("a yes is taken back only for the hook that it is for, and a run that is open", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    const changes = await Changes.in(shop);
    await must(shop, ["flags", "set", "tools.grown", "on"]);
    await shop.scene([says(text("Έτοιμο."))]);
    await changes.tried("echo-pack-1", "echo-pack", folderTexts(ECHO), TOOL_PACK);
    // The owner's own hook must not refuse γ.txt, or it would refuse that write whether or not the grown hook still runs.
    ownHook(shop, "echo-pack", OWN_GUARD);
    await must(shop, ["hooks", "approve", "echo-pack", "--yes"]);
    await changes.tried("grown-guard-1", HOOK, folderTexts(GUARD), HOOK_PLACE);
    await must(shop, ["hooks", "approve", HOOK, "--yes"]);
    await changes.tried("alias-part-1", "guard-alias-part", folderTexts(ALIAS), HOOK_PLACE);
    await must(shop, ["hooks", "approve", "alias-guard", "--yes"]);
  }, 900_000);
  afterAll(() => shop.close());

  it("putting away a tool pack takes back nothing of a hook of the owner that has its name", async () => {
    expect(await stateOf(shop, "echo-pack")).toBe("ready");
    await must(shop, ["plugin", "off", "echo-pack"]);
    expect(await stateOf(shop, "echo-pack")).toBe("ready");
    await must(shop, ["plugin", "on", "echo-pack"]);
  }, 300_000);

  it("a hook part is put away by the hook_id in its hook.json, not by the ID of its part", async () => {
    expect(await stateOf(shop, "alias-guard")).toBe("ready");
    await must(shop, ["plugin", "off", "guard-alias-part"]);
    expect(await stateOf(shop, "alias-guard")).toBeUndefined();
    await must(shop, ["plugin", "on", "guard-alias-part"]);
    // The yes was taken back: the hook is back as off, and it runs only after a new yes.
    expect(await stateOf(shop, "alias-guard")).toBe("off");
  }, 300_000);

  it("a run that is open while its hook is put away does not run that hook for the next call", async () => {
    expect(await stateOf(shop, HOOK)).toBe("ready");
    rmSync(shop.inProject("γ.txt"), { force: true });
    // The first call is bash, which waits for the file go: it is in flight while the owner puts the hook away. The owner's answer to the
    // question about bash is given by the terminal run itself. The bash call runs in the project folder, so the file is named by its name.
    await shop.scene([
      bash(`while [ ! -e go ]; do sleep 0.1; done`),
      writes("γ.txt", "x"),
      says(text("Έτοιμο.")),
    ]);
    const run = shop.cli(["run", "Γράψε δύο", "-m", "accept-edits"], {
      isTerminal: true,
      replies: [["Allow this once?", "y"]],
    });
    try {
      await startedRunId(shop);
      await must(shop, ["plugin", "off", HOOK]);
      // The yes itself is taken back, not only the part.
      expect((await readApprovals(shop.at.home)).has(HOOK), await seen(shop)).toBe(false);
      writeFileSync(shop.inProject("go"), "");
      const ran = await run;
      // The guard refuses γ.txt, so the file lands only because the hook was not run for that call.
      expect(ran.exit, await seen(shop)).toBe(0);
      expect(existsSync(shop.inProject("γ.txt")), await seen(shop)).toBe(true);
    } finally {
      // Cleanup only: a failure above is the failure that is reported, so nothing here asserts. The run is waited for, and the part is put on.
      writeFileSync(shop.inProject("go"), "");
      // intentionally ignored: a failure of the run is the failure the assertions above report; here only its end is waited for.
      await run.catch(() => undefined);
      await shop.cli(["plugin", "on", HOOK]);
    }
    expect(await stateOf(shop, HOOK), await seen(shop)).toBe("off");
  }, 300_000);

  it("the terminal counts the live hooks that the owner has approved, as the hooks command does", async () => {
    await must(shop, ["hooks", "approve", HOOK, "--yes"]);
    // The kernel is asked for the live folders the way the terminal asks it (see hookFoldersLive).
    const folders = await hookFoldersLive(
      { hasHome: true, system: async () => shop.at.system },
      shop.at.home,
    );
    const facts = await fileFacts(
      { env: shop.env, cwd: shop.inProject(".") },
      shop.at.home,
      { folder: undefined, model: undefined },
      folders,
    );
    const hooks = await hooksOf(shop);
    expect(hooks.find(({ hook_id }) => hook_id === HOOK)?.state).toBe("ready");
    expect(facts.hooks).toEqual({
      approved: hooks.filter(({ state }) => state === "ready").length,
      all: hooks.length,
    });
  }, 300_000);
});

describe("a hook that the owner has under the same ID", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    const changes = await Changes.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    ownHook(shop, HOOK, OWN_GUARD);
    await must(shop, ["hooks", "approve", HOOK, "--yes"]);
    await changes.tried("grown-guard-1", HOOK, folderTexts(GUARD), HOOK_PLACE);
  }, 600_000);
  afterAll(() => shop.close());

  it("the grown one takes no place of the owner's: the owner's hook runs, and the grown one never does", async () => {
    expect(await stateOf(shop, HOOK)).toBe("ready");
    expect(await writeOf(shop, "δικό.txt")).toBe(false);
    expect(await writeOf(shop, "γ.txt")).toBe(true);
  }, 300_000);
});

describe("a script of a hook is written with the bits that its manifest gives it", () => {
  let shop: Workshop;

  beforeAll(async () => {
    shop = await Workshop.open({ keepsSecrets: true });
    const changes = await Changes.in(shop);
    await shop.scene([says(text("Έτοιμο."))]);
    await changes.tried("script-guard-1", "script-guard", folderTexts(SCRIPT), {
      ...HOOK_PLACE,
      executable: ["guard.sh"],
    });
  }, 600_000);
  afterAll(() => shop.close());

  // A command that is a script of its own (`./guard.sh`) is refused at approval (packages/hooks/src/source.ts: "a run could change it").
  // So this checks what the copy writes: the script with the execute bit of its manifest, and the rest of the part without it.
  it("writes the script 0700 and the other files 0600, as the manifest says", async () => {
    const [version] = await copyHooks(shop);
    const folder = join(version ?? "", "script-guard");
    expect(modeOf(join(folder, "guard.sh"))).toBe(0o700);
    expect(modeOf(join(folder, "hook.json"))).toBe(0o600);
  }, 300_000);
});

describe("a copy that was killed in the middle", () => {
  const appHome = mkdtempSync(join(tmpdir(), "hook-copy-"));
  afterAll(() => rmSync(appHome, { recursive: true, force: true }));

  it("leaves a staging folder that a later copy takes away once it is old, and not before", async () => {
    const child = spawn(process.execPath, [CHILD, appHome], { stdio: "ignore" });
    const exited = new Promise<void>((done) => child.once("exit", () => done()));
    const root = join(appHome, "hooks-live");
    const staging = await waitFor(
      () =>
        existsSync(root)
          ? readdirSync(root).find((name) => name.startsWith(".staging-"))
          : undefined,
      30_000,
    );
    child.kill("SIGKILL");
    await exited;
    expect(existsSync(join(root, staging))).toBe(true);

    const empty = {
      // stands in: a store with no live part, so that a later copy can finish when nothing waits for it.
      call: async (method: string) => {
        if (method === "store.list_artifacts") return { items: [], next_cursor: null };
        throw new Error(`no ${method} here`);
      },
    };
    await writeLiveHooks(empty, appHome, []);
    expect(existsSync(join(root, staging))).toBe(true);

    const old = new Date(Date.now() - 2 * 60 * 60 * 1000);
    utimesSync(join(root, staging), old, old);
    await writeLiveHooks(empty, appHome, []);
    expect(existsSync(join(root, staging))).toBe(false);
  }, 120_000);
});
