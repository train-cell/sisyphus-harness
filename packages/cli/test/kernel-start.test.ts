/**
 * A kernel that refuses to start says why. The person hears it, and what to do next (plan H12: a clear message with the next step). The
 * program, the kernel and the ledger are the real ones.
 */
import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { BRAND, ensureKernel, KernelError } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  makeHome,
  removeHomes,
  stopKernelAt,
} from "../../protocol/test/client/support/real-kernel.ts";
import { nextStepOf } from "../src/kernel-start.ts";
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

  it("does not say that a folder is of another version when another program holds the ledger", async () => {
    const used = await makeHome();
    await ensureKernel({ appHome: used, binary: kernelBinary() });
    await stopKernelAt(used);
    // stands in: nothing. This is what a copy or a look with another program does to the file.
    const other = new DatabaseSync(join(used, "state", "ledger.sqlite"));
    other.exec("PRAGMA locking_mode = EXCLUSIVE; BEGIN EXCLUSIVE");
    const said = await started(used, ["history"]).finally(() => other.close());
    expect(said.err).toMatch(/the kernel did not start: the ledger is locked/);
    expect(said.err).toContain(`${BRAND.command} doctor`);
    expect(said.err).not.toContain("Put that folder aside");
    // Nothing was wrong with the folder: with the other program gone it works.
    const again = await started(used, ["history"]);
    await stopKernelAt(used);
    expect(again.exit, again.err).toBe(0);
  });

  it("names the part of the folder that is closed, and doctor has the command that opens it", async () => {
    const used = await makeHome();
    await ensureKernel({ appHome: used, binary: kernelBinary() });
    await stopKernelAt(used);
    const ledger = join(used, "state", "ledger.sqlite");
    chmodSync(ledger, 0o000);
    const said = await started(used, ["history"]);
    expect(said.err).toMatch(
      /the kernel did not start: the ledger cannot be opened: .*state\/ledger\.sqlite/,
    );
    expect(said.err).toContain(`${BRAND.command} doctor`);
    // Without a kernel: each look of doctor at one that does not start waits for its ten seconds, and this is not about that.
    const looked = await cli(["doctor", "--no-servers"], {
      env: { PATH: process.env["PATH"], APP_HOME: used, HARNESS_KERNEL_BIN: join(used, "none") },
      columns: 400,
    });
    expect(looked.exit).toBe(6);
    const command = looked.out.split("\n").find((line) => line.includes("chmod")) ?? "";
    execFileSync("/bin/sh", ["-c", command.replace(/^ *→ /, "")]);
    expect(statSync(ledger).mode & 0o777).toBe(0o600);
    const again = await started(used, ["history"]);
    await stopKernelAt(used);
    expect(again.exit, again.err).toBe(0);
  });

  it("reads on with a ledger that is closed for writing, and a change says why it is refused and what to do", async () => {
    const used = await makeHome();
    await ensureKernel({ appHome: used, binary: kernelBinary() });
    await stopKernelAt(used);
    const ledger = join(used, "state", "ledger.sqlite");
    chmodSync(ledger, 0o400);
    const read = await started(used, ["history"]);
    const refused = await started(used, ["flags", "set", "gateway.whatsapp", "on"]);
    const greek = await started(used, ["flags", "set", "gateway.whatsapp", "on"], {
      LANG: "el_GR.UTF-8",
    });
    await stopKernelAt(used);
    chmodSync(ledger, 0o600);
    expect(read.exit, read.err).toBe(0);
    expect(refused.exit).toBe(6);
    expect(refused.err).toMatch(/the ledger cannot be written: .*\(ERR_FILE_CLOSED\)/);
    expect(refused.err).toContain(`What is missing or closed: ${BRAND.command} doctor`);
    expect(greek.err).toContain(`Τι λείπει ή τι είναι κλειστό: ${BRAND.command} doctor`);
  });

  it("does not take the name of the folder for the reason", async () => {
    const open = join(await makeHome(), "my database");
    mkdirSync(join(open, "state"), { recursive: true });
    chmodSync(open, 0o777);
    const said = await started(open, ["history"]);
    chmodSync(open, 0o700);
    expect(said.err).toMatch(/the folder .*my database is writable by others/);
    expect(said.err).toContain(`${BRAND.command} doctor`);
    expect(said.err).not.toContain("Put that folder aside");
  });
});

/** In the words of the ledger (`crates/harness-ledger/src/error.rs`), where nobody can cause it here: a full disk, a file that is closed. */
it.each([
  ["the ledger has migration 41, which this build does not know (its newest is 40)", true],
  ["the ledger is damaged: integrity check failed: row 3 missing", true],
  ["free disk space is too low: database or disk is full", false],
  [
    "the ledger cannot be opened: look whether state/ledger.sqlite and its folder are open for this program",
    false,
  ],
  [
    "the ledger cannot be written: state/ledger.sqlite or its folder is closed for this program, or the disk only reads",
    false,
  ],
])("%s: put the folder aside is the right advice: %s", (reason, isAside) => {
  const message = `the kernel did not start: ${reason}`;
  const error = new KernelError({ code: "ERR_KERNEL_START", message, outcome: "not_sent" });
  const next = nextStepOf(error, {});
  expect(next?.includes("Put that folder aside")).toBe(isAside);
  expect(next?.includes(`${BRAND.command} doctor`)).toBe(!isAside);
});
