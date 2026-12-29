/**
 * A kernel that refuses to start says why. The person hears it, and what to do next (plan H12: a clear message with the next step). The
 * program, the kernel and the ledger are the real ones.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  statSync,
} from "node:fs";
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
import { inRun, nextStepOf } from "../src/kernel-start.ts";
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

  it("sends the person to the newer version when that one has written here, and the copy from before it works", async () => {
    const used = await makeHome();
    await ensureKernel({ appHome: used, binary: kernelBinary() });
    await stopKernelAt(used);
    const ledger = join(used, "state", "ledger.sqlite");
    const copies = join(used, "state", "backups");
    mkdirSync(copies, { recursive: true });
    // stands in: a build of tomorrow. It would first make a copy in this way, and then write its own migration.
    const newer = new DatabaseSync(ledger);
    newer.exec(`VACUUM INTO '${join(copies, "ledger-v25-1800000000000.sqlite")}'`);
    newer
      .prepare(
        "INSERT INTO schema_migrations SELECT 9999, name, sha256, applied_utc FROM schema_migrations WHERE version = 1",
      )
      .run();
    newer.close();
    const before = readFileSync(ledger);
    const said = await started(used, ["history"]);
    expect(said.exit).toBe(6);
    expect(said.err).toContain("the ledger has migration 9999, which this build does not know");
    const words = said.err.replace(/\s+/gu, " ");
    expect(words).toContain("A newer version has worked in this folder. Use that one again");
    expect(words).toContain("state/backups");
    expect(words).not.toContain("Put that folder aside");
    expect(readFileSync(ledger).equals(before)).toBe(true);
    const greek = await started(used, ["history"], { LANG: "el_GR.UTF-8" });
    expect(greek.err.replace(/\s+/gu, " ")).toContain(
      "Σε αυτόν τον φάκελο δούλεψε νεότερη έκδοση. Χρησιμοποίησε ξανά εκείνη",
    );
    // What the words say, done.
    for (const end of ["", "-wal", "-shm"])
      if (existsSync(`${ledger}${end}`)) renameSync(`${ledger}${end}`, `${ledger}${end}.newer`);
    const [copy = ""] = readdirSync(copies);
    copyFileSync(join(copies, copy), ledger);
    const again = await started(used, ["history"]);
    await stopKernelAt(used);
    expect(again.exit, again.err).toBe(0);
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
    const looked = await cli(["doctor", "--no-servers"], {
      env: { PATH: process.env.PATH, APP_HOME: used, HARNESS_KERNEL_BIN: kernelBinary() },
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

/** In the words of the kernel, where a test may cause nothing: the only keychain of this computer is the one of the person. */
describe("keys that the kernel cannot read", () => {
  const wordsOf = (file: string) =>
    readFileSync(new URL(`../../../crates/${file}`, import.meta.url), "utf8");
  const STORE = "the secret store of the system cannot be used: ";
  const LOCKED = "it is locked or does not let this program in";
  const failed = (message: string) =>
    new KernelError({ code: "ERR_SECRET_STORE", message, outcome: "answered" });

  it("are in a keychain that is named, with the way to unlock it and the command that takes a key back, in both languages", () => {
    const source = wordsOf("harness-trust/src/secrets/store.rs");
    for (const words of [`"${STORE}{why}"`, `"${LOCKED}"`]) expect(source).toContain(words);
    for (const LANG of ["en_US.UTF-8", "el_GR.UTF-8"]) {
      const next = nextStepOf(failed(STORE + LOCKED), { LANG }, "darwin");
      const key = `${BRAND.command} key delete`;
      for (const word of ["login", BRAND.bundleId, "security unlock-keychain", key])
        expect(next, LANG).toContain(word);
      // No task was at work, so the one that goes on would be another one.
      expect(next, LANG).not.toContain("resume");
      const inTask = nextStepOf(inRun(failed(STORE + LOCKED), "0123456789ab"), { LANG }, "darwin");
      expect(inTask, LANG).toContain(next);
      expect(inTask, LANG).toContain(`${BRAND.command} resume 0123456789ab`);
    }
    const keyring = nextStepOf(failed(STORE + LOCKED), {}, "linux");
    expect(keyring).toContain("Secret Service");
    expect(keyring).not.toContain("security unlock-keychain");
  });

  it("have nothing to unlock when the system has no store, when it gives strange answers and when a file is open to others", () => {
    const source = wordsOf("harness-trust/src/secrets/store.rs");
    for (const why of ["this system has none", "it does not answer as expected"]) {
      expect(source).toContain(`"${why}"`);
      expect(nextStepOf(failed(STORE + why), {}, "darwin")).toBeNull();
      const inTask = nextStepOf(inRun(failed(STORE + why), "0123456789ab"), {}, "darwin");
      expect(inTask).toContain("resume 0123456789ab");
      expect(inTask).not.toMatch(/unlock/i);
    }
    const open = "a file beside the secrets is not private";
    expect(wordsOf("harness-kernel/src/secret_place.rs")).toContain(`"${open}"`);
    const next = nextStepOf(failed(open), {}, "darwin");
    expect(next).toContain("chmod 600");
    expect(next).not.toMatch(/unlock/i);
  });

  it("change no other error of a task", () => {
    const other = new KernelError({ code: "ERR_NOT_FOUND", message: "no", outcome: "answered" });
    expect(inRun(other, "0123456789ab")).toBe(other);
  });
});
