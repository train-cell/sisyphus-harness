/**
 * `grow [WORDS]`: one new tool for what you ask, or for a tool that was missing again and again (plan §10.7). The look for what is there
 * already comes first. What is made waits for its trial and for a person, and nothing that is in use changes.
 */
import { join, resolve } from "node:path";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortChange } from "../history/changes.ts";
import { languageOf } from "../history/language.ts";
import { everySignInALine } from "../show/signs.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { KNOWN_FLAGS } from "../work/flags.ts";
import { inventoryOf, writeInventory } from "./inventory.ts";
import { type GrowWords, growWords, type Kit } from "./words.ts";

export const grow: Command = {
  name: "grow",
  places: ["WORDS..."],
  options: { writer: { type: "string" }, new: { type: "boolean" } },
  summary: "make a new tool for what you ask, or for one that was missing; nothing in use changes",
  help: `WORDS say what you need, in Greek or in English. They go to the model and are written down nowhere. Without words it looks for a tool that
your runs have missed twice in the last 30 days.

  --writer FILE   the model that writes the tool, as JSON: command (a list of words: a program that reads the wish on
                  standard input and prints {"text", "tokens", "cost_usd"}), provider_id, model_id and version.
                  Optional: quantization, and most_usd, the most that one answer may cost
  --new           what was found is not what I mean: make a new one

First it looks for a tool, a skill, a switch, a command or a guide that does it already. A new tool runs in the sandbox, sees none of
your files, has no network, and is asked at least ten wrong inputs that it has to refuse. Then it waits for its trial and for your yes.
After Ctrl-C the same command goes on where it was.`,
  run: growth,
};

/** What the program prints. */
type Done =
  | {
      readonly outcome: "staged";
      readonly candidate_id: string;
      readonly artifact_id: string;
      readonly sha256: string;
      readonly change: string;
      readonly kit: Kit;
      readonly in_use: false;
    }
  | {
      readonly outcome: "none";
      readonly code: string;
      readonly why: string;
      readonly found: Found | null;
      readonly in_use: false;
    };

interface Found {
  readonly kind: string;
  readonly name: string;
  readonly action: string;
  /** What the owner types to have it, without the name of the program. */
  readonly command: string;
}

async function growth({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
  const language = languageOf(io.env);
  const words = growWords(language);
  const writer = textOf(given, "writer");
  if (writer === undefined) throw new UsageError(words.noWriter);
  // Whoever has no kernel is told so here, and not by a program that finds no socket.
  await kernel.system();
  const { COMMANDS } = await import("../commands.ts");
  const inventory = inventoryOf(COMMANDS, KNOWN_FLAGS);
  const args = [
    ...["-m", "harness_evolve.grow", "grow", "--app-home", kernel.appHome],
    ...["--writer", resolve(io.cwd, writer), "--language", language],
    ...["--inventory", writeInventory(join(kernel.appHome, "grow"), inventory)],
    ...(given.options.new === true ? ["--new"] : []),
    // A word that begins with a dash is a word all the same.
    ...["--", ...given.places],
  ];
  // The steps come as they happen. The last line of a refusal is told below, in words for a person.
  const onLine = (line: string) => {
    if (!line.startsWith("grow: ")) output.note(`· ${everySignInALine(line)}`);
  };
  const said = await askPython({ args, io, onLine });
  if (io.interrupted.aborted) throw new Interrupted(words.stopped);
  if (said.code !== 0) throw whyNot(words, said);
  const done = JSON.parse(said.out) as Done;
  output.result(done, () => growText(words, done, kernel.appHome, given.places));
  return EXIT.success;
}

const USAGE = /^ERR_(?:WRITER|INVENTORY)$/;

function whyNot(
  words: GrowWords,
  { code, err }: { readonly code: number | null; readonly err: string },
): Error {
  const refused = refusalIn("grow", err);
  if (refused === null)
    return new NotAvailable(words.brokeOff(err.trim().split("\n").at(-1) || String(code)));
  return USAGE.test(refused.code) ? new UsageError(refused.words) : new NotAvailable(refused.words);
}

/** A model wrote the description of its tool, so every sign that a terminal obeys is written out. */
function growText(words: GrowWords, done: Done, appHome: string, wish: readonly string[]): string {
  if (done.outcome === "staged") {
    const short = shortChange(done.candidate_id);
    const { artifact_id, sha256 } = done;
    return [
      words.ready(everySignInALine(done.change)),
      words.checked(done.kit),
      words.waits,
      words.tryIt(join(appHome, "store", "artifacts", artifact_id, "versions", sha256)),
      words.lookAtIt(short),
      words.takeItBack(short),
    ].join("\n");
  }
  const { found, code, why } = done;
  return [
    words.nothing(everySignInALine(why).replace(/[.:]$/, "")),
    ...(found === null || found.command === "" ? [] : [words.command(found.command)]),
    ...(found === null ? [] : [words.notIt(wish.map(quoted).join(" "))]),
    ...(code === "repeat" ? [words.learn] : []),
  ].join("\n");
}

/** A word as a shell takes it. */
const quoted = (word: string): string =>
  /^[\p{L}\p{N}_./-]+$/u.test(word) ? word : `'${word.replaceAll("'", `'\\''`)}'`;
