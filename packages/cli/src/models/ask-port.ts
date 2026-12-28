/**
 * Asks a port of this computer whether a model server answers there. No credential is sent, nothing is loaded or changed: it is the
 * question for the list of models that such servers answer to everybody.
 */
import type { Dialect } from "./settings.ts";

export interface FoundServer {
  readonly port: number;
  readonly base_url: string;
  readonly dialect: Dialect;
  readonly models: readonly { readonly id: string; readonly context_window: number | null }[];
  /** It is there, and it wants a key. */
  readonly needsKey: boolean;
}

const WAIT_MS = 1_500;
const MOST_BYTES = 1 << 20;
const MOST_MODELS = 500;

/** One after the other: a small computer has better things to do than to answer everybody at once. */
export async function askPorts(
  ports: readonly number[],
  signal: AbortSignal,
): Promise<FoundServer[]> {
  const found: FoundServer[] = [];
  for (const port of new Set(ports)) {
    const server = await askPort(port, signal);
    if (server !== null) found.push(server);
  }
  return found;
}

export async function askPort(port: number, signal: AbortSignal): Promise<FoundServer | null> {
  const base_url = `http://127.0.0.1:${port}/v1`;
  const server = { port, base_url, dialect: "openai" } as const;
  try {
    const answer = await fetch(`${base_url}/models`, {
      headers: { accept: "application/json" },
      redirect: "error",
      signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)]),
    });
    if (answer.status === 401 || answer.status === 403) {
      await answer.body?.cancel();
      return { ...server, models: [], needsKey: true };
    }
    const text = answer.ok ? await firstBytes(answer) : null;
    const models = text === null ? null : modelsIn(text);
    return models === null ? null : { ...server, models, needsKey: false };
  } catch (error) {
    signal.throwIfAborted();
    // Nobody is there, or somebody who speaks another language. Both mean that no model server answers.
    if (error instanceof Error) return null;
    throw error;
  }
}

async function firstBytes(answer: Response): Promise<string | null> {
  const pieces: Uint8Array[] = [];
  let size = 0;
  for await (const piece of answer.body ?? []) {
    size += piece.length;
    if (size > MOST_BYTES) return null;
    pieces.push(piece);
  }
  return Buffer.concat(pieces).toString("utf8");
}

function modelsIn(text: string): FoundServer["models"] | null {
  const { data } = (JSON.parse(text) ?? {}) as { data?: unknown };
  if (!Array.isArray(data)) return null;
  const models = data.slice(0, MOST_MODELS).flatMap((one: unknown) => {
    const { id, max_model_len, context_length } = (one ?? {}) as { [name: string]: unknown };
    if (typeof id !== "string" || id === "" || id.length > 256) return [];
    // vLLM and a few others say how much the model can read. The rest says nothing, and then nobody knows.
    const size = [max_model_len, context_length].find(
      (value) => Number.isInteger(value) && (value as number) > 0,
    );
    return [{ id, context_window: (size as number | undefined) ?? null }];
  });
  return models;
}

/** Whether a server of this computer gives nobody a list without a key. The question has none, so nothing is given away by it. */
export async function wantsKey(baseUrl: string, signal: AbortSignal): Promise<boolean> {
  try {
    const answer = await fetch(`${baseUrl}/models`, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)]),
    });
    await answer.body?.cancel();
    return answer.status === 401 || answer.status === 403;
  } catch (error) {
    signal.throwIfAborted();
    // intentionally ignored: `whyAway` says what is wrong with a server that does not answer.
    if (error instanceof Error) return false;
    throw error;
  }
}

/** Its server answers, and the model is not among those that it has. */
export const NOT_THERE = "its server does not have it now";

/**
 * Why a server of this computer cannot take work for this model now, or null. A server that wants a key, or that has no list, is there:
 * more is not asked.
 */
export async function whyAway(
  baseUrl: string,
  modelId: string,
  signal: AbortSignal,
): Promise<string | null> {
  try {
    const answer = await fetch(`${baseUrl}/models`, {
      headers: { accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.any([signal, AbortSignal.timeout(WAIT_MS)]),
    });
    if (!answer.ok) {
      await answer.body?.cancel();
      return null;
    }
    const text = await firstBytes(answer);
    const models = text === null ? null : modelsIn(text);
    if (models === null || models.length === 0) return null;
    const has = models.some(({ id }) => id === modelId || id === `${modelId}:latest`);
    return has ? null : NOT_THERE;
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SyntaxError) return null;
    if (error instanceof Error) return "its server does not answer";
    throw error;
  }
}
