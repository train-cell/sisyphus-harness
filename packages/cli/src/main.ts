/** The command line program (plan H12): finds the command, gives it what it needs and answers with a published exit code. */
import { setImmediate as nextLook } from "node:timers/promises";
import { BRAND } from "@harness/protocol";
import { digestsIn, FRONT, formIn, frontOptionsOf, readArguments } from "./arguments.ts";
import { codeOf } from "./cause.ts";
import type { Command } from "./command.ts";
import { Interrupted, UsageError } from "./errors.ts";
import { EXIT, EXIT_MEANING, type ExitCode, exitOfError } from "./exit.ts";
import { find } from "./find.ts";
import type { Io } from "./io.ts";
import { KernelDoor } from "./kernel.ts";
import { nextStepOf } from "./kernel-start.ts";
import { Output } from "./output.ts";
import { lookOf } from "./show/look.ts";
import { hasTerminal, tui } from "./tui/command.ts";
import { VERSION, versions } from "./version.ts";
import { forgetOldRecordings } from "./work/old-recordings.ts";

/** What a person can call. Only a list needs all of them. */
const listed = async (): Promise<readonly Command[]> =>
  (await import("./commands.ts")).COMMANDS.filter(({ isHidden }) => isHidden !== true);

export async function main(typed: readonly string[], io: Io): Promise<ExitCode> {
  // Without a command a person gets the interface, and a program gets the list of commands.
  const isBare = typed.every((word) => ["--plain", "--reader", "--no-banner"].includes(word));
  const words = isBare && hasTerminal(io) ? [tui.name, ...typed] : typed;
  const output = new Output(formIn(words), io.stdout, io.stderr, io.env.HOME);
  let kernel: KernelDoor | null = null;
  let printed: readonly string[] = [];
  let exit: ExitCode;
  try {
    const early = await beforeCommands(words, output);
    if (early !== null) exit = early;
    else {
      const { front, rest } = frontOptionsOf(words);
      const found = await find(rest);
      if (found === null) throw new UsageError(await unknown(words, await listed()));
      const typedOptions = readArguments(found.command, [...front, ...found.rest]);
      printed = digestsIn(found.command, typedOptions);
      const own = await lookSettingsOf(io);
      const reader = typedOptions.reader || own?.reader === true;
      const given = { ...typedOptions, reader, plain: typedOptions.plain || reader };
      if (reader) output.speaks = true;
      if (given.help) {
        output.result(helpValue(found.command), () => helpText(found.command));
        exit = EXIT.success;
      } else {
        kernel = new KernelDoor(io.env);
        exit = await found.command.run({
          given,
          io,
          output,
          kernel,
          look: lookOf(io, given.plain, { speaks: reader, palette: own?.palette }),
        });
      }
    }
  } catch (error) {
    // Ctrl-C also reaches the programs that this one has started. Their failure can be here before the news of the key.
    await nextLook();
    const isStopped = io.interrupted.aborted;
    exit = isStopped ? EXIT.interrupted : exitOfError(error);
    // What a stopped part says of itself helps nobody, unless it is an error with a name.
    const isNamed = !["ERR_INTERNAL", "ABORT_ERR"].includes(codeOf(error));
    const { withoutTypedKeys } = await import("./typed-keys.ts");
    output.failure(
      isStopped && !isNamed ? new Interrupted("it was stopped") : error,
      exit,
      withoutTypedKeys(typed, io.cwd, printed),
    );
    const next = isStopped ? null : nextStepOf(error, io.env);
    if (next !== null) output.note(next);
  }
  if (kernel !== null) await forgetOld(kernel, output);
  await kernel?.close();
  await output.flush();
  return exit;
}

/** What the person has shown on the screen goes after a day, whatever command they use then. It changes no result. */
async function forgetOld({ appHome }: KernelDoor, output: Output): Promise<void> {
  try {
    await forgetOldRecordings(appHome);
  } catch (error) {
    output.note(`! an old recording could not be removed (${codeOf(error)})`);
  }
}

/** What the person has chosen for lines on a terminal. What goes into a file or to a program stays as it is. */
async function lookSettingsOf(io: Io) {
  if (io.stdout.isTTY !== true) return null;
  const { lookSettings } = await import("./tui/settings.ts");
  return lookSettings(io.env);
}

async function beforeCommands(words: readonly string[], output: Output): Promise<ExitCode | null> {
  const [first] = words.filter((word) => !FRONT.includes(word));
  if (first === "--version" || first === "-V") {
    output.result(output.form === "human" ? null : versions(), () => `${BRAND.command} ${VERSION}`);
    return EXIT.success;
  }
  if (first === undefined || first === "--help" || first === "-h" || first === "help") {
    const commands = await listed();
    output.result({ commands: commands.map(helpValue), exit_codes: EXIT_MEANING }, () =>
      listText(commands),
    );
    return EXIT.success;
  }
  return null;
}

/** Words that people try because other programs have them, and what does it here. */
const INSTEAD: Readonly<Record<string, string>> = {
  setup: `the one thing to set up is a model: ${BRAND.command} models add. What is missing says: ${BRAND.command} doctor`,
  login: `the key of a provider is kept with: ${BRAND.command} key set`,
};

async function unknown(words: readonly string[], commands: readonly Command[]): Promise<string> {
  const typed = words.find((word) => !word.startsWith("-"));
  const first = typed ?? words[0] ?? "";
  const parts = commands.map(({ name }) => name).filter((name) => name.startsWith(`${first} `));
  if (parts.length > 0) return `choose one of: ${parts.join(", ")}`;
  const known = `there is no command "${first}".`;
  if (Object.hasOwn(INSTEAD, first)) return `${known} ${INSTEAD[first]}`;
  const near = await slipOf(first, commands);
  const hint = near === null ? "" : ` Did you mean ${BRAND.command} ${near}?`;
  return `${known}${hint} See: ${BRAND.command} --help`;
}

/** The command that somebody has nearly typed: it begins with the same letter, and two letters of six may be wrong. Any other word is another word. */
async function slipOf(word: string, commands: readonly Command[]): Promise<string | null> {
  const { nearest } = await import("@harness/tools/names");
  const names = new Set(commands.map(({ name }) => name.split(" ")[0] ?? name));
  const alike = [...names].filter((name) => name[0] === word[0]);
  return nearest(word, alike, 0.34)[0] ?? null;
}

const usageOf = (command: Command): string =>
  [
    BRAND.command,
    command.name,
    ...command.places.map((place) => (/\?$/.test(place) ? `[${place.slice(0, -1)}]` : place)),
    ...(Object.keys(command.options).length === 0 ? [] : ["[options]"]),
  ].join(" ");

const helpValue = (command: Command) => ({
  name: command.name,
  usage: usageOf(command),
  summary: command.summary,
  options: Object.keys(command.options),
});

const helpText = (command: Command): string =>
  `${usageOf(command)}\n\n${command.summary}\n\n${command.help}\n\nWith every command: ${FRONT.join(", ")}`.replace(
    /\n{3,}/g,
    "\n\n",
  );

function listText(commands: readonly Command[]): string {
  const longest = Math.max(...commands.map(({ name }) => name.length));
  const codes = Object.entries(EXIT_MEANING).map(
    ([code, text]) => `  ${code.padStart(3)}  ${text}`,
  );
  return [
    `${BRAND.name}: ${BRAND.tagline}`,
    "",
    ...commands.map(({ name, summary }) => `  ${name.padEnd(longest)}  ${summary}`),
    "",
    "Exit codes",
    ...codes,
    "",
    `More about one command: ${BRAND.command} COMMAND --help`,
  ].join("\n");
}
