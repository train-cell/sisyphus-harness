/**
 * What a model server on this computer has loaded right now (plan §15 "Live Hardware & Local LLM Monitor"). Only two addresses are asked:
 * the list of models, and for Ollama the list of what is in memory. A server that is not on this computer is never asked, and a server
 * whose list does not say what is loaded says so. What a server says is taken as far as it is sane, and no further.
 */

import { thisComputer } from "@harness/runtime";
import type { ModelPlace } from "./facts.ts";
import { type Ask, asker, type Values } from "./facts.ts";
import { families } from "./families.ts";

export interface LoadedModel {
  /** The name that the server gives the model. */
  readonly name: string;
  /** The memory that the model takes, in bytes, when the server says it. */
  readonly memory_bytes: number | null;
  /** When the model stays in memory, in milliseconds since 1970, when the server says it. */
  readonly until_ms: number | null;
}

export type LoadedOn =
  /** The server answers. `loaded` is null when its list does not say what is in memory. */
  | { readonly state: "answers"; readonly loaded: readonly LoadedModel[] | null }
  /** It is on this computer, and it does not answer within a second, or answers with no list at all. */
  | { readonly state: "no_answer" }
  /** It is on this computer and answers nobody without a key. No key is sent from here: only the kernel has it. */
  | { readonly state: "wants_key" }
  /** It is not on this computer: it is never asked. */
  | { readonly state: "not_asked" };

/** The wait of one question: a server that takes longer does not answer. */
const WAIT_MS = 1_000;
/** A name is a text of up to this many signs, with no sign that a screen cannot show. */
const LONGEST_NAME = 256;
/** A model in memory is not larger than this, and what is larger is a mistake of the server. */
const MOST_BYTES = 2 ** 50;
/** Times between these two years are believed; a time out of them is a mistake of the server. */
const EARLIEST_MS = Date.parse("2000-01-01T00:00:00Z");
const LATEST_MS = Date.parse("2100-01-01T00:00:00Z");
/** The same two addresses as the kernel's own rule: a name can lead elsewhere, so only these count as this computer. */
const isHere = (url: URL): boolean => thisComputer(url.hostname) === "number";

export async function loadedOn(place: ModelPlace, signal: AbortSignal): Promise<LoadedOn> {
  const url = new URL(place.baseUrl);
  if (!isHere(url)) return { state: "not_asked" };
  let status = 0;
  const ask = asker(url.origin, signal, WAIT_MS, (told) => {
    status = told;
  });
  const list = await ask(`${url.pathname.replace(/\/$/, "")}/models`);
  if (status === 401 || status === 403) return { state: "wants_key" };
  if (list === null) return { state: "no_answer" };
  if (!Array.isArray(list.data)) return { state: "no_answer" };
  if (!isOllama(list)) return { state: "answers", loaded: null };
  return { state: "answers", loaded: await loadedBy(ask) };
}

/** The server names its owner in its list. Ollama writes `library`. */
function isOllama(list: Values): boolean {
  const owners = (Array.isArray(list.data) ? list.data : []).map((one) => object(one).owned_by);
  const family = [...families().values()].find(({ owned_by }) =>
    owners.some((owner) => typeof owner === "string" && owned_by.includes(owner)),
  );
  return family?.asks === "ollama";
}

/** What Ollama has in memory. A list that is not one says nothing, and then nobody knows it. */
async function loadedBy(ask: Ask): Promise<readonly LoadedModel[] | null> {
  const running = await ask("/api/ps");
  if (running === null || !Array.isArray(running.models)) return null;
  return running.models.flatMap(loadedIn);
}

function loadedIn(one: unknown): LoadedModel[] {
  const { name, model, size, expires_at } = object(one);
  const label = nameOf(name) ?? nameOf(model);
  if (label === null) return [];
  return [{ name: label, memory_bytes: bytesOf(size), until_ms: timeOf(expires_at) }];
}

/** A name of the server, as it can be shown: a text, not too long, and with no sign that hides or moves the text. */
function nameOf(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0 || value.length > LONGEST_NAME) return null;
  // Signs that control a screen, and those that turn the direction of writing, can hide a name or show another one.
  return /[\p{Cc}\p{Cf}]/u.test(value) ? null : value;
}

const bytesOf = (value: unknown): number | null =>
  Number.isSafeInteger(value) && (value as number) > 0 && (value as number) <= MOST_BYTES
    ? (value as number)
    : null;

const timeOf = (value: unknown): number | null => {
  if (typeof value !== "string") return null;
  const at = Date.parse(value);
  return Number.isFinite(at) && at >= EARLIEST_MS && at <= LATEST_MS ? at : null;
};

const object = (value: unknown): Values =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Values) : {};
