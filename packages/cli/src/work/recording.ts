/**
 * What the person says into the microphone of this computer (plan §13, H9), from a key of theirs to the next one. A program of the system records it:
 * the harness brings none. The samples stay in the memory of this process and are gone with it, and nothing here gives a sound.
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { oneLine } from "@harness/tools";
import { NotAvailable } from "../errors.ts";

type Env = Readonly<Record<string, string | undefined>>;
type Command = readonly [string, ...string[]];

const RATE = 16_000;
const BYTES = 2;
export const MOST_SECONDS = 120;
/** So long nobody has said anything: they have finished, or have gone. */
const SILENCE_SECONDS = 15;
/** Loudness is looked at in pieces of a tenth of a second. */
const PIECE = (RATE / 10) * BYTES;
/** A room without a voice stays below this part of the loudest sound (-46 dB). */
const QUIET = 0.005 * 32_768;
/** What stays around the words, so that no first or last letter is cut. */
const AROUND = 5 * PIECE;
/** The system may ask the person first whether the terminal can use the microphone. */
const FIRST_MS = 30_000;
/** What the program still has when it is told to end. */
const LAST_MS = 1_000;

/** By its whole path, so that no program of a project takes its place. Null: there is none here. A test names one of its own. */
export function recorderOf(
  env: Env,
  platform: NodeJS.Platform = process.platform,
  isThere: (path: string) => boolean = existsSync,
): Command | null {
  const given = env.HARNESS_RECORD_PROGRAM;
  if (given !== undefined) return given === "" ? null : commandIn(given);
  const raw = ["-ac", "1", "-ar", String(RATE), "-f", "s16le", "pipe:1"];
  const ffmpeg = ["-nostdin", "-hide_banner", "-loglevel", "error"];
  const known: readonly Command[] =
    platform === "darwin"
      ? ["/opt/homebrew/bin/ffmpeg", "/usr/local/bin/ffmpeg"].map(
          (path): Command => [
            ...([path, ...ffmpeg, "-f", "avfoundation", "-i", ":default", ...raw] as const),
          ],
        )
      : [
          ["/usr/bin/arecord", "-q", "-f", "S16_LE", "-r", String(RATE), "-c", "1", "-t", "raw"],
          ["/usr/bin/parec", "--format=s16le", `--rate=${RATE}`, "--channels=1"],
          ["/usr/bin/ffmpeg", ...ffmpeg, "-f", "pulse", "-i", "default", ...raw],
        ];
  return known.find(([path]) => isThere(path)) ?? null;
}

function commandIn(given: string): Command {
  try {
    const words: unknown = JSON.parse(given);
    if (Array.isArray(words) && words.length > 0 && words.every((one) => typeof one === "string"))
      return words as unknown as Command;
  } catch {
    // intentionally ignored: it is said below
  }
  throw new NotAvailable(
    "HARNESS_RECORD_PROGRAM is a JSON list of words: a program and its options",
  );
}

export type Recorded =
  | { readonly kind: "sound"; readonly wav: Uint8Array; readonly seconds: number }
  /** Not one loud piece from the beginning to the end. */
  | { readonly kind: "silence" }
  | { readonly kind: "dropped" }
  | { readonly kind: "failed"; readonly why: string };

export interface Recording {
  readonly seconds: number;
  /** Nothing loud was there yet. */
  readonly isSilent: boolean;
  readonly over: Promise<Recorded>;
  end(): void;
  drop(): void;
}

/** `onHeard` tells whoever shows it that the first sound has come, and then each second. */
export function record(
  command: Command,
  env: Env,
  onHeard: () => void = () => undefined,
): Recording {
  const pieces: Buffer[] = [];
  let [size, rest, firstLoud, lastLoud] = [0, Buffer.alloc(0), -1, -1];
  let isEnding = false;
  const { promise: over, resolve } = Promise.withResolvers<Recorded>();
  const [program, ...words] = command;
  const child = spawn(program, words, {
    stdio: ["ignore", "pipe", "pipe"],
    env: Object.fromEntries(
      ["HOME", "XDG_RUNTIME_DIR", "PULSE_SERVER"].flatMap((name) =>
        env[name] === undefined ? [] : [[name, env[name]]],
      ),
    ),
  });
  let said = "";
  child.stderr.setEncoding("utf8").on("data", (text: string) => {
    said = `${said}${text}`.slice(-2_000);
  });
  const finish = (end: Recorded) => {
    clearTimeout(first);
    clearTimeout(last);
    child.kill("SIGKILL");
    resolve(end);
  };
  const first = setTimeout(
    () => finish({ kind: "failed", why: "the microphone gives nothing" }),
    FIRST_MS,
  );
  let last: NodeJS.Timeout | undefined;
  const heard = (): Recorded => {
    if (firstLoud < 0) return { kind: "silence" };
    const from = Math.max(0, firstLoud - AROUND);
    const samples = Buffer.concat(pieces).subarray(from, Math.min(size, lastLoud + AROUND));
    return { kind: "sound", wav: wavOf(samples), seconds: samples.length / BYTES / RATE };
  };
  const end = () => {
    if (isEnding) return;
    isEnding = true;
    child.kill("SIGTERM");
    last = setTimeout(() => finish(heard()), LAST_MS);
  };
  child.stdout.on("data", (chunk: Buffer) => {
    clearTimeout(first);
    rest = Buffer.concat([rest, chunk]);
    const most = MOST_SECONDS * RATE * BYTES;
    while (rest.length >= PIECE && size < most) {
      const piece = rest.subarray(0, PIECE);
      rest = rest.subarray(PIECE);
      pieces.push(piece);
      if (loudness(piece) > QUIET) {
        if (firstLoud < 0) firstLoud = size;
        lastLoud = size + PIECE;
      }
      size += PIECE;
      if (size === PIECE || size % (RATE * BYTES) === 0) onHeard();
      if (isEnding) continue;
      if (size - Math.max(lastLoud, 0) >= SILENCE_SECONDS * RATE * BYTES) return end();
    }
    if (size >= most) end();
  });
  child.once("error", () => finish({ kind: "failed", why: `${program} does not start` }));
  child.once("close", (code) => {
    // One that ends by itself before it has given a sound has met a fault, and says it in its last line.
    const why = oneLine(said.trim().split("\n").at(-1) ?? "", 200);
    if (!isEnding && size === 0)
      return finish({ kind: "failed", why: why || `the program ended with ${code}` });
    finish(heard());
  });
  return {
    get seconds() {
      return size / BYTES / RATE;
    },
    get isSilent() {
      return firstLoud < 0;
    },
    over,
    end,
    drop: () => finish({ kind: "dropped" }),
  };
}

function loudness(piece: Buffer): number {
  let sum = 0;
  for (let at = 0; at + 1 < piece.length; at += BYTES) sum += piece.readInt16LE(at) ** 2;
  return Math.sqrt(sum / (piece.length / BYTES));
}

/** One channel of 16 bits, with the description that the voice program reads without another one. */
function wavOf(samples: Buffer): Uint8Array {
  const head = Buffer.alloc(44);
  head.write("RIFF", 0);
  head.writeUInt32LE(36 + samples.length, 4);
  head.write("WAVEfmt ", 8);
  head.writeUInt32LE(16, 16);
  head.writeUInt16LE(1, 20);
  head.writeUInt16LE(1, 22);
  head.writeUInt32LE(RATE, 24);
  head.writeUInt32LE(RATE * BYTES, 28);
  head.writeUInt16LE(BYTES, 32);
  head.writeUInt16LE(8 * BYTES, 34);
  head.write("data", 36);
  head.writeUInt32LE(samples.length, 40);
  return Buffer.concat([head, samples]);
}
