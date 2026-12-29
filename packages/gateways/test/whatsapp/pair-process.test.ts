/**
 * The pairing of the phone as a process of its own (plan §13, H14 P4): the program runs with the stand-in library of the tests and a server on
 * this computer. The code is shown, and the test gives its acceptance, the time over, the Ctrl-C and the refusal by its own calls. No phone is
 * paired with WhatsApp, and nothing reaches it.
 */
import { type ChildProcess, spawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished } from "vitest";
import { PAIR_PROGRAM, PAIRING_EXIT, pairedSessionAt } from "../../src/whatsapp/index.ts";
import { matrixOf } from "../../src/whatsapp/qr.ts";
import { codeRowsOf } from "../support/qr-code.ts";
import { installStandIn, pairedCredentials } from "../support/standin-library.ts";
import { PAIRING_CODE, StandInServer } from "../support/whatsapp-server.ts";

const PHONE = "15555550101";

let home: string;
let folder: string;

beforeEach(() => {
  home = mkdtempSync(join(tmpdir(), "wa-pair-process-"));
  folder = join(home, "gateways", "whatsapp", "session");
});
afterEach(() => {
  rmSync(home, { recursive: true, force: true });
});

interface Run {
  readonly child: ChildProcess;
  readonly out: () => string;
  readonly exited: Promise<number | null>;
}

/** The program, started with its own environment and nothing else: the variables of the pairing and the stand-in. */
function startPairing(env: Record<string, string> = {}, args: readonly string[] = []): Run {
  const child = spawn(process.execPath, [PAIR_PROGRAM, ...args], {
    env: { PATH: process.env.PATH ?? "", APP_HOME: home, APP_PAIRING_PHONE: PHONE, ...env },
    stdio: ["ignore", "pipe", "pipe"],
  });
  let out = "";
  child.stdout.on("data", (piece: Buffer) => {
    out += piece.toString("utf8");
  });
  child.stderr.on("data", (piece: Buffer) => {
    out += piece.toString("utf8");
  });
  const exited = new Promise<number | null>((resolve) => {
    child.once("close", (code) => resolve(code));
  });
  onTestFinished(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  return { child, out: () => out, exited };
}

/**
 * Puts a package into the library folder of the test's home, and the server of the test is up for the pairing connection.
 * stands in: the WhatsApp library, which is not installed here and which only the owner may connect.
 */
function standIn(server: StandInServer): void {
  // A device that is not paired yet connects to the server to get its code: the connection of the pairing is open.
  server.goOnline();
  installStandIn(home, server.url);
}

describe("the pairing program, as a process, with the stand-in and a server", () => {
  it("a second pairing at the same moment is told so and touches nothing of the first, and one that was killed holds nobody up", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const killed = startPairing();
    await expect.poll(() => killed.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    killed.child.kill("SIGKILL");
    await killed.exited;
    const first = startPairing();
    await expect.poll(() => first.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    const kept = readdirSync(folder);
    const second = startPairing();
    expect(await second.exited).toBe(PAIRING_EXIT.busy);
    expect(second.out()).toContain("Another pairing is under way");
    expect(second.out()).toContain("Μια άλλη σύζευξη είναι σε εξέλιξη");
    expect(second.out()).not.toContain(PAIRING_CODE);
    expect(readdirSync(folder)).toEqual(kept);
    // The phone takes the code of the first one, and its session is whole.
    server.acceptPairing();
    expect(await first.exited).toBe(PAIRING_EXIT.paired);
    expect(pairedSessionAt(folder)).toBe(true);
  }, 90_000);

  it("the code is shown, the phone takes it, and the session is kept for the owner only: exit 0", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const run = startPairing();
    await expect.poll(() => run.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    server.acceptPairing();
    expect(await run.exited).toBe(PAIRING_EXIT.paired);
    const creds = join(folder, "creds.json");
    // The server knows the device, and the credentials have its account: without the two the phone shows a device that never connects.
    expect(server.paired).toBe(1);
    expect(JSON.parse(readFileSync(creds, "utf8"))).toHaveProperty("account");
    expect(statSync(creds).mode & 0o777).toBe(0o600);
    expect(statSync(folder).mode & 0o777).toBe(0o700);
  });

  it("a time over ends with exit 4, and leaves no session", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    // The shortest time that the owner may give is 30 seconds: the test waits for the program to end, not for a number of its own.
    const run = startPairing({}, ["--wait", "30"]);
    expect(await run.exited).toBe(PAIRING_EXIT.timeout);
    expect(existsSync(join(folder, "creds.json"))).toBe(false);
  }, 60_000);

  it("a --wait outside 30 to 600 seconds is refused at the start: exit 1, and nothing is paired", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const run = startPairing({}, ["--wait", "0"]);
    expect(await run.exited).toBe(1);
    expect(run.out()).toContain("30 to 600");
    expect(existsSync(join(folder, "creds.json"))).toBe(false);
  });

  it("Ctrl-C ends with exit 130, and leaves no session", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const run = startPairing();
    await expect.poll(() => run.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    run.child.kill("SIGINT");
    expect(await run.exited).toBe(PAIRING_EXIT.interrupted);
    expect(existsSync(join(folder, "creds.json"))).toBe(false);
  });

  it("a phone that the account refuses ends with exit 3, and leaves no session", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    server.refusedPhones.add(PHONE);
    standIn(server);
    const run = startPairing();
    expect(await run.exited).toBe(PAIRING_EXIT.refused);
    expect(existsSync(join(folder, "creds.json"))).toBe(false);
  });

  it("a session that is there already is not paired again: the program says so and exits 1, and the session is kept", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const creds = join(folder, "creds.json");
    writeFileSync(creds, JSON.stringify(pairedCredentials("15555550199")), { mode: 0o600 });
    standIn(server);
    const run = startPairing();
    expect(await run.exited).toBe(1);
    expect(run.out()).not.toContain(PAIRING_CODE);
    expect(JSON.parse(readFileSync(creds, "utf8"))).toEqual(pairedCredentials("15555550199"));
  });

  it("a pairing that was killed in the middle leaves a half session that nobody takes for a paired one, and the next pairing goes through", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const killed = startPairing();
    await expect.poll(() => killed.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    killed.child.kill("SIGKILL");
    await killed.exited;
    expect(existsSync(join(folder, "creds.json"))).toBe(true);
    expect(pairedSessionAt(folder)).toBe(false);
    const run = startPairing();
    await expect.poll(() => run.out(), { timeout: 30_000 }).toContain(PAIRING_CODE);
    server.acceptPairing();
    expect(await run.exited).toBe(PAIRING_EXIT.paired);
    expect(pairedSessionAt(folder)).toBe(true);
  });

  it("without the library the program says so and exits 2, and starts nothing", async () => {
    const run = startPairing({});
    expect(await run.exited).toBe(PAIRING_EXIT.missing);
    expect(run.out()).not.toContain("ABCD");
    expect(existsSync(folder)).toBe(false);
  });
});

/** A key of 32 bytes in base64, and the link and the parts of a code as the pairing gives them. */
const KEY = `${"a".repeat(43)}=`;
const LINK = "https://wa.me/settings/linked_devices#";
const FIRST = `${LINK}1@first,${KEY},${KEY},${KEY},1`;
const SECOND = `${LINK}2@second,${KEY},${KEY},${KEY},1`;

/** The rows of every drawn code in what the program has written so far: a drawn line is one with the black ink of the drawing. */
function drawnRowsOf(out: string): boolean[][] {
  const lines = out.split("\n").filter((line) => line.includes("\x1b[38;5;16m"));
  return matrixOf(lines);
}

describe("the pairing program draws the code for the phone to scan (--qr)", () => {
  it("the code is drawn for the owner's terminal, it reads back into the code that the device showed, and the phone takes it: exit 0", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const run = startPairing({}, ["--qr"]);
    // A connection starts from now: a code queued before it is not sent to it, so the code comes once the program has connected.
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBe(1);
    server.showQr(FIRST);
    await expect
      .poll(() => drawnRowsOf(run.out()).length, { timeout: 30_000 })
      .toBe(codeRowsOf(FIRST).length);
    expect(drawnRowsOf(run.out())).toEqual(codeRowsOf(FIRST));
    server.acceptPairing();
    expect(await run.exited).toBe(PAIRING_EXIT.paired);
    expect(server.paired).toBe(1);
    expect(pairedSessionAt(folder)).toBe(true);
  });

  it("a code that the device shows again is drawn again, and the newer one is what reads back last", async () => {
    const server = await StandInServer.start();
    onTestFinished(() => server.close());
    standIn(server);
    const run = startPairing({}, ["--qr"]);
    // A connection starts from now: a code queued before it is not sent to it, so the code comes once the program has connected.
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBe(1);
    server.showQr(FIRST);
    await expect
      .poll(() => drawnRowsOf(run.out()).length, { timeout: 30_000 })
      .toBe(codeRowsOf(FIRST).length);
    server.showQr(SECOND);
    const both = codeRowsOf(FIRST).length + codeRowsOf(SECOND).length;
    await expect.poll(() => drawnRowsOf(run.out()).length, { timeout: 30_000 }).toBe(both);
    expect(drawnRowsOf(run.out()).slice(-codeRowsOf(SECOND).length)).toEqual(codeRowsOf(SECOND));
    server.acceptPairing();
    expect(await run.exited).toBe(PAIRING_EXIT.paired);
  });
});
