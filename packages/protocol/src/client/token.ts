/**
 * Token files of an app home (decision 0002, "Principals and tokens"). A token file is read only when it is a
 * regular file of this user with mode 0600. The file is opened once, without following a link and without waiting
 * for a writer; the checks and the read use that open file, so nobody can swap it in between. A token is never
 * printed: its text, JSON and inspect output are a placeholder, and only `reveal` gives the value, for the handshake.
 * A token is either a token value (64 hexadecimal digits) or a run token, `v1.<payload>.<mac>`, that a worker holds.
 */
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";

import { KernelError } from "./errors.ts";

export type TokenName = "owner.token" | "system.token";

/** A token value, or a run token: `v1.` then the hex payload, then the 32-byte MAC in hex. */
const FORMAT = /^(?:[0-9a-f]{64}|v1\.(?:[0-9a-f]{2}){1,2048}\.[0-9a-f]{64})$/;
/** A token file is at most this many bytes; a token is far shorter. */
const MAX_FILE_BYTES = 8192;
/** Open for reading, never following a link, never blocking on a pipe with no writer. */
const OPEN_FLAGS = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK;

export class Token {
  readonly #value: string;

  constructor(value: string) {
    if (!FORMAT.test(value)) {
      throw new KernelError({
        code: "ERR_TOKEN_FILE",
        message: "a token is 64 lowercase hexadecimal digits",
        outcome: "not_sent",
      });
    }
    this.#value = value;
  }

  /** The value, for the handshake only. Never log it, store it or put it in an error. */
  reveal(): string {
    return this.#value;
  }

  toString(): string {
    return "[token]";
  }

  toJSON(): string {
    return "[token]";
  }

  [inspect.custom](): string {
    return "[token]";
  }
}

export interface ReadTokenOptions {
  /** The user ID that must own the file. Defaults to the user of this process. */
  readonly ownerUid?: number;
  /**
   * For tests only: runs after the file is open and before it is checked, so that a test can swap the path and
   * show that the check and the read still use the file that was opened.
   */
  readonly afterOpen?: () => Promise<void>;
}

/** Reads `<appHome>/run/<name>`. Refuses a link, another owner, another mode or a damaged value, without its text. */
export async function readToken(
  appHome: string,
  name: TokenName,
  options: ReadTokenOptions = {},
): Promise<Token> {
  const refuse = (reason: string, details: Record<string, string> = {}): KernelError =>
    new KernelError({
      code: "ERR_TOKEN_FILE",
      message: `the token file ${name} is not usable: ${reason}`,
      outcome: "not_sent",
      details: { file: name, ...details },
    });
  const path = join(appHome, "run", name);
  const handle = await open(path, OPEN_FLAGS).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ELOOP") throw refuse("it is a symbolic link");
    if (error.code === "ENOENT") throw refuse("the file is missing");
    throw refuse("the file cannot be opened");
  });
  try {
    await options.afterOpen?.();
    const info = await handle.stat();
    if (!info.isFile()) throw refuse("it is not a regular file");
    const me = options.ownerUid ?? process.getuid?.() ?? -1;
    if (info.uid !== me) throw refuse("it belongs to another user");
    const mode = (info.mode & 0o777).toString(8).padStart(4, "0");
    if (mode !== "0600") throw refuse(`its mode is ${mode}, not 0600`, { mode });
    if (info.size > MAX_FILE_BYTES) throw refuse("it is too large to be a token");
    const text = await handle.readFile({ encoding: "utf8" });
    return new Token(text.trim());
  } finally {
    await handle.close();
  }
}
