/**
 * `key set`, `key delete` and `key status`: a secret goes to the kernel and never comes back. It is typed without an echo or comes through a
 * pipe, because the words of a command are seen by other programs and stay in the history of the shell (plan H12).
 */
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { Interrupted, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson, type Io, readAll } from "../io.ts";
import { isSecretName, looksLikeKey } from "../models/settings.ts";
import { readHidden } from "../read-hidden.ts";

const MOST_BYTES = 16 << 10;

export const keySet: Command = {
  name: "key set",
  places: ["NAME"],
  options: {},
  summary: "keep a key in the kernel, under a name",
  help: `Asks for the key without showing it, or reads it from a pipe: ${BRAND.command} key set NAME < FILE
It can be used and replaced, never read again. NAME belongs in "secret" of a provider in config/models.json.`,
  async run({ given, io, output, kernel }) {
    const name = nameIn(given.places);
    if (looksLikeKey(name)) throw new UsageError(NO_NAME);
    const value = await valueFrom(io, name);
    const owner = await kernel.owner();
    await owner.call("trust.secret_set", { name, value });
    output.result({ name, is_set: true }, () => `✓ ${name} is stored`);
    return EXIT.success;
  },
};

export const keyDelete: Command = {
  name: "key delete",
  places: ["NAME"],
  options: {},
  summary: "forget a key",
  help: "Takes the key out of the kernel. The provider that gave it to you still knows it: revoke it there too.",
  async run({ given, output, kernel }) {
    const name = nameIn(given.places);
    await (await kernel.owner()).call("trust.secret_delete", { name });
    output.result({ name, is_set: false }, () => `✓ ${name} is gone`);
    return EXIT.success;
  },
};

export const keyStatus: Command = {
  name: "key status",
  places: ["NAME"],
  options: {},
  summary: "whether a key is stored",
  help: "Says yes or no, and nothing about the key.",
  async run({ given, output, kernel }) {
    const name = nameIn(given.places);
    const state = kernel.hasHome
      ? await (await kernel.system()).call("trust.secret_status", { name })
      : { name, is_set: false };
    output.result(state, () => (state.is_set ? `✓ ${name} is stored` : `${name} is not stored`));
    return EXIT.success;
  },
};

/** The word may be the key itself, so it is not repeated. */
const NO_NAME =
  "NAME has small letters, digits, dots and dashes, 64 at most, like openai-key. It is never the key itself";

function nameIn([name = ""]: readonly string[]): string {
  if (isSecretName(name)) return name;
  throw new UsageError(NO_NAME);
}

/** A secret, typed without an echo or from a pipe. */
export async function valueFrom(io: Io, name: string): Promise<string> {
  if (io.stdin.isTTY === true && !hasPerson(io))
    throw new PersonNeeded("a key comes from the terminal or through a pipe");
  const typed = hasPerson(io)
    ? await readHidden(io, `Key for ${name} (it is not shown): `)
    : (await readAll(io, MOST_BYTES))?.toString("utf8");
  if (io.interrupted.aborted) throw new Interrupted("nothing has changed");
  const value = typed?.replace(/\r?\n$/, "") ?? "";
  if (value === "") throw new PersonNeeded("no key was given, and nothing has changed");
  if (/[\r\n]/.test(value)) throw new UsageError("a key is one line");
  return value;
}
