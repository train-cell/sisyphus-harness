/**
 * The bodies of the two forms that were there before `/v1/responses`, byte by byte. `old-forms.json` was written by the code of the commit
 * 441522aec, before the third form was built into the same files. A body that has to change on purpose is changed there too, and its
 * difference shows what every provider with that form gets from now on.
 */
import { readFileSync } from "node:fs";
import type { AssistantMessage, Message, Tool } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { describe, expect, it } from "vitest";
import { anthropicCompatible, openAiCompatible } from "../../src/providers/adapter.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ModelInfo, ModelRequest } from "../../src/providers/types.ts";
import { read, request, testModel } from "../support/replay.ts";

const PICTURE = { type: "image" as const, data: "iVBORw0KGgo=", mimeType: "image/png" };
const TOOLS = [
  {
    name: "read",
    description: "Reads a file",
    parameters: { type: "object", properties: { path: { type: "string" } }, required: ["path"] },
  },
  { name: "write", description: "Γράφει", parameters: { type: "object", properties: {} } },
] as unknown as Tool[];

const cost = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 };
const usage = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost };
const answer = (
  api: string,
  model: string,
  content: AssistantMessage["content"],
  stopReason: AssistantMessage["stopReason"],
): Message => {
  const from = { api: api as AssistantMessage["api"], provider: "endpoint:far", model };
  return { role: "assistant", content, ...from, usage, stopReason, timestamp: 1 };
};
const result = (toolCallId: string, content: Extract<Message, { role: "toolResult" }>["content"]) =>
  ({
    ...{ role: "toolResult", toolCallId, toolName: "read", content },
    ...{ isError: false, timestamp: 1 },
  }) as Message;

/** All that a conversation can have: thinking of this model and of another, two calls at once, a picture in a result, an answer that was cut. */
const talk = (api: string): Message[] => [
  { role: "user", content: "Διάβασε το note.md «τώρα» 🙂", timestamp: 1 },
  answer(
    api,
    "m",
    [
      { type: "thinking", thinking: "σκέψη", thinkingSignature: "sig-1" },
      { type: "text", text: "Κοιτάζω.", textSignature: "msg_1" },
      ...["c1", "c2"].map((id, at) => ({
        ...{ type: "toolCall" as const, id, name: "read", arguments: { path: `${at}.md` } },
        thoughtSignature: `call-sig-${at}`,
      })),
    ],
    "toolUse",
  ),
  result("c1", [{ type: "text", text: "ένα" }]),
  result("c2", [{ type: "text", text: "δύο" }, PICTURE]),
  answer(api, "other", [{ type: "thinking", thinking: "άλλη", thinkingSignature: "x" }], "stop"),
  { role: "user", content: [{ type: "text", text: "Συνέχισε" }, PICTURE], timestamp: 1 },
  answer(api, "m", [{ type: "text", text: "Μισή απάν" }], "length"),
  { role: "user", content: "Πιο μικρή.", timestamp: 1 },
];

const EFFORTS = ["none", "low", "high"] as const;
type Case = readonly [
  name: string,
  form: "openai" | "anthropic",
  baseUrl: string,
  model: Partial<ModelInfo>,
  asked: Partial<ModelRequest>,
];
const CACHED = { cache: true, sessionId: "s-1" };
const CASES: readonly Case[] = [
  ["openai plain", "openai", "http://127.0.0.1:9/v1", {}, {}],
  ["openai cached", "openai", "https://api.openai.com/v1", { efforts: EFFORTS }, CACHED],
  [
    "openai none",
    "openai",
    "https://api.openai.com/v1",
    { efforts: EFFORTS },
    { effort: "none", ...CACHED },
  ],
  [
    "openai high with pictures",
    "openai",
    "https://mine.openai.azure.com/openai/v1",
    { efforts: EFFORTS, mostTokensPerPicture: 1_600 },
    { effort: "high" },
  ],
  ["gemini", "openai", "https://generativelanguage.googleapis.com/v1beta/openai", {}, CACHED],
  ["openrouter", "openai", "https://openrouter.ai/api/v1", {}, CACHED],
  ["anthropic plain", "anthropic", "http://127.0.0.1:9", {}, {}],
  [
    "anthropic high with pictures",
    "anthropic",
    "https://api.anthropic.com",
    { efforts: ["low", "high"], mostTokensPerPicture: 1_600 },
    { effort: "high", ...CACHED },
  ],
];

async function bodyOf([, form, baseUrl, more, asked]: Case): Promise<string> {
  const sent: (string | null)[] = [];
  // stands in: the kernel, which sends the body on. What this test asks is only what is given to it.
  const carrier = async ({ body }: Carried) => {
    sent.push(body);
    return new Response("{}", { status: 500 });
  };
  const model: ModelInfo = { ...testModel, id: "m", ...more };
  const options = { id: "far", baseUrl, models: [model], carrier };
  const adapter = form === "openai" ? openAiCompatible(options) : anthropicCompatible(options);
  const context = normalizeContext({
    systemPrompt: "Απάντησε στα ελληνικά.",
    messages: talk(form === "openai" ? "openai-completions" : "anthropic-messages"),
    tools: TOOLS,
  });
  await read(adapter.stream(request("", { model, context, ...asked })));
  expect(sent).toHaveLength(1);
  return sent[0] ?? "";
}

const before: Readonly<Record<string, string>> = JSON.parse(
  readFileSync(new URL("old-forms.json", import.meta.url), "utf8"),
);

describe("a body of the two old forms", () => {
  it.each(CASES)("%s: is the same as before the third form came", async (...one) => {
    expect(await bodyOf(one)).toBe(before[one[0]]);
  });

  it("is written down for each case, and for no other", () => {
    expect(Object.keys(before)).toEqual(CASES.map(([name]) => name));
  });
});
