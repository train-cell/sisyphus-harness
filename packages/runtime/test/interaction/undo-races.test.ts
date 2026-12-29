/** A command can still run while a turn is undone, and exchange a folder of the project for a link. The undo follows it nowhere. */
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../../importers/test/support/folder.ts";
import { flipping } from "../../../tools/test/support/flipper.ts";
import { look, putBack, type Seen, sha256Of, takeAway } from "../../src/interaction/files.ts";
import { WorkTree } from "../../src/interaction/work-tree.ts";

afterEach(removeFolders);

const fileOf = (text: string): Seen & { content: Buffer } => {
  const content = Buffer.from(text);
  const state = {
    kind: "file",
    sha256: sha256Of(content),
    mode: 0o644,
    bytes: content.length,
  } as const;
  return { state, content };
};

describe("a folder that is a link again and again while a turn is undone", () => {
  it("leads no file that is brought back to the other place", async () => {
    const root = folderWith({ "src/a.txt": "same\n" });
    const other = folderWith({ "a.txt": "same\n" });
    const before = statSync(other, { bigint: true }).mtimeNs;
    const flipper = await flipping(join(root, "src"), other);
    let done = 0;
    try {
      for (let round = 0; round < 1_500 || (done === 0 && round < 20_000); round += 1) {
        const [name, now] =
          round % 2 === 0 ? [`src/new-${round}.txt`, null] : ["src/a.txt", fileOf("same\n").state];
        await putBack(root, name, now, fileOf("same\n")).then(
          () => {
            done += 1;
          },
          () => undefined,
        );
      }
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect(done).toBeGreaterThan(0);
    expect(readdirSync(other)).toEqual(["a.txt"]);
    expect(statSync(other, { bigint: true }).mtimeNs).toBe(before);
  }, 120_000);

  it("takes no file away from the other place", async () => {
    const root = folderWith({ "src/a.txt": "same\n" });
    const other = folderWith({ "a.txt": "same\n" });
    const before = statSync(other, { bigint: true }).mtimeNs;
    const flipper = await flipping(join(root, "src"), other);
    let done = 0;
    try {
      for (let round = 0; round < 3_000 || (done === 0 && round < 20_000); round += 1) {
        const seen = await look(root, "src/a.txt");
        if (seen === null) {
          // Its own one was taken away, so there is a new one for the next round.
          const putting = putBack(root, "src/a.txt", null, fileOf("same\n"));
          await putting.catch(() => undefined); // intentionally ignored: the folder was a link, and a later round does it
          continue;
        }
        await takeAway(root, "src/a.txt", seen.state).then(
          () => {
            done += 1;
          },
          () => undefined,
        );
      }
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect(done).toBeGreaterThan(0);
    expect(readdirSync(other)).toEqual(["a.txt"]);
    expect(statSync(other, { bigint: true }).mtimeNs).toBe(before);
  }, 120_000);

  it("keeps nothing of the other place as the state of a file", async () => {
    const root = folderWith({ "src/a.txt": "inside\n" });
    const other = folderWith({ "a.txt": "outside\n" });
    const flipper = await flipping(join(root, "src"), other);
    const seen = new Set<string>();
    try {
      for (let round = 0; round < 1_500; round += 1) {
        const scratch = folderWith({});
        const work = new WorkTree(root, scratch);
        const state = (await work.look())?.get("src/a.txt");
        const kept = state === undefined ? null : await work.content(state);
        if (kept !== null) seen.add(String(kept));
        const one = await look(root, "src/a.txt");
        if (one !== null) seen.add(String(one.content));
        await work.close();
      }
      expect(flipper.isWorking()).toBe(true);
    } finally {
      await flipper.stop();
    }
    expect([...seen]).toEqual(["inside\n"]);
  }, 120_000);
});
