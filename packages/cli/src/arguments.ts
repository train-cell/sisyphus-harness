/** The words after the name of the program. Anything unknown is refused: a word that is passed over could have mattered. */
import { type ParseArgsOptionsConfig, parseArgs } from "node:util";
import { KEY_IS_KNOWN, UsageError } from "./errors.ts";
import type { Form } from "./output.ts";

/** Options of every command. */
const GLOBAL = {
  json: { type: "boolean" },
  jsonl: { type: "boolean" },
  plain: { type: "boolean" },
  reader: { type: "boolean" },
  "no-banner": { type: "boolean" },
  help: { type: "boolean", short: "h" },
} as const satisfies ParseArgsOptionsConfig;

export interface CommandShape {
  /** One word, or two like `eval compare`. */
  readonly name: string;
  /** What comes after the name, for example `["RUN"]`. A `?` at the end says that it may be missing, `...` that there may be more. */
  readonly places: readonly string[];
  readonly options: ParseArgsOptionsConfig;
  /** Options whose number may be missing, with the one that they have then. Only a word that is a number is taken for it. */
  readonly numberOr?: Readonly<Record<string, number>>;
  /** For a command that has to do with keys: a word too many can be one, however short, so it is not repeated. It says how a key is given. */
  readonly aboutKeys?: string;
}

export interface Given {
  readonly places: readonly string[];
  /** By the name of the option. */
  readonly options: Readonly<Record<string, string | boolean | readonly string[] | undefined>>;
  readonly form: Form;
  readonly plain: boolean;
  /** For a screen reader: plain, and with words in the place of signs. */
  readonly reader: boolean;
  readonly noBanner: boolean;
  readonly help: boolean;
}

/** The digests that a command takes, as the harness has printed them. Each is as long as a key, and it is none. */
export const digestsIn = (
  shape: Pick<CommandShape, "places">,
  { places }: Pick<Given, "places">,
): readonly string[] =>
  places.filter((word, at) => shape.places[at] === "DIGEST" && /^[0-9a-f]{64}$/.test(word));

/** Finds the command. The longer name counts, so `eval compare` is not `eval` with a word. */
export function commandIn<T extends Pick<CommandShape, "name">>(
  words: readonly string[],
  commands: readonly T[],
): { command: T; rest: readonly string[] } | null {
  for (const length of [2, 1]) {
    const name = words.slice(0, length).join(" ");
    const command = commands.find((one) => one.name === name && name.split(" ").length === length);
    if (command !== undefined) return { command, rest: words.slice(length) };
  }
  return null;
}

export function readArguments(shape: CommandShape, words: readonly string[]): Given {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: withNumbers(shape.numberOr ?? {}, words),
      options: { ...shape.options, ...GLOBAL },
      allowPositionals: true,
      strict: true,
    });
  } catch (error) {
    // The first sentence says what is wrong. The rest explains how Node.js reads arguments.
    const [first] = (error as Error).message.split(/\. |\n/);
    throw new UsageError(`${first}. See: ${shape.name} --help`);
  }
  const options = parsed.values as Given["options"];
  const { json, jsonl } = options;
  if (json === true && jsonl === true) throw new UsageError("choose --json or --jsonl, not both");
  const help = options.help === true;
  if (!help) checkPlaces(shape, parsed.positionals);
  return {
    places: parsed.positionals,
    options,
    form: json === true ? "json" : jsonl === true ? "jsonl" : "human",
    plain: options.plain === true || options.reader === true,
    reader: options.reader === true,
    noBanner: options["no-banner"] === true,
    help,
  };
}

/** `--wait 3 goal`, `--wait=3 goal` and `--wait goal` are all read. The parser of Node.js would take the goal for the number. */
function withNumbers(usual: Readonly<Record<string, number>>, words: readonly string[]): string[] {
  const out: string[] = [];
  for (let at = 0; at < words.length; at += 1) {
    const word = words[at] ?? "";
    if (word === "--") return [...out, ...words.slice(at)];
    const name = word.slice(2);
    if (!word.startsWith("--") || !Object.hasOwn(usual, name)) {
      out.push(word);
      continue;
    }
    const next = words[at + 1];
    const isNumber = next !== undefined && /^\d+$/.test(next);
    out.push(`${word}=${isNumber ? next : usual[name]}`);
    if (isNumber) at += 1;
  }
  return out;
}

function checkPlaces(shape: CommandShape, given: readonly string[]): void {
  const needed = shape.places.filter((place) => !/\?$|\.\.\.$/.test(place));
  const missing = needed[given.length];
  if (missing !== undefined) {
    throw new UsageError(`${shape.name} needs ${missing}. See: ${shape.name} --help`);
  }
  const takesMore = shape.places.some((place) => place.endsWith("..."));
  if (!takesMore && given.length > shape.places.length) {
    if (shape.aboutKeys === undefined)
      throw new UsageError(`${shape.name} does not take "${given[shape.places.length]}"`);
    const places = shape.places.map((place) => place.replace(/\?$/, "")).join(" ");
    throw new UsageError(
      `${shape.name} takes ${places} and nothing after it. What stands there is not repeated here, because it can be a key. ${shape.aboutKeys}. ${KEY_IS_KNOWN}`,
    );
  }
}

/** The output options that may stand in front of the command name as well: they mean the same there (`--json run …`). */
export const FRONT: readonly string[] = [
  ...["--json", "--jsonl", "--plain", "--reader", "--no-banner"],
];

/** The output options at the front of the words, and the words from the command name on. Everything else stays where it is. */
export function frontOptionsOf(words: readonly string[]): {
  readonly front: readonly string[];
  readonly rest: readonly string[];
} {
  const found = words.findIndex((word) => !FRONT.includes(word));
  const at = found < 0 ? words.length : found;
  return { front: words.slice(0, at), rest: words.slice(at) };
}

/** The form of the output, also when the arguments are wrong: a program that asked for JSON gets its error as JSON. */
export function formIn(words: readonly string[]): Form {
  const end = words.indexOf("--");
  const options = end < 0 ? words : words.slice(0, end);
  if (options.includes("--json")) return "json";
  return options.includes("--jsonl") ? "jsonl" : "human";
}

/** A text option. */
export function textOf(given: Pick<Given, "options">, name: string): string | undefined {
  const value = given.options[name];
  return typeof value === "string" ? value : undefined;
}

/** All that was said for an option that may stand several times. */
export function textsOf(given: Pick<Given, "options">, name: string): readonly string[] {
  const value = given.options[name];
  if (typeof value === "string") return [value];
  return typeof value === "object" ? value : [];
}

/** A whole number that is not negative. */
export function numberOf(given: Given, name: string): number | undefined {
  const text = textOf(given, name);
  if (text === undefined) return undefined;
  const number = Number(text);
  if (!/^\d{1,15}$/.test(text))
    throw new UsageError(`--${name} takes a whole number, not "${text}"`);
  return number;
}
