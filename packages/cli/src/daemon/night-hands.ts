/**
 * With what the engine works at night (plan §10.1, §11.1, J3): this harness as an arm of the Arena, once for each model of the person that the
 * night may ask, and another measured model as the critic. It is worked out from the settings of the person, and no model is asked for it:
 * a server of this computer says which models it has, and the kernel says what was measured. Which of them is used says the engine
 * (`python/harness_evolve/night`), because a weakness belongs to the model in which it was seen.
 *
 * A model that costs money or does not work on this computer is left out here and refused there once more, as long as the owner has not set
 * `trust.night_dollars`. The kernel takes a switch with this beginning from nobody but the owner.
 */
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { KernelClient, ModelLevel } from "@harness/protocol";
import type { ModelFacts } from "@harness/router";
import { NOT_THERE, wantsKey, whyAway } from "../models/ask-port.ts";
import { levelOf } from "../models/levels.ts";
import {
  isLoopback,
  type ModelSettings,
  type ModelsFile,
  type PriceSettings,
  type ProviderSettings,
  readModels,
} from "../models/settings.ts";
import { asWritten } from "../models/write.ts";
import { MEASURED_FLAGS } from "../parts/switches.ts";
import { ROOT } from "../trials/python.ts";
import {
  EVERY_MODEL,
  EVOLVE_FLAGS,
  type FeatureFlag,
  KNOWN_FLAGS,
  LEARNING_FLAGS,
  storedFlags,
} from "../work/flags.ts";
import { chooseModel, keyMissing, meet } from "../work/provider.ts";
import { NIGHT_DOLLARS, nightDollars } from "./night-settings.ts";
import { PROGRAM } from "./spawn.ts";

/** Why a model is left out. The engine says it in the words of a person (`python/harness_evolve/night/words.py`). */
type Why =
  | "no_model"
  | "not_local"
  | "no_answer"
  | "not_there"
  | "no_key"
  | "wants_key"
  | "no_key_there"
  | "no_arm"
  | "no_critic";

/** A measured model that may be asked about a change. */
interface Judge {
  readonly command: readonly string[];
  readonly model: string;
  /** The most that one question to it may cost, or null when nobody is paid for it. */
  readonly most_usd: number | null;
  /** It works on this computer, so what a person had to keep here may go to it. */
  readonly is_here: boolean;
}

interface Hand {
  readonly model: string;
  /** An arm of the Arena, with `{part}` in its command. */
  readonly arm: Readonly<Record<string, unknown>>;
  readonly server: { readonly host: string; readonly port: number } | null;
  readonly critic: Judge;
  /** The other ones in their order. The engine asks the first who may read the change (`python/harness_evolve/grow/kept.py`). */
  readonly judges: readonly Judge[];
  /** A table of prices, for a model that costs money. */
  readonly prices: string | null;
}

export interface Hands {
  readonly hands: readonly Hand[];
  /** `why`: what the arm itself has said. */
  readonly without: readonly {
    readonly code: Why;
    readonly model: string;
    readonly why?: string;
  }[];
}

export interface HandsAsked {
  readonly appHome: string;
  readonly system: KernelClient;
  readonly signal: AbortSignal;
}

/** One model that the night may ask. */
interface Usable {
  readonly name: string;
  readonly provider: ProviderSettings;
  readonly settings: ModelSettings;
  readonly facts: ModelFacts;
  readonly level: ModelLevel;
  /** It works on this computer. */
  readonly isLocal: boolean;
  /** And nobody is paid for it: the person can have written a price for a server on this computer that hands the work on. */
  readonly isFree: boolean;
}

const START = join(ROOT, "evals", "arena", "ours.ts");
const FOLDER = join("evals", "nights");
/** An answer of a critic is short, and it may cost this part of what the night may spend. */
const CRITIC_PART = 0.05;
const LONGEST_WHY = 300;
/** So long the arm may take to end its kernel after a stop. A person waits for it. */
const END_MS = 5_000;

/** Writes the file for the engine and gives its place. */
export async function writeHands(asked: HandsAsked): Promise<string> {
  const place = join(asked.appHome, FOLDER, "hands", "hands.json");
  keep(place, JSON.stringify(await handsOf(asked)));
  return place;
}

export async function handsOf({ appHome, system, signal }: HandsAsked): Promise<Hands> {
  const file = await readModels(appHome);
  const rows = await storedFlags(system);
  const row = rows.find((one) => one.flag_id === NIGHT_DOLLARS.flag_id && one.model_id === "*");
  const dollars = nightDollars(row?.value);
  const without: Hands["without"][number][] = [];
  const usable: Usable[] = [];
  for (const name of namesIn(file)) {
    const found = await lookAt(file, name, dollars, { system, signal });
    if (typeof found === "string") without.push({ code: found, model: name });
    else usable.push(found);
  }
  const [first] = usable;
  if (first === undefined)
    return { hands: [], without: without.length > 0 ? without : [{ code: "no_model", model: "" }] };
  // The most able one judges. Two of the same level stay in the order of the person.
  const judges = usable
    .filter(({ level }) => level.level >= 1)
    .toSorted((a, b) => b.level.level - a.level.level);
  if (judges.length === 0)
    return { hands: [], without: [{ code: "no_critic", model: first.name }] };
  const hands: Hand[] = [];
  for (const one of usable) {
    // Nobody judges what they have done themselves, as long as there is somebody else.
    const isOther = ({ name }: Usable) => name !== one.name;
    const [critic, ...others] = judges
      .toSorted((a, b) => Number(isOther(b)) - Number(isOther(a)))
      .map((judge) => criticOf(judge, dollars)) as [Judge, ...Judge[]];
    const made = await armed(appHome, one, { rows, dollars, name: one.name, signal });
    if ("code" in made) without.push(made);
    else
      hands.push({
        ...{ model: one.name, arm: made.arm, prices: made.prices },
        ...{ server: serverOf(one), critic, judges: others },
      });
  }
  return { hands, without };
}

type Missing = Hands["without"][number];

/** This harness with a model of the person, and which prices count for it. */
export interface Armed {
  readonly arm: Hand["arm"];
  readonly prices: string | null;
  /** Nobody is paid for it, and it works on this computer. */
  readonly isFree: boolean;
}

/**
 * One model of the person as the arm of a search for its switches (`evolve switches`). Nobody judges there, so no model has to be measured. A search
 * tries the switches that a measurement may decide, so here they stand in no file: the part says how each attempt has them. `dollars`: what the
 * person allows for this search.
 */
export async function armFor(
  { appHome, system, signal }: HandsAsked,
  name: string,
  dollars: number,
): Promise<Armed | Missing> {
  const file = await readModels(appHome);
  const one = await lookAt(file, name, dollars, { system, signal });
  if (typeof one === "string") return { code: one, model: name };
  const rows = (await storedFlags(system)).filter(({ flag_id }) => !MEASURED_FLAGS.has(flag_id));
  // The lab writes what it finds for the exact name of the model, as the switches of the person have it.
  return armed(appHome, one, { rows, dollars, name: one.settings.id, signal });
}

async function armed(
  appHome: string,
  one: Usable,
  {
    rows,
    dollars,
    name,
    signal,
  }: {
    readonly rows: readonly FeatureFlag[];
    readonly dollars: number;
    readonly name: string;
    readonly signal: AbortSignal;
  },
): Promise<Armed | Missing> {
  const words = wordsOf(one, settingsOf(appHome, one, rows, dollars));
  const found = await checked(words, signal);
  if ("why" in found) {
    // The key of the person lies in the kernel of the person. Only a kernel that keeps its keys in the keychain gives it to an attempt too.
    const code = one.provider.secret === null ? "no_arm" : "no_key_there";
    return { code, model: one.name, why: found.why.slice(0, LONGEST_WHY) };
  }
  const { isFree } = one;
  const arm = { ...armOf(one, found.program, words), model_id: name };
  return { arm, isFree, prices: isFree ? null : pricesOf(appHome, one, name) };
}

/** The model that the person works with comes first. */
export function namesIn(file: ModelsFile): string[] {
  const all = file.providers.flatMap(({ id, models }) => models.map((one) => `${id}/${one.id}`));
  return file.default === null ? all : [...new Set([file.default, ...all])];
}

/** Nothing goes to an address outside of this computer before the owner has allowed it, not even the question who is there. */
async function lookAt(
  file: ModelsFile,
  name: string,
  dollars: number,
  { system, signal }: Pick<HandsAsked, "system" | "signal">,
): Promise<Usable | Why> {
  const chosen = chooseModel(file, name);
  const { provider } = chosen;
  const isHere = isLoopback(new URL(provider.base_url));
  if (!isHere && !(dollars > 0)) return "not_local";
  const away = isHere ? await whyAway(provider.base_url, chosen.info.id, signal) : null;
  if (away !== null) return away === NOT_THERE ? "not_there" : "no_answer";
  if (isHere && provider.secret === null && (await wantsKey(provider.base_url, signal)))
    return "wants_key";
  const { facts, isLocal, info } = await meet(chosen, signal);
  const settings = provider.models.find(({ id }) => id === info.id);
  if (settings === undefined) throw new TypeError(`${name} is not one of its provider`);
  const { price } = settings;
  const isFree = isLocal && (price === null || sumOf(price) === 0);
  // Without a price nobody can say whether a trial fits into the amount of the owner.
  if (!isFree && (!(dollars > 0) || price === null)) return "not_local";
  if ((await keyMissing(chosen, system)) !== null) return "no_key";
  const level = await levelOf(system, facts);
  return { name, provider, settings, facts, level, isLocal, isFree };
}

const sumOf = (price: PriceSettings): number =>
  price.input_per_mtok + price.cached_input_per_mtok + price.output_per_mtok;

/** The folder with what a run of the person has with this model: the model, the switches that count, and the limit of the owner. */
function settingsOf(
  appHome: string,
  { name, provider, settings, isFree }: Usable,
  rows: readonly FeatureFlag[],
  dollars: number,
): string {
  const { price, context_window, max_output_tokens } = settings;
  const model = known({ id: settings.id, context_window, max_output_tokens, price });
  const only = asWritten({ ...provider, models: [] });
  const models = { default: name, providers: [known({ ...only, models: [model] })] };
  return settingsIn(appHome, {
    "models.json": JSON.stringify(models),
    "flags.json": JSON.stringify(switchesFor(settings.id, rows)),
    ...(isFree ? {} : { "limits.json": JSON.stringify({ day: { max_cost_usd: dollars } }) }),
  });
}

const wordsOf = ({ settings, isLocal }: Usable, folder: string): string[] => [
  ...["--settings", folder, "--model", settings.id],
  ...(isLocal ? ["--local"] : []),
];

/**
 * The harness with these settings and one version of the part from a folder (`{part}`). The label names the program and the exact model, so a
 * proof does not go on with another one of them.
 */
const armOf = ({ name, facts, isFree }: Usable, program: string, words: readonly string[]) => ({
  ...{ name: "now", version: `${program.slice(0, 16)}.${digestOf(facts.version).slice(0, 12)}` },
  ...{ adapter: "generic", stdin: "prompt", usage_dialect: "openai_responses" },
  ...{ model_id: name, local: isFree },
  // Not the word `node`: this program can have been started with a short PATH, or with an older one before ours in it.
  command: [process.execPath, START, "work", "--parts", "{part}", ...words],
});

const known = (members: Readonly<Record<string, unknown>>): object =>
  Object.fromEntries(Object.entries(members).filter(([, value]) => value !== null));

/** Its folder is named by what is in it, so what an arm was started with never changes. */
function settingsIn(appHome: string, files: Readonly<Record<string, string>>): string {
  const folder = join(appHome, FOLDER, "settings", digestOf(JSON.stringify(files)).slice(0, 32));
  for (const [name, text] of Object.entries(files)) keep(join(folder, name), text);
  return folder;
}

/**
 * What a run of the person has on with this model, as far as an attempt can show it: not the rights of the owner, not the channels, and not what
 * works after the answer. An attempt has a home of its own with none of the programs of the person.
 */
const NOT_IN_AN_ATTEMPT = /^(?:trust|record|gateway|backend|daemon|voice|hooks|acp)\b/;
const AFTERWARDS: ReadonlySet<string> = new Set(
  [...EVOLVE_FLAGS, ...LEARNING_FLAGS].map(({ flag_id }) => flag_id),
);

export function switchesFor(modelId: string, rows: readonly FeatureFlag[]) {
  const found: Record<string, boolean | number> = {};
  for (const { flag_id, off } of KNOWN_FLAGS) {
    if (NOT_IN_AN_ATTEMPT.test(flag_id) || AFTERWARDS.has(flag_id)) continue;
    const mine = rows.filter((one) => one.flag_id === flag_id);
    const row =
      mine.find(({ model_id }) => model_id === modelId) ??
      mine.find(({ model_id }) => model_id === EVERY_MODEL);
    const { value } = row ?? { value: off };
    if (value.kind === "text" || value.value === off.value) continue;
    found[flag_id] = value.value;
  }
  return found;
}

function serverOf({ provider }: Usable): Hand["server"] {
  const { hostname, port, protocol } = new URL(provider.base_url);
  if (!isLoopback(new URL(provider.base_url))) return null;
  const usual = protocol === "https:" ? 443 : 80;
  return { host: hostname.replace(/^\[|\]$/g, ""), port: port === "" ? usual : Number(port) };
}

function criticOf({ name, isFree, isLocal: is_here }: Usable, dollars: number): Judge {
  const command = [process.execPath, PROGRAM, "evolve", "critic", "--model", name, "--json"];
  if (isFree) return { command, model: name, most_usd: null, is_here };
  // The command line takes four digits after the point, and 5 % of 3 dollars are 0.15000000000000002 here.
  const most_usd = Math.floor(dollars * CRITIC_PART * 10_000) / 10_000;
  const allowed = ["--yes", "--max-cost", most_usd.toFixed(4)];
  return { command: [...command, ...allowed], model: name, most_usd, is_here };
}

function pricesOf(appHome: string, { settings: { price } }: Usable, name: string): string {
  if (price === null) throw new TypeError(`nobody has said what ${name} costs`);
  const table = {
    ...{ source: "config/models.json", as_of: price.as_of },
    prices: {
      [name]: {
        input_per_mtok: price.input_per_mtok,
        cached_per_mtok: price.cached_input_per_mtok,
        output_per_mtok: price.output_per_mtok,
        writes_billed_as_input: true,
      },
    },
  };
  const text = JSON.stringify(table);
  const place = join(appHome, FOLDER, "prices", `${digestOf(text).slice(0, 32)}.json`);
  keep(place, text);
  return place;
}

/**
 * Whether an attempt can work with these settings, in an empty home as the Arena gives one, and which program it starts. No model is asked. The Arena
 * asks an arm of its own kind the same before the first attempt, and a plain command it does not: every attempt would fail, and the change would
 * be refused for it.
 */
async function checked(
  words: readonly string[],
  signal: AbortSignal,
): Promise<{ readonly program: string } | { readonly why: string }> {
  // A short name: the socket of the kernel in it may have 103 letters.
  const home = mkdtempSync(join(tmpdir(), "nh-"));
  // As deep as the Arena makes it (`experiments/lib/home.ts`): the arm lays a second name of it three folders above.
  const app = join(home, "run", "attempt", "app_home");
  mkdirSync(app, { recursive: true, mode: 0o700 });
  try {
    const child = spawn(process.execPath, [START, "check", ...words], {
      ...{ cwd: home, signal, stdio: ["ignore", "pipe", "pipe"] },
      // As the Arena starts it: nothing else of this program counts there.
      env: {
        PATH: process.env.PATH ?? "",
        ...{ HOME: home, TMPDIR: tmpdir(), APP_HOME: app },
      },
    });
    let [out, err] = ["", ""];
    child.stdout.setEncoding("utf8").on("data", (piece: string) => {
      out += piece;
    });
    child.stderr.setEncoding("utf8").on("data", (piece: string) => {
      err += piece;
    });
    const ended = new Promise<number | null>((done) => child.once("close", done));
    const failed = new Promise<never>((_, fail) => child.once("error", fail));
    const code = await Promise.race([ended, failed]).catch(async (error: unknown) => {
      // A stop is heard here before the program has ended, and its kernel works in the folder that goes now.
      const kill = setTimeout(() => child.kill("SIGKILL"), END_MS);
      if (child.pid !== undefined) await ended;
      clearTimeout(kill);
      throw error;
    });
    const said = code === 0 ? (JSON.parse(out) as { program_sha256?: unknown }) : {};
    if (typeof said.program_sha256 === "string") return { program: said.program_sha256 };
    return { why: err.trim().split("\n").at(-1) || `exit ${code}` };
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}

const digestOf = (text: string): string => createHash("sha256").update(text).digest("hex");

/** Whole or not at all, for the owner alone. What is there already with the same text stays as it is. */
function keep(place: string, text: string): void {
  if (existsSync(place) && readFileSync(place, "utf8") === text) return;
  mkdirSync(join(place, ".."), { recursive: true, mode: 0o700 });
  const beside = `${place}.${process.pid}`;
  writeFileSync(beside, text, { mode: 0o600 });
  renameSync(beside, place);
}
