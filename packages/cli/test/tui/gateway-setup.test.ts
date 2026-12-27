/**
 * `gateway whatsapp setup` at a real terminal, in a pseudo terminal (plan §13, H14 P4): the notice in Greek and English, the answers, the
 * code on the screen, the time over, Ctrl-C, a refused phone, a session that is there, no library, the switch off, and a terminal too narrow
 * for the code. After each case the test says which files are left, with which rights, and that no pairing program is left running. The
 * library is the stand-in of the tests, which speaks with a server on this computer: nothing reaches WhatsApp, and no phone is paired.
 */
import { execFileSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { PAIR_PROGRAM } from "../../../gateways/src/whatsapp/index.ts";
import { matrixOf } from "../../../gateways/src/whatsapp/qr.ts";
import { codeOf, codeRowsOf } from "../../../gateways/test/support/qr-code.ts";
import {
  installStandIn,
  pairedCredentials,
} from "../../../gateways/test/support/standin-library.ts";
import { PAIRING_CODE, StandInServer } from "../../../gateways/test/support/whatsapp-server.ts";
import { setWhatsApp } from "../../../gateways/test/whatsapp/support.ts";
import { removeHomeWithThisProgram } from "../../../protocol/test/client/support/real-kernel.ts";
import { closeReplays } from "../../../runtime/test/support/replay.ts";
import { EXIT } from "../../src/exit.ts";
import { Workshop } from "../support/workshop.ts";
import { Terminal } from "./support/pty.ts";
import { KEY } from "./support/virtual.ts";

// Whole programs start here, and a busy computer takes its time; the time-over case waits for the limit of thirty seconds.
vi.setConfig({ testTimeout: 120_000, hookTimeout: 60_000 });

const PHONE = "15555550101";
const LINK = "https://wa.me/settings/linked_devices#";
const KEY_TEXT = `${"a".repeat(43)}=`;
const FIRST = `${LINK}1@first,${KEY_TEXT},${KEY_TEXT},${KEY_TEXT},1`;
const SECOND = `${LINK}2@second,${KEY_TEXT},${KEY_TEXT},${KEY_TEXT},1`;
/** The rows of the terminal: a whole code and the lines before it fit on the screen. */
const ROWS = 90;

let shop: Workshop;
let guard: ReturnType<typeof removeHomeWithThisProgram>;
let server: StandInServer;
let at: Terminal | null = null;

beforeAll(async () => {
  shop = await Workshop.open();
  // The interface starts a kernel that would go on without it. With this it ends with the test.
  guard = removeHomeWithThisProgram(shop.at.home);
});

beforeEach(async () => {
  // Every case starts from the same home: no session, no library, and the channel on.
  rmSync(SESSION(), { recursive: true, force: true });
  rmSync(LIBRARY(), { recursive: true, force: true });
  await setWhatsApp(shop.at.owner, true);
  server = await StandInServer.start();
});

afterEach(async () => {
  await at?.close();
  at = null;
  await server.close();
  await closeReplays();
  // No pairing program of this home is left: the process table keeps the environment, which names the home.
  await expect.poll(pairingLeftBehind, { timeout: 15_000 }).toEqual([]);
});

afterAll(async () => {
  await shop.close();
  guard.stdin?.end();
});

/** The plugin's folder, its library, and the session that a phone is paired into. */
function SESSION(): string {
  return join(shop.at.home, "gateways", "whatsapp", "session");
}
function LIBRARY(): string {
  return join(shop.at.home, "gateways", "whatsapp", "library");
}

/** The rights of a file or folder, in octal, or null when it is not there. */
function rightsOf(path: string): string | null {
  return existsSync(path) ? (statSync(path).mode & 0o777).toString(8) : null;
}

/** The pairing programs of this home that run now: the process table keeps each process's environment, which names the home. */
function pairingLeftBehind(): string[] {
  const table = execFileSync("ps", ["-Eww", "-axo", "pid=,command="], {
    encoding: "utf8",
    // The table keeps every process's environment: with a busy machine it is past the default 1 MB of a child process.
    maxBuffer: 64 << 20,
  });
  const home = `APP_HOME=${shop.at.home}`;
  return table
    .split("\n")
    .filter((line) => line.includes(PAIR_PROGRAM) && line.split(/\s+/).includes(home));
}

/** The setup command, at a pseudo terminal of the given width, with the given words after `setup`. */
function setupAt(columns = 80, words: string[] = []): Terminal {
  at = new Terminal(shop, {
    words: ["gateway", "whatsapp", "setup", ...words],
    columns,
    rows: ROWS,
  });
  return at;
}

/** The stand-in library is put into the library folder of the home, as the owner puts it there. */
function libraryThere(): void {
  // A device that is not paired yet connects to the server for its code: the account is online, so the connection is open.
  server.goOnline();
  installStandIn(shop.at.home, server.url);
}

/** A session of a phone that is paired already: its folder with the owner's rights, and its credentials. */
function sessionThere(): string {
  mkdirSync(SESSION(), { recursive: true, mode: 0o700 });
  const file = join(SESSION(), "creds.json");
  writeFileSync(file, JSON.stringify(pairedCredentials("15555550199")), {
    mode: 0o600,
  });
  chmodSync(file, 0o600);
  return file;
}

/** The files of the session, by name, with their rights. A session that is not kept leaves no file, and an empty folder counts as none. */
function sessionFiles(): Record<string, string> {
  if (!existsSync(SESSION())) return {};
  return Object.fromEntries(
    readdirSync(SESSION()).map((name) => [name, rightsOf(join(SESSION(), name)) ?? ""]),
  );
}

/** The lines of the screen that have a block sign: a code on the screen has as many as its lines with dark modules. */
function blockLinesOnScreen(screen: string): number {
  return screen.split("\n").filter((line) => /[█▀▄]/u.test(line)).length;
}

/** The lines of one drawing that have a block sign, from the matrix of the code: two rows make a line. */
function blockLinesOf(text: string): number {
  const rows = codeRowsOf(text);
  let count = 0;
  for (let row = 0; row < rows.length; row += 2) {
    if ((rows[row] ?? []).includes(true) || (rows[row + 1] ?? []).includes(true)) count += 1;
  }
  return count;
}

/**
 * The code that the screen shows, read back: the drawing is the lines just above the cursor, as many as the code has lines, because the
 * program writes the drawing last and leaves the cursor after it. Each line is taken at the width of the code, since the screen pads it.
 */
function drawnOnScreen(terminal: Terminal, text: string): boolean[][] {
  const { size } = codeOf(text);
  const lines = terminal.text.split("\n");
  const end = terminal.screen.cursor.row;
  const drawn = lines
    .slice(end - Math.ceil(size / 2), end)
    .map((line) => line.slice(0, size).padEnd(size));
  return matrixOf(drawn);
}

describe("gateway whatsapp setup, at a pseudo terminal", () => {
  it("the notice comes in Greek and in English, and a no pairs nothing", async () => {
    libraryThere();
    const terminal = setupAt();
    await terminal.sees("WhatsApp may restrict");
    await terminal.sees("Το WhatsApp μπορεί");
    await terminal.sees("Pair your phone now?");
    terminal.type("n", KEY.enter);
    await terminal.sees("Nothing was paired.");
    expect((await terminal.ended).code).toBe(EXIT.success);
    // Files left: the session is not made, and the library is as it was installed, with rights only for the owner.
    expect(sessionFiles()).toEqual({});
    expect(rightsOf(LIBRARY())).toBe("700");
    terminal.save("setup-no");
  });

  it("yes, then the code for the phone to scan: it is drawn, a new code replaces it, and the phone takes it", async () => {
    libraryThere();
    const terminal = setupAt();
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("y", KEY.enter);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.showQr(FIRST);
    await expect
      .poll(() => drawnOnScreen(terminal, FIRST), { timeout: 30_000 })
      .toEqual(codeRowsOf(FIRST));
    await terminal.sees("Scan this code with WhatsApp");
    terminal.save("setup-qr-first");
    // A new code takes the place of the old one: the screen holds the new code only.
    server.showQr(SECOND);
    await expect
      .poll(() => drawnOnScreen(terminal, SECOND), { timeout: 30_000 })
      .toEqual(codeRowsOf(SECOND));
    // The old code is gone from the screen: only the lines of the new code have block signs.
    expect(blockLinesOnScreen(terminal.text)).toBe(blockLinesOf(SECOND));
    server.acceptPairing();
    await terminal.sees("The phone is paired.");
    expect((await terminal.ended).code).toBe(EXIT.success);
    // Files left: the session folder with the owner's rights only, and its credentials file, which holds the phone's account.
    expect(server.paired).toBe(1);
    expect(sessionFiles()).toMatchObject({ "creds.json": "600" });
    expect(new Set(Object.values(sessionFiles()))).toEqual(new Set(["600"]));
    expect(rightsOf(SESSION())).toBe("700");
    expect(JSON.parse(readFileSync(join(SESSION(), "creds.json"), "utf8"))).toHaveProperty(
      "account",
    );
  });

  it("yes, then the phone number: the code for the number is shown, and the phone takes it", async () => {
    libraryThere();
    const terminal = setupAt();
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("n", KEY.enter);
    await terminal.sees("The phone number to pair");
    terminal.type(PHONE, KEY.enter);
    await terminal.sees(PAIRING_CODE);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.acceptPairing();
    await terminal.sees("The phone is paired.");
    expect((await terminal.ended).code).toBe(EXIT.success);
    expect(server.paired).toBe(1);
    expect(sessionFiles()).toMatchObject({ "creds.json": "600" });
    expect(new Set(Object.values(sessionFiles()))).toEqual(new Set(["600"]));
    expect(rightsOf(SESSION())).toBe("700");
    terminal.save("setup-phone-paired");
  });

  it("the time over ends the pairing: the session is not kept, and the program is gone", async () => {
    libraryThere();
    const terminal = setupAt(80, ["--wait", "30"]);
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("y", KEY.enter);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.showQr(FIRST);
    await terminal.sees("Scan this code with WhatsApp", 60_000);
    await terminal.sees("The pairing took too long", 60_000);
    expect((await terminal.ended).code).toBe(EXIT.failedCheck);
    // Files left: none. The session is removed, and the library stays as it was installed.
    expect(sessionFiles()).toEqual({});
    // The folder stays, empty, with the owner's rights only: a session folder is made when pairing starts, and only its files are removed.
    expect(rightsOf(SESSION())).toBe("700");
    expect(rightsOf(LIBRARY())).toBe("700");
  }, 120_000);

  it("Ctrl-C ends the pairing: the session is not kept, and the program is gone", async () => {
    libraryThere();
    const terminal = setupAt();
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("y", KEY.enter);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.showQr(FIRST);
    await expect
      .poll(() => drawnOnScreen(terminal, FIRST), { timeout: 30_000 })
      .toEqual(codeRowsOf(FIRST));
    terminal.type("\u0003");
    await terminal.sees("The pairing was stopped");
    expect((await terminal.ended).code).toBe(EXIT.interrupted);
    expect(sessionFiles()).toEqual({});
    // The folder stays, empty, with the owner's rights only: a session folder is made when pairing starts, and only its files are removed.
    expect(rightsOf(SESSION())).toBe("700");
    expect(rightsOf(LIBRARY())).toBe("700");
  });

  it("a phone that the account refuses ends with exit 4 and leaves no session", async () => {
    libraryThere();
    server.refusedPhones.add(PHONE);
    const terminal = setupAt();
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("n", KEY.enter);
    await terminal.sees("The phone number to pair");
    terminal.type(PHONE, KEY.enter);
    await terminal.sees("The phone was not paired");
    expect((await terminal.ended).code).toBe(EXIT.denied);
    expect(sessionFiles()).toEqual({});
    // The folder stays, empty, with the owner's rights only: a session folder is made when pairing starts, and only its files are removed.
    expect(rightsOf(SESSION())).toBe("700");
  });

  it("a session that is there already is not paired again, and it is not touched", async () => {
    libraryThere();
    const file = sessionThere();
    const before = readFileSync(file, "utf8");
    const terminal = setupAt();
    await terminal.sees("A session is there already");
    expect(terminal.text).not.toContain("Pair your phone now?");
    expect((await terminal.ended).code).toBe(EXIT.success);
    // Files left: the same session, with the same rights and the same credentials.
    expect(sessionFiles()).toEqual({ "creds.json": "600" });
    expect(rightsOf(SESSION())).toBe("700");
    expect(readFileSync(file, "utf8")).toBe(before);
  });

  it("without the library the setup says so with the command for the owner, and starts nothing", async () => {
    const terminal = setupAt();
    await terminal.sees("The WhatsApp library is not installed");
    await terminal.sees("baileys@7.3.0");
    await terminal.sees("--ignore-scripts");
    expect(terminal.text).not.toContain("Pair your phone now?");
    expect((await terminal.ended).code).toBe(EXIT.success);
    // Files left: none. The library folder was not made, and no session.
    expect(rightsOf(LIBRARY())).toBeNull();
    expect(sessionFiles()).toEqual({});
  });

  it("with the channel switched off the setup says how to switch it on, and starts nothing", async () => {
    await setWhatsApp(shop.at.owner, false);
    libraryThere();
    const terminal = setupAt();
    await terminal.sees("The channel is off");
    await terminal.sees("Turn it on yourself with");
    expect(terminal.text).not.toContain("Pair your phone now?");
    expect((await terminal.ended).code).toBe(EXIT.success);
    expect(sessionFiles()).toEqual({});
    expect(rightsOf(LIBRARY())).toBe("700");
  });

  it("a terminal narrower than the code says so, and the phone number is offered and taken", async () => {
    libraryThere();
    const terminal = setupAt(30);
    await terminal.sees("Pair your phone now?");
    terminal.type("y", KEY.enter);
    await terminal.sees("Show the code here");
    terminal.type("y", KEY.enter);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.showQr(FIRST);
    // At this width the screen breaks a line inside a word, so the sentence is read from what was written.
    await terminal.hears("narrower than the code");
    await terminal.hears("Pair with the phone number instead?");
    terminal.type("y", KEY.enter);
    await terminal.sees("The phone number to pair");
    terminal.type(PHONE, KEY.enter);
    await terminal.sees(PAIRING_CODE);
    await expect.poll(() => server.connections, { timeout: 30_000 }).toBeGreaterThanOrEqual(1);
    server.acceptPairing();
    await terminal.sees("The phone is paired.");
    expect((await terminal.ended).code).toBe(EXIT.success);
    expect(sessionFiles()).toEqual({ "creds.json": "600", "creds.json.bak": "600" });
  });
});
