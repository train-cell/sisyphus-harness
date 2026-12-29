/**
 * `key set`, `key delete` and `key status`: a secret goes to the kernel and never comes back. It is typed without an echo or comes through a
 * pipe, because the words of a command are seen by other programs and stay in the history of the shell (plan H12). `key command` names a
 * program that prints the key, such as a password manager: the kernel runs it, and this program never sees what it prints.
 */
import { isAbsolute } from "node:path";
import { BRAND } from "@harness/protocol";
import type { Command } from "../command.ts";
import { Interrupted, KEY_IS_KNOWN, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson, type Io, readAll } from "../io.ts";
import { isSecretName, looksLikeKey } from "../models/settings.ts";
import { readHidden } from "../read-hidden.ts";

const MOST_BYTES = 16 << 10;
/** For a word too many after a command that has to do with keys. */
export const ASKED_FOR = `The key itself is typed when ${BRAND.command} key set NAME asks for it, or comes through a pipe: ${BRAND.command} key set NAME < FILE`;

export const keySet: Command = {
  name: "key set",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "keep a key in the kernel, under a name",
  help: `Asks for the key without showing it, or reads it from a pipe: ${BRAND.command} key set NAME < FILE
It can be used and replaced, never read again. NAME belongs in "secret" or "keys" of a provider in config/models.json.`,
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

export const keyCommand: Command = {
  name: "key command",
  places: ["NAME", "PROGRAM..."],
  options: {},
  summary: "let a program of yours print a key, such as a password manager",
  help: `The kernel runs the program when a request needs the key, and keeps the key in no file:
  ${BRAND.command} key command cloud-key -- /opt/homebrew/bin/op read op://Private/cloud/key
PROGRAM is its whole path, and its words follow. No shell reads them, so no $NAME, no pipe and no quotes of a shell work there. It runs once now,
and again after an hour or when the kernel begins anew. It has 30 seconds, prints one line, and gets none of your environment but HOME, USER,
LOGNAME and a plain PATH. Keep it outside of your projects: a model can write there. A job at a set time never starts it, because nobody is there whom it could ask.
It takes the place of a key that was stored under NAME. ${BRAND.command} key delete NAME forgets it.`,
  async run({ given, output, kernel, look }) {
    const [, ...command] = given.places;
    const name = nameIn(given.places);
    if (looksLikeKey(name)) throw new UsageError(NO_NAME);
    const [program = ""] = command;
    if (command.slice(1).some(looksLikeKey))
      throw new UsageError(
        "one of these words looks like a key. The program prints the key, and its words are seen by other programs",
      );
    if (!isAbsolute(program))
      throw new UsageError("PROGRAM is a whole path. command -v shows the one of a name");
    output.note(look.quiet("· the program runs now, and may ask you"));
    const owner = await kernel.owner();
    const state = await owner.call("trust.secret_command", { name, command });
    output.result(state, () => `✓ ${name} is what the program prints`);
    return EXIT.success;
  },
};

export const keyDelete: Command = {
  name: "key delete",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "forget a key",
  help: "Takes the key out of the kernel. The provider that gave it to you still knows it: revoke it there too.",
  async run({ given, output, kernel }) {
    const name = nameIn(given.places);
    const owner = await kernel.owner();
    if (looksLikeKey(name) && !(await owner.call("trust.secret_status", { name })).is_set)
      throw new UsageError(NO_NAME);
    await owner.call("trust.secret_delete", { name });
    output.result({ name, is_set: false }, () => `✓ ${name} is gone`);
    return EXIT.success;
  },
};

export const keyStatus: Command = {
  name: "key status",
  places: ["NAME"],
  options: {},
  aboutKeys: ASKED_FOR,
  summary: "whether a key is stored",
  help: "Says yes or no, and whether a program of yours prints it. It says nothing about the key and asks no program.",
  async run({ given, output, kernel }) {
    const name = nameIn(given.places);
    const state = kernel.hasHome
      ? await (await kernel.system()).call("trust.secret_status", { name })
      : { name, is_set: false };
    // A key can be stored under such a name since before it was refused.
    if (!state.is_set && looksLikeKey(name)) throw new UsageError(NO_NAME);
    output.result(state, () => {
      if (state.from_command === true) return `✓ ${name} comes from a program of yours`;
      return state.is_set ? `✓ ${name} is stored` : `${name} is not stored`;
    });
    return EXIT.success;
  },
};

/** The word may be the key itself, so it is not repeated. */
const NO_NAME = `NAME has small letters, digits, dots and dashes, 64 at most, like openai-key. It is never the key itself: ${BRAND.command} key set NAME asks for that. ${KEY_IS_KNOWN}`;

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
