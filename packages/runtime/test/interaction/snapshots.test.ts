/** Snapshots and rewind over the real files of a project in a temporary folder (plan §7.6). Nothing here stands in for our own code. */
import {
  chmod,
  lstat,
  mkdir,
  mkdtemp,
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
import { afterEach, describe, expect, it } from "vitest";
import { applyRewind, planRewind } from "../../src/interaction/rewind.ts";
import {
  bracketed,
  capture,
  MOST_KEPT_BYTES,
  type Store,
  storeFor,
} from "../../src/interaction/work-tree.ts";

const folders: string[] = [];

afterEach(async () => {
  await Promise.all(
    folders.splice(0).map((folder) => rm(folder, { recursive: true, force: true })),
  );
});

/** A home with a project folder whose name is Greek, and the store of the project beside it. */
async function setup(most?: number): Promise<{ home: string; root: string; store: Store }> {
  const home = await mkdtemp(join(tmpdir(), "snapshots-home-"));
  folders.push(home);
  const root = join(home, "έργο");
  await mkdir(root);
  const store = storeFor(home, root, most);
  return { home, root, store };
}

const SESSION = "session-1";
const RUN = "run-1";
const call = (turn: number, callId: string) => ({ session: SESSION, run: RUN, turn, callId });
const exists = (file: string) =>
  lstat(file).then(
    () => true,
    () => false,
  );
const textOf = (file: string) => readFile(file, "utf8");

/** One change of the harness, as a tool call makes it. */
const change = (
  root: string,
  store: Store,
  turn: number,
  callId: string,
  work: () => Promise<void>,
) => bracketed(root, store, call(turn, callId), work);

describe("a rewind", () => {
  it("brings back what the harness changed, and takes away a file that it made", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", async () => {
      await writeFile(join(root, "a.txt"), "two");
      await writeFile(join(root, "new.txt"), "x");
    });
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    expect(plan.actions.map((action) => action.path)).toEqual(["a.txt", "new.txt"]);
    const done = await applyRewind(root, store, plan);
    expect({ restored: done.restored, removed: done.removed, failed: done.failed }).toEqual({
      restored: ["a.txt"],
      removed: ["new.txt"],
      failed: [],
    });
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    expect(await exists(join(root, "new.txt"))).toBe(false);
  });

  it("keeps a file that a person changed after the harness, and names it", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    await writeFile(join(root, "a.txt"), "mine");
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    expect(plan.kept).toEqual([
      { path: "a.txt", why: "changed by a person after the harness, so it stays" },
    ]);
    await applyRewind(root, store, plan);
    expect(await textOf(join(root, "a.txt"))).toBe("mine");
  });

  it("goes back to the state before a turn, and the changes of several turns add up to the oldest state", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    await change(root, store, 2, "c2", () => writeFile(join(root, "a.txt"), "three"));
    await applyRewind(
      root,
      store,
      await planRewind(root, store, { session: SESSION, run: RUN, turn: 2 }),
    );
    expect(await textOf(join(root, "a.txt"))).toBe("two");
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back the mode of a file", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "run.sh"), "echo\n");
    await chmod(join(root, "run.sh"), 0o644);
    await change(root, store, 1, "c1", () => chmod(join(root, "run.sh"), 0o600));
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect((await stat(join(root, "run.sh"))).mode & 0o777).toBe(0o644);
  });

  it("takes away a link that the harness made, and never touches what the link points to", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => symlink("a.txt", join(root, "link")));
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await exists(join(root, "link"))).toBe(false);
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back a link that the harness removed, as the link it was", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await symlink("a.txt", join(root, "link"));
    await change(root, store, 1, "c1", () => unlink(join(root, "link")));
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await readlink(join(root, "link"))).toBe("a.txt");
  });

  it("puts back the name that a file had before a rename, and takes away the new name", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => rename(join(root, "a.txt"), join(root, "b.txt")));
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    expect(await exists(join(root, "b.txt"))).toBe(false);
  });

  it("brings back a file that the harness removed", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => unlink(join(root, "a.txt")));
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await textOf(join(root, "a.txt"))).toBe("one");
  });

  it("brings back binary content byte for byte, and names in Greek", async () => {
    const { root, store } = await setup();
    const bytes = Buffer.from(Array.from({ length: 256 }, (_, index) => index));
    await change(root, store, 1, "c1", async () => {
      await writeFile(join(root, "δυαδικό.bin"), bytes);
    });
    await applyRewind(root, store, await planRewind(root, store, { session: SESSION, run: RUN }));
    expect(await exists(join(root, "δυαδικό.bin"))).toBe(false);
    await writeFile(join(root, "δυαδικό.bin"), bytes);
    await change(root, store, 2, "c2", () => writeFile(join(root, "δυαδικό.bin"), "changed"));
    await applyRewind(
      root,
      store,
      await planRewind(root, store, { session: SESSION, run: RUN, turn: 2 }),
    );
    expect(Buffer.compare(await readFile(join(root, "δυαδικό.bin")), bytes)).toBe(0);
  });

  it("names a folder that stands where a file must go, and writes nothing through it", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", async () => {
      await unlink(join(root, "a.txt"));
      await mkdir(join(root, "a.txt"));
      await writeFile(join(root, "a.txt", "inside.txt"), "x");
    });
    const done = await applyRewind(
      root,
      store,
      await planRewind(root, store, { session: SESSION, run: RUN }),
    );
    expect(done.failed.map((note) => note.path)).toEqual(["a.txt"]);
    expect((await lstat(join(root, "a.txt"))).isDirectory()).toBe(true);
    expect(await exists(join(root, "a.txt", "inside.txt"))).toBe(false);
  });

  it("does not touch a file whose content was not kept, and says so", async () => {
    const { root, store } = await setup();
    await change(root, store, 1, "c1", () =>
      writeFile(join(root, "big.bin"), Buffer.alloc(MOST_KEPT_BYTES + 1, 7)),
    );
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    expect(plan.unknown).toEqual([
      { path: "big.bin", why: "its content was not kept, so it cannot be brought back" },
    ]);
    await applyRewind(root, store, plan);
    expect((await stat(join(root, "big.bin"))).size).toBe(MOST_KEPT_BYTES + 1);
  });

  it("touches nothing that it does not know for sure, when a change was cut off", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    // What a program leaves behind when it stops in the middle of a change: the begin of the call, and no end.
    const begun = await capture(root, store);
    await store.append({
      at: new Date().toISOString(),
      session: SESSION,
      run: RUN,
      turn: 1,
      call: "c1",
      phase: "begin",
      manifest: begun.id,
    });
    await writeFile(join(root, "a.txt"), "changed");
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    expect(plan.unknown).toEqual([
      { path: "a.txt", why: "a change of the harness was cut off, so nobody knows" },
    ]);
    expect(plan.actions).toEqual([]);
    await applyRewind(root, store, plan);
    expect(await textOf(join(root, "a.txt"))).toBe("changed");
  });

  it("says that the rest is not known in a project with more files than the snapshots keep", async () => {
    const { root, store } = await setup(3);
    for (let index = 0; index < 6; index += 1) await writeFile(join(root, `f${index}.txt`), "x");
    await change(root, store, 1, "c1", () => writeFile(join(root, "f0.txt"), "changed"));
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    expect(plan.unknown).toEqual([
      {
        path: ".",
        why: "the project has more files than the snapshots keep: the rest is not known",
      },
    ]);
  });

  it("keeps a save that a person makes in the same moment as the rewind", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    await writeFile(join(root, "a.txt"), "saved now");
    const done = await applyRewind(root, store, plan);
    expect(done.kept.map((note) => note.path)).toEqual(["a.txt"]);
    expect(await textOf(join(root, "a.txt"))).toBe("saved now");
  });

  it("refuses to run while another change of the project is under way", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const plan = await planRewind(root, store, { session: SESSION, run: RUN });
    await store.locked(async () => {
      await expect(applyRewind(root, store, plan)).rejects.toMatchObject({
        code: "ERR_SNAPSHOT_BUSY",
      });
    });
    expect(await textOf(join(root, "a.txt"))).toBe("two");
  });

  it("is itself a change, and a rewind of it brings back the state before it", async () => {
    const { root, store } = await setup();
    await writeFile(join(root, "a.txt"), "one");
    await change(root, store, 1, "c1", () => writeFile(join(root, "a.txt"), "two"));
    const done = await applyRewind(
      root,
      store,
      await planRewind(root, store, { session: SESSION, run: RUN }),
    );
    expect(await textOf(join(root, "a.txt"))).toBe("one");
    await applyRewind(
      root,
      store,
      await planRewind(root, store, { session: SESSION, run: done.rewind }),
    );
    expect(await textOf(join(root, "a.txt"))).toBe("two");
  });

  it("keeps the snapshots outside the project, and the project's own .git is never read into them", async () => {
    const { root, store } = await setup();
    expect(store.dir.startsWith(root)).toBe(false);
    await mkdir(join(root, ".git"));
    await writeFile(join(root, ".git", "HEAD"), "ref: refs/heads/main\n");
    const manifest = await capture(root, store);
    expect(Object.keys(manifest.entries)).toEqual([]);
  });

  it("takes a snapshot of a project with 5,000 files, and says how long it takes", async () => {
    const { root, store } = await setup();
    for (let folder = 0; folder < 50; folder += 1) {
      await mkdir(join(root, `pkg${folder}`));
      for (let file = 0; file < 100; file += 1) {
        await writeFile(
          join(root, `pkg${folder}`, `module-${file}.ts`),
          `export const value = ${folder * 100 + file};\n`,
        );
      }
    }
    const began = performance.now();
    const first = await capture(root, store);
    const firstMs = Math.round(performance.now() - began);
    const again = performance.now();
    const second = await capture(root, store);
    const againMs = Math.round(performance.now() - again);
    console.log(`snapshot of 5,000 files: first ${firstMs} ms, next ${againMs} ms`);
    expect(Object.keys(first.entries)).toHaveLength(5050);
    expect(second.partial).toBe(false);
    expect(firstMs).toBeLessThan(120_000);
  }, 180_000);
});
