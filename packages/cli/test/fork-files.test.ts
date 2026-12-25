/** `fork --files` from the command line, over the real kernel: the files of a turn go into a copy of the project, and the project is not
 * changed. The model is a replay server (plan H12, H13). */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { bash, Workshop, writes } from "./support/workshop.ts";

let shop: Workshop;

beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

/** Every file of the folder with its digest, the git folder aside. */
function treeOf(
  root: string,
  folder = root,
  found = new Map<string, string>(),
): Map<string, string> {
  for (const entry of readdirSync(folder, { withFileTypes: true })) {
    if (entry.name === ".git") continue;
    const absolute = join(folder, entry.name);
    if (entry.isDirectory()) treeOf(root, absolute, found);
    else
      found.set(
        relative(root, absolute),
        createHash("sha256").update(readFileSync(absolute)).digest("hex"),
      );
  }
  return found;
}

describe("fork --files", () => {
  it("brings the files of turn N into a copy of the project, and the project is not changed", async () => {
    await shop.scene([
      writes("n.txt", "πρώτο\n", "c1"),
      bash("rm a.txt", "c2"),
      writes("b.txt", "δύο\n", "c3"),
      says(text("Έγινε.")),
    ]);
    // The shell command asks first: the person says yes once, while the run waits for the answer.
    const going = shop.cli([
      "run",
      "Κάνε τέσσερα βήματα",
      "-m",
      "accept-edits",
      "--wait-minutes",
      "5",
      "--json",
    ]);
    const code = await shop.questionCode();
    expect((await shop.cli(["approve", code, "--yes"])).exit).toBe(0);
    const first = await going;
    expect(first.exit, first.err).toBe(0);
    const { run_id } = first.json() as { run_id: string };
    // The run made n.txt and b.txt, and deleted a.txt, which the commit has.
    expect(existsSync(shop.inProject("a.txt"))).toBe(false);
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);
    const root = shop.inProject(".");
    const before = treeOf(root);
    const status = shop.git("status", "--porcelain");

    const made = await shop.cli(["fork", "last", "--turn", "1", "--files", "--json"]);

    expect(made.exit, made.err).toBe(0);
    const { copy } = made.json() as {
      copy: {
        folder: string;
        branch: string;
        done: { restored: string[]; removed: string[]; failed: unknown[] };
      };
    };
    expect(copy.done.failed).toEqual([]);
    expect(copy.done.restored).toEqual(["a.txt"]);
    expect(copy.done.removed).toEqual(["b.txt"]);

    // The copy has the files of turn 1: the one made in it, and the one that a later turn deleted. The file made later is not there.
    // What the person reads says where the copy is, and that the project is not changed.
    const said = await shop.cli(["fork", run_id, "--turn", "1", "--files"]);
    expect(said.exit, said.err).toBe(0);
    expect(said.out).toContain("the files of turn 1 are in");
    expect(said.out).toContain("The project is not changed");
    expect(said.out).toContain("other changes of the project that are in no commit are not in it");
    expect(readFileSync(join(copy.folder, "n.txt"), "utf8")).toBe("πρώτο\n");
    expect(readFileSync(join(copy.folder, "a.txt"), "utf8")).toBe("ένα\n");
    expect(existsSync(join(copy.folder, "b.txt"))).toBe(false);

    // The project is the same as before the fork: its files and its status. Only the copy is new.
    expect(treeOf(root)).toEqual(before);
    expect(shop.git("status", "--porcelain")).toBe(status);
    expect(existsSync(shop.inProject("a.txt"))).toBe(false);
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);
  });
});
