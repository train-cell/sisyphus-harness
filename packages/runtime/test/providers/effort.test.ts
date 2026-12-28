/** How much a model works on an answer (plan §8.1): sent only to a model of which somebody has said which levels it takes. */
import { afterEach, describe, expect, it } from "vitest";
import { anthropicCompatible, openAiCompatible } from "../../src/providers/adapter.ts";
import { effortFor } from "../../src/providers/effort.ts";
import type { Effort, ModelInfo } from "../../src/providers/types.ts";
import {
  anthropicSse,
  closeRawServers,
  openaiSse,
  type RawServer,
  rawServer,
} from "../support/raw-server.ts";
import { read, request, testModel } from "../support/replay.ts";

afterEach(closeRawServers);

const FIVE = ["low", "medium", "high", "xhigh", "max"] as const;
type Sent = { readonly messages: { role: string }[]; readonly [name: string]: unknown };
const sentTo = (server: RawServer): Sent => JSON.parse(server.seen.at(-1)?.body ?? "null");

const ANSWER = anthropicSse([
  { type: "message_start", message: { id: "m", role: "assistant", content: [], usage: {} } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ναι" } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
] as { type: string }[]);

async function asked(
  form: "openai" | "anthropic",
  efforts: readonly (Effort | "none")[] | undefined,
  effort: Effort | "none" | undefined,
): Promise<Sent> {
  const model: ModelInfo = { ...testModel, ...(efforts === undefined ? {} : { efforts }) };
  const body = form === "openai" ? openaiSse([{ content: "ναι" }], "stop") : ANSWER;
  const server = await rawServer({ body });
  const options = { id: "here", models: [model] };
  const adapter =
    form === "openai"
      ? openAiCompatible({ ...options, baseUrl: `${server.url}/v1` })
      : anthropicCompatible({ ...options, baseUrl: server.url });
  const { message } = await read(
    adapter.stream(request("x", { model, ...(effort === undefined ? {} : { effort }) })),
  );
  expect(message.stopReason).toBe("stop");
  return sentTo(server);
}

describe("the effort of a model", () => {
  it.each(FIVE)("%s goes out in the form of each server", async (level) => {
    const open = await asked("openai", FIVE, level);
    expect(open.reasoning_effort).toBe(level);
    // Servers of this computer read no other name for it.
    expect(open.messages[0]?.role).toBe("system");
    const theirs = await asked("anthropic", FIVE, level);
    expect(theirs.output_config).toEqual({ effort: level });
    expect(theirs.thinking).toMatchObject({ type: "adaptive" });
  });

  it("is not sent to a model of which nobody has said that it takes one", async () => {
    for (const form of ["openai", "anthropic"] as const) {
      const sent = await asked(form, undefined, "high");
      for (const name of ["reasoning_effort", "output_config", "thinking"])
        expect(sent, `${form} ${name}`).not.toHaveProperty(name);
    }
  });

  // OpenAI takes tools at this address only with `none`, from GPT-5.4 on.
  it("none is a word that is sent, and no silence", async () => {
    expect((await asked("openai", ["none"], "none")).reasoning_effort).toBe("none");
    expect((await asked("openai", ["none", "high"], "high")).reasoning_effort).toBe("high");
  });

  it("is the nearest that the model takes, and rather less than more", () => {
    const rows: [readonly (Effort | "none")[] | undefined, Effort, Effort | "none" | undefined][] =
      [
        [undefined, "high", undefined],
        [[], "high", undefined],
        [FIVE, "xhigh", "xhigh"],
        [["low", "medium", "high"], "max", "high"],
        [["high", "low"], "medium", "low"],
        [["high", "max"], "low", "high"],
        // To think less is one thing, and not to think at all another.
        [["none", "medium"], "low", "medium"],
        [["none"], "max", "none"],
      ];
    for (const [efforts, wanted, found] of rows)
      expect(effortFor(efforts, wanted), JSON.stringify([efforts, wanted])).toBe(found);
  });
});
