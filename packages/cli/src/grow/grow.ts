/**
 * `grow [WORDS]`: one new tool for what you ask, or for a tool that was missing again and again (plan §10.7), and with `--job` one job for what
 * you ask for each day at about the same time (§11.5 G1). The look for what is there already comes first. What is made waits for its trial and for a person, and nothing that is in use changes.
 */
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { shortChange } from "../history/about.ts";
import { languageOf } from "../history/language.ts";
import { askedIn, offFor } from "../plugins/trial.ts";
import { everySignInALine } from "../show/signs.ts";
import { ASKS, wantedIn } from "../work/ask-alone.ts";
import { storedFlags } from "../work/flags.ts";
import { type Done, make, writerOf } from "./making.ts";
import { type GrowWords, growWords } from "./words.ts";

export const grow: Command = {
  name: "grow",
  places: ["WORDS..."],
  options: {
    ...ASKS,
    writer: { type: "string" },
    new: { type: "boolean" },
    job: { type: "boolean" },
  },
  summary: "make a new tool for what you ask, or for one that was missing; nothing in use changes",
  help: `WORDS say what you need, in Greek or in English. They go to the model and are written down nowhere. Without words it looks for a tool that
your runs have missed twice in the last 30 days, and then for a job as with --job.

  --job           offers a job for what you ask for in the same words, on three or more days at about the same time. No model
                  writes it: the words, the time and what it may do are those of your own runs. Without WORDS
  --model NAME    PROVIDER/MODEL that writes the tool. Without it, the model that you work with. It has to have shown what it can
                  first: \`${BRAND.command} bench model\`
  --yes           a model that is paid or not on this computer needs this
  --max-cost USD  the most that one answer of it may cost
  --writer FILE   a program of your own instead, as JSON: command (a list of words: it reads the wish on standard input and
                  prints {"text", "tokens", "cost_usd"}), provider_id, model_id and version. Optional: quantization, and
                  most_usd, the most that one answer may cost
  --new           what was found is not what I mean: make a new one

First it looks for a tool, a skill, a switch, a command or a guide that does it already. A new tool runs in the sandbox, sees none of
your files, has no network, and is asked at least ten wrong inputs that it has to refuse. Then it waits for its trial and for your yes.
After Ctrl-C the same command goes on where it was.`,
  run: growth,
};

async function growth({ given, io, output, kernel }: Invocation): Promise<ExitCode> {
  const language = languageOf(io.env);
  const words = growWords(language);
  const own = textOf(given, "writer");
  const isJob = given.options.job === true;
  if (
    isJob &&
    (given.places.length > 0 || Object.keys(given.options).some((name) => FOR_A_TOOL.has(name)))
  )
    throw new UsageError(words.jobAlone);
  if (own !== undefined && Object.keys(ASKS).some((name) => name in given.options))
    throw new UsageError(words.twoWriters);
  const { appHome } = kernel;
  const signal = io.interrupted;
  const writer = isJob
    ? null
    : own === undefined
      ? await writerOf(wantedIn(given), appHome, signal)
      : resolve(io.cwd, own);
  // Whoever has no kernel is told so here, and not by a program that finds no socket.
  const system = await kernel.system();
  const done = await make({
    ...{ appHome, writer, language, signal, env: io.env },
    words: given.places,
    isNew: given.options.new === true,
    onStep: (step) => output.note(`· ${step}`),
  });
  const rows = await storedFlags(system);
  const off = offFor(await askedIn(appHome, rows), rows).map(({ flag_id }) => flag_id);
  output.result(done, () => growText(words, done, { appHome, wish: given.places, off }));
  // What is there already, or waits already, is an answer. A wish that could not even be tried is none.
  return done.outcome === "none" && NOT_TRIED.has(done.code) ? EXIT.unavailable : EXIT.success;
}

/** What says something about a tool only. */
const FOR_A_TOOL: ReadonlySet<string> = new Set([...Object.keys(ASKS), "writer", "new"]);

/** Why nobody began (`python/harness_evolve/grow/grow.py`): the model has not shown enough, it is off, nobody knows the price, or a day is not over. */
const NOT_TRIED: ReadonlySet<string> = new Set(["level", "off", "no_price", "cooldown"]);

/** A model wrote the description of its tool, so every sign that a terminal obeys is written out. */
function growText(
  words: GrowWords,
  done: Done,
  {
    appHome,
    wish,
    off,
  }: {
    readonly appHome: string;
    readonly wish: readonly string[];
    readonly off: readonly string[];
  },
): string {
  if (done.outcome === "staged") {
    const short = shortChange(done.candidate_id);
    const { artifact_id, sha256 } = done;
    return [
      words.ready(everySignInALine(done.change)),
      words.checked(done.kit),
      words.waits,
      ...(off.length === 0 ? [] : [words.switchesOff(off)]),
      words.beginIt(short),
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
