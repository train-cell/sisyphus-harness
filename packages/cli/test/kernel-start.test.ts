/**
 * A kernel that refuses to start says why. The person hears it, and what to do next (plan H12: a clear message with the next step). The
 * program, the kernel and the ledger are the real ones.
 */
import { chmodSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BRAND, ensureKernel } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  makeHome,
  removeHomes,
  stopKernelAt,
} from "../../protocol/test/client/support/real-kernel.ts";
import { cli } from "./support/terminal.ts";

const DIFFERS = "migration 1 differs from the one this build knows";

/** A home whose ledger was made by another build: its first migration has other words. */
let foreign: string;

beforeAll(async () => {
  foreign = await makeHome();
  await ensureKernel({ appHome: foreign, binary: kernelBinary() });
  await stopKernelAt(foreign);
  const ledger = new DatabaseSync(join(foreign, "state", "ledger.sqlite"));
  ledger.prepare("UPDATE schema_migrations SET sha256 = ? WHERE version = 1").run("0".repeat(64));
  ledger.close();
});

afterAll(removeHomes);

const started = (home: string, words: string[], more: Record<string, string> = {}) =>
  cli(words, { env: { APP_HOME: home, HARNESS_KERNEL_BIN: kernelBinary(), ...more } });

describe("a kernel that cannot start", () => {
  it("says why, and what to do with a folder of another version", async () => {
    const before = readFileSync(join(foreign, "state", "ledger.sqlite"));
    const said = await started(foreign, ["history"]);
    expect(said.exit).toBe(6);
    expect(said.err).toContain(DIFFERS);
    expect(said.err).toContain("(ERR_KERNEL_START)");
    expect(said.err).toContain("Put that folder aside under another name");
    expect(said.err).toContain(`APP_HOME=/a/new/folder ${BRAND.command}`);
    expect(readFileSync(join(foreign, "state", "ledger.sqlite")).equals(before)).toBe(true);
  });

  it("says the next step in Greek to a person who reads Greek", async () => {
    const said = await started(foreign, ["history"], { LANG: "el_GR.UTF-8" });
    expect(said.err).toContain(DIFFERS);
    expect(said.err).toContain("Βάλε αυτόν τον φάκελο στην άκρη με άλλο όνομα");
  });

  it("gives a program the reason in the one value that it reads", async () => {
    const said = await started(foreign, ["history", "--json"]);
    const { error } = JSON.parse(said.out);
    expect(error).toMatchObject({ code: "ERR_KERNEL_START", exit_code: 6 });
    expect(error.message).toContain(DIFFERS);
  });

  it("sends the person to the doctor when it is not about the folder's version", async () => {
    const open = await makeHome();
    // A command that only looks begins no home, so this one has been used before.
    mkdirSync(join(open, "state"));
    chmodSync(open, 0o777);
    const said = await started(open, ["history"]);
    chmodSync(open, 0o700);
    expect(said.err).toMatch(/the kernel did not start: the folder .* is writable by others/);
    expect(said.err).toContain(`${BRAND.command} doctor`);
    expect(said.err).not.toContain("Put that folder aside");
  });
});
