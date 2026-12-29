/**
 * `models add`: a model of a provider that is not on this computer, or of a server that `models find` does not see (plan H8). It writes what
 * the owner says into `config/models.json`. It asks nobody, sends nothing, and chooses no model.
 */
import { BRAND } from "@harness/protocol";
import { effortsIn } from "@harness/runtime";
import { type Given, numberOf, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { KNOWN_PROVIDERS, type KnownProvider } from "../models/known.ts";
import {
  addressIn,
  type Dialect,
  isLoopback,
  isProviderId,
  isSecretName,
  keysOf,
  knowsNone,
  levelsOf,
  looksLikeKey,
  MODELS_FILE,
  type ModelSettings,
  type ModelsFile,
  type PriceSettings,
  type ProviderSettings,
} from "../models/settings.ts";
import { changeModels } from "../models/write.ts";
import { count } from "../show/look.ts";
import { howToSet, missingKeys } from "../work/provider.ts";

const run = BRAND.command;
const NAMES = KNOWN_PROVIDERS.map(({ id }) => id).join(", ");

export const modelsAdd: Command = {
  name: "models add",
  places: ["PROVIDER", "MODEL"],
  options: {
    price: { type: "string" },
    window: { type: "string" },
    answer: { type: "string" },
    picture: { type: "string" },
    efforts: { type: "string" },
    address: { type: "string" },
    form: { type: "string" },
    key: { type: "string" },
  },
  summary: "set up a model of a provider on the internet, or of any other server",
  help: `PROVIDER is one of ${NAMES}, or a name of your own with --address. MODEL is its name there.
  ${run} models add openai MODEL --price 2.50,0.25,15
  ${run} models add office MODEL --address https://models.example/v1 --key office-key --price 1,1,4

  --price IN,CACHED,OUT  dollars for a million tokens: read, read from the cache, written. A model that is not on this computer needs
                         it, because no limit of money could hold without it. When there is no cheaper price for the cache, write IN twice
  --window TOKENS        how much it can read at once. Without it: 32768
  --answer TOKENS        the longest answer. Without it: 4096
  --picture TOKENS       the most that one picture costs with it, as its provider says. Without it the model gets no pictures
  --efforts LEVELS       the levels of effort that it takes, as its provider names them: low,medium,high or more of xhigh and max. Then
                         run --effort LEVEL works with it. In the forms of openai and responses also none, which some of its models need
                         for tools
  --address URL          of a server that has no name here: all that stands before /chat/completions, so mostly up to /v1. In the form of
                         anthropic all that stands before /v1/messages
  --form FORM            openai, responses or anthropic: the form in which that server speaks. Without it: openai. responses is the
                         second form of OpenAI, /v1/responses: some of its models, such as GPT-6 Astra, take tools only there, so write it when a
                         model of OpenAI does not answer tools. It is a provider of its own: set up under openai, it takes another name
  --key NAME             the name of its key, which you store with: ${run} key set NAME. Never the key itself

Nothing may cost money until you allow it in config/limits.json of the app folder, for example {"day":{"max_cost_usd":5}}.
A model that is there already gets what you write now, and keeps the rest. Nothing is asked and nothing is sent by this.`,
  run: add,
};

async function add({ given, output, kernel }: Invocation): Promise<ExitCode> {
  const [id = "", modelId = ""] = given.places;
  const name = `${id}/${modelId}`;
  const settings = await changeModels(kernel, (before) => withModel(before, id, modelId, given));
  const provider = settings.providers.find((one) => one.id === id);
  const model = provider?.models.find((one) => one.id === modelId);
  if (provider === undefined || model === undefined) throw new TypeError(`${name} was not written`);
  const keys = keysOf(provider);
  const isHere = isLoopback(new URL(provider.base_url));
  const system = await kernel.system();
  const missing = await missingKeys(provider, system);
  // One key is enough for a run.
  const hasKey = missing.length === 0 || missing.length < keys.length;
  const { refusal } = await system.call("guards.owner_budget", {
    provider_id: id,
    tokens_high: 0,
    cost_usd_high: costs(model.price) ? A_CENT : 0,
  });
  const limit = refusal?.message ?? null;
  output.result({ provider, model, has_key: hasKey, limit, default: settings.default }, () =>
    [
      `✓ ${name} is set up: ${sizeOf(model)}, ${priceOf(model.price)}`,
      ...(isHere
        ? []
        : [
            `  It is not on this computer: what a run with it reads is sent to ${new URL(provider.base_url).host}`,
          ]),
      ...(missing.length === 0
        ? []
        : [
            `  ${keys.length === 1 ? "Its key is" : `Of its ${keys.length} keys ${missing.length} ${missing.length === 1 ? "is" : "are"}`} not stored yet: ${howToSet(missing)}`,
          ]),
      ...(limit === null
        ? []
        : [
            `  It cannot work yet (${limit}). Write how much money you allow into config/limits.json`,
          ]),
      ...(settings.default === name
        ? []
        : [`  Work with it from now on: ${run} models use ${name}`]),
    ].join("\n"),
  );
  return EXIT.success;
}

/** Asks whether money may be used at all. The limits do not look at less than this. */
const A_CENT = 0.01;

const costs = (price: PriceSettings | null): boolean =>
  price !== null && price.input_per_mtok + price.cached_input_per_mtok + price.output_per_mtok > 0;

const sizeOf = ({ context_window }: ModelSettings): string =>
  context_window === null ? "nobody has said how much it reads" : count(context_window, "token");

const priceOf = (price: PriceSettings | null): string =>
  price === null
    ? "no price"
    : `$${price.input_per_mtok} in, $${price.cached_input_per_mtok} cached, $${price.output_per_mtok} out for a million tokens`;

function effortsGiven(given: Given, { dialect }: ProviderSettings): ModelSettings["efforts"] {
  const typed = textOf(given, "efforts");
  if (typed === undefined) return null;
  const found = effortsIn(typed.split(","), knowsNone(dialect));
  if (found !== null) return found;
  throw new UsageError(
    `--efforts is a list of ${levelsOf(dialect)}, each once and with commas between, like low,medium,high`,
  );
}

function withModel(before: ModelsFile, id: string, modelId: string, given: Given): ModelsFile {
  const there = before.providers.find((one) => one.id === id);
  const known = KNOWN_PROVIDERS.find((one) => one.id === id);
  const provider = providerFrom(id, given, there, known);
  const old = there?.models.find((one) => one.id === modelId);
  const model: ModelSettings = {
    id: modelId,
    context_window: tokensIn(given, "window") ?? old?.context_window ?? null,
    max_output_tokens: tokensIn(given, "answer") ?? old?.max_output_tokens ?? null,
    most_tokens_per_picture: tokensIn(given, "picture") ?? old?.most_tokens_per_picture ?? null,
    efforts: effortsGiven(given, provider) ?? old?.efforts ?? null,
    price: priceIn(given) ?? old?.price ?? null,
  };
  if (model.price === null && !isLoopback(new URL(provider.base_url)))
    throw new UsageError(
      `${id}/${modelId} is not on this computer, so it needs what it costs: --price IN,CACHED,OUT in dollars for a million tokens.${known === undefined ? "" : ` See ${known.prices}`}`,
    );
  const models =
    old === undefined
      ? [...provider.models, model]
      : provider.models.map((one) => (one.id === modelId ? model : one));
  const next = { ...provider, models };
  const providers =
    there === undefined
      ? [...before.providers, next]
      : before.providers.map((one) => (one.id === id ? next : one));
  return { ...before, providers };
}

function providerFrom(
  id: string,
  given: Given,
  there: ProviderSettings | undefined,
  known: KnownProvider | undefined,
): ProviderSettings {
  if (!isProviderId(id))
    throw new UsageError(
      `PROVIDER is one of ${NAMES}, or a name of your own with letters from a to z, digits and dashes, like office-2`,
    );
  const typed = textOf(given, "address");
  const address = typed === undefined ? undefined : addressIn(typed, "--address");
  const form = textOf(given, "form");
  const key = textOf(given, "key");
  // It is not repeated: it may be the key.
  if (key !== undefined && (!isSecretName(key) || looksLikeKey(key)))
    throw new UsageError(
      "--key takes a name that you choose, with small letters, digits and dashes, like office-key, and never the key itself. If this was the key, take a new one from the provider: what stands in a command can be seen by others",
    );
  const place = there ?? known;
  if (place !== undefined) {
    // Another address under the same name would send the key of one server to another one.
    if (address !== undefined && address !== place.base_url)
      throw new UsageError(
        `${id} is ${place.base_url}. A server at another address needs another name`,
      );
    const { base_url, dialect, secret } = place;
    const asked = form === undefined ? dialect : formIn(form);
    // The second form of OpenAI is offered for a name that is not set up yet. Under a name that speaks another form it would be
    // one provider with two addresses, so it is refused.
    const mayTake =
      there === undefined && known?.responses === true && asked === "openai-responses";
    if (asked !== dialect && !mayTake) throw formClash(id, place, asked, known);
    const kept = { id, dialect: asked, base_url, models: there?.models ?? [] };
    if (there?.keys === undefined) return { ...kept, secret: key ?? secret };
    // One name in the place of a list would throw the others away, and nobody has said that.
    if (key !== undefined)
      throw new UsageError(
        `${id} has several keys (${there.keys.join(", ")}). Change the list "keys" in ${MODELS_FILE} by hand`,
      );
    return { ...kept, secret, keys: there.keys };
  }
  if (address === undefined)
    throw new UsageError(`"${id}" is none of ${NAMES}, so say where it is: --address URL`);
  return {
    id,
    dialect: formIn(form),
    base_url: address,
    secret: key ?? null,
    models: [],
  };
}

/** What `--form` names. `responses` is the second form of OpenAI. */
const FORMS: ReadonlyMap<string, Dialect> = new Map([
  ["openai", "openai"],
  ["responses", "openai-responses"],
  ["anthropic", "anthropic"],
]);

function formIn(form = "openai"): Dialect {
  const dialect = FORMS.get(form);
  if (dialect !== undefined) return dialect;
  throw new UsageError(`--form is openai, responses or anthropic, not "${form}"`);
}

/** The refusal of a form that a name does not speak. OpenAI's second form is named with a name of its own, which is said here. */
function formClash(
  id: string,
  place: Pick<ProviderSettings, "dialect" | "secret">,
  asked: Dialect,
  known: KnownProvider | undefined,
): UsageError {
  const why = `${id} speaks the form of ${place.dialect}`;
  if (known?.responses !== true || asked === "anthropic") return new UsageError(why);
  const [name, form] =
    asked === "openai-responses" ? [`${id}-responses`, "responses"] : [`${id}-chat`, "openai"];
  return new UsageError(
    `${why}. Its other form is a provider of its own, so it takes another name: models add ${name} MODEL --address ${known.base_url} --form ${form} --key ${place.secret ?? known.secret}`,
  );
}

function tokensIn(given: Given, name: string): number | undefined {
  const value = numberOf(given, name);
  if (value === 0) throw new UsageError(`--${name} has to be more than 0`);
  return value;
}

const DOLLARS = /^\d{1,6}(?:\.\d{1,6})?$/;

function priceIn(given: Given): PriceSettings | undefined {
  const text = textOf(given, "price");
  if (text === undefined) return undefined;
  const amounts = text.split(",").map((one) => one.trim());
  const [input, cached, output] = amounts.map(Number);
  if (
    amounts.length !== 3 ||
    !amounts.every((one) => DOLLARS.test(one)) ||
    input === undefined ||
    cached === undefined ||
    output === undefined
  )
    throw new UsageError(
      `--price takes three numbers in dollars, like 2.50,0.25,15, not "${text}"`,
    );
  return {
    input_per_mtok: input,
    cached_input_per_mtok: cached,
    output_per_mtok: output,
    as_of: new Date().toISOString().slice(0, 10),
  };
}
