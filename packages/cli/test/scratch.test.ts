/** The copies of files that a killed program leaves in the app home (plan §7.6). The program is a real one and a real SIGKILL ends it; the
 * replay server stands in for the model. */
import { spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, onTestFinished } from "vitest";
import { args, call, calls, closeReplays, says, text } from "../../runtime/test/support/replay.ts";
import { cutOff } from "./support/cut-off.ts";
import { bash, Workshop } from "./support/workshop.ts";

let shop: Workshop;
beforeAll(async () => {
  shop = await Workshop.open();
});
afterEach(closeReplays);
afterAll(() => shop.close());

const another = async () => {
  await shop.scene([bash("true"), says(text("Ναι."))]);
  const said = await shop.cli(["run", "Κάτι άλλο", "-m", "accept-edits"]);
  expect(said.exit, said.err).toBe(0);
};

describe("the copies of the files of a run whose program was killed", () => {
  it("stay as long as somebody can go on with the run, and go when it has ended and another one begins", async () => {
    await shop.scene([
      bash("true", "c1"),
      calls(call("c2", "bash"), args({ command: "touch new" })),
      says(text("Ναι.")),
    ]);
    const run = await cutOff(shop, "Κάνε το", undefined, ["-m", "accept-edits"]);
    const scratch = join(shop.at.home, "scratch");
    const left = join(scratch, run);
    const [copies = ""] = readdirSync(left);
    const texts = readdirSync(join(left, copies)).map((one) =>
      readFileSync(join(left, copies, one), "utf8"),
    );
    expect(texts).toContain("ένα\n");
    // stands in: a Chromium that has not heard that its program is gone. A real one ends by itself, unless it hangs.
    const profile = join(left, "browser-hangs");
    mkdirSync(profile);
    const script = ["-e", "setTimeout(() => 0, 600_000)", "--"];
    const hangs = spawn(process.execPath, [...script, `--user-data-dir=${profile}`, "x"], {
      ...{ detached: true, stdio: "ignore", env: {} },
    });
    onTestFinished(() => void hangs.kill("SIGKILL"));
    const isOver = once(hangs, "exit");

    await another();
    expect(existsSync(left)).toBe(true);
    expect([hangs.exitCode, hangs.signalCode]).toEqual([null, null]);
    const ended = await shop.cli(["cancel", run]);
    expect(ended.exit, ended.err).toBe(0);
    await another();
    expect(readdirSync(scratch)).toEqual([]);
    expect(await isOver).toEqual([null, "SIGKILL"]);
  });
});
