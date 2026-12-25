/** The one hook that we added to the vendored loop: it refuses all tool calls of a response (CHANGES.md, change 3). */
import {
  type AssistantMessage,
  createAssistantMessageEventStream,
  type Message,
  type Model,
} from "@earendil-works/pi-ai";
import {
  type AgentEvent,
  type AgentLoopConfig,
  type AgentMessage,
  type AgentTool,
  runAgentLoop,
} from "@harness/pi-agent";
import { describe, expect, it } from "vitest";

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 };
const model: Model<"openai-completions"> = {
  id: "m",
  name: "m",
  api: "openai-completions",
  provider: "p",
  baseUrl: "http://127.0.0.1:1",
  reasoning: false,
  input: ["text"],
  cost,
  contextWindow: 8192,
  maxTokens: 2048,
};

function answer(
  content: AssistantMessage["content"],
  stopReason: "toolUse" | "stop" | "length",
): AssistantMessage {
  return {
    role: "assistant",
    content,
    api: model.api,
    provider: model.provider,
    model: model.id,
    usage: {
      input: 0,
      output: 0,
      cacheRead: 0,
      cacheWrite: 0,
      totalTokens: 0,
      cost: { ...cost, total: 0 },
    },
    stopReason,
    timestamp: 1,
  };
}

const call = (id: string, name: string) => ({
  type: "toolCall" as const,
  id,
  name,
  arguments: { value: "Γεια" },
});

/** Plays the answers against one tool "good", and returns what ran, the events and the messages. */
async function play(answers: AssistantMessage[], config: Partial<AgentLoopConfig>) {
  const ran: string[] = [];
  // stands in: any tool, for the loop of the library that is tested here without ours.
  const good: AgentTool = {
    name: "good",
    label: "good",
    description: "a tool",
    parameters: { type: "object", properties: { value: { type: "string" } } },
    execute: async (id) => {
      ran.push(id);
      return { content: [{ type: "text", text: "ok" }], details: null };
    },
  };
  const events: AgentEvent[] = [];
  const left = [...answers];
  const messages = await runAgentLoop(
    [{ role: "user", content: "ξεκίνα", timestamp: 1 }],
    { messages: [], tools: [good] },
    { model, convertToLlm: (list: AgentMessage[]) => list as Message[], ...config },
    (event) => {
      events.push(event);
    },
    undefined,
    () => {
      const message = left.shift();
      if (message === undefined) throw new Error("no answer left");
      const stream = createAssistantMessageEventStream();
      const reason = message.stopReason as "toolUse" | "stop" | "length";
      stream.push({ type: "done", reason, message });
      return stream;
    },
  );
  const results = messages.flatMap((message) =>
    message.role === "toolResult"
      ? [{ id: message.toolCallId, isError: message.isError, content: message.content }]
      : [],
  );
  return { ran, events, results };
}

describe("refuseToolCalls", () => {
  it("runs nothing of a refused batch, calls no other hook, and answers each call", async () => {
    const hooks: string[] = [];
    const played = await play(
      [
        answer([call("c1", "good"), call("c2", "missing"), call("c3", "good")], "toolUse"),
        answer([], "stop"),
      ],
      {
        refuseToolCalls: () => (toolCall) => `${toolCall.id}: άκυρο`,
        beforeToolCall: async () => {
          hooks.push("before");
          return undefined;
        },
        afterToolCall: async () => {
          hooks.push("after");
          return undefined;
        },
        missingToolError: () => {
          hooks.push("missing");
          return undefined;
        },
      },
    );
    expect(played.ran).toEqual([]);
    expect(hooks).toEqual([]);
    expect(played.results).toEqual(
      ["c1", "c2", "c3"].map((id) => ({
        id,
        isError: true,
        content: [{ type: "text", text: `${id}: άκυρο` }],
      })),
    );
    expect(played.events.filter((event) => event.type === "tool_execution_start")).toHaveLength(3);
    expect(played.events.filter((event) => event.type === "tool_execution_end")).toHaveLength(3);
  });

  it("runs the batch when the hook refuses nothing, and is not asked without tool calls", async () => {
    const asked: string[] = [];
    const played = await play(
      [answer([call("c1", "good")], "toolUse"), answer([{ type: "text", text: "τέλος" }], "stop")],
      {
        refuseToolCalls: (message) => {
          asked.push(message.stopReason);
          return undefined;
        },
      },
    );
    expect(played.ran).toEqual(["c1"]);
    expect(asked).toEqual(["toolUse"]);
  });

  it("keeps the refusal of a response that the length limit cut, also when the hook refuses nothing", async () => {
    const played = await play([answer([call("c1", "good")], "length"), answer([], "stop")], {
      refuseToolCalls: () => undefined,
    });
    expect(played.ran).toEqual([]);
    expect(JSON.stringify(played.results)).toContain("output token limit");
  });
});
