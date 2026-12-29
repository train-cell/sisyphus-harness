/**
 * The clipboard of the person: a picture out of it for `/paste`, and words into it for `/copy`, only when they have asked for it. At this computer a program of the system takes them.
 * Over ssh the clipboard is at another computer, so the terminal gets them (OSC 52), and no program knows whether it has taken them.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { stripVTControlCharacters } from "node:util";
import { oneLine } from "@harness/tools";

/** Terminals take about 100,000 signs in one sequence, and the words grow by a third on their way. */
export const MOST_COPIED = 74_000;
const PATIENCE_MS = 5_000;

/** `terminal`: it has got them, and what it did with them nobody hears. */
export type Copied = "program" | "terminal" | "too_long" | "nowhere";

export interface CopyWays {
  /** The program that takes the words on its input. */
  readonly program: string | null;
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Null where nothing may write a sequence, for example for a screen reader. */
  readonly write: ((piece: string) => void) | null;
  /** How long the program may take before it is given up on. Only a test under load gives more. */
  readonly patienceMs?: number;
}

/** By its whole path, so that no program of a project takes its place. A test names one of its own. */
export function copyProgram(env: CopyWays["env"]): string | null {
  if (env.HARNESS_COPY_PROGRAM !== undefined) return env.HARNESS_COPY_PROGRAM || null;
  return process.platform === "darwin" ? "/usr/bin/pbcopy" : null;
}

export const copySequence = (text: string): string =>
  `\u001b]52;c;${Buffer.from(text, "utf8").toString("base64")}\u0007`;

export async function copied(
  text: string,
  { program, env, write, patienceMs = PATIENCE_MS }: CopyWays,
): Promise<Copied> {
  const isFarAway = Boolean(env.SSH_CONNECTION || env.SSH_TTY);
  if (!isFarAway && program !== null && (await takes(program, text, patienceMs))) return "program";
  if (write === null) return "nowhere";
  if (Buffer.byteLength(text) > MOST_COPIED) return "too_long";
  write(copySequence(text));
  return "terminal";
}

/** True when the program has read all of it and ended well. It gets no word of the environment but its language: without that it reads Greek wrong. */
function takes(program: string, text: string, patienceMs: number): Promise<boolean> {
  return new Promise((done) => {
    const child = spawn(program, [], {
      env: { LC_ALL: "en_US.UTF-8" },
      stdio: ["pipe", "ignore", "ignore"],
      timeout: patienceMs,
      killSignal: "SIGKILL",
    });
    child.once("error", () => done(false));
    child.once("close", (code) => done(code === 0));
    // intentionally ignored: a program that reads nothing ends with its own code, which is looked at above
    child.stdin.on("error", () => undefined);
    child.stdin.end(text);
  });
}

/** As the maker of pictures takes them. In the letters of `osascript` they are twice as long. */
const MOST_PICTURE = 32 << 20;
/** A program of the system may have to make a PNG of what another program has laid there. */
const PICTURE_PATIENCE_MS = 20_000;

/**
 * A file that was copied in the Finder is that file. Anything else is given as a PNG, whatever kind of picture it is. Which kinds are there is
 * asked first, because the system would also make a file name out of any word.
 */
const FROM_MAC = [
  'if (clipboard info for «class furl») is not {} then return "file " & POSIX path of (the clipboard as «class furl»)',
  'if (clipboard info for «class PNGf») is {} and (clipboard info for TIFF picture) is {} and (clipboard info for JPEG picture) is {} then return "none"',
  "return the clipboard as «class PNGf»",
];

type Command = readonly [string, ...string[]];

/** By its whole path, so that no program of a project takes its place. Null: there is none here. A test names one of its own, as a JSON list. */
export function pasteProgram(
  env: CopyWays["env"],
  platform: NodeJS.Platform = process.platform,
  isThere: (path: string) => boolean = existsSync,
): Command | null {
  const given = env.HARNESS_PASTE_PROGRAM;
  if (given !== undefined) return given === "" ? null : (JSON.parse(given) as Command);
  if (platform === "darwin") {
    const program = "/usr/bin/osascript";
    return isThere(program) ? [program, ...FROM_MAC.flatMap((line) => ["-e", line])] : null;
  }
  const known: readonly (readonly [string | undefined, Command])[] = [
    [env.WAYLAND_DISPLAY, ["/usr/bin/wl-paste", "--no-newline", "--type", "image/png"]],
    [env.DISPLAY, ["/usr/bin/xclip", "-selection", "clipboard", "-t", "image/png", "-o"]],
  ];
  return known.find(([screen, [path]]) => screen && isThere(path))?.[1] ?? null;
}

export type FromClipboard =
  | { readonly kind: "picture"; readonly bytes: Buffer }
  | { readonly kind: "none" }
  | { readonly kind: "failed"; readonly why: string };

const NONE = { kind: "none" } as const;
const IS_PICTURE = /^(?:\u0089PNG\r\n|\u00ff\u00d8\u00ff)/u;

/** What lies there now. Words are no picture, and nobody reads them. */
export async function pictureFrom(
  [program, ...words]: Command,
  env: CopyWays["env"],
): Promise<FromClipboard> {
  const { said, code, fault } = await read(program, words, env);
  if (fault !== null) return { kind: "failed", why: fault };
  // The programs of Linux end so when no picture is there, and say it in their own words.
  if (code !== 0) {
    const why = oneLine(stripVTControlCharacters(said.err).trim().split("\n").at(-1) ?? "", 200);
    return /osascript|error/iu.test(why) ? { kind: "failed", why } : NONE;
  }
  if (IS_PICTURE.test(said.out.subarray(0, 8).toString("latin1")))
    return { kind: "picture", bytes: said.out };
  const letters = said.out.toString("utf8").trim();
  const [, hex] = /^«data PNGf([0-9A-F]+)»$/u.exec(letters) ?? [];
  if (hex !== undefined) return { kind: "picture", bytes: Buffer.from(hex, "hex") };
  const [, place] = /^file (\/.+\.(?:png|jpe?g))$/iu.exec(letters) ?? [];
  if (place === undefined) return NONE;
  try {
    const found = await stat(place);
    // A pipe with such a name would never end.
    if (!found.isFile()) return NONE;
    const { size } = found;
    if (size > MOST_PICTURE) return { kind: "failed", why: "the file has more than 32 MB" };
    return { kind: "picture", bytes: await readFile(place) };
  } catch (error) {
    return { kind: "failed", why: oneLine((error as Error).message, 200) };
  }
}

interface Read {
  readonly said: { readonly out: Buffer; readonly err: string };
  readonly code: number | null;
  /** Why nothing that it said counts. */
  readonly fault: string | null;
}

/** It gets no word of the environment but those that lead to the screen. */
function read(program: string, words: readonly string[], env: CopyWays["env"]): Promise<Read> {
  return new Promise((done) => {
    const names = ["HOME", "DISPLAY", "WAYLAND_DISPLAY", "XDG_RUNTIME_DIR", "XAUTHORITY"];
    const own = names.flatMap((name) => (env[name] === undefined ? [] : [[name, env[name]]]));
    const child = spawn(program, words, {
      env: { ...Object.fromEntries(own), LC_ALL: "en_US.UTF-8" },
      stdio: ["ignore", "pipe", "pipe"],
      timeout: PICTURE_PATIENCE_MS,
      killSignal: "SIGKILL",
    });
    const pieces: Buffer[] = [];
    let [size, err, fault]: [number, string, string | null] = [0, "", null];
    child.stdout.on("data", (piece: Buffer) => {
      size += piece.length;
      if (size <= 2 * MOST_PICTURE + 1_024) return void pieces.push(piece);
      fault = "the picture has more than 32 MB";
      child.kill("SIGKILL");
    });
    child.stderr.setEncoding("utf8").on("data", (piece: string) => {
      err = `${err}${piece}`.slice(-2_000);
    });
    child.once("error", () => {
      fault = `${program} does not start`;
    });
    child.once("close", (code, signal) => {
      if (signal !== null) fault ??= "it takes too long";
      done({ said: { out: Buffer.concat(pieces), err }, code, fault });
    });
  });
}
