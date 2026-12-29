/**
 * `app`: opens the desktop app from the terminal, at a conversation when the person names one (plan M7.7). The system opens it, and the
 * conversation goes along as the link that any program may call: `COMMAND://session/ID` shows it and does nothing else. The app starts a harness of
 * its own as its child, so it is told that this program is the one, and which home it has. Nothing else of this terminal goes to it.
 */
import { execFile } from "node:child_process";
import { access, constants, mkdir, readFile, realpath, rename, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { stripVTControlCharacters } from "node:util";
import { BRAND, commandLine } from "@harness/protocol";
import { oneLine } from "@harness/tools";
import type { Command, Invocation } from "../command.ts";
import { NotAvailable } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { realAt } from "../look-at.ts";
import { idIn } from "../names.ts";
import { sessionNamed } from "../show/talk.ts";

const run = BRAND.command;
/** The root of the checkout, or of the installed program. */
const ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const PROGRAM = join(ROOT, "packages/cli/src/bin.ts");
const PATIENCE_MS = 20_000;
/** What the app and its harness need of a terminal: where programs lie, whose home it is and the language. */
const HANDED_ON = ["HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "LANG", "LC_ALL", "LC_MESSAGES"];

export const app: Command = {
  name: "app",
  places: ["SESSION?"],
  options: {},
  summary: "open the desktop app, at a conversation when you name one",
  help: `SESSION is the beginning of an ID, "last", or the name that you have given the conversation. "sessions" shows them.
  ${run} app
  ${run} app last

The app is for macOS and is built in a checkout: apps/desktop/build.sh. It is looked for there, in /Applications and in the Applications of your
home folder. It opens with this program and this home. When it is open already, it comes to the front and shows the conversation.
Without it, ${run} web shows the same page in a browser.`,
  run: open,
};

async function open({ given, io, output, look, kernel }: Invocation): Promise<ExitCode> {
  const instead = `${run} web shows the same page in a browser`;
  const opener = openProgram(io.env);
  if (opener === null) throw new NotAvailable(`the desktop app is for macOS only. ${instead}`);
  if (io.env.SSH_CONNECTION || io.env.SSH_TTY)
    throw new NotAvailable(
      `this is another computer, over ssh, and the window would open on its screen and not on yours. Type it at that computer, or see: ${run} web --help`,
    );
  const place = await placeOf(io.env);
  if (place === null)
    throw new NotAvailable(
      `the desktop app is not built. In a checkout of ${BRAND.name}, build it with: apps/desktop/build.sh. Until then ${instead}`,
    );
  // A kernel that cannot start is better noticed here than in the window. It also makes the home.
  const system = await kernel.system();
  const [typed] = given.places;
  const { appHome } = kernel;
  const session_id =
    typed === undefined ? null : await sessionNamed(system, await idIn(appHome, typed));
  const link = session_id === null ? null : `${run}://session/${session_id}`;
  const program = await programOf(appHome);
  const variables = {
    APP_HOME: appHome,
    HARNESS_KERNEL_BIN: io.env.HARNESS_KERNEL_BIN,
    HARNESS_PROGRAM: program,
  };
  const why = await opened(opener, io.env, [
    ...["-a", place],
    ...Object.entries(variables).flatMap(([name, value]) =>
      value === undefined ? [] : ["--env", `${name}=${value}`],
    ),
    ...(link === null ? [] : [link]),
  ]);
  if (why !== null) throw new NotAvailable(`the system did not open ${place}: ${why}. ${instead}`);
  output.result({ app: place, session_id, link }, () =>
    [
      `${look.good("✓")} the desktop app opens${session_id === null ? "" : ` at ${session_id}`}`,
      look.quiet(`· ${place}`),
    ].join("\n"),
  );
  return EXIT.success;
}

/** By its whole path, so that no program of a project takes its place. A test names one of its own, and then no window opens. */
function openProgram(env: Invocation["io"]["env"]): string | null {
  if (env.HARNESS_OPEN_PROGRAM !== undefined) return env.HARNESS_OPEN_PROGRAM || null;
  return process.platform === "darwin" ? "/usr/bin/open" : null;
}

/** The newest one is the one that was built here. `HARNESS_DESKTOP_APP` names another one, and then no other place counts. */
async function placeOf(env: Invocation["io"]["env"]): Promise<string | null> {
  const file = `${BRAND.name}.app`;
  const named = env.HARNESS_DESKTOP_APP;
  const places =
    named !== undefined && named !== ""
      ? [named]
      : [
          join(ROOT, ".cache/desktop", file),
          join("/Applications", file),
          join(env.HOME ?? homedir(), "Applications", file),
        ];
  for (const place of places) if (await isOurs(place)) return place;
  return null;
}

/** A program of somebody else can have the same name. */
async function isOurs(place: string): Promise<boolean> {
  try {
    await access(join(place, "Contents/MacOS/desktop"), constants.X_OK);
    const about = await readFile(join(place, "Contents/Info.plist"), "utf8");
    return about.includes(`<string>${BRAND.bundleId}</string>`);
  } catch {
    return false; // intentionally ignored: an app that cannot be read is none that can be opened
  }
}

/**
 * The file that the app starts as its harness. An installed program is found by the app itself, also after an update. For any other one, such as a
 * checkout, there is no such file, so one that starts this very program is written into the home.
 */
async function programOf(appHome: string): Promise<string | undefined> {
  const current = join(appHome, "program", "current");
  const installed = await realAt(current);
  if (installed !== null && (await realpath(PROGRAM)).startsWith(installed + sep)) return undefined;
  const folder = join(appHome, "run");
  const file = join(folder, "desktop-program");
  await mkdir(folder, { recursive: true, mode: 0o700 });
  const next = `${file}.${process.pid}`;
  const text = `#!/bin/sh\nexec ${commandLine([process.execPath, PROGRAM])} "$@"\n`;
  await writeFile(next, text, { mode: 0o700 });
  await rename(next, file);
  return file;
}

/** Null when the system has opened it. Else why not. */
export function opened(
  program: string,
  env: Invocation["io"]["env"],
  words: readonly string[],
  patienceMs = PATIENCE_MS,
): Promise<string | null> {
  const mine = Object.fromEntries(
    HANDED_ON.flatMap((name) => (env[name] ? [[name, env[name]]] : [])),
  );
  return new Promise((done) => {
    execFile(program, words, { env: mine, timeout: patienceMs }, (error, _out, said) => {
      if (error === null) return done(null);
      // Only this program ends it, and only when the time is over.
      if (error.killed === true)
        return done(`it gave no answer in ${patienceMs / 1_000} seconds, and it may still open`);
      const last = stripVTControlCharacters(said).trim().split("\n").at(-1) ?? "";
      done(oneLine(last, 200) || oneLine(stripVTControlCharacters(error.message), 200));
    });
  });
}
