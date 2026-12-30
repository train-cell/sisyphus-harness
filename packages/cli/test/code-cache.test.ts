/** The compiled code is kept between two starts (plan §7.8), and only where nobody else can change it. */
import { spawnSync } from "node:child_process";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { codePlace } from "../src/code-cache.ts";

const BIN = fileURLToPath(new URL("../src/bin.ts", import.meta.url));
const made: string[] = [];
afterEach(async () => {
  for (const folder of made.splice(0)) {
    // Whoever writes the code into this home has done it before the home goes.
    const isBegun = existsSync(join(folder, "state")) && codePlace({ APP_HOME: folder }) !== null;
    if (isBegun && existsSync(markIn(folder))) await kept(folder);
    rmSync(folder, { recursive: true, force: true });
  }
});

function homeOf(...folders: string[]): string {
  const home = mkdtempSync(join(tmpdir(), "code-cache-"));
  made.push(home);
  for (const folder of folders) mkdirSync(join(home, folder), { recursive: true, mode: 0o700 });
  return home;
}

const start = (home: string, more: Record<string, string> = {}, words = ["cancel"]) =>
  spawnSync(process.execPath, [BIN, ...words, "--help"], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "", APP_HOME: home, ...more },
  });

/** Every file below, with its content's size and its time. */
function files(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .map((name) => join(folder, name))
    .filter((path) => statSync(path).isFile());
}

/** The mark of this program in a home: empty while somebody keeps its code, and with a word in it when all of it is there. */
const markIn = (home: string): string =>
  codePlace({ APP_HOME: home })?.mark ?? expect.unreachable("this home keeps the code");
const isKept = (home: string): boolean => statSync(markIn(home)).size > 0;
const kept = (home: string) => expect.poll(() => isKept(home), { timeout: 60_000 }).toBe(true);
/** Starts it, and waits until the code of the program is kept. */
async function startAndKeep(home: string) {
  const said = start(home);
  await kept(home);
  return said;
}

describe("the compiled code", () => {
  it("is kept in a home that has begun, closed to others, and used by the next start", async () => {
    const home = homeOf("state");
    const first = await startAndKeep(home);
    expect([first.status, first.stderr]).toEqual([0, ""]);
    const code = files(join(home, "cache/code"));
    expect(code.length).toBeGreaterThan(20);
    for (const folder of ["cache", "cache/code"])
      expect(statSync(join(home, folder)).mode & 0o777).toBe(0o700);

    const before = code.map((path) => statSync(path).ino);
    expect(start(home).stdout).toBe(first.stdout);
    // What was found is not written again.
    expect(code.map((path) => statSync(path).ino)).toEqual(before);
  });

  it("is not written by the program that finds none, so nobody waits for it, and one other program does it alone", async () => {
    const home = homeOf("state");
    // Somebody has just begun to keep it. So whatever is there after these starts, they have written themselves.
    writeFileSync(markIn(home), "");
    for (const words of [["cancel"], ["run"]]) expect(start(home, {}, words).status).toBe(0);
    expect(files(join(home, "cache/code"))).toEqual([markIn(home)]);
    expect(isKept(home)).toBe(false);

    // Whoever began it was stopped a while ago, so the next program has it done.
    const then = Date.now() / 1_000 - 3_600;
    utimesSync(markIn(home), then, then);
    await startAndKeep(home);
    const code = files(join(home, "cache/code"));
    expect(code.length).toBeGreaterThan(1_000);
    // All of it is there: other commands find theirs too.
    for (const words of [["run"], ["tui"], ["models", "check"], ["doctor"]])
      expect(start(home, {}, words).status).toBe(0);
    expect(files(join(home, "cache/code"))).toHaveLength(code.length);
  });

  it("is kept also when the program was started with the least right to the processor", async () => {
    const home = homeOf("state");
    const env = { PATH: process.env.PATH ?? "", APP_HOME: home };
    const words = ["-n", "20", process.execPath, BIN, "cancel", "--help"];
    expect(spawnSync("nice", words, { env }).status).toBe(0);
    await kept(home);
  });

  it("is not written by a program that lasts, which has to end at once when the computer is switched off", () => {
    for (const [words, isKept] of [
      [["daemon", "serve"], false],
      [["gateway"], false],
      [["web"], false],
      [["web", "last"], false],
      [["daemon", "status"], true],
      [["gateway", "whatsapp", "status"], true],
    ] as const) {
      const home = homeOf("state");
      expect([words, start(home, {}, [...words]).status]).toEqual([words, 0]);
      expect([words, existsSync(join(home, "cache/code"))]).toEqual([words, isKept]);
    }
  });

  it("is no beginning of a home: where nothing was kept, nothing is made", () => {
    const empty = homeOf();
    expect(start(empty).status).toBe(0);
    expect(readdirSync(empty)).toEqual([]);
    const missing = join(empty, "missing");
    expect(start(missing).status).toBe(0);
    expect(existsSync(missing)).toBe(false);
  });

  it("is not used where somebody else can write, and the program works all the same", () => {
    for (const open of [".", "state", "cache", "cache/code"]) {
      const home = homeOf("state", "cache/code");
      chmodSync(join(home, open), 0o770);
      const said = start(home);
      expect([open, said.status, said.stderr]).toEqual([open, 0, ""]);
      expect([open, files(join(home, "cache/code"))]).toEqual([open, []]);
    }
  });

  it("is not kept behind a link, because that can lead into a project, where every command writes", () => {
    for (const name of ["cache", "cache/code"]) {
      const home = homeOf("state", "project/code", ...(name === "cache" ? [] : ["cache"]));
      symlinkSync(join(home, "project"), join(home, name));
      const said = start(home);
      expect([name, said.status, said.stderr]).toEqual([name, 0, ""]);
      expect([name, files(join(home, "project"))]).toEqual([name, []]);
    }
  });

  it("does not grow with every update: what another Node.js has left goes after a month", async () => {
    const home = homeOf("state");
    await startAndKeep(home);
    const folder = join(home, "cache/code");
    const mark = basename(markIn(home));
    const [own = ""] = readdirSync(folder).filter((name) => name !== mark);
    const DAY_S = 86_400;
    const now = Date.now() / 1_000;
    for (const [name, days] of [
      ["v1.0.0-old", 40],
      ["v2.0.0-new", 3],
    ] as const) {
      mkdirSync(join(folder, name));
      writeFileSync(join(folder, name, "code"), "x");
      utimesSync(join(folder, name), now - days * DAY_S, now - days * DAY_S);
    }
    // This one is in use, however long ago something new was put into it.
    utimesSync(join(folder, own), now - 90 * DAY_S, now - 90 * DAY_S);
    const before = files(join(folder, own)).length;
    expect(start(home).status).toBe(0);
    expect(readdirSync(folder).sort()).toEqual(["v2.0.0-new", own, mark].sort());
    expect(files(join(folder, own))).toHaveLength(before);
  });

  it("does not hinder the program when it is broken, a file, a dead link or switched off", async () => {
    const broken = homeOf("state");
    await startAndKeep(broken);
    const expected = start(homeOf());
    // Half of each file, as after a cut, and then something else.
    for (const change of [(path: string) => readFileSync(path).subarray(0, 900), () => "broken"]) {
      for (const path of files(join(broken, "cache/code"))) writeFileSync(path, change(path));
      expect(start(broken).stdout).toBe(expected.stdout);
    }

    const file = homeOf("state");
    writeFileSync(join(file, "cache"), "a file");
    const link = homeOf("state");
    symlinkSync(join(link, "nowhere"), join(link, "cache"));
    const off = homeOf("state");
    for (const said of [start(file), start(link), start(off, { NODE_DISABLE_COMPILE_CACHE: "1" })])
      expect([said.status, said.stdout, said.stderr]).toEqual([0, expected.stdout, ""]);
    expect(files(join(off, "cache/code"))).toEqual([]);
  });
});
