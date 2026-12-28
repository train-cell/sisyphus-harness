/** Adapters over the replay server: the real adapter code and real HTTP, with scripted answers instead of a model. */
import type { AssistantMessage, AssistantMessageEvent, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import {
  type Cassette,
  parseCassette,
  type ReplayServer,
  type ReplayServerOptions,
  startReplayServer,
} from "@harness/testkit";
import {
  type AdapterOptions,
  anthropicCompatible,
  openAiCompatible,
  openAiResponses,
} from "../../src/providers/adapter.ts";
import type { FetchFunction } from "../../src/providers/transport.ts";
import type {
  ModelAttempt,
  ModelInfo,
  ModelRequest,
  ProviderAdapter,
} from "../../src/providers/types.ts";

export const DIALECTS = ["openai", "openai-responses", "anthropic"] as const;
export type TestDialect = (typeof DIALECTS)[number];

export const testModel: ModelInfo = {
  id: "replay-model",
  contextWindow: 128_000,
  maxOutputTokens: 4_096,
  price: null,
};

export const text = (value: string, delay_ms = 0) => ({ type: "text", text: value, delay_ms });
export const call = (id: string, name: string) => ({ type: "tool_call", id, name });
export const args = (value: unknown) => ({
  type: "tool_args",
  text: typeof value === "string" ? value : JSON.stringify(value),
});
export const says = (...chunks: unknown[]) => ({ chunks, finish: "stop" });
export const calls = (...chunks: unknown[]) => ({ chunks, finish: "tool_use" });

export function cassetteOf(turns: unknown[], name = "test"): Cassette {
  return parseCassette({
    cassette_version: 1,
    name,
    model: { id: "replay-model", provider: "replay" },
    turns,
  });
}

export function adapterFor(
  dialect: TestDialect,
  url: string,
  options: Partial<AdapterOptions> = {},
): ProviderAdapter {
  const common = { id: "local-replay", models: [testModel], ...options };
  if (dialect === "anthropic") return anthropicCompatible({ baseUrl: url, ...common });
  const make = dialect === "openai" ? openAiCompatible : openAiResponses;
  return make({ baseUrl: `${url}/v1`, ...common });
}

export interface Replay {
  readonly server: ReplayServer;
  readonly adapter: ProviderAdapter;
  /** The bodies of the model requests, exactly as they were sent. */
  readonly bodies: string[];
}

const open: ReplayServer[] = [];

/** Waits are skipped: a cassette or a `retry-after` never makes a test slow. */
export const noWait = async (_ms: number, signal: AbortSignal | undefined): Promise<void> => {
  signal?.throwIfAborted();
};

export async function replay(
  dialect: TestDialect,
  turns: unknown[],
  options: Partial<AdapterOptions> = {},
  server: ReplayServerOptions = { sleep: noWait },
): Promise<Replay> {
  const running = await startReplayServer(cassetteOf(turns), server);
  open.push(running);
  const bodies: string[] = [];
  // watches: what is sent to the server over the real connection.
  const watched: FetchFunction = (input, init) => {
    if (typeof init?.body === "string") bodies.push(init.body);
    return (options.fetch ?? fetch)(input, init);
  };
  const adapter = adapterFor(dialect, running.url, { ...options, fetch: watched });
  return { server: running, adapter, bodies };
}

export const isOpen = (server: ReplayServer): boolean => open.includes(server);

export async function closeReplays(): Promise<void> {
  for (const server of open.splice(0)) await server.close();
}

// stands in: the budget of a run, which says yes here, for tests of one request without a run.
export function request(content: string, extra: Partial<ModelRequest> = {}): ModelRequest {
  const messages: Message[] = [{ role: "user", content, timestamp: 1 }];
  return {
    model: testModel,
    context: normalizeContext({ systemPrompt: "Απάντησε στα ελληνικά.", messages }),
    signal: new AbortController().signal,
    maxOutputTokens: 1_000,
    cache: false,
    admit: async () => ({ chargeId: "charge-of-the-test", maxOutputTokens: 1_000 }),
    ...extra,
  };
}

/** Reads an attempt to its end. */
export async function read(
  attempt: ModelAttempt,
): Promise<{ events: AssistantMessageEvent[]; message: AssistantMessage }> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of attempt.events) events.push(event);
  return { events, message: await attempt.events.result() };
}
