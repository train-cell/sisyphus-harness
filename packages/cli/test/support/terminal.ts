/** The program in this process, with streams that a test can read. The demo runs it the same way. */
import { type Around, cli as program, type Said } from "../../src/demo/stage.ts";
import { type Look, lookOf } from "../../src/show/look.ts";

export type { Around, Reply, Said } from "../../src/demo/stage.ts";

/** A test that says nothing about its home has the one of `vitest.config.cts`, in which nobody can make a file, and not that of the person. */
export const withoutPerson = (around: Around): Around => {
  const { APP_HOME } = process.env;
  return { ...around, env: { ...(APP_HOME === undefined ? {} : { APP_HOME }), ...around.env } };
};

export const cli = (words: readonly string[], around: Around = {}): Promise<Said> =>
  program(words, withoutPerson(around));

/** How everything looks where nobody wants colors. */
export function plainLook(): Look {
  const { stdin, stdout, stderr } = process;
  const interrupted = new AbortController().signal;
  return lookOf({ stdin, stdout, stderr, env: { NO_COLOR: "1" }, cwd: "/", interrupted }, true);
}
