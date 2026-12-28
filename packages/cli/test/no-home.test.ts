/** No test works in the home of the person who runs it: `vitest.config.cts` names one in which nobody can make a file. */
import { spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { afterEach, beforeEach, expect, it } from "vitest";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";

let person: string;
beforeEach(() => {
  person = mkdtempSync(join(tmpdir(), "person-"));
});
afterEach(() => rmSync(person, { recursive: true, force: true }));

it.each(["flags set evolve.observe on", "run hello"])(
  "a program that a test starts without a word about its home finds none: %s",
  (command) => {
    const env = { ...process.env, HOME: person, HARNESS_KERNEL_BIN: kernelBinary() };
    const { status, stderr } = spawnSync(process.execPath, [PROGRAM, ...command.split(" ")], {
      ...{ env, encoding: "utf8", timeout: 60_000 },
    });
    expect(status, stderr).not.toBe(0);
    expect(readdirSync(person)).toEqual([]);
  },
);
