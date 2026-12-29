/**
 * The person's own editor for a long message (Ctrl-G, extras 3): the program that they have named in VISUAL or EDITOR gets the terminal, and
 * a file that only they can read has the words meanwhile. What works in this program goes on beside it.
 */
import { spawn } from "node:child_process";
import { mkdtemp, open, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";

/** More than any model reads at once. */
const MOST_BYTES = 1024 * 1024;
const AWAKE_MS = 100;

export type Edited = { readonly text: string } | { readonly why: string };

type Env = Readonly<Record<string, string | undefined>>;

/** The program as the person has written it, with its options, or null when they have named none. */
export const editorOf = ({ VISUAL = "", EDITOR = "" }: Env): string | null =>
  VISUAL.trim() || EDITOR.trim() || null;

export async function edited(draft: string, env: Env, signal: AbortSignal): Promise<Edited> {
  const program = editorOf(env);
  if (program === null)
    return {
      why: "no editor is named. Set VISUAL or EDITOR in your shell, for example: export EDITOR=nano",
    };
  const folder = await mkdtemp(join(tmpdir(), "message-"));
  try {
    const file = join(folder, "message.md");
    await writeFile(file, draft, { flag: "wx", mode: 0o600 });
    const how = await ended(program, file, env, signal);
    return how === null ? await textIn(file) : { why: `${how}, and your words are as they were` };
  } catch (error) {
    return { why: `the editor did not work: ${(error as Error).message}` };
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** Null when it has ended well. The value of the variable is a line for the shell, as git takes it too. */
function ended(
  program: string,
  file: string,
  env: Env,
  signal: AbortSignal,
): Promise<string | null> {
  return new Promise((done) => {
    const child = spawn("/bin/sh", ["-c", `${program} "$1"`, "sh", file], {
      stdio: "inherit",
      env,
    });
    // Ctrl-Z there would stop only the editor, and no shell sees that: the terminal would stand still. So it goes on at once.
    const goOn = () => {
      for (const ms of [0, AWAKE_MS]) setTimeout(() => process.kill(0, "SIGCONT"), ms);
    };
    const stop = () => child.kill("SIGTERM");
    const over = (how: string | null) => {
      process.off("SIGTSTP", goOn);
      signal.removeEventListener("abort", stop);
      done(how);
    };
    process.on("SIGTSTP", goOn);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.once("error", ({ message }) => over(`the editor did not begin (${message})`));
    child.once("exit", (code, by) =>
      over(code === 0 ? null : `the editor has ended with ${by ?? `exit ${code}`}`),
    );
  });
}

async function textIn(place: string): Promise<Edited> {
  // An editor may put a new file in the place of the old one.
  const file = await open(place, "r");
  try {
    const { size } = await file.stat();
    if (size > MOST_BYTES)
      return { why: "the text is longer than 1 MiB, and your words are as they were" };
    const text = await file.readFile("utf8");
    return { text: text.replace(/\r\n?/g, "\n").replace(/\n+$/, "") };
  } finally {
    await file.close();
  }
}
