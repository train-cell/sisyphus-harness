/**
 * Git that does not answer, in the copies of tries and of the work (edge case row 39: quitting, resuming or using a worktree hung when git
 * did not answer). The repository names a pipe in its own config, and nobody writes into it, so every git call in it waits: the drop must
 * end anyway, and the copy must be taken away.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BRAND } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { dropCopy } from "../src/work/copy.ts";
import { dropTrial, trialName } from "../src/work/trial-copy.ts";

const WAIT_MS = 20_000;
const LIMIT = { timeout: 300 };

let home = "";
let root = "";
let pipe = "";

beforeAll(() => {
  home = mkdtempSync(join(tmpdir(), "trial-git-"));
  root = join(home, "project");
  mkdirSync(root);
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      ["-C", root, "-c", "user.name=test", "-c", "user.email=test@example.com", ...args],
      {
        encoding: "utf8",
      },
    );
  git("init", "-q", "-b", "main");
  writeFileSync(join(root, "a.txt"), "one\n");
  git("add", "-A");
  git("commit", "-qm", "first");
  // Git reads this include for every question it is asked, and waits for the pipe to be written into.
  pipe = join(home, "pipe");
  execFileSync("mkfifo", [pipe]);
  git("config", "include.path", pipe);
});

afterAll(() => rmSync(home, { recursive: true, force: true }));

/**
 * Ends the git that a drop has left waiting on the pipe, when the drop did not end by itself. Only processes whose command line holds
 * the folder of this test are ended: they were started by this test, and the folder is unique to it.
 */
function endLeftovers(): void {
  const listed = execFileSync("ps", ["-axo", "pid=,args="], { encoding: "utf8" });
  for (const line of listed.split("\n")) {
    if (!line.includes(home)) continue;
    const pid = Number(line.trim().split(/\s+/)[0]);
    if (Number.isInteger(pid) && pid > 0) process.kill(pid, "SIGKILL");
  }
}

/** Whether the promise ends within the time, without keeping the test waiting for it. */
async function endsWithin(work: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<false>((done) => {
    timer = setTimeout(() => done(false), ms);
  });
  try {
    return await Promise.race([work.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

describe("git that does not answer, in the copies", () => {
  it("does not hold up the taking away of a try, and takes its copy away", async () => {
    const name = trialName();
    const copy = `${root}-${BRAND.command}/${name}`;
    mkdirSync(copy, { recursive: true });
    writeFileSync(join(copy, "b.txt"), "try\n");
    try {
      expect(await endsWithin(dropTrial(root, name, LIMIT), WAIT_MS)).toBe(true);
      expect(existsSync(copy)).toBe(false);
    } finally {
      endLeftovers();
    }
  }, 60_000);

  it("does not hold up the taking away of a copy of the work", async () => {
    const folder = `${root}-${BRAND.command}/work-copy`;
    const branch = `${BRAND.command}/work-copy`;
    try {
      expect(await endsWithin(dropCopy(root, { folder, branch }, LIMIT), WAIT_MS)).toBe(true);
    } finally {
      endLeftovers();
    }
  }, 60_000);
});
