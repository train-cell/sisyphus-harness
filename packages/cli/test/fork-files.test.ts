/** `fork --files` from the command line, over the real kernel: the files of a turn go into a copy of the project, and the project is not
 * changed. The model is a replay server (plan H12, H13). */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { BRAND } from "@harness/protocol";
import { MAX_KEPT_BYTES } from "@harness/runtime";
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
    expect(readFileSync(join(copy.folder, "n.txt"), "utf8")).toBe("πρώτο\n");
    expect(readFileSync(join(copy.folder, "a.txt"), "utf8")).toBe("ένα\n");
    expect(existsSync(join(copy.folder, "b.txt"))).toBe(false);

    // The project is the same as before the fork: its files and its status. Only the copy is new.
    expect(treeOf(root)).toEqual(before);
    expect(shop.git("status", "--porcelain")).toBe(status);
    expect(existsSync(shop.inProject("a.txt"))).toBe(false);
    expect(existsSync(shop.inProject("b.txt"))).toBe(true);
  });

  const EDITS = ["-m", "accept-edits"];

  it("has what the earlier runs of the conversation made, and names what a person has in no commit", async () => {
    await shop.scene([writes("πρώτο.txt", "1\n"), says(text("Ένα."))]);
    expect((await shop.cli(["run", "Κάνε το πρώτο", ...EDITS])).exit).toBe(0);
    await shop.modelSays([
      writes("δεύτερο.txt", "2\n"),
      writes("τρίτο.txt", "3\n"),
      says(text("Δύο.")),
    ]);
    const second = await shop.cli(["run", "Κάνε το δεύτερο", "--continue", ...EDITS, "--json"]);
    expect(second.exit, second.err).toBe(0);
    writeFileSync(shop.inProject("δικό μου.txt"), "ο άνθρωπος\n");
    // `last` is the last work that was asked for. The files of a fork come with a run of their own, which is none.
    for (const _ of [1, 2]) {
      const made = await shop.cli(["fork", "last", "--turn", "1", "--files", "--json"]);
      expect(made.exit, made.err).toBe(0);
      const { copy, gaps, is_partial, parent } = made.json() as {
        copy: { folder: string };
        gaps: { code: string; paths?: string[] }[];
        is_partial: boolean;
        parent: { run_id: string };
      };
      expect(parent.run_id).toBe((second.json() as { run_id: string }).run_id);
      expect(readFileSync(join(copy.folder, "πρώτο.txt"), "utf8")).toBe("1\n");
      expect(readFileSync(join(copy.folder, "δεύτερο.txt"), "utf8")).toBe("2\n");
      expect(existsSync(join(copy.folder, "τρίτο.txt"))).toBe(false);
      expect(existsSync(join(copy.folder, "δικό μου.txt"))).toBe(false);
      expect(is_partial).toBe(true);
      // A gap is a code with its values: the one about the files in no commit names the file, and the copy is not told about the others.
      expect(gaps).toEqual([{ code: "others_changed", paths: ["δικό μου.txt"] }]);
    }
  });

  it("leaves no copy and no conversation when a file cannot be copied", async () => {
    await shop.scene([writes("μεγάλο.txt", "μικρό\n"), says(text("Έγινε."))]);
    expect((await shop.cli(["run", "Γράψε το", ...EDITS])).exit).toBe(0);
    writeFileSync(shop.inProject("μεγάλο.txt"), Buffer.alloc(MAX_KEPT_BYTES + 1, "α"));
    const sessions = async () => (await shop.cli(["sessions", "--json"])).out;
    const before = await sessions();
    const said = await shop.cli(["fork", "last", "--files"]);
    expect(said.exit, said.out).not.toBe(0);
    expect(said.err).toContain("μεγάλο.txt is too long to copy");
    expect(await sessions()).toBe(before);
    expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
    expect(shop.git("branch", "--list", `${BRAND.command}/*`)).toBe("");
  });
});
