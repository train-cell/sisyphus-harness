/**
 * Keeps the compiled code of this program between two starts, in `$APP_HOME/cache/code`. Node.js does the work and looks at each file again: a
 * source that has changed is compiled anew, and a broken cache counts as none.
 *
 * Whoever can write there can say what this program does. So it is used only in a home that has begun, that belongs to this user, and that
 * nobody else can write to. No command of a model reaches the home. `NODE_DISABLE_COMPILE_CACHE=1` switches it off.
 *
 * Node.js writes what is new when the program ends, about a thousand files in one go. On a busy disk that has taken 45 seconds, and a computer
 * that is switched off gives a program only a few. So the programs that last, which start once a day, keep none and end at once.
 */
import { lstatSync, mkdirSync, readdirSync, rmSync, statSync } from "node:fs";
import { enableCompileCache } from "node:module";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import process from "node:process";
import { BRAND } from "@harness/protocol/brand";

const MONTH_MS = 30 * 24 * 3_600_000;
const LASTING: readonly string[] = ["daemon serve", "gateway"];

/** Whether these words start a program that works until somebody ends it: `gateway` alone does, and `gateway whatsapp status` does not. */
function lasts(words: readonly string[]): boolean {
  const options = words.findIndex((word) => word.startsWith("-"));
  const named = words.slice(0, options < 0 ? words.length : options);
  // The page has no command below it: what follows is the run at which it opens.
  return named[0] === "web" || LASTING.includes(named.join(" "));
}

export function keepCode(
  env: Readonly<Record<string, string | undefined>>,
  words: readonly string[],
): string | null {
  if (lasts(words)) return null;
  const home = env.APP_HOME || join(env.HOME ?? homedir(), BRAND.homeDir);
  try {
    if (!isAbsolute(home) || !isOurs(home) || !isOurs(join(home, "state"))) return null;
    const folder = join(home, "cache/code");
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    // A link leads to a place about which the home says nothing, for example into a project, where the commands of a model write.
    if (!isOurs(join(home, "cache"), lstatSync) || !isOurs(folder, lstatSync)) return null;
    enableCompileCache(folder);
    dropOld(folder);
    return folder;
  } catch {
    // intentionally ignored: without this cache the program does the same, only later
    return null;
  }
}

/** Each Node.js has a folder of its own there, about 10 MB, and none looks at that of another one. */
function dropOld(folder: string): void {
  const own = `${process.version}-${process.arch}-`;
  for (const name of readdirSync(folder)) {
    const other = join(folder, name);
    if (name.startsWith(own) || Date.now() - statSync(other).mtimeMs < MONTH_MS) continue;
    rmSync(other, { recursive: true, force: true });
  }
}

function isOurs(folder: string, look: typeof statSync | typeof lstatSync = statSync): boolean {
  const found = look(folder);
  return found.isDirectory() && found.uid === process.getuid?.() && (found.mode & 0o022) === 0;
}
