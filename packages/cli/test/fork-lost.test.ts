/** What a fork with files leaves behind when it fails (plan H12). The first test kills a real kernel, so this file has one of its own.
 * The replay server stands in for the model. */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { dropFilled } from "../src/work/copy.ts";
import { atTerminal } from "./support/stand-ins.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
const folders: string[] = [];
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(async () => {
  await shop.close();
  for (const folder of folders) rmSync(folder, { recursive: true, force: true });
});

const git = (folder: string, ...words: string[]) =>
  execFileSync("git", ["-C", folder, "-c", "user.name=t", "-c", "user.email=t", ...words], {
    encoding: "utf8",
  });

describe("a fork with files that fails", () => {
  it("names the conversation that has begun and has no files, when the kernel is lost on the way", async () => {
    await shop.scene([
      bash("true", "c1"),
      bash("for i in $(seq 400); do echo $i > f$i.txt; done", "c2"),
      says(text("Έγινε.")),
    ]);
    const said = await shop.cli(["run", "Κάνε τα", "-m", "accept-edits", "--json"], atTerminal());
    expect(said.exit, said.err).toBe(0);
    const { run_id } = said.json() as { run_id: string };
    const sessions = async () =>
      (await shop.at.system.call("ledger.session_list", { limit: 500 })).sessions;
    expect(await sessions()).toHaveLength(1);
    const going = shop.cli(["fork", run_id, "--turn", "1", "--files"]);
    // The undo in the copy has begun when the new conversation has a run.
    let made: string | undefined;
    for (let runs = 0; runs === 0; ) {
      made = (await sessions()).find((one) => one.parent_session_id !== null)?.session_id;
      if (made === undefined) continue;
      runs = (await shop.at.system.call("run.list", { session_id: made })).runs.length;
    }
    await killKernel(shop.at.kernel);
    const failed = await going;
    expect(failed.exit).not.toBe(0);
    expect(failed.err.replaceAll("\n", " ")).toContain(`the new conversation ${made} had begun`);
    expect(existsSync(`${shop.root}-${BRAND.command}`)).toBe(false);
    expect(readFileSync(shop.inProject("f400.txt"), "utf8")).toBe("400\n");
  });

  it("takes its own copy away and nothing else, also when the copy is broken and another repository is around it", async () => {
    const outer = mkdtempSync(join(tmpdir(), "fork-lost-"));
    folders.push(outer);
    git(outer, "init", "--quiet");
    writeFileSync(join(outer, "of the person.txt"), "in no commit");
    git(outer, "add", ".");
    const [root, folder] = [join(outer, "project"), join(outer, "project-copy")];
    mkdirSync(root);
    git(root, "init", "--quiet", "-b", "main");
    git(root, "commit", "--quiet", "--allow-empty", "-m", "first");
    git(root, "worktree", "add", "--quiet", "-b", "copy", folder);
    rmSync(join(folder, ".git"));
    writeFileSync(join(folder, "x.txt"), "x");
    await dropFilled(root, { folder, branch: "copy" });
    expect(readFileSync(join(outer, "of the person.txt"), "utf8")).toBe("in no commit");
    expect(git(outer, "status", "--porcelain")).toContain("A  ");
  });
});
