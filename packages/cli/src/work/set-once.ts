/**
 * `run --set KEY=VALUE` (plan H12): one setting for this run and no other. Only settings that can do no harm are here: none of them gives a right,
 * lifts a limit, or sends anything to another place. Whoever wants that says it with the option or the file that is there for it.
 */
import { PREFERENCES, type Preference } from "@harness/router";
import { UsageError } from "../errors.ts";

/** What the run itself and every agent below it get. It stands in the record, so whoever goes on with the run keeps it. */
export interface SetOnce {
  /** The words that say how to go about the work. The choice of the model, the checks and the limits stay. */
  readonly manner?: Preference;
  /** Calls that only read, at the same time. */
  readonly parallelism?: number;
}

export interface SetWords {
  readonly once: SetOnce;
  readonly prefer: string | null;
  /** Columns of what this command writes. */
  readonly width: number | null;
}

/** As the contract of a model profile has it. */
const MOST_AT_ONCE = 8;
const [NARROWEST, WIDEST] = [20, 400];

const KEYS = {
  width: `columns of what is written here, ${NARROWEST} to ${WIDEST}`,
  prefer: PREFERENCES.join(", "),
  manner: `${PREFERENCES.join(", ")}: only the words that say how to go about the work`,
  parallelism: `calls that only read at the same time, 1 to ${MOST_AT_ONCE}`,
} as const;
type Key = keyof typeof KEYS;
const isKey = (key: string): key is Key => Object.hasOwn(KEYS, key);

export const SET_HELP = `  --set KEY=VALUE     one setting for this run only: ${Object.keys(KEYS).join(", ")}. Can be given more than once. Nothing that
                      gives a right, lifts a limit or names a provider is set this way`;

/** What somebody may try, and where it is said instead. */
const REFUSED: readonly (readonly [RegExp, string])[] = [
  [
    /^(?:mode|scope|permissions?|rules?|tools?|sandbox|network|web|browser|approv\w*|trust[._].*|flags?[._].*)$/,
    "it is about what the run may do. That is said with --mode, --scope and --tools, or in config/rules.toml",
  ],
  [
    /^(?:budget|limits?|caps?|timeout|max[-_].*|limits?[._].*)$/,
    "it is a limit. Say it with --budget, --timeout or the --max options",
  ],
  [
    /^(?:model|models?[._].*|provider\w*|base[-_]?url|url|address|host|endpoint|proxy|key|api[-_]?key|token|routing[._].*)$/,
    "it says where the words of the task go. A model is named with --model, and an address stands only in your own files",
  ],
];

export function setIn(words: readonly string[]): SetWords {
  const given = new Map<Key, string>();
  for (const word of words) {
    const at = word.indexOf("=");
    const key = (at < 0 ? word : word.slice(0, at)).trim();
    if (!isKey(key)) throw new UsageError(refusal(key));
    if (at < 0) throw new UsageError(`--set ${key} needs a value: --set ${key}=…, ${KEYS[key]}`);
    if (given.has(key)) throw new UsageError(`--set has ${key} twice`);
    given.set(key, word.slice(at + 1).trim());
  }
  const manner = wayIn(given, "manner");
  const parallelism = countIn(given, "parallelism", 1, MOST_AT_ONCE);
  return {
    once: {
      ...(manner === null ? {} : { manner }),
      ...(parallelism === null ? {} : { parallelism }),
    },
    prefer: wayIn(given, "prefer"),
    width: countIn(given, "width", NARROWEST, WIDEST),
  };
}

function refusal(key: string): string {
  const name = JSON.stringify(key.slice(0, 60));
  const [, why] = REFUSED.find(([pattern]) => pattern.test(key.toLowerCase())) ?? [];
  if (why !== undefined) return `--set does not take ${name}: ${why}`;
  const all = Object.entries(KEYS).map(([one, takes]) => `${one} (${takes})`);
  return `--set does not know ${name}. It takes ${all.join("; ")}`;
}

function wayIn(given: ReadonlyMap<Key, string>, key: "prefer" | "manner"): Preference | null {
  const value = given.get(key);
  if (value === undefined) return null;
  const found = PREFERENCES.find((one) => one === value);
  if (found === undefined) throw wrong(key, value);
  return found;
}

function countIn(
  given: ReadonlyMap<Key, string>,
  key: "width" | "parallelism",
  least: number,
  most: number,
): number | null {
  const value = given.get(key);
  if (value === undefined) return null;
  const count = /^\d{1,4}$/.test(value) ? Number(value) : 0;
  if (count < least || count > most) throw wrong(key, value);
  return count;
}

const wrong = (key: Key, value: string): UsageError =>
  new UsageError(`--set ${key} takes ${KEYS[key]}, not ${JSON.stringify(value.slice(0, 60))}`);
