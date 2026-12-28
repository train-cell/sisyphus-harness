/**
 * No test starts the program in the home of the person (plan §13). `vitest.config.cts` names a home in which nobody can make a file, and every
 * program that takes over the environment of the test gets it. A test that gives a program an environment of its own has to name a home there:
 * without one the program asks the system for that of the person, works in it and keeps its compiled code there. Such a start is refused here.
 */
import childProcess from "node:child_process";
import { syncBuiltinESMExports } from "node:module";
import { userInfo } from "node:os";
import { promisify } from "node:util";

/** The program as a person starts it. The kernel and the Python programs get their home as an argument, and end without one. */
const PROGRAM = "packages/cli/src/bin.ts";
const STARTS = ["spawn", "spawnSync", "execFile", "execFileSync", "exec", "execSync", "fork"];

type Start = (...given: unknown[]) => unknown;

/** Every function of `node:child_process` that starts a program looks first. For good: this process ends with its tests. */
export function guardHome(): void {
  const starts = childProcess as unknown as Record<string, Start>;
  for (const name of STARTS) {
    const real = starts[name];
    if (real === undefined) continue;
    const guarded = (...given: unknown[]): unknown => {
      namesHome(given);
      return real(...given);
    };
    const waits = (real as { [promisify.custom]?: Start })[promisify.custom];
    if (waits !== undefined)
      Object.defineProperty(guarded, promisify.custom, {
        value: (...given: unknown[]) => {
          namesHome(given);
          return waits(...given);
        },
      });
    starts[name] = guarded;
  }
  syncBuiltinESMExports();
}

function namesHome(given: readonly unknown[]): void {
  const words = given.flatMap((one) => (Array.isArray(one) ? one : [one]));
  if (!words.some((word) => typeof word === "string" && word.includes(PROGRAM))) return;
  const options = given.find((one) => typeof one === "object" && one !== null && "env" in one);
  const { env } = (options ?? {}) as { env?: Readonly<Record<string, string | undefined>> };
  const { APP_HOME, HOME } = env ?? process.env;
  if (APP_HOME) return;
  if (HOME !== undefined && HOME !== userInfo().homedir) return;
  throw new Error(
    "ERR_HOME_OF_THE_PERSON: a test starts the program and names no home (APP_HOME) for it, so it would work in that of the person",
  );
}
