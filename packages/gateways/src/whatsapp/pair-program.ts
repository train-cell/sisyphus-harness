/**
 * The pairing of the owner's phone, as a program of ours in a process of its own (plan §13, H14 P4). It asks the library for a code for the
 * phone number, shows it, and waits, with a limit, until the phone has taken it. It writes the session with the rights of the owner only.
 * Ctrl-C, a timeout, or a refused phone leaves no half session: every file of the session is removed. Nothing here runs unless the owner
 * started it at a terminal (see `runPairing`); a test gives its own library module to `pairSession`.
 */
import { closeSync, mkdirSync, openSync, readdirSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { GatewayError } from "../core/errors.ts";
import {
  type ConnectionUpdate,
  checkSessionFolder,
  hasSessionAt,
  type LibraryModule,
  SILENT,
  setSessionRights,
} from "./library-socket.ts";
import { installCommandOf, libraryEntryOf } from "./loader.ts";
import { qrDrawingOf, replacementOf } from "./qr.ts";
import { say } from "./words.ts";

/** How the pairing ended. Only `paired` leaves a session behind. */
export type PairingOutcome =
  | "paired"
  | "refused"
  | "timeout"
  | "interrupted"
  /** Another program pairs a phone at this moment. Nothing of its session is touched. */
  | "busy"
  /** The code could not be shown: the terminal is narrower than the code, and nothing is paired. */
  | "narrow";

export interface PairingOptions {
  /** The session folder: `$APP_HOME/gateways/whatsapp/session`, and no other place. */
  readonly folder: string;
  /**
   * The phone number, digits only, with its country code; null for a code that the owner scans with the phone's camera (`--qr`).
   */
  readonly phone: string | null;
  /** One line for the owner's terminal, as it comes. */
  readonly out: (line: string) => void;
  /**
   * Shows a code for the owner to scan, each time the device gives a new one. Returns false when the code cannot be shown here, because
   * the terminal is narrower than the code: the pairing then ends with `narrow`.
   */
  readonly show?: (text: string) => boolean;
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
  narrow: 5,
  busy: 6,
} as const;

/**
 * So long the library may take for its last word to the server after the phone has taken the code. The server then closes the connection
 * itself, so this time runs only when it does not.
 */
const LAST_WORD_MS = 10_000;

/** Removes the files of the session, and keeps the folder itself, empty. */
function removeSession(folder: string): void {
  for (const name of readdirSync(folder))
    rmSync(join(folder, name), { force: true, recursive: true });
}

/** What SQLite says when another connection has the lock (`SQLITE_BUSY`). */
const IS_BUSY = 5;

/**
 * The right to write into the session folder: one pairing at a time, from a terminal or from a page. It is a lock of the system on a file beside
 * the folder, so it goes with the program that has it, however that one ends. What it gives back lets it go. Null: another one has it.
 */
function holdFolder(folder: string): (() => void) | null {
  const place = join(dirname(folder), "pairing.lock");
  closeSync(openSync(place, "a", 0o600));
  const lock = new DatabaseSync(place);
  try {
    lock.exec("BEGIN EXCLUSIVE");
  } catch (error) {
    lock.close();
    if ((error as { errcode?: unknown }).errcode === IS_BUSY) return null;
    throw error;
  }
  return () => lock.close();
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
  mkdirSync(options.folder, { recursive: true, mode: 0o700 });
  // Before the look at the session: another pairing can come to its end in between.
  const letGo = holdFolder(options.folder);
  if (letGo === null) {
    options.out(say("pair_busy", "both", { most: String(WAIT.max / 60) }));
    return "busy";
  }
  try {
    return await pairAlone(library, options);
  } finally {
    letGo();
  }
}

/** The same, for the one program that may write into the folder. */
async function pairAlone(library: LibraryModule, options: PairingOptions): Promise<PairingOutcome> {
  if (hasSessionAt(options.folder))
    throw new GatewayError(
      "ERR_SESSION_EXISTS",
      "a session is there already, so nothing is paired again",
    );
  // What a pairing left that was killed in the middle is no session, and a new one must not begin with it.
  removeSession(options.folder);
  setSessionRights(options.folder);
  const auth = await library.useMultiFileAuthState(options.folder);
  const socket = library.default({
    auth: auth.state,
    logger: SILENT,
    markOnlineOnConnect: false,
    syncFullHistory: false,
  });

  let finish: (outcome: PairingOutcome) => void = () => undefined;
  const ended = new Promise<PairingOutcome>((resolve) => {
    finish = resolve;
  });
  // Once the server has given the account, the phone shows this device: from then on nothing but `paired` is true.
  let isLinked = false;
  const end = (outcome: PairingOutcome): void => finish(isLinked ? "paired" : outcome);
  const onAbort = (): void => end("interrupted");
  options.signal?.addEventListener("abort", onAbort, { once: true });
  const limit = setTimeout(() => end("timeout"), options.timeoutMs);
  let lastWord: ReturnType<typeof setTimeout> | undefined;

  socket.ev.on("connection.update", (update: ConnectionUpdate) => {
    if (update.isNewLogin === true) {
      isLinked = true;
      lastWord = setTimeout(() => finish("paired"), LAST_WORD_MS);
    }
    // The server closes after the last word of the library (code 515), and also when nobody has taken the codes that it gave.
    if (update.connection === "close") end("timeout");
    // A code for the phone's camera comes here; the code for a phone number is asked for instead.
    if (update.qr !== undefined && options.phone === null && options.show?.(update.qr) !== true)
      end("narrow");
  });
  // One write after the other: the last one has the account.
  let saving = Promise.resolve();
  socket.ev.on("creds.update", () => {
    saving = saving.then(() => auth.saveCreds());
    // intentionally ignored: the wait for `saving` below meets the same error.
    saving.catch(() => undefined);
  });

  let outcome: PairingOutcome;
  try {
    if (options.phone !== null) {
      const code = await socket.requestPairingCode(options.phone);
      options.out(say("pair_code", "both", { code }));
    }
    outcome = await ended;
    await saving;
  } catch {
    // intentionally ignored: the library says why in its own error, and the owner is told only that the phone was not paired.
    outcome = "refused";
  } finally {
    clearTimeout(limit);
    clearTimeout(lastWord);
    options.signal?.removeEventListener("abort", onAbort);
    socket.end(undefined);
    // intentionally ignored: a write that fails has ended a pairing above, and a write that is late must not bring a file back.
    await saving.catch(() => undefined);
  }
  if (outcome === "paired") {
    setSessionRights(options.folder);
    options.out(say("pair_done", "both"));
  } else {
    removeSession(options.folder);
    // A narrow terminal has been told so already, by the code's own drawing.
    if (outcome !== "narrow")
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
  // The phone number comes from the environment, which the starter cleans; `--qr` means that the code is scanned instead.
  const scanned = process.argv.includes("--qr") || process.argv.includes("--page");
  const phone = scanned ? null : (process.env.APP_PAIRING_PHONE ?? "");
  // For the page of the owner (`PagePairing`) it writes each code alone, as a line of JSON. How it ended says the exit code.
  const forPage = process.argv.includes("--page");
  const write = (line: string): void => {
    if (!forPage) process.stdout.write(`${line}\n`);
  };
  // The code is drawn on the owner's terminal. A new code replaces the old one there; in a pipe it is only written.
  let hinted = false;
  let drawnLines = 0;
  const show = (text: string): boolean => {
    if (forPage) {
      process.stdout.write(`${JSON.stringify({ code: text })}\n`);
      return true;
    }
    const { lines, columns } = qrDrawingOf(text);
    const terminal = process.stdout.isTTY === true;
    const width = process.stdout.columns;
    if (terminal && width !== undefined && columns > width) {
      write(say("pair_qr_narrow", "both", { needed: String(columns), columns: String(width) }));
      return false;
    }
    if (!hinted) write(say("pair_qr_hint", "both"));
    hinted = true;
    process.stdout.write(replacementOf(terminal ? drawnLines : 0, lines));
    drawnLines = lines.length;
    return true;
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
  if (forPage) {
    // The server of the page is gone, also when it was killed: nobody sees the code any more, and whoever has a picture of it must not pair.
    for (const stream of [process.stdin, process.stdout])
      stream.once("close", () => controller.abort()).on("error", () => controller.abort());
    process.stdin.resume();
  }
  const folder = join(home, "gateways", "whatsapp", "session");
  try {
    const outcome = await pairSession(library, {
      folder,
      phone,
      out: write,
      show,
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
  } finally {
    // It would keep this program for as long as the server is there.
    if (forPage) process.stdin.destroy();
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  void main();
}
