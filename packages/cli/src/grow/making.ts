/**
 * One new tool from the first look to the pack that waits (plan §10.7), for the command `grow` and for the page of the gaps. The engine does
 * the work in a program of its own (`python/harness_evolve/grow`), and here it is started, heard and stopped.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import process from "node:process";
import { sha256Of } from "@harness/tools";
import { WRITER_LIMITS } from "../commands/writer.ts";
import { PROGRAM } from "../daemon/spawn.ts";
import { Interrupted, NotAvailable, UsageError } from "../errors.ts";
import type { Language } from "../history/language.ts";
import { everySignInALine } from "../show/signs.ts";
import { askPython, refusalIn } from "../trials/python.ts";
import { chosenModel, type Wanted } from "../work/ask-alone.ts";
import { KNOWN_FLAGS } from "../work/flags.ts";
import { inventoryOf, writeInventory } from "./inventory.ts";
import { type GrowWords, growWords, type Kit } from "./words.ts";

/** What the program prints. */
export type Done =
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

export interface Found {
  readonly kind: string;
  readonly name: string;
  readonly action: string;
  /** What the owner types to have it, without the name of the program. */
  readonly command: string;
}

export interface Wish {
  readonly appHome: string;
  /** What the engine and the program that writes find in their environment, beside what this program has. */
  readonly env: Readonly<Record<string, string | undefined>>;
  /** Nothing: the engine looks for a tool that was missing again and again. */
  readonly words: readonly string[];
  /** What was found is not what the person means. */
  readonly isNew: boolean;
  /** The file about the program that writes. null: a job for what the person asks for each day, which no model writes. */
  readonly writer: string | null;
  readonly language: Language;
  readonly signal: AbortSignal;
  readonly onStep: (step: string) => void;
}

/** The model of the person as a program for the engine, which decides whether this model may write a tool. */
export async function writerOf(
  wanted: Wanted,
  appHome: string,
  signal: AbortSignal,
): Promise<string> {
  const { model, cost } = await chosenModel(wanted, appHome, signal, WRITER_LIMITS.token_limit);
  const { provider: provider_id, model_id, version, quantization } = model.facts;
  // A server of this computer without a price costs nothing, and so does one whose price is zero. Of any other one without a price nobody knows it.
  const most_usd = cost ?? (model.isLocal || model.info.price !== null ? 0 : undefined);
  const isFree = model.isLocal && most_usd === 0;
  const writer = {
    command: [
      ...[process.execPath, PROGRAM, "evolve", "writer", "--model", model.name],
      ...(isFree ? [] : ["--yes"]),
      ...(cost === null ? [] : ["--max-cost", inCommand(cost)]),
    ],
    ...{ provider_id, model_id, version, quantization },
    ...(most_usd === undefined ? {} : { most_usd }),
  };
  const folder = join(appHome, "grow");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const told = JSON.stringify(writer);
  // Two at once can ask two models, and each reads its own file.
  const place = join(folder, `writer-${sha256Of(told).slice(0, 12)}.json`);
  writeFileSync(place, told, { mode: 0o600 });
  return place;
}

/** The command line takes four digits after the point. Rounded down, a cheap model could not be asked at all. */
const inCommand = (dollars: number): string => (Math.ceil(dollars * 10_000) / 10_000).toFixed(4);

export async function make(wish: Wish): Promise<Done> {
  const { appHome, language, signal } = wish;
  const words = growWords(language);
  const args = [
    ...["-m", "harness_evolve.grow", wish.writer === null ? "job" : "grow"],
    ...["--app-home", appHome, "--language", language],
    ...["--timezone", Intl.DateTimeFormat().resolvedOptions().timeZone],
    ...(wish.writer === null ? [] : await forTool(wish, wish.writer)),
  ];
  // The steps come as they happen. The last line of a refusal is told below, in words for a person.
  const onLine = (line: string) => {
    if (!line.startsWith("grow: ")) wish.onStep(everySignInALine(line));
  };
  // The writer is a command of this program that the engine starts. Without a word about the home it would work in that of the person.
  const env = { ...process.env, ...wish.env, APP_HOME: appHome };
  const said = await askPython({ args, io: { interrupted: signal }, onLine, env });
  if (signal.aborted) throw new Interrupted(words.stopped);
  if (said.code !== 0) throw whyNot(words, said);
  return JSON.parse(said.out) as Done;
}

async function forTool({ appHome, isNew, words }: Wish, writer: string): Promise<string[]> {
  const { COMMANDS } = await import("../commands.ts");
  const inventory = inventoryOf(COMMANDS, KNOWN_FLAGS);
  return [
    ...["--writer", writer, "--inventory", writeInventory(join(appHome, "grow"), inventory)],
    ...(isNew ? ["--new"] : []),
    // A word that begins with a dash is a word all the same.
    ...["--", ...words],
  ];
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
