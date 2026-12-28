import type {
  AssistantMessageEvent,
  Message,
  Model,
  TranscriptContext,
} from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { type Cassette, parseCassette } from "../src/replay/cassette.ts";

export const testModel: Model<"openai-completions"> = {
  id: "replay-model",
  name: "Replay model (test)",
  api: "openai-completions",
  provider: "replay",
  baseUrl: "http://127.0.0.1:1/v1",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 128_000,
  maxTokens: 4_096,
};

export const responsesModel: Model<"openai-responses"> = {
  ...testModel,
  api: "openai-responses",
  // What Pi would take from the environment or from the name of a provider is said here.
  compat: { supportsDeveloperRole: false },
};

export const anthropicModel: Model<"anthropic-messages"> = {
  id: "replay-model",
  name: "Replay model (test)",
  api: "anthropic-messages",
  provider: "replay",
  baseUrl: "http://127.0.0.1:1",
  input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
  reasoning: false,
  contextWindow: 128_000,
  maxTokens: 4_096,
};

export function cassetteOf(turns: unknown[], name = "test"): Cassette {
  return parseCassette({
    cassette_version: 1,
    name,
    model: { id: "replay-model", provider: "replay" },
    turns,
  });
}

export function userContext(
  text: string,
  systemPrompt = "Απάντησε στα ελληνικά.",
): TranscriptContext {
  const messages: Message[] = [{ role: "user", content: text, timestamp: 1 }];
  return normalizeContext({ systemPrompt, messages });
}

export async function collect(
  stream: AsyncIterable<AssistantMessageEvent>,
): Promise<AssistantMessageEvent[]> {
  const events: AssistantMessageEvent[] = [];
  for await (const event of stream) events.push(event);
  return events;
}

export function lastOf(events: AssistantMessageEvent[]): AssistantMessageEvent {
  const last = events[events.length - 1];
  if (last === undefined) throw new Error("the stream gave no event");
  return last;
}
