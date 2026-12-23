/**
 * Token files of an app home (decision 0002, "Principals and tokens"). A token file is read only when it is a
 * regular file of this user with mode 0600. A token is never printed: its text, JSON and inspect output are a
 * placeholder, and only `reveal` gives the value, for the handshake.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { inspect } from "node:util";

import { KernelError } from "./errors.ts";

export type TokenName = "owner.token" | "system.token";

const FORMAT = /^[0-9a-f]{64}$/;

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
  const info = await lstat(path).catch(() => {
    throw refuse("the file is missing");
  });
  if (!info.isFile()) throw refuse("it is not a regular file");
  const me = options.ownerUid ?? process.getuid?.() ?? -1;
  if (info.uid !== me) throw refuse("it belongs to another user");
  const mode = (info.mode & 0o777).toString(8).padStart(4, "0");
  if (mode !== "0600") throw refuse(`its mode is ${mode}, not 0600`, { mode });
  const text = await readFile(path, "utf8");
  return new Token(text.trim());
}
