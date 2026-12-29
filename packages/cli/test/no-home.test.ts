/** No test works in the home of the person who runs it: `vitest.config.cts` names one in which nobody can make a file. */
import { execFile, spawn, spawnSync } from "node:child_process";
import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { promisify } from "node:util";
import { afterEach, beforeEach, expect, it } from "vitest";
import { kernelBinary } from "../../protocol/test/client/support/real-kernel.ts";
import { PROGRAM } from "../src/daemon/spawn.ts";
import { withoutPerson } from "./support/terminal.ts";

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

it("a test that starts the program with an environment of its own has to name a home in it", async () => {
  // Nothing is at this place, so a start that is not refused does nothing to the home of the person.
  const nowhere = "/nowhere/packages/cli/src/bin.ts";
  const own = { PATH: process.env.PATH ?? "" };
  const none = /names no home/;
  for (const env of [own, { ...own, APP_HOME: "" }, { ...own, HOME: homedir() }]) {
    expect(() => spawn(process.execPath, [nowhere], { env })).toThrow(none);
    expect(() => spawnSync(process.execPath, [nowhere], { env })).toThrow(none);
    expect(() => spawnSync("/bin/sh", ["-c", `node ${nowhere}`], { env })).toThrow(none);
  }
  const waits = promisify(execFile);
  expect(() => waits(process.execPath, [nowhere], { env: own })).toThrow(none);
  // Whoever names one, or a person of its own, goes on. Other programs are asked nothing.
  for (const more of [{ APP_HOME: join(person, "home") }, { HOME: person }])
    expect(
      (await waits(process.execPath, [PROGRAM, "--version"], { env: { ...own, ...more } })).stdout,
    ).not.toBe("");
  expect(spawnSync(process.execPath, ["--version"], { env: {} }).status).toBe(0);
});

it("a test that runs the program in its own process and says nothing about its home has none either", () => {
  // Only looked at: a command that ran here without the rule would work in the home of the person.
  const none = "/dev/null/this-test-has-named-no-home";
  expect(process.env.APP_HOME).toBe(none);
  expect(withoutPerson({}).env).toEqual({ APP_HOME: none });
  expect(withoutPerson({ env: { LANG: "el" } }).env).toEqual({ APP_HOME: none, LANG: "el" });
  expect(withoutPerson({ env: { APP_HOME: "/mine" } }).env).toEqual({ APP_HOME: "/mine" });
});

it("the browser tests have the same rule: whatever they start without a word about its home finds none", async () => {
  // Its own process, because the configuration sets the name where it is read. Without a name of ours, so it has to give one.
  const config = new URL("../../../apps/web/playwright.config.ts", import.meta.url);
  const words = [
    "--input-type=module",
    "-e",
    `await import("${config}"); console.log(process.env.APP_HOME)`,
  ];
  const { stdout } = await promisify(execFile)(process.execPath, words, {
    env: { PATH: process.env.PATH ?? "", HOME: person },
  });
  expect(stdout.trim()).toBe("/dev/null/this-test-has-named-no-home");
});
