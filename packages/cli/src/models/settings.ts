/**
 * The models that the owner has set up, in `$APP_HOME/config/models.json`. The file has no key: it names the secret, and the kernel keeps
 * it. A file that is wrong anywhere is refused as a whole, so nobody works with another model than the one that was meant.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { BRAND, parseStrict } from "@harness/protocol";
import { PREFERENCES, type Preference } from "@harness/router";
import {
  EFFORT_LEVELS,
  effortsIn,
  isLoopback as isLoopbackHost,
  type TakenEffort,
  thisComputer,
  WRITE_IT_SO,
} from "@harness/runtime";
import { UsageError } from "../errors.ts";

/**
 * The forms of a provider. `openai-responses` is the second form of OpenAI, `/v1/responses`: some of its models need it for tools
 * (GPT-6 Astra, GPT-6.1 Sol, per OpenAI's guide), so it is a provider of its own with its own name.
 */
export type Dialect = "openai" | "openai-responses" | "anthropic";

export interface PriceSettings {
  readonly input_per_mtok: number;
  readonly cached_input_per_mtok: number;
  readonly output_per_mtok: number;
  /** The day the price was read, `YYYY-MM-DD`. */
  readonly as_of: string;
}

export interface ModelSettings {
  readonly id: string;
  /** Null: nobody has said it, and the model gets a small one that is safe. */
  readonly context_window: number | null;
  readonly max_output_tokens: number | null;
  /** The most that one picture can cost with it, whatever its size. Null: nobody has said it, and the model gets no pictures. */
  readonly most_tokens_per_picture: number | null;
  /** The levels of effort that it takes, from the least. Null: nobody has said that it takes one, and it is told none. */
  readonly efforts: readonly TakenEffort[] | null;
  /** Null: it runs on this computer, or nobody knows. */
  readonly price: PriceSettings | null;
}

export interface ProviderSettings {
  readonly id: string;
  readonly dialect: Dialect;
  readonly base_url: string;
  /** The name of a secret in the kernel, never its value. Of several keys it is the first one. */
  readonly secret: string | null;
  /** Several keys, in the order in which they are used (D243). Absent: `secret` is all that there is. In the file it stands in the place of `secret`. */
  readonly keys?: readonly string[];
  readonly models: readonly ModelSettings[];
}

/** Which models may take a task when nobody names one (plan §8.2). Without it every task goes to the default model. */
export interface RoutingSettings {
  /** `provider/model`, from the smallest to the strongest. The default model is one of them. */
  readonly models: readonly string[];
  /** Nothing of a task leaves this computer. It is so until the owner writes `false`. */
  readonly local_only: boolean;
  readonly prefer: Preference;
  /** `provider/model` that plans, splits, and looks at changes a second time. Null: the strongest one that the task may ask. */
  readonly planner: string | null;
  /** `provider/model` that answers for you about commands, and judges a goal where no test does. Null: the model of the task itself. */
  readonly reviewer: string | null;
  /** `provider/model` that a run may ask for advice in the middle of its work. Null: none has the tool `advice`. */
  readonly advisor: string | null;
}

export interface ModelsFile {
  /** `provider/model`, or null when none is chosen. */
  readonly default: string | null;
  readonly providers: readonly ProviderSettings[];
  readonly routing: RoutingSettings | null;
  /** Ports of this computer on which model servers usually answer. */
  readonly ask_ports: readonly number[];
  /** A second name for a model: `name` to `provider/model`, also when that model is gone. Absent when nobody has written one. */
  readonly aliases?: Readonly<Record<string, string>>;
  /** What is wrong with the file of the second names. Then nobody knows them, and whatever uses none works as before. */
  readonly aliases_problem?: string;
}

export const MODELS_FILE = "config/models.json";
export const ALIASES_FILE = "config/aliases.json";
/** Ollama, LM Studio, llama.cpp, and vLLM or oMLX. */
const USUAL_PORTS = [11434, 1234, 8080, 8000];
export const NO_MODELS: ModelsFile = {
  default: null,
  providers: [],
  routing: null,
  ask_ports: USUAL_PORTS,
};

const ID = /^[a-z0-9][a-z0-9_-]{0,63}$/;
/** As the kernel takes it. */
const SECRET_NAME = /^[a-z0-9][a-z0-9._-]{0,63}$/;
/** Twenty signs without a break, and digits among them: nobody calls a key so, and many keys look so. */
const LIKE_A_KEY = /(?=[a-z]*\d)[a-z0-9]{20,}/;
/** As the kernel takes them. */
const MOST_KEYS = 8;
const DAY = /^\d{4}-\d{2}-\d{2}$/;

export const isProviderId = (text: string): boolean => ID.test(text) && !looksLikeKey(text);
export const isSecretName = (text: string): boolean => SECRET_NAME.test(text);
/** Whether somebody has typed a key where its name belongs. It is never repeated: the answer to that is seen by more than the person. */
export const looksLikeKey = (text: string): boolean => LIKE_A_KEY.test(text.toLowerCase());
/** The names of all keys of a provider. Empty: it wants none. */
export const keysOf = ({
  secret,
  keys,
}: Pick<ProviderSettings, "secret" | "keys">): readonly string[] =>
  keys ?? (secret === null ? [] : [secret]);
/** A name that somebody has typed, for the words that say what is wrong with it. */
export const quoted = (text: string): string =>
  looksLikeKey(text) ? "something that looks like a key" : `"${text}"`;

/** Whether what goes to an address stays on this computer. */
export const isLoopback = (url: URL): boolean => isLoopbackHost(url.hostname);

export async function readModels(appHome: string): Promise<ModelsFile> {
  let text: string;
  try {
    text = await readFile(join(appHome, MODELS_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return NO_MODELS;
    throw error;
  }
  return { ...modelsIn(text), ...(await readAliases(appHome)) };
}

type Values = { readonly [name: string]: unknown };

export function modelsIn(text: string): ModelsFile {
  let value: unknown;
  try {
    value = parseStrict(text);
  } catch {
    throw wrong("it is no JSON, or it has a name twice");
  }
  const file = members(value, "the file", ["default", "providers", "routing", "ask_ports"]);
  const providers = list(file.providers ?? [], "providers").map(providerIn);
  if (new Set(providers.map(({ id }) => id)).size !== providers.length)
    throw wrong("two providers have the same id");
  const ports = list(file.ask_ports ?? USUAL_PORTS, "ask_ports").map((port) => {
    if (Number.isInteger(port) && (port as number) > 0 && (port as number) < 65_536)
      return port as number;
    throw wrong("ask_ports has something that is no port");
  });
  const chosen = file.default ?? null;
  if (chosen !== null) {
    if (typeof chosen !== "string") throw wrong("default is no text");
    if (findModel(providers, chosen) === null)
      throw wrong(`default names ${quoted(chosen)}, which is not in the file`);
  }
  const routing =
    (file.routing ?? null) === null ? null : routingIn(file.routing, providers, chosen);
  return { default: chosen, providers, routing, ask_ports: ports };
}

/** A name has no slash: a `provider/model` always has one, so the two can never be the same word. */
const ALIAS = /^[a-z0-9][a-z0-9._-]{0,63}$/;

/**
 * The second names of models, from `config/aliases.json`: `{ "name": "provider/model" }`. The kernel does not read this file, so it is
 * kept out of `config/models.json`, whose keys the kernel refuses when it does not know them. Each name stands for a model, and never for
 * another name, so no two can go round in a circle. With `providers` the model has to be set up, as when a name is given. Without them its
 * model may be gone: a server that is switched off for a day takes no name away.
 */
export function aliasesIn(
  text: string,
  providers: readonly ProviderSettings[] | null,
): Record<string, string> {
  const wrongAlias = (why: string): UsageError => new UsageError(`${ALIASES_FILE}: ${why}`);
  let value: unknown;
  try {
    value = parseStrict(text);
  } catch {
    throw wrongAlias("it is no JSON, or it has a name twice");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw wrongAlias("it is an object from names to models");
  const out: Record<string, string> = {};
  for (const [name, target] of Object.entries(value)) {
    if (!ALIAS.test(name))
      throw wrongAlias(
        `${quoted(name)} is no name: small letters, digits, dots and dashes, and no slash`,
      );
    if (typeof target !== "string") throw wrongAlias(`${name} is no text`);
    if (Object.hasOwn(value, target))
      throw wrongAlias(`${name} names ${quoted(target)}, which is another alias`);
    if (providers !== null && findModel(providers, target) === null)
      throw wrongAlias(`${name} names ${quoted(target)}, which is not in the file`);
    out[name] = target;
  }
  return out;
}

/** The aliases that are written, or none: a missing file has no alias. A broken one is told, and stops nobody who uses no alias. */
async function readAliases(
  appHome: string,
): Promise<Pick<ModelsFile, "aliases" | "aliases_problem">> {
  try {
    const aliases = aliasesIn(await readFile(join(appHome, ALIASES_FILE), "utf8"), null);
    return Object.keys(aliases).length === 0 ? {} : { aliases };
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    if (error instanceof UsageError) return { aliases_problem: error.message };
    throw error;
  }
}

/** The aliases that stand for a model which is not set up any more. */
export const goneIn = ({ aliases = {}, providers }: ModelsFile): string[] =>
  Object.keys(aliases).filter((name) => findModel(providers, aliases[name] ?? "") === null);

/** The `provider/model` that a name stands for: an alias gives its model, and any other name stays as it is. An alias that helps nobody says why. */
export function namedIn(
  file: Pick<ModelsFile, "aliases" | "aliases_problem" | "providers">,
  name: string,
): string {
  // The name of a model has a slash, and no alias has one.
  if (name.includes("/")) return name;
  if (file.aliases_problem !== undefined) throw new UsageError(file.aliases_problem);
  const { aliases = {} } = file;
  if (!Object.hasOwn(aliases, name)) return name;
  const target = aliases[name] as string;
  if (findModel(file.providers, target) === null) throw new UsageError(goneText(name, target));
  return target;
}

/** What is wrong with a name whose model is gone, and the two ways out. */
export const goneText = (name: string, target: string): string =>
  `"${name}" stands for ${target}, which is not set up any more. Give the name to another model: ${BRAND.command} models alias ${name} PROVIDER/MODEL. Or take it away: ${BRAND.command} models alias ${name} --remove`;

function routingIn(
  value: unknown,
  providers: readonly ProviderSettings[],
  usual: string | null,
): RoutingSettings {
  const given = members(value, "routing", [
    "models",
    "local_only",
    "prefer",
    "planner",
    "reviewer",
    "advisor",
  ]);
  const { local_only = true, prefer = "balanced" } = given;
  const { planner = null, reviewer = null, advisor = null } = given;
  const models = list(given.models ?? [], "routing: models").map((name) => {
    if (typeof name === "string" && findModel(providers, name) !== null) return name;
    throw wrong(`routing: models has ${quoted(String(name))}, which is not in the file`);
  });
  if (models.length === 0) throw wrong("routing: models has no model");
  if (new Set(models).size !== models.length) throw wrong("routing: models has a model twice");
  if (usual === null || !models.includes(usual))
    throw wrong("routing: models has to have the default model too");
  if (typeof local_only !== "boolean") throw wrong("routing: local_only is true or false");
  const known: readonly unknown[] = PREFERENCES;
  if (!known.includes(prefer)) throw wrong(`routing: prefer is ${PREFERENCES.join(", ")}`);
  const oneIn = (what: string, name: unknown): string | null => {
    if (name === null || (typeof name === "string" && findModel(providers, name) !== null))
      return name;
    throw wrong(`routing: ${what} has ${quoted(String(name))}, which is not in the file`);
  };
  return {
    ...{ models, local_only, prefer: prefer as Preference },
    ...{ planner: oneIn("planner", planner), reviewer: oneIn("reviewer", reviewer) },
    advisor: oneIn("advisor", advisor),
  };
}

/** `provider/model` of each model of a provider. */
export const namesOf = ({ id, models }: ProviderSettings): string[] =>
  models.map((model) => `${id}/${model.id}`);

/** Finds `provider/model`. The ID of a model may have a slash too. */
export function findModel(
  providers: readonly ProviderSettings[],
  name: string,
): { provider: ProviderSettings; model: ModelSettings } | null {
  const slash = name.indexOf("/");
  const provider = providers.find(({ id }) => id === name.slice(0, slash));
  const model = provider?.models.find(({ id }) => id === name.slice(slash + 1));
  return provider === undefined || model === undefined ? null : { provider, model };
}

function providerIn(value: unknown): ProviderSettings {
  const known = ["id", "dialect", "base_url", "secret", "keys", "models"];
  const given = members(value, "a provider", known);
  const { id, dialect, base_url } = given;
  if (typeof id !== "string" || !isProviderId(id))
    throw wrong(
      `a provider has no good id${typeof id === "string" && looksLikeKey(id) ? ": it looks like a key" : ""}`,
    );
  if (dialect !== "openai" && dialect !== "openai-responses" && dialect !== "anthropic")
    throw wrong(`${id}: dialect is "openai", "openai-responses" or "anthropic"`);
  const keys = keysIn(given, id);
  const models = list(given.models ?? [], `${id}: models`).map((model) =>
    modelIn(model, id, dialect),
  );
  if (new Set(models.map((model) => model.id)).size !== models.length)
    throw wrong(`${id}: two models have the same id`);
  const address = addressIn(base_url, `${MODELS_FILE}: ${id}: base_url`);
  mustReadTheSame(String(base_url), new URL(address).hostname, id);
  return { id, dialect, base_url: address, ...keys, models };
}

function keysIn(given: Values, id: string): Pick<ProviderSettings, "secret" | "keys"> {
  const nameIn = (name: unknown, member: string): string => {
    if (typeof name === "string" && isSecretName(name) && !looksLikeKey(name)) return name;
    throw wrong(`${id}: ${member} is the name of a secret, never the key itself`);
  };
  const { secret = null, keys = null } = given;
  if (keys === null) return { secret: secret === null ? null : nameIn(secret, "secret") };
  if (secret !== null) throw wrong(`${id}: it has secret or keys, and not both`);
  const names = list(keys, `${id}: keys`).map((name) => nameIn(name, "each of the keys"));
  const [first] = names;
  if (first === undefined || names.length > MOST_KEYS)
    throw wrong(`${id}: keys are one to eight names`);
  if (new Set(names).size !== names.length) throw wrong(`${id}: keys has a name twice`);
  return { secret: first, keys: names };
}

/**
 * This computer has many spellings, such as `127.1`. The kernel reads the file too, and it knows only the plain one: every other spelling is
 * a server of somebody else for it, and a run would end when it has begun.
 */
function mustReadTheSame(written: string, host: string, id: string): void {
  const [, name] = /^https?:\/\/(\[[^\]]*\]|[^:/]*)/u.exec(written.toLowerCase()) ?? [];
  if (isLoopbackHost(host) && name !== host)
    throw wrong(`${id}: base_url: write ${host} for this computer`);
}

/** The address of a server in the one form in which two of them can be compared. `name` says where it was read. */
export function addressIn(value: unknown, name: string): string {
  const url = typeof value === "string" && URL.canParse(value) ? new URL(value) : null;
  if (url === null || url.host === "")
    throw new UsageError(`${name} has no address like https://models.example/v1`);
  if (url.username !== "" || url.password !== "" || url.search !== "" || url.hash !== "")
    throw new UsageError(`${name} has more than host and path. A key does not belong there`);
  if (thisComputer(url.hostname) === "other") throw new UsageError(`${name}: ${WRITE_IT_SO}`);
  // Only on this computer nobody can listen to it on the way.
  if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback(url)))
    throw new UsageError(`${name} needs https`);
  return url.href.replace(/\/$/, "");
}

function modelIn(value: unknown, provider: string, dialect: Dialect): ModelSettings {
  const given = members(value, `${provider}: a model`, [
    "id",
    "context_window",
    "max_output_tokens",
    "most_tokens_per_picture",
    "efforts",
    "price",
  ]);
  const { id } = given;
  if (typeof id !== "string" || id === "" || id.length > 256)
    throw wrong(`${provider}: a model has no id`);
  // The kernel takes neither of them at the end of a run, and by then the work is done and paid for.
  if (id === "*") throw wrong(`${provider}: "*" stands for every model and is the id of none`);
  if (/\p{Cc}/u.test(id) || !id.isWellFormed())
    throw wrong(`${provider}: the id of a model has signs that are no letters`);
  return {
    id,
    context_window: tokens(given.context_window, `${provider}/${id}: context_window`),
    max_output_tokens: tokens(given.max_output_tokens, `${provider}/${id}: max_output_tokens`),
    most_tokens_per_picture: tokens(
      given.most_tokens_per_picture,
      `${provider}/${id}: most_tokens_per_picture`,
    ),
    efforts: levelsIn(given.efforts ?? null, `${provider}/${id}: efforts`, dialect),
    price: priceIn(given.price ?? null, `${provider}/${id}`),
  };
}

function levelsIn(value: unknown, name: string, dialect: Dialect): readonly TakenEffort[] | null {
  if (value === null) return null;
  const found = Array.isArray(value) ? effortsIn(value, knowsNone(dialect)) : null;
  if (found === null) throw wrong(`${name} is a list of ${levelsOf(dialect)}, each once, or null`);
  return found;
}

/** Both forms of OpenAI have `none`, which their models need for tools: the server knows the word. */
export const knowsNone = (dialect: Dialect): boolean => dialect !== "anthropic";

/** The levels that a model of this form can take, for a person. */
export const levelsOf = (dialect: Dialect): string =>
  [...(knowsNone(dialect) ? ["none"] : []), ...EFFORT_LEVELS].join(", ");

function tokens(value: unknown, name: string): number | null {
  if (value === undefined || value === null) return null;
  if (Number.isInteger(value) && (value as number) > 0) return value as number;
  throw wrong(`${name} is a whole number, or null when nobody knows it`);
}

function priceIn(value: unknown, name: string): PriceSettings | null {
  if (value === null) return null;
  const names = ["input_per_mtok", "cached_input_per_mtok", "output_per_mtok"] as const;
  const given = members(value, `${name}: price`, [...names, "as_of"]);
  for (const one of names) {
    const amount = given[one];
    if (typeof amount !== "number" || amount < 0) throw wrong(`${name}: price needs ${one}`);
  }
  if (typeof given.as_of !== "string" || !DAY.test(given.as_of))
    throw wrong(`${name}: price needs as_of, the day on which it was read`);
  return given as unknown as PriceSettings;
}

function members(value: unknown, what: string, known: readonly string[]): Values {
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw wrong(`${what} is no object`);
  const other = Object.keys(value).find((name) => !known.includes(name));
  if (other !== undefined) throw wrong(`${what} has ${quoted(other)}, which means nothing here`);
  return value as Values;
}

function list(value: unknown, what: string): readonly unknown[] {
  if (Array.isArray(value)) return value;
  throw wrong(`${what} is no list`);
}

const wrong = (why: string): UsageError => new UsageError(`${MODELS_FILE}: ${why}`);
