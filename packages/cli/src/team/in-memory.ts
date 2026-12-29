/**
 * What the model servers of this computer have in memory, before a request that could put something out of it (plan §5.2 "never push a user's
 * loaded model out of memory"). Work in the background waits while another model is there; a task of the person goes on and says it. The look
 * is the one of the monitor (`loadedOn`): it loads nothing, and it asks no server that is somewhere else.
 */
import { setTimeout as pause } from "node:timers/promises";
import { type LoadedModel, type LoadedOn, loadedOn } from "@harness/router";
import { findModel, readModels } from "../models/settings.ts";
import { HAS_TURN, LOADED_UNKNOWN, PUTS_OUT, WAITS_FOR_TURN } from "../show/turn.ts";
import { nameOfProfile } from "../work/job-model.ts";
import type { ChosenModel } from "../work/provider.ts";
import type { OnTurn } from "./home-line.ts";

/** One look serves every request of this program for so long, as one reading of the monitor does. */
const FRESH_MS = 2_000;
/** A task of the person only says what it does, so an older look serves it too. */
const FRESH_FOR_A_PERSON_MS = 30_000;
/** So often work that waits looks again. */
const LOOK_MS = 2_000;
/** Each question of a look has its own wait of a second. This bounds the whole of it. */
const WHOLE_MS = 3_000;

export type Memory =
  /** The model is there, or no other one is. */
  | { readonly state: "free" }
  /** Only others are there, and the server may put one out for this model. */
  | { readonly state: "other"; readonly loaded: readonly string[] }
  /** The server does not say what is there, or it does not answer. */
  | { readonly state: "unknown" };

/** Ollama calls a model without a tag `latest`, and it takes capitals for small letters. */
function tagged(name: string): string {
  const low = name.toLowerCase();
  return low.slice(low.lastIndexOf("/") + 1).includes(":") ? low : `${low}:latest`;
}
const isThere = (model_id: string, loaded: readonly LoadedModel[]): boolean =>
  loaded.some(({ name }) => tagged(name) === tagged(model_id));

/** What a request for this model finds there. `own`: models that the task has brought there itself, so they are nobody's loss. */
export function memoryFor(
  model_id: string,
  said: LoadedOn,
  own: ReadonlySet<string> = new Set(),
): Memory {
  if (said.state === "not_asked") return { state: "free" };
  if (said.state !== "answers" || said.loaded === null) return { state: "unknown" };
  if (isThere(model_id, said.loaded)) return { state: "free" };
  const loaded = said.loaded.map(({ name }) => name).filter((name) => !own.has(tagged(name)));
  return loaded.length === 0 ? { state: "free" } : { state: "other", loaded };
}

const looks = new Map<string, { readonly at: number; readonly said: Promise<LoadedOn> }>();

function look(baseUrl: string, freshMs: number): Promise<LoadedOn> {
  const last = looks.get(baseUrl);
  if (last !== undefined && performance.now() - last.at < freshMs) return last.said;
  const place = { provider: "", baseUrl, modelId: "" };
  // A server that breaks off in the middle of its answer has not said what it has.
  const said = loadedOn(place, AbortSignal.timeout(WHOLE_MS)).catch(
    () => ({ state: "no_answer" }) as const,
  );
  looks.set(baseUrl, { at: performance.now(), said });
  return said;
}

type Asked = Pick<ChosenModel, "name" | "provider" | "info">;

/** What the last look has said, and this model with it: a request for it goes out now, and nobody has to ask the server again for that. */
function brings({ provider, info }: Asked, loaded: readonly LoadedModel[]): void {
  const last = looks.get(provider.base_url);
  if (last === undefined) return;
  const more = { name: info.id, memory_bytes: null, until_ms: null };
  const said = Promise.resolve({ state: "answers", loaded: [...loaded, more] } as const);
  looks.set(provider.base_url, { at: last.at, said });
}

/** The word for it among the reasons for which work in the background waits (`background_waits_for` of the kernel). */
export const LOADED_MODEL = "loaded_model";

/** Whether work with the model of a job would wait now, as one more of those reasons. Without a job it is the model that the owner has chosen. */
export async function waitsForMemory(
  appHome: string,
  profile?: string,
): Promise<readonly string[]> {
  // intentionally ignored: a file of models with a mistake is told by whoever works with it, and it is no reason to wait
  const file = await readModels(appHome).catch(() => null);
  if (file === null) return [];
  const name = profile === undefined ? file.default : nameOfProfile(file, profile);
  const found = name === null ? null : findModel(file.providers, name);
  if (found === null) return [];
  const { provider, model } = found;
  const memory = memoryFor(model.id, await look(provider.base_url, FRESH_MS));
  return memory.state === "other" ? [LOADED_MODEL] : [];
}

/** The memory before the requests of one task, or of one step in the background. */
export class BeforeRequests {
  readonly #isBackground: boolean;
  readonly #own = new Set<string>();
  readonly #said = new Set<string>();

  constructor(isBackground: boolean) {
    this.#isBackground = isBackground;
  }

  /** Ends when the request may stand in the line: at once for a person, and for the rest when it puts nothing out. */
  async waits(model: Asked, signal: AbortSignal, onTurn?: OnTurn): Promise<void> {
    if (!this.#isBackground) return;
    const since = performance.now();
    let isTold = false;
    for (;;) {
      const said = await look(model.provider.base_url, FRESH_MS);
      const memory = memoryFor(model.info.id, said, this.#own);
      signal.throwIfAborted();
      if (memory.state !== "other") break;
      if (!isTold) onTurn?.({ phase: WAITS_FOR_TURN, loaded: memory.loaded });
      isTold = true;
      // The reason of the stop goes on, and not that a pause was cut off.
      await pause(LOOK_MS, undefined, { signal }).catch(() => signal.throwIfAborted());
    }
    if (isTold) onTurn?.({ phase: HAS_TURN, waited_ms: performance.now() - since });
  }

  /** The request has its turn. False: another model has come meanwhile, and work in the background gives the turn back. */
  async mayGo(model: Asked, onTurn?: OnTurn): Promise<boolean> {
    const { name, info, provider } = model;
    const freshMs = this.#isBackground ? FRESH_MS : FRESH_FOR_A_PERSON_MS;
    const said = await look(provider.base_url, freshMs);
    const memory = memoryFor(info.id, said, this.#own);
    if (memory.state === "other") {
      if (this.#isBackground) return false;
      this.#once(PUTS_OUT, name, () =>
        onTurn?.({ phase: PUTS_OUT, model: name, loaded: memory.loaded }),
      );
    }
    if (memory.state === "unknown" && this.#isBackground)
      this.#once(LOADED_UNKNOWN, name, () => onTurn?.({ phase: LOADED_UNKNOWN, model: name }));
    if (said.state === "answers" && said.loaded !== null && !isThere(info.id, said.loaded)) {
      // This request brings it, so another model of the same task may put it out again.
      this.#own.add(tagged(info.id));
      brings(model, said.loaded);
    }
    return true;
  }

  #once(phase: string, name: string, tell: () => void): void {
    const key = `${phase} ${name}`;
    if (this.#said.has(key)) return;
    this.#said.add(key);
    tell();
  }
}
