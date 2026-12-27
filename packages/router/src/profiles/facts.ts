/**
 * Who a model is (plan §8.1, J2 "Identity"): its revision, its quantization and the size of its window, as the server tells them. Only a
 * server on this computer is asked, only for what it tells everybody, and nothing is loaded. What nobody says is unknown.
 */
import { basename } from "node:path";
import { canonicalSha256, type JsonValue, parseStrict } from "@harness/protocol";
import { type FactName, type Family, families } from "./families.ts";

export interface ModelPlace {
  /** The provider as the owner has named it. */
  readonly provider: string;
  /** With `/v1`, without a slash at the end. */
  readonly baseUrl: string;
  readonly modelId: string;
}

export interface ModelFacts {
  readonly provider: string;
  readonly model_id: string;
  readonly family: string;
  /** What the server calls the exact content of the model. */
  readonly revision: string | null;
  readonly quantization: string | null;
  /** The window that the server gives this model now. */
  readonly context_window: number | null;
  /** The window that the model was trained for. A server often gives less. */
  readonly trained_window: number | null;
  /**
   * Names this exact model: the revision, or a digest over its address and everything that the server says about it. Another value means
   * another model. The same value proves no more than the server says.
   */
  readonly version: string;
  /** The server hands the request on to another computer, and names it. */
  readonly sent_to: string | null;
  readonly unknown: readonly { readonly what: FactName; readonly why: string }[];
}

/** What one server has told. */
interface Told {
  readonly revision?: string | null;
  readonly quantization?: string | null;
  readonly context_window?: number | null;
  readonly trained_window?: number | null;
  readonly sent_to?: string | null;
  /** Everything else that changes when the model changes. */
  readonly other?: JsonValue;
}

export type Values = { readonly [name: string]: unknown };
export type Ask = (path: string, body?: JsonValue) => Promise<Values | null>;

const WAIT_MS = 1_500;
const MOST_BYTES = 4 << 20;
const LOOPBACK = /^(?:localhost|127(?:\.\d{1,3}){3}|\[::1\])$/;

export async function readFacts(place: ModelPlace, signal: AbortSignal): Promise<ModelFacts> {
  const url = new URL(place.baseUrl);
  if (!LOOPBACK.test(url.hostname)) return factsOf(place, "remote", {});
  const ask = asker(url.origin, signal);
  const list = await ask(`${url.pathname.replace(/\/$/, "")}/models`);
  const listed = entryOf(list?.data, place.modelId);
  const family = familyOf(listed);
  if (family === null) {
    // It did not say who it is. Two of them are known by a question that only they answer.
    const [ollama, studio] = await Promise.all([fromOllama(ask, place), fromStudio(ask, place)]);
    if (ollama !== null) return factsOf(place, "ollama", ollama);
    if (studio !== null) return factsOf(place, "lm-studio", studio);
    return factsOf(place, "local", fromList(listed));
  }
  return factsOf(place, family.family, (await tellOf(family, ask, place, listed)) ?? {});
}

async function tellOf(
  { asks }: Family,
  ask: Ask,
  place: ModelPlace,
  listed: Values | null,
): Promise<Told | null> {
  switch (asks) {
    case "ollama":
      // It can hand the words on to another computer. Until it says that it does not, nobody calls it local.
      return (
        (await fromOllama(ask, place)) ??
        (await fromOllama(ask, place)) ?? { sent_to: "a place that its server has not said" }
      );
    case "lm_studio":
      return fromStudio(ask, place);
    case "llama_cpp":
      return fromLlama(ask, listed);
    case "list":
      return fromList(listed);
    case "nothing":
      return null;
  }
}

function familyOf(listed: Values | null): Family | null {
  const owner = listed?.owned_by;
  if (typeof owner !== "string") return null;
  return [...families().values()].find(({ owned_by }) => owned_by.includes(owner)) ?? null;
}

/** `/api/tags` has the digest, `/api/ps` the window of a model that is loaded, and `/api/show` the one it was trained for. */
async function fromOllama(ask: Ask, { modelId }: ModelPlace): Promise<Told | null> {
  const tags = await ask("/api/tags");
  if (!Array.isArray(tags?.models)) return null;
  const names = new Set([modelId, `${modelId}:latest`]);
  const isIt = (one: Values) => names.has(String(one.name)) || names.has(String(one.model));
  const found = objects(tags.models).find(isIt);
  if (found === undefined) return {};
  const [loaded, shown] = await Promise.all([ask("/api/ps"), ask("/api/show", { model: modelId })]);
  const running = objects(loaded?.models).find(isIt);
  const info = object(shown?.model_info);
  const trained = info[`${String(info["general.architecture"])}.context_length`];
  return {
    revision: text(found.digest),
    quantization: text(object(found.details).quantization_level),
    context_window: size(running?.context_length),
    trained_window: size(trained),
    sent_to: text(found.remote_host) ?? (text(found.remote_model) === null ? null : "its maker"),
  };
}

async function fromStudio(ask: Ask, { modelId }: ModelPlace): Promise<Told | null> {
  const found = entryOf((await ask("/api/v0/models"))?.data, modelId);
  if (found === null) return null;
  const { arch, publisher, compatibility_type } = found;
  return {
    quantization: text(found.quantization),
    context_window: size(found.loaded_context_length),
    trained_window: size(found.max_context_length),
    other: known({ arch, publisher, compatibility_type }),
  };
}

async function fromLlama(ask: Ask, listed: Values | null): Promise<Told> {
  const props = await ask("/props");
  const { size: bytes, n_params, n_ctx_train, n_vocab } = object(listed?.meta);
  // The name of the file and not its place: that is a path of the person.
  const file = text(props?.model_path);
  return {
    context_window: size(object(props?.default_generation_settings).n_ctx),
    trained_window: size(n_ctx_train),
    other: known({ file: file === null ? undefined : basename(file), bytes, n_params, n_vocab }),
  };
}

function fromList(listed: Values | null): Told {
  if (listed === null) return {};
  const window = [listed.max_model_len, listed.context_length].map(size).find(isKnown);
  const root = text(listed.root);
  return {
    context_window: window ?? null,
    other: known({ root: root === null ? undefined : basename(root) }),
  };
}

const isKnown = (value: number | null): value is number => value !== null;

function factsOf(place: ModelPlace, name: string, told: Told): ModelFacts {
  const family = families().get(name);
  if (family === undefined) throw new TypeError(`there is no family ${name}`);
  const { revision = null, quantization = null, trained_window = null } = told;
  const context_window = told.context_window ?? null;
  const facts = { revision, quantization, context_window };
  const { origin, pathname } = new URL(place.baseUrl);
  const digest = canonicalSha256({
    provider: place.provider,
    // Under the same name another server can have another model, and nobody else would say so.
    address: `${origin}${pathname.replace(/\/$/, "")}`,
    model_id: place.modelId,
    family: name,
    quantization,
    trained_window,
    other: told.other ?? null,
  });
  return {
    provider: place.provider,
    model_id: place.modelId,
    family: name,
    ...facts,
    trained_window,
    version: revision ?? `unreported-${digest.slice(0, 16)}`,
    sent_to: told.sent_to ?? null,
    unknown: (Object.keys(facts) as FactName[])
      .filter((what) => facts[what] === null)
      .map((what) => ({
        what,
        why: family.unknown.find((gap) => gap.what === what)?.why ?? "The server does not say it.",
      })),
  };
}

/** Asks one server. Null: it has no such answer, or nobody is there. `waitMs` is how long one question may take. */
/** `refused` hears the status of an answer that is a refusal: a server that wants a key is there, and one that is silent is not. */
export function asker(
  origin: string,
  signal: AbortSignal,
  waitMs = WAIT_MS,
  refused?: (status: number) => void,
): Ask {
  return async (path, body) => {
    try {
      const answer = await fetch(`${origin}${path}`, {
        headers: { accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.any([signal, AbortSignal.timeout(waitMs)]),
        ...(body === undefined ? {} : { method: "POST", body: JSON.stringify(body) }),
      });
      const words = answer.ok ? await bytesOf(answer) : null;
      if (!answer.ok) {
        refused?.(answer.status);
        await answer.body?.cancel();
      }
      return words === null ? null : object(parseStrict(words, MOST_BYTES));
    } catch {
      signal.throwIfAborted();
      // intentionally ignored: a server that gives no usable answer has said nothing, and then the fact is unknown
      return null;
    }
  };
}

async function bytesOf(answer: Response): Promise<string | null> {
  const pieces: Uint8Array[] = [];
  let length = 0;
  for await (const piece of answer.body ?? []) {
    length += piece.length;
    if (length > MOST_BYTES) return null;
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString("utf8");
}

const entryOf = (list: unknown, id: string): Values | null =>
  objects(list).find((one) => one.id === id) ?? null;

const objects = (list: unknown): Values[] => (Array.isArray(list) ? list.map(object) : []);

const object = (value: unknown): Values =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Values) : {};

const text = (value: unknown): string | null =>
  typeof value === "string" && value !== "" && value.length <= 256 ? value : null;

const size = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) > 0 ? (value as number) : null;

/** Only what the server has really said. */
function known(values: Values): JsonValue {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([, value]) => typeof value === "string" || typeof value === "number",
    ),
  ) as JsonValue;
}
