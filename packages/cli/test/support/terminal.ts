/** The program in this process, with streams that a test can read. The demo runs it the same way. */
import { type Look, lookOf } from "../../src/show/look.ts";

export { type Around, cli, type Reply, type Said } from "../../src/demo/stage.ts";

/** How everything looks where nobody wants colors. */
export function plainLook(): Look {
  const { stdin, stdout, stderr } = process;
  const interrupted = new AbortController().signal;
  return lookOf({ stdin, stdout, stderr, env: { NO_COLOR: "1" }, cwd: "/", interrupted }, true);
}
