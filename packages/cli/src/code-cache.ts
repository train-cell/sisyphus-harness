/**
 * Keeps the compiled code of this program between two starts, in `$APP_HOME/cache/code`. Node.js does the work and looks at each file again: a
 * source that has changed is compiled anew, and a broken cache counts as none.
 *
 * Whoever can write there can say what this program does. So it is used only in a home that has begun, that belongs to this user, and that
 * nobody else can write to. No command of a model reaches the home. `NODE_DISABLE_COMPILE_CACHE=1` switches it off.
 *
 * Node.js writes what is new when the program ends, all of it in one go that nobody can stop. In a new home that is about two thousand files: a third
 * of a second on a quiet computer, and on a busy disk it has taken 45. The answer is there by then, and the person would wait for nothing. So a
 * program that finds nothing kept of it starts another one at its end (`code-keeper.ts`), and the next ones find the code there. From then on only
 * the few files are written that are new. The programs that last start once a day and may have a few seconds to end: they keep none.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { BRAND } from "@harness/protocol/brand";

const MONTH_MS = 30 * 24 * 3_600_000;
/** How the name of the folder begins that this Node.js makes for itself. */
const OWN = `${process.version}-${process.arch}-`;
/** Longer than this nobody writes the code. Whoever has begun it was stopped. */
const KEEPING_MS = 10 * 60_000;
const KEEPER = fileURLToPath(new URL("./code-keeper.ts", import.meta.url));
const LASTING: readonly string[] = ["daemon serve", "gateway"];

/** Whether these words start a program that works until somebody ends it: `gateway` alone does, and `gateway whatsapp status` does not. */
function lasts(words: readonly string[]): boolean {
  const options = words.findIndex((word) => word.startsWith("-"));
  const named = words.slice(0, options < 0 ? words.length : options);
  // The page has no command below it: what follows is the run at which it opens.
  return named[0] === "web" || LASTING.includes(named.join(" "));
}

/** `mark`: an empty file while the code of this program is being kept, and one with a word in it when all of it is there. */
export interface CodePlace {
  readonly home: string;
  readonly folder: string;
  readonly mark: string;
}

export function keepCode(
  env: Readonly<Record<string, string | undefined>>,
  words: readonly string[],
): string | null {
  if (lasts(words)) return null;
  const place = codePlace(env);
  if (place === null) return null;
  try {
    dropOld(place.folder);
    if ((statSync(place.mark, { throwIfNoEntry: false })?.size ?? 0) > 0)
      enableCompileCache(place.folder);
    else process.once("exit", () => startKeeper(place));
  } catch {
    // intentionally ignored: without this cache the program does the same, only later
  }
  return place.folder;
}

/** Where the code is kept. Null: nowhere. */
export function codePlace(env: Readonly<Record<string, string | undefined>>): CodePlace | null {
  const home = env.APP_HOME || join(env.HOME ?? homedir(), BRAND.homeDir);
  try {
    if (!isAbsolute(home) || !isOurs(home) || !isOurs(join(home, "state"))) return null;
    const folder = join(home, "cache/code");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // A link leads to a place about which the home says nothing, for example into a project, where the commands of a model write.
    if (!isOurs(join(home, "cache"), lstatSync) || !isOurs(folder, lstatSync)) return null;
    // Two versions of the program stand in two places, and Node.js keeps the code of each file under its whole path.
    const program = createHash("sha256").update(KEEPER).digest("hex").slice(0, 16);
    return { home, folder, mark: join(folder, `${OWN}program-${program}`) };
  } catch {
    return null; // intentionally ignored: as above
  }
}

/** Nobody waits for it: it has a session of its own, no place in the terminal, and nothing of the surroundings but the home. */
function startKeeper({ home, mark }: CodePlace): void {
  // Node.js looks only whether it is there, also with nothing in it.
  if (process.env.NODE_DISABLE_COMPILE_CACHE !== undefined) return;
  try {
    const begun = statSync(mark, { throwIfNoEntry: false });
    if (begun !== undefined && Date.now() - begun.mtimeMs < KEEPING_MS) return;
    writeFileSync(mark, "", { mode: 0o600 });
    const env = { APP_HOME: home };
    const words = [...process.execArgv, KEEPER];
    spawn(process.execPath, words, { cwd: home, env, detached: true, stdio: "ignore" }).unref();
  } catch {
    // intentionally ignored: the next program tries it again
  }
}

/** Each Node.js has a folder of its own there, about 10 MB, and none looks at that of another one. */
function dropOld(folder: string): void {
  for (const name of readdirSync(folder)) {
    const other = join(folder, name);
    if (name.startsWith(OWN) || Date.now() - statSync(other).mtimeMs < MONTH_MS) continue;
    rmSync(other, { recursive: true, force: true });
  }
}

function isOurs(folder: string, look: typeof statSync | typeof lstatSync = statSync): boolean {
  const found = look(folder);
  return found.isDirectory() && found.uid === process.getuid?.() && (found.mode & 0o022) === 0;
}
