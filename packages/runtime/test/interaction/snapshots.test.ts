/**
 * Snapshots and rewind over the real files of a project in a temporary folder (plan §7.6). The records of the runs are memory run
 * stores. The tool host stands in for the tools of a model: a real call needs a model and a kernel. What it does is a real change of
 * the files, and the snapshot layer, the rewind and the file log are the code under test.
 */

import { execFile } from "node:child_process";
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rename,
  rm,
  stat,
  symlink,
  unlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { afterEach, describe, expect, it } from "vitest";
import { MAX_KEPT_BYTES, putBack, sha256Of, takeAway } from "../../src/interaction/files.ts";
import {
  applyRewind,
  type Done,
  dropParts,
  type Plan,
  planRewind,
} from "../../src/interaction/rewind.ts";
import { withSnapshots } from "../../src/interaction/snapshots.ts";
import { WorkTree } from "../../src/interaction/work-tree.ts";
import { MemoryRunStore } from "../../src/kernel/memory-store.ts";
import type {
  PlannedCall,
  TaskContract,
  ToolHost,
  ToolOutcome,
  ToolPlan,
  ToolSpec,
} from "../../src/loop/ports.ts";

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

const SESSION = "session-1";
const RUN = "run-1";
const EDIT: ToolSpec = {
  name: "edit",
  description: "a test change",
  parameters: {},
  toolClass: "write",
  changes: true,
};

interface Harness {
  readonly root: string;
  readonly scratch: string;
  readonly maxFiles: number | undefined;
  /** The record of each run, the first one is the run that changes the files. */
  readonly stores: Map<string, MemoryRunStore>;
}

/** A home with a project folder whose name is Greek. The copies of a call are kept in a folder of the home, that must be empty after. */
async function setup(maxFiles?: number): Promise<Harness> {
  const home = await mkdtemp(join(tmpdir(), "snapshots-home-"));
  folders.push(home);
  const root = join(home, "έργο");
  await mkdir(root);
  return {
    root,
    scratch: join(home, "scratch"),
    maxFiles,
    stores: new Map([[RUN, await recordOf(RUN, root)]]),
  };
}

async function recordOf(runId: string, root: string): Promise<MemoryRunStore> {
  const store = new MemoryRunStore(contractOf(runId, root));
  await store.open();
  return store;
}

function contractOf(runId: string, root: string): TaskContract {
  return {
    run_id: runId,
    session_id: SESSION,
    project: { project_id: "project-1", root, display_name: "Test" },
    base_revision: null,
    contract_revision: 1,
    goal: "a test of the snapshots",
    acceptance_checks: [],
    mode: "ask",
    editable_scope: ["."],
    tool_classes: ["read", "shell"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
  };
}

/** The tool host of the test: the work of a call, with nothing else. stands in: the tools of a model, which need a model and a kernel; the work is a real change of files. */
function standIn(work: () => Promise<void>): ToolHost {
  return {
    tools: [],
    plan: () => Promise.reject(new Error("the test plans nothing")),
    run: async (): Promise<ToolOutcome> => {
      await work();
      return { ok: true, text: "done", effect: "done" };
    },
  };
}

/** A call of the run, as the loop plans it. */
function callOf(
  h: Harness,
  turn: number,
  callId: string,
  effects: ToolPlan["effects"],
  named?: readonly string[],
): PlannedCall {
  return {
    contract: contractOf(RUN, h.root),
    turn,
    callId,
    tool: EDIT,
    values: {},
    plan: {
      ...{ summary: `turn ${turn}`, effects },
      ...(named === undefined ? {} : { named: async () => ({ paths: named, isAll: true }) }),
    },
  };
}

/** One change of the harness, as a tool call makes it: a command when it names no file, else the files that it names. It must run. */
async function change(
  h: Harness,
  turn: number,
  callId: string,
  work: () => Promise<void>,
  effects: ToolPlan["effects"] = [],
  named?: readonly string[],
): Promise<void> {
  const host = withSnapshots({
    host: standIn(work),
    store: h.stores.get(RUN) ?? (await recordOf(RUN, h.root)),
    scratch: h.scratch,
    ...(h.maxFiles === undefined ? {} : { maxFiles: h.maxFiles }),
  });
  try {
    const call = callOf(h, turn, callId, effects, named);
    const outcome = await host.run(call, new AbortController().signal);
    expect(outcome).toMatchObject({ ok: true });
  } finally {
    await host.close();
  }
}

/** What the records say the files were, for the rewind: each run from the one that changed the files on. */
function runsOf(h: Harness) {
  return [...h.stores].map(([runId, store]) => ({ runId, events: store.events }));
}

async function planOf(h: Harness, target: { run?: string; turn?: number } = {}): Promise<Plan> {
  return planRewind(h.root, runsOf(h), {
    session: SESSION,
    run: target.run ?? RUN,
    ...(target.turn === undefined ? {} : { turn: target.turn }),
  });
}

/** Brings the files back. The rewind is a run of its own, and its record is kept with the others. */
async function applyOf(h: Harness, plan: Plan): Promise<Done> {
  const rewindId = `rewind-${h.stores.size + 1}`;
  const record = await recordOf(rewindId, h.root);
  h.stores.set(rewindId, record);
  return applyRewind(h.root, plan, { record, read: (handles) => readKept(h, handles) }, rewindId);
}

const back = async (h: Harness, target: { run?: string; turn?: number } = {}) =>
  applyOf(h, await planOf(h, target));

/** The content kept under these handles, by whichever run kept it. */
async function readKept(h: Harness, handles: readonly string[]): Promise<Buffer> {
  for (const store of h.stores.values()) {
    try {
      return await store.bytes(handles);
    } catch {
      // intentionally ignored: this run does not keep these handles, so the next one is asked
    }
  }
  throw new Error("no run keeps this content");
}

const exists = (file: string) =>
  lstat(file).then(
    () => true,
    () => false,
  );
const textOf = (file: string) => readFile(file, "utf8");

describe("a rewind", () => {
  it("brings back what the harness changed, and takes away a file that it made", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", async () => {
      await writeFile(join(root, "a.txt"), "two");
      await writeFile(join(root, "new.txt"), "x");
    });
    const plan = await planOf(h);
    expect(plan.actions.map((action) => action.path)).toEqual(["a.txt", "new.txt"]);
    const done = await applyOf(h, plan);
    expect({ restored: done.restored, removed: done.removed, failed: done.failed }).toEqual({
      restored: ["a.txt"],
      removed: ["new.txt"],
      failed: [],
    });
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    expect(await exists(join(root, "new.txt"))).toBe(false);
  });

  it("keeps a file that a person changed after the harness, and names it", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    await writeFile(join(root, "a.txt"), "mine");
    const plan = await planOf(h);
    expect(plan.kept).toEqual([
      { path: "a.txt", why: "changed after the harness by somebody else, so it stays" },
    ]);
    await applyOf(h, plan);
    expect(await textOf(join(root, "a.txt"))).toBe("mine");
  });

  it("keeps a change of a person between two changes of the harness, and names it", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "x.txt"), "b0");
    await change(h, 1, "c1", () => writeFile(join(root, "x.txt"), "a1"));
    await writeFile(join(root, "x.txt"), "p");
    await change(h, 2, "c2", () => writeFile(join(root, "x.txt"), "a2"));
    const plan = await planOf(h);
    expect(plan.kept.map((note) => note.path)).toEqual(["x.txt"]);
    expect(plan.actions).toEqual([]);
    await applyOf(h, plan);
    expect(await textOf(join(root, "x.txt"))).toBe("a2");
  });

  it("keeps the state that a person left before the first change of the harness", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "y.txt"), "p0");
    await change(h, 1, "c1", () => writeFile(join(root, "y.txt"), "a1"));
    await back(h);
    expect(await textOf(join(root, "y.txt"))).toBe("p0");
  });

  it("goes back to the state before a turn, and the changes of several turns add up to the oldest state", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    await change(h, 2, "c2", () => writeFile(join(root, "a.txt"), "three"));
    await back(h, { turn: 2 });
    expect(await textOf(join(root, "a.txt"))).toBe("two");
    await back(h);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back the mode of a file", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "run.sh"), "echo\n");
    await chmod(join(root, "run.sh"), 0o644);
    await change(h, 1, "c1", () => chmod(join(root, "run.sh"), 0o600));
    await back(h);
    expect((await stat(join(root, "run.sh"))).mode & 0o777).toBe(0o644);
  });

  it("takes away a link that the harness made, and never touches what the link points to", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => symlink("a.txt", join(root, "link")));
    await back(h);
    expect(await exists(join(root, "link"))).toBe(false);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back a link that the harness removed, as the link it was", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await symlink("a.txt", join(root, "link"));
    await change(h, 1, "c1", () => unlink(join(root, "link")));
    await back(h);
    expect(await readlink(join(root, "link"))).toBe("a.txt");
  });

  it("puts back the name that a file had before a rename, and takes away the new name", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => rename(join(root, "a.txt"), join(root, "b.txt")));
    await back(h);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    expect(await exists(join(root, "b.txt"))).toBe(false);
  });

  it("brings back a file that the harness removed", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => unlink(join(root, "a.txt")));
    await back(h);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back binary content byte for byte, and names in Greek", async () => {
    const h = await setup();
    const { root } = h;
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    await writeFile(join(root, "δυαδικό.bin"), bytes);
    await change(h, 1, "c1", () => writeFile(join(root, "δυαδικό.bin"), "changed"));
    await back(h, { turn: 1 });
    expect(Buffer.compare(await readFile(join(root, "δυαδικό.bin")), bytes)).toBe(0);
  });

  it("names a folder that stands where a file must go, and writes nothing through it", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", async () => {
      await unlink(join(root, "a.txt"));
      await mkdir(join(root, "a.txt"));
      await writeFile(join(root, "a.txt", "inside.txt"), "x");
    });
    await writeFile(join(root, "a.txt", "of a person.txt"), "y");
    const done = await back(h);
    expect(done.failed.map((note) => note.path)).toEqual(["a.txt"]);
    expect(await readdir(join(root, "a.txt"))).toEqual(["of a person.txt"]);
  });

  it("knows no file behind a link that the harness has put in the place of a folder, also where git still lists it", async () => {
    const h = await setup();
    const { root } = h;
    for (const folder of ["dir", "other"]) {
      await mkdir(join(root, folder));
      await writeFile(join(root, folder, "x"), folder);
    }
    const git = (...words: string[]) => promisify(execFile)("git", ["-C", root, ...words]);
    await git("init", "--quiet");
    await git("add", ".");
    await change(h, 1, "c1", async () => {
      await rm(join(root, "dir"), { recursive: true });
      await symlink("other", join(root, "dir"));
    });
    const done = await back(h);
    expect({ kept: done.kept, failed: done.failed }).toEqual({ kept: [], failed: [] });
    expect((await lstat(join(root, "dir"))).isDirectory()).toBe(true);
    expect(await textOf(join(root, "dir", "x"))).toBe("dir");
    expect(await textOf(join(root, "other", "x"))).toBe("other");
  });

  it("says how the disk spells a name now, also when a link stands above the project", async () => {
    const h = await setup();
    const { root } = h;
    const linked = join(root, "..", "linked");
    await symlink(root, linked);
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => rename(join(root, "a.txt"), join(root, "A.txt")));
    for (const top of [root, linked]) {
      const { kept, actions } = await planRewind(top, runsOf(h), { session: SESSION, run: RUN });
      expect(actions).toEqual([]);
      expect(kept).toEqual([{ path: "a.txt", why: "only the letters of its name: it is A.txt" }]);
    }
  });

  it("counts a change once when git has the file under two spellings of its name", async () => {
    const h = await setup();
    const { root } = h;
    const git = (...words: string[]) => promisify(execFile)("git", ["-C", root, ...words]);
    await writeFile(join(root, "a.txt"), "one");
    await git("init", "--quiet");
    await git("add", ".");
    // As a repository has it that was made on a disk where the two are two files.
    const { stdout } = await git("rev-parse", ":a.txt");
    await git("update-index", "--add", "--cacheinfo", `100644,${stdout.trim()},A.txt`);
    // Often, because the two are read side by side and either can be ready first.
    for (let turn = 1; turn <= 40; turn += 1)
      await change(h, turn, `c${turn}`, () => writeFile(join(root, "a.txt"), `at ${turn}`));
    const done = await back(h);
    expect({ kept: done.kept, failed: done.failed }).toEqual({ kept: [], failed: [] });
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("knows that a job in the background which could not begin has changed nothing", async () => {
    const h = await setup();
    const store = h.stores.get(RUN) ?? (await recordOf(RUN, h.root));
    const text = "eight jobs run already";
    const host = withSnapshots({
      // stands in: a kernel that takes no more jobs
      host: {
        ...standIn(async () => undefined),
        run: async () => ({ ok: false, text, effect: "none" }),
      },
      ...{ store, scratch: h.scratch },
    });
    const call = callOf(h, 1, "c1", []);
    const job = { ...call, plan: { ...call.plan, background: true } };
    expect(await host.run(job, new AbortController().signal)).toMatchObject({ text });
    await host.close();
    expect((await planOf(h)).unknown).toEqual([]);
  });

  it("covers a project that the repository around it ignores", async () => {
    const h = await setup();
    const { root } = h;
    const git = (...words: string[]) =>
      promisify(execFile)("git", ["-C", join(root, ".."), ...words]);
    await git("init", "--quiet");
    await writeFile(join(root, "..", ".gitignore"), "*\n");
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    await back(h);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("covers the project also when a repository inside of it has too many files, and says that the rest is not known", async () => {
    const h = await setup(4);
    const { root } = h;
    const git = (folder: string) => promisify(execFile)("git", ["-C", folder, "init", "--quiet"]);
    await mkdir(join(root, "inside"));
    await git(root);
    await git(join(root, "inside"));
    for (let index = 0; index < 5; index += 1)
      await writeFile(join(root, "inside", `f${index}.txt`), "x");
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", async () => {
      await writeFile(join(root, "a.txt"), "two");
      await writeFile(join(root, "inside", "f0.txt"), "changed");
    });
    const done = await back(h);
    expect(done.restored).toEqual(["a.txt"]);
    expect(done.unknown).toEqual([
      {
        path: ".",
        why: "the project has more files than the snapshots keep: the rest is not known",
      },
    ]);
  });

  it("does not touch a file whose content was not kept, and says so", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "big.bin"), Buffer.alloc(MAX_KEPT_BYTES + 1, 7));
    await change(h, 1, "c1", () => writeFile(join(root, "big.bin"), "small"));
    const plan = await planOf(h);
    expect(plan.unknown).toEqual([
      { path: "big.bin", why: "its content was not kept, so it is not touched" },
    ]);
    await applyOf(h, plan);
    expect(await textOf(join(root, "big.bin"))).toBe("small");
  });

  it("touches nothing that it does not know for sure, when a change was cut off", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    // What a program leaves behind when it stops in the middle of a change: the begin of the call, and no end.
    await h.stores.get(RUN)?.append({
      type: "status",
      payload: {
        phase: "files_begin",
        turn: 1,
        call_id: "c1",
        summary: "cut off",
        files: null,
        covered: true,
      },
    });
    await writeFile(join(root, "a.txt"), "changed");
    const plan = await planOf(h);
    expect(plan.unknown).toEqual([
      {
        path: ".",
        why: "a change of the harness was cut off, so nobody knows what it did (cut off)",
      },
    ]);
    expect(plan.actions).toEqual([]);
    await applyOf(h, plan);
    expect(await textOf(join(root, "a.txt"))).toBe("changed");
  });

  it("says that the rest is not known in a project with more files than the snapshots keep", async () => {
    const h = await setup(3);
    const { root } = h;
    for (let index = 0; index < 6; index += 1) await writeFile(join(root, `f${index}.txt`), "x");
    await change(h, 1, "c1", () => writeFile(join(root, "f0.txt"), "changed"));
    const plan = await planOf(h);
    expect(plan.unknown).toEqual([
      {
        path: ".",
        why: "the project has more files than the snapshots keep: the rest is not known",
      },
    ]);
  });

  it("keeps a file that a command names also in a project with more files than the snapshots keep, and says that the rest is not known", async () => {
    const h = await setup(3);
    const { root } = h;
    for (let index = 0; index < 6; index += 1) await writeFile(join(root, `f${index}.txt`), "mine");
    const work = async () => {
      await writeFile(join(root, "f0.txt"), "changed");
      await writeFile(join(root, "f1.txt"), "by a script");
    };
    await change(h, 1, "c1", work, [], ["f0.txt"]);
    const plan = await planOf(h);
    expect(plan.unknown.map(({ path }) => path)).toEqual(["."]);
    await applyOf(h, plan);
    expect(await textOf(join(root, "f0.txt"))).toBe("mine");
    expect(await textOf(join(root, "f1.txt"))).toBe("by a script");
  });

  it("takes no file of a person away because there were too many files before a command and fewer after it", async () => {
    const h = await setup(4);
    const { root } = h;
    for (let index = 0; index < 6; index += 1) await writeFile(join(root, `f${index}.txt`), "mine");
    const fewer = async () => {
      for (const name of ["f3.txt", "f4.txt", "f5.txt"]) await unlink(join(root, name));
    };
    await change(h, 1, "c1", fewer, [], ["f3.txt"]);
    await back(h);
    const there = await Promise.all([0, 1, 2, 3].map((at) => exists(join(root, `f${at}.txt`))));
    expect(there).toEqual([true, true, true, true]);
  });

  it("takes no file of a repository inside of the project away, which had too many files before a command and fewer after it", async () => {
    const h = await setup(4);
    const inside = join(h.root, "inside");
    await mkdir(inside);
    for (const folder of [h.root, inside])
      await promisify(execFile)("git", ["init", "-q"], { cwd: folder });
    await writeFile(join(h.root, "a.txt"), "mine");
    const names = [0, 1, 2, 3, 4, 5].map((at) => join(inside, `f${at}.txt`));
    for (const name of names) await writeFile(name, "mine");
    await change(h, 1, "c1", async () => {
      await writeFile(join(h.root, "a.txt"), "changed");
      for (const name of names.slice(2)) await unlink(name);
    });
    const plan = await planOf(h);
    expect(plan.actions.map(({ path }) => path)).toEqual(["a.txt"]);
    expect(plan.unknown.map(({ path }) => path)).toEqual(["."]);
    await applyOf(h, plan);
    expect(await textOf(join(h.root, "a.txt"))).toBe("mine");
    expect(await Promise.all(names.slice(0, 2).map(exists))).toEqual([true, true]);
  });

  it("names what a command has changed in a repository inside that has too many files only after it, and touches nothing there", async () => {
    const h = await setup(4);
    const inside = join(h.root, "inside");
    await mkdir(inside);
    for (const folder of [h.root, inside])
      await promisify(execFile)("git", ["init", "-q"], { cwd: folder });
    await writeFile(join(inside, "mine.txt"), "mine");
    await writeFile(join(inside, "same.txt"), "mine");
    await change(h, 1, "c1", async () => {
      await writeFile(join(inside, "mine.txt"), "changed");
      for (const at of [0, 1, 2, 3, 4]) await writeFile(join(inside, `made${at}.txt`), "x");
    });
    const plan = await planOf(h);
    expect(plan.actions).toEqual([]);
    expect(plan.kept.map(({ path }) => path)).toEqual(["inside/mine.txt"]);
  });

  it("names a save that a person makes after the plan, and leaves that file as it is", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const plan = await planOf(h);
    await writeFile(join(root, "a.txt"), "saved now");
    const done = await applyOf(h, plan);
    expect(done.failed.map((note) => note.path)).toEqual(["a.txt"]);
    expect(await textOf(join(root, "a.txt"))).toBe("saved now");
  });

  it("is itself a change, and a rewind of it brings back the state before it", async () => {
    const h = await setup();
    const { root } = h;
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const done = await back(h);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    await back(h, { run: done.rewind });
    expect(await textOf(join(root, "a.txt"))).toBe("two");
  });

  it("keeps its copies in a folder of its own that is empty when a call ends, and never reads the project's .git", async () => {
    const h = await setup();
    const { root } = h;
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    await writeFile(join(root, "a.txt"), "one");
    await change(h, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const plan = await planOf(h);
    expect(plan.actions.map((action) => action.path)).toEqual(["a.txt"]);
    // intentionally ignored: a folder that was never made is empty too
    expect(await readdir(h.scratch).catch(() => [])).toEqual([]);
  });

  it("takes a look at a project with 5,000 files, and says how long it takes", async () => {
    const h = await setup();
    const { root } = h;
    for (let folder = 0; folder < 50; folder += 1) {
      await mkdir(join(root, `pkg${folder}`));
      for (let file = 0; file < 100; file += 1) {
        await writeFile(
          join(root, `pkg${folder}`, `module-${file}.ts`),
          `export const value = ${folder * 100 + file};\n`,
        );
      }
    }
    const work = new WorkTree(root, h.scratch);
    const began = performance.now();
    const first = await work.look();
    const firstMs = Math.round(performance.now() - began);
    const again = performance.now();
    const second = await work.look();
    const againMs = Math.round(performance.now() - again);
    await work.close();
    console.log(`look at 5,000 files: first ${firstMs} ms, next ${againMs} ms`);
    expect(first?.size).toBe(5000);
    expect(second?.size).toBe(5000);
    expect(firstMs).toBeLessThan(120_000);
  }, 180_000);
});

describe("a file that git ignores", () => {
  const LOCAL = "local.json";
  /** A project with git that ignores `local.json`, which is there. */
  async function ignoring(): Promise<Harness> {
    const h = await setup();
    await promisify(execFile)("git", ["init", "-q"], { cwd: h.root });
    await writeFile(join(h.root, ".gitignore"), `${LOCAL}\n`);
    await writeFile(join(h.root, LOCAL), "mine");
    // The clock of some disks moves in steps, and the file is there before anything begins.
    await new Promise((done) => setTimeout(done, 20));
    return h;
  }

  it("comes back when the command has named it, also after it was taken away", async () => {
    const h = await ignoring();
    await change(h, 1, "c1", () => writeFile(join(h.root, LOCAL), "x"), [], [LOCAL]);
    await change(h, 2, "c2", () => unlink(join(h.root, LOCAL)), [], [LOCAL]);
    expect((await planOf(h)).actions.map(({ path }) => path)).toEqual([LOCAL]);
    await back(h);
    expect(await textOf(join(h.root, LOCAL))).toBe("mine");
  });

  it("is left alone when no command has named it: somebody else may write there", async () => {
    const h = await ignoring();
    await change(h, 1, "c1", () => writeFile(join(h.root, LOCAL), "by a server"), [], ["a.txt"]);
    expect((await planOf(h)).actions).toEqual([]);
  });

  it.each<[string, (h: Harness) => Promise<void>, string]>([
    ["the list of git", (h) => writeFile(join(h.root, ".gitignore"), "other\n"), "mine"],
    ["the repository", (h) => rm(join(h.root, ".git"), { recursive: true }), "mine"],
    [
      "the list and the file",
      async (h) => {
        await writeFile(join(h.root, ".gitignore"), "other\n");
        await writeFile(join(h.root, LOCAL), "by the command");
      },
      "by the command",
    ],
  ])(
    "was there before a command that changes %s, so no rewind takes it away",
    async (_, work, left) => {
      const h = await ignoring();
      await writeFile(join(h.root, "a.txt"), "one");
      await change(h, 1, "c1", async () => {
        await work(h);
        await writeFile(join(h.root, "made.txt"), "new");
        await rename(join(h.root, "a.txt"), join(h.root, "moved.txt"));
      });
      await back(h);
      expect(await textOf(join(h.root, LOCAL))).toBe(left);
      // What the command has made and moved is as before all the same.
      expect(await exists(join(h.root, "made.txt"))).toBe(false);
      expect(await exists(join(h.root, "moved.txt"))).toBe(false);
      expect(await textOf(join(h.root, "a.txt"))).toBe("one");
    },
  );

  it("has nothing to do with one that a command brings from outside: that one is new, however old it is", async () => {
    const h = await ignoring();
    const outside = join(h.root, "..", "fetched.txt");
    await writeFile(outside, "fetched");
    await new Promise((done) => setTimeout(done, 20));
    await change(h, 1, "c1", () => rename(outside, join(h.root, "here.txt")));
    expect((await planOf(h)).actions.map(({ path }) => path)).toEqual(["here.txt"]);
    await back(h);
    expect(await exists(join(h.root, "here.txt"))).toBe(false);
  });

  it("stays also when a command has given it to git by force", async () => {
    const h = await ignoring();
    await change(h, 1, "c1", async () => {
      await promisify(execFile)("git", ["add", "-f", LOCAL], { cwd: h.root });
    });
    expect((await planOf(h)).actions).toEqual([]);
    expect(await textOf(join(h.root, LOCAL))).toBe("mine");
  });

  it("changed by the command that takes the repository away, stays too", async () => {
    const h = await ignoring();
    await change(h, 1, "c1", async () => {
      await rm(join(h.root, ".git"), { recursive: true });
      await writeFile(join(h.root, LOCAL), "by the command");
    });
    await back(h);
    expect(await textOf(join(h.root, LOCAL))).toBe("by the command");
  });

  it("only since the command, is not gone for that: it stays, or comes back as it was", async () => {
    const h = await ignoring();
    await writeFile(join(h.root, "a.txt"), "one");
    await writeFile(join(h.root, "same.txt"), "same");
    await change(h, 1, "c1", async () => {
      await writeFile(join(h.root, ".gitignore"), "*.txt\n");
      await writeFile(join(h.root, "a.txt"), "two");
    });
    expect((await planOf(h)).actions.map(({ path }) => path).sort()).toEqual([
      ".gitignore",
      "a.txt",
    ]);
    await back(h);
    expect(await textOf(join(h.root, "a.txt"))).toBe("one");
    expect(await textOf(join(h.root, "same.txt"))).toBe("same");
  });

  it("is one file under every spelling, and one that git has is not there twice", async () => {
    const h = await ignoring();
    await writeFile(join(h.root, "a.txt"), "one");
    const work = new WorkTree(h.root, h.scratch);
    try {
      const tree = await work.look(["LOCAL.json", LOCAL, "A.txt", "a.txt"]);
      const isOneName = await exists(join(h.root, "A.txt"));
      const first = isOneName ? "LOCAL.json" : LOCAL;
      expect([...(tree?.keys() ?? [])].sort()).toEqual([".gitignore", "a.txt", first].sort());
    } finally {
      await work.close();
    }
  });

  it("is never one of git itself, a folder, or one behind a link", async () => {
    const h = await ignoring();
    const beside = join(h.root, "..", "beside");
    await mkdir(beside);
    await writeFile(join(beside, "b.txt"), "of somebody else");
    await symlink(beside, join(h.root, "link"));
    await mkdir(join(h.root, "folder"));
    const work = new WorkTree(h.root, h.scratch);
    try {
      const named = [".git/config", ".GIT/config", "link/b.txt", "folder", "nobody.txt"];
      const tree = await work.look(named);
      expect([...(tree?.keys() ?? [])].sort()).toEqual([".gitignore", "link"]);
    } finally {
      await work.close();
    }
  });

  it("whose name the kernel cannot say does not let the command begin", async () => {
    const h = await ignoring();
    let hasRun = false;
    const work = async () => {
      hasRun = true;
    };
    const store = h.stores.get(RUN) ?? (await recordOf(RUN, h.root));
    const host = withSnapshots({ host: standIn(work), store, scratch: h.scratch });
    const call = callOf(h, 1, "c1", []);
    const plan = { ...call.plan, named: () => Promise.reject(new Error("the kernel is gone")) };
    const outcome = await host.run({ ...call, plan }, new AbortController().signal);
    await host.close();
    expect(outcome).toMatchObject({ ok: false, effect: "none" });
    expect(outcome.text).toContain("the kernel is gone");
    expect(hasRun).toBe(false);
  });
});

describe("a look that fails, and a file that a person makes in the moment of a rewind", () => {
  it("a rewind that is at work keeps its half written files", async () => {
    const h = await setup();
    const { root } = h;
    const names = Array.from({ length: 24 }, (_, at) => `f${at}.txt`);
    for (const name of names) await writeFile(join(root, name), Buffer.alloc(2_000_000, name));
    await change(h, 1, "c1", async () => {
      for (const name of names) await writeFile(join(root, name), "two");
    });
    const plan = await planOf(h);
    const before = new Set(h.stores.keys());
    const rewinding = applyOf(h, plan);
    let ended = false;
    void rewinding.finally(() => {
      ended = true;
    });
    let seen = 0;
    while (!ended) {
      // What another rewind reads of it in this moment.
      const open = runsOf(h).filter(({ runId }) => !before.has(runId));
      await dropParts(
        root,
        open.map((run) => ({ ...run, isOpen: true })),
      );
      seen += (await readdir(root)).filter((name) => name.endsWith(".part")).length;
    }
    const done = await rewinding;
    expect({ failed: done.failed, restored: done.restored.length }).toEqual({
      failed: [],
      restored: names.length,
    });
    expect(seen).toBeGreaterThan(0);
  });

  it("a file that is another one by now is neither written over nor taken away", async () => {
    const { root } = await setup();
    const file = join(root, "a.txt");
    const stateOf = (text: string) => {
      const content = Buffer.from(text);
      const state = { kind: "file", sha256: sha256Of(content), mode: 0o644, bytes: content.length };
      return { state: { ...state, kind: "file" as const }, content };
    };
    await writeFile(file, "of the person", { mode: 0o644 });
    const { state: old } = stateOf("two");
    const changed = { code: "ERR_FILE_CHANGED" };
    await expect(putBack(root, "a.txt", old, stateOf("one"))).rejects.toMatchObject(changed);
    await expect(takeAway(root, "a.txt", old)).rejects.toMatchObject(changed);
    expect(await textOf(file)).toBe("of the person");
    expect(await readdir(root)).toEqual(["a.txt"]);
  });

  it.each(["file", "link"] as const)(
    "a file that a person makes at the very moment in which a %s comes back is never lost",
    async (kind) => {
      const { root } = await setup();
      const content = Buffer.from("one");
      const state = { kind, sha256: sha256Of(content), mode: 0o644, bytes: content.length };
      let wins = 0;
      // The person comes a little later after each time that they were first, and a little earlier after the others: so nearly every
      // round is about the moment itself.
      let delay = 0;
      for (let round = 0; round < 400; round += 1) {
        const [path, file] = [`f${round}`, join(root, `f${round}`)];
        const until = performance.now() + delay;
        const person = async () => {
          while (performance.now() < until) await new Promise((done) => setImmediate(done));
          await writeFile(file, "mine", { flag: "wx" });
        };
        const [, made] = await Promise.allSettled([
          putBack(root, path, null, { state, content }),
          person(),
        ]);
        const isFirst = made.status === "fulfilled";
        delay = Math.max(0, delay + (isFirst ? 0.2 : -0.2));
        if (!isFirst) continue;
        wins += 1;
        expect(await textOf(file)).toBe("mine");
      }
      expect(wins).toBeGreaterThan(0);
    },
  );

  it("before a change: the call is not run, and the answer says why", async () => {
    const h = await setup();
    await mkdir(join(h.root, "locked"));
    await writeFile(join(h.root, "locked", "x.txt"), "one");
    await chmod(join(h.root, "locked"), 0o000); // nobody may look into the folder: the look before the change fails
    let ran = false;
    const host = withSnapshots({
      host: standIn(async () => {
        ran = true;
      }),
      store: h.stores.get(RUN) ?? (await recordOf(RUN, h.root)),
      scratch: h.scratch,
    });
    try {
      const outcome = await host.run(
        callOf(h, 1, "c1", [{ kind: "file_write", target: "locked/x.txt", after_sha256: null }]),
        new AbortController().signal,
      );
      expect(outcome).toMatchObject({ ok: false, effect: "none" });
      expect(outcome.text).toContain("It was not run");
      expect(ran).toBe(false);
    } finally {
      await host.close();
      await chmod(join(h.root, "locked"), 0o755);
    }
  });

  it("after a change: the answer of the call stays, and the change stays open in the record", async () => {
    const h = await setup();
    await mkdir(join(h.root, "d"));
    await writeFile(join(h.root, "d", "x.txt"), "one");
    const host = withSnapshots({
      host: standIn(async () => {
        // the folder can no longer be read: the look after the change fails, and the change is not closed in the record
        await chmod(join(h.root, "d"), 0o000);
      }),
      store: h.stores.get(RUN) ?? (await recordOf(RUN, h.root)),
      scratch: h.scratch,
    });
    try {
      const outcome = await host.run(
        callOf(h, 1, "c1", [{ kind: "file_write", target: "d/x.txt", after_sha256: null }]),
        new AbortController().signal,
      );
      expect(outcome).toMatchObject({ ok: true, text: "done" });
      await host.close();
      const plan = await planOf(h);
      expect(plan.unknown.map((note) => note.path)).toEqual(["d/x.txt"]);
      expect(plan.actions).toEqual([]);
      await applyOf(h, plan);
    } finally {
      await chmod(join(h.root, "d"), 0o755);
    }
    expect(await textOf(join(h.root, "d", "x.txt"))).toBe("one");
  });

  it("a file that a person makes where a rewind puts one is not written over", async () => {
    const h = await setup();
    await writeFile(join(h.root, "a.txt"), "person");
    const content = Buffer.from("old");
    const next = {
      state: {
        kind: "file" as const,
        sha256: sha256Of(content),
        mode: 0o644,
        bytes: content.length,
      },
      content,
    };
    await expect(putBack(h.root, "a.txt", null, next)).rejects.toMatchObject({
      code: "ERR_FILE_CHANGED",
    });
    expect(await textOf(join(h.root, "a.txt"))).toBe("person");
  });
});

describe("what is read of a project", () => {
  it("a project without git: node_modules is not read into the look", async () => {
    const h = await setup();
    const { root } = h;
    await mkdir(join(root, "node_modules"));
    await writeFile(join(root, "node_modules", "dep.js"), "x");
    await writeFile(join(root, "src.ts"), "y");
    const work = new WorkTree(root, h.scratch);
    try {
      const tree = await work.look();
      expect([...(tree?.keys() ?? [])]).toEqual(["src.ts"]);
    } finally {
      await work.close();
    }
  });

  it("a project with git: what git ignores is not read into the look", async () => {
    const h = await setup();
    const { root } = h;
    await promisify(execFile)("git", ["init", "-q"], { cwd: root });
    await writeFile(join(root, ".gitignore"), "target/\n");
    await mkdir(join(root, "target"));
    await writeFile(join(root, "target", "out.bin"), "out");
    await writeFile(join(root, "a.txt"), "one");
    const work = new WorkTree(root, h.scratch);
    try {
      const tree = await work.look();
      expect([...(tree?.keys() ?? [])].sort()).toEqual([".gitignore", "a.txt"]);
    } finally {
      await work.close();
    }
  });

  it("a project whose git never answers: the files are looked for without it, and it is ended", async () => {
    const h = await setup();
    const { root } = h;
    const git = promisify(execFile);
    await git("git", ["init", "-q"], { cwd: root });
    await writeFile(join(root, "a.txt"), "one");
    // Git reads this settings file for every question, and waits for somebody to write into it.
    const pipe = join(root, ".git", "never");
    await git("mkfifo", [pipe]);
    await writeFile(join(root, ".git", "config"), "[include]\n\tpath = never\n");
    const work = new WorkTree(root, h.scratch, undefined, 300);
    try {
      const tree = await work.look();
      expect([...(tree?.keys() ?? [])]).toEqual(["a.txt"]);
      const { stdout } = await git("ps", ["-axo", "args="]);
      expect(stdout.split("\n").filter((line) => line.includes(`-C ${root} `))).toEqual([]);
      // It is not asked again, so a run waits for it once, and both of its looks are of one kind.
      await writeFile(join(root, ".git", "config"), "");
      await writeFile(join(root, ".git", "info", "exclude"), "b.txt\n");
      await writeFile(join(root, "b.txt"), "two");
      expect([...((await work.look()) ?? new Map()).keys()]).toEqual(["a.txt", "b.txt"]);
    } finally {
      await work.close();
    }
  });
});
