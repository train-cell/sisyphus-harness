/**
 * The pairing of the owner's phone, as a program of ours in a process of its own (plan §13, H14 P4). It asks the library for a code for the
 * phone number, shows it, and waits, with a limit, until the phone has taken it. It writes the session with the rights of the owner only.
 * Ctrl-C, a timeout, or a refused phone leaves no half session: every file of the session is removed. Nothing here runs unless the owner
 * started it at a terminal (see `runPairing`); a test gives its own library module to `pairSession`.
 */
import { existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { GatewayError } from "../core/errors.ts";
import {
  checkSessionFolder,
  type LibraryModule,
  SILENT,
  setSessionRights,
} from "./library-socket.ts";
import { installCommandOf, libraryEntryOf } from "./loader.ts";
import { say } from "./words.ts";

/** How the pairing ended. Only `paired` leaves a session behind. */
export type PairingOutcome = "paired" | "refused" | "timeout" | "interrupted";

export interface PairingOptions {
  /** The session folder: `$APP_HOME/gateways/whatsapp/session`, and no other place. */
  readonly folder: string;
  /** The phone number, digits only, with its country code. */
  readonly phone: string;
  /** One line for the owner's terminal, as it comes. */
  readonly out: (line: string) => void;
  /** The longest time that the phone may take to answer. */
  readonly timeoutMs: number;
  /** Ctrl-C of the owner. */
  readonly signal?: AbortSignal;
}

/** The exit codes of the pairing program, read by the program that started it. */
export const PAIRING_EXIT = {
  paired: 0,
  refused: 3,
  timeout: 4,
  interrupted: 130,
  missing: 2,
} as const;

/** Removes the files of the session, and keeps the folder itself, empty. */
function removeSession(folder: string): void {
  for (const name of readdirSync(folder))
    rmSync(join(folder, name), { force: true, recursive: true });
}

/**
 * Pairs one phone with a code. The library makes the device only here, when the owner has asked for it: a session that is there already is
 * never paired again.
 */
export async function pairSession(
  library: LibraryModule,
  options: PairingOptions,
): Promise<PairingOutcome> {
  checkSessionFolder(options.folder);
  if (existsSync(join(options.folder, "creds.json")))
    throw new GatewayError(
      "ERR_SESSION_EXISTS",
      "a session is there already, so nothing is paired again",
    );
  mkdirSync(options.folder, { recursive: true, mode: 0o700 });
  const auth = await library.useMultiFileAuthState(options.folder);
  const socket = library.default({
    auth: auth.state,
    logger: SILENT,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  let finish: ((outcome: PairingOutcome) => void) | undefined;
  const ended = new Promise<PairingOutcome>((resolve) => {
    finish = resolve;
  });
  const onAbort = (): void => finish?.("interrupted");
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const limit = setTimeout(() => finish?.("timeout"), options.timeoutMs);

  socket.ev.on("creds.update", () => {
    void auth.saveCreds().then(() => {
      setSessionRights(options.folder);
      // The phone has taken the code when the credentials say so: then the pairing is done.
      if (auth.state.creds.registered) finish?.("paired");
    });
  });

  let outcome: PairingOutcome;
  try {
    const code = await socket.requestPairingCode(options.phone);
    options.out(say("pair_code", "both", { code }));
    outcome = await ended;
  } catch {
    // intentionally ignored: the library says why in its own error, and the owner is told only that the phone was not paired.
    outcome = "refused";
  } finally {
    clearTimeout(limit);
    options.signal?.removeEventListener("abort", onAbort);
    socket.end(undefined);
  }
  if (outcome === "paired") {
    setSessionRights(options.folder);
    options.out(say("pair_done", "both"));
  } else {
    removeSession(options.folder);
    options.out(
      say(
        outcome === "timeout"
          ? "pair_timeout"
          : outcome === "interrupted"
            ? "pair_interrupted"
            : "pair_refused",
        "both",
      ),
    );
  }
  return outcome;
}

/** The time the owner has to take the code, in seconds: `gateway whatsapp setup --wait` gives it, from 30 to 600, and 180 by default. */
export const WAIT = { min: 30, max: 600, default: 180 } as const;

/** The seconds that `--wait` gives in the arguments, or null when the value is not a whole number from 30 to 600. */
export function waitSecondsOf(args: readonly string[]): number | null {
  const at = args.indexOf("--wait");
  if (at === -1) return WAIT.default;
  const value = args[at + 1] ?? "";
  const seconds = Number(value);
  return /^\d+$/u.test(value) && seconds >= WAIT.min && seconds <= WAIT.max ? seconds : null;
}

/**
 * The program as a process of its own: it reads the home and the phone from its environment and the time from its arguments, and exits with
 * a code that says how it ended.
 */
async function main(): Promise<void> {
  const home = process.env.APP_HOME ?? "";
  const phone = process.env.APP_PAIRING_PHONE ?? "";
  const write = (line: string): void => {
    process.stdout.write(`${line}\n`);
  };
  const seconds = waitSecondsOf(process.argv.slice(2));
  if (seconds === null) {
    write(`--wait takes a whole number of seconds, from ${WAIT.min} to ${WAIT.max}`);
    process.exitCode = 1;
    return;
  }
  const missing = say("pair_library_missing", "both", { command: installCommandOf(home) });
  let entry: string | null;
  try {
    entry = libraryEntryOf(home);
  } catch (error) {
    // The place is not safe: the sentence says what is wrong with it, and nothing is read from it.
    write(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
    return;
  }
  if (entry === null) {
    write(missing);
    process.exitCode = PAIRING_EXIT.missing;
    return;
  }
  let library: LibraryModule;
  try {
    library = (await import(pathToFileURL(entry).href)) as LibraryModule;
  } catch {
    // intentionally ignored: the library in its place cannot be loaded, and the owner is told so in words.
    write(missing);
    process.exitCode = PAIRING_EXIT.missing;
    return;
  }
  const controller = new AbortController();
  process.once("SIGINT", () => controller.abort());
  const folder = join(home, "gateways", "whatsapp", "session");
  try {
    const outcome = await pairSession(library, {
      folder,
      phone,
      out: write,
      timeoutMs: seconds * 1_000,
      signal: controller.signal,
    });
    process.exitCode = PAIRING_EXIT[outcome];
  } catch (error) {
    // The session that is there already is named in words; any other failure is named by its code only.
    if (error instanceof GatewayError && error.code === "ERR_SESSION_EXISTS")
      write(say("pair_session_there", "both"));
    else
      write(
        `the pairing could not start: ${error instanceof GatewayError ? error.code : "ERR_UNKNOWN"}`,
      );
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
