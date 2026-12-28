/** Closed thinking of `/v1/responses` goes back only behind what it was made for, and never to another model or provider (plan H8, §7.3). */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import type { ContextDoor } from "../../src/loop/ports.ts";
import { anthropicCompatible, openAiResponses } from "../../src/providers/adapter.ts";
import { boundTo } from "../../src/providers/bound.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { closeRawServers, type RawServer, rawServer } from "../support/raw-server.ts";
import { read, request, testModel } from "../support/replay.ts";
import {
  added,
  begun,
  bodyOf,
  done,
  over,
  reasoningIn,
  responsesServer,
  responsesSse,
  type Step,
  thought,
  words,
} from "../support/responses-server.ts";
import { closePlaces, closeTasks, Place, payloads } from "../support/task.ts";
import { user } from "../support/worker-extras.ts";

afterEach(async () => {
  await closePlaces();
  await closeRawServers();
});
afterAll(closeTasks);

const PRICE = { inputPerMtok: 1, cachedInputPerMtok: 1, outputPerMtok: 1, asOf: "2026-03-01" };
const EFFORTS = ["none", "low", "medium", "high"] as const;
const FAR = { modelId: "deep", settings: { effort: "medium" as const } };
const reads = (...calls: string[]): Step => ({ calls });
const DONE: Step = { say: "έτοιμο" };

function throughPlayed(server: RawServer, id = "far", modelId = "deep"): ProviderAdapter {
  // stands in: the kernel, which has the key and asks the real address. This one asks the played server in the place of it.
  const carrier = ({ path, body }: Carried) =>
    fetch(`${server.url}/${path}`, { method: "POST", body: body ?? "" });
  const model = { ...testModel, id: modelId, price: PRICE, efforts: EFFORTS };
  return openAiResponses({ id, baseUrl: "https://api.openai.com/v1", models: [model], carrier });
}

async function placeFor(): Promise<Place> {
  const privacy = { local_only: false, allowed_providers: ["far"] };
  const at = await Place.make({ contract: { privacy } });
  at.limits({ day: { max_cost_usd: 1_000 } });
  return at;
}
const thinkingOf = (server: RawServer) => server.seen.map((seen) => reasoningIn(seen).length);

describe("closed thinking", () => {
  it.each([false, true])(
    "goes back whole in one run (it thinks twice: %s)",
    async (thinksTwice) => {
      const server = await responsesServer([reads("c1", "c2"), reads("c3"), DONE], { thinksTwice });
      const at = await placeFor();
      const { receipt, answer } = await at.run(throughPlayed(server), FAR);
      expect([receipt.terminal_state, answer]).toEqual(["succeeded", "έτοιμο"]);
      expect(thinkingOf(server)).toEqual(thinksTwice ? [0, 2, 4] : [0, 1, 2]);
      const last = server.seen.at(-1);
      if (last === undefined) throw new Error("nothing was sent");
      // It stands before the words and the calls of its answer, and the words keep their ID and their phase.
      const kinds = bodyOf(last).input.map(({ type, role }) => type ?? role);
      const [first, second] = thinksTwice ? [["reasoning"], ["reasoning"]] : [[], []];
      expect(kinds).toEqual([
        ...["system", "user", "reasoning", "message", ...first, "function_call", "function_call"],
        ...["function_call_output", "function_call_output"],
        ...["reasoning", "message", ...second, "function_call", "function_call_output"],
      ]);
      const said = bodyOf(last).input.filter(({ type }) => type === "message");
      expect(said).toMatchObject([
        { id: "msg_1", phase: "commentary" },
        { id: "msg_2", phase: "commentary" },
      ]);
      for (const one of server.seen) {
        expect(bodyOf(one).store).toBe(false);
        expect(bodyOf(one).include).toEqual(["reasoning.encrypted_content"]);
      }
    },
  );

  it("goes back also from the worker that goes on with the run", async () => {
    const server = await responsesServer([reads("c1"), DONE]);
    const at = await placeFor();
    // watches: the real record, whose connection ends when the tool has given its result.
    at.after.set("read", async () => {
      await at.store.close();
    });
    await expect(at.run(throughPlayed(server), FAR)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    const next = await at.takeOver();
    const { receipt } = await next.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(thinkingOf(server)).toEqual([0, 1]);
  });

  it("stays away when the conversation was made shorter, and what came after that goes back", async () => {
    const server = await responsesServer([reads("c1"), reads("c2"), reads("c3"), DONE]);
    const at = await placeFor();
    let kept: ReturnType<typeof user> | null = null;
    // stands in: the compaction of `packages/context`. It leaves the first call out and keeps what came after it, once.
    const context: ContextDoor = async ({ messages }) => {
      if (server.seen.length !== 2) return null;
      const [system] = messages;
      const from = messages.findLastIndex(({ role }) => role === "assistant");
      kept = user("Σύνοψη");
      return system === undefined ? null : [system, kept, ...messages.slice(from)];
    };
    const { receipt } = await at.run(throughPlayed(server), { ...FAR, context });
    expect(kept).not.toBeNull();
    expect(receipt.terminal_state).toBe("succeeded");
    expect(thinkingOf(server)).toEqual([0, 1, 0, 1]);
  });

  it("is left out of one more request when the server refuses it all the same", async () => {
    const server = await responsesServer([reads("c1"), reads("c2"), DONE], {
      changedOnTheWay: true,
    });
    const at = await placeFor();
    const { receipt, events } = await at.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    // What was made before stays away for the rest of the run, and what is made now goes back.
    expect(thinkingOf(server)).toEqual([0, 1, 0, 1]);
    expect(payloads(events, "retry")).toMatchObject([{ reason: "thinking_not_taken" }]);
  });
});

/** A conversation as the loop leads it, one request after another. */
class Talk {
  messages: Message[] = [];

  async ask(adapter: ProviderAdapter, words: string, modelId = "deep"): Promise<AssistantMessage> {
    this.messages.push(user(words));
    const system: Message = { role: "system", content: "Σύντομα.", timestamp: 0 };
    const context = normalizeContext({ messages: [system, ...this.messages] });
    const model = { ...testModel, id: modelId, efforts: EFFORTS };
    const attempt = adapter.stream(request("x", { model, context, effort: "low" }));
    const { message } = await read(attempt);
    expect(message.errorMessage).toBeUndefined();
    const kept = boundTo(message, attempt.stoodBefore());
    this.messages.push(kept);
    return kept;
  }
}
const SAYS: Step[] = [{ say: "ένα" }, { say: "δύο" }, { say: "τρία" }];

describe("the thinking of one model", () => {
  it("goes to no other model, to no other provider and into no other form", async () => {
    const [own, other, far] = [
      await responsesServer(SAYS),
      await responsesServer(SAYS),
      await responsesServer(SAYS),
    ];
    const talk = new Talk();
    const first = await talk.ask(throughPlayed(own), "α");
    const signature = first.content.flatMap((part) =>
      part.type === "thinking" ? [part.thinkingSignature ?? ""] : [],
    );
    const [closed] = signature.map((one) => JSON.parse(one).encrypted_content as string);
    expect(closed).toMatch(/^gAAAA/);
    await talk.ask(throughPlayed(other, "far", "wide"), "β", "wide");
    await talk.ask(throughPlayed(far, "elsewhere"), "γ");
    const claude = await rawServer({ status: 400, body: "{}" });
    const context = normalizeContext({ messages: talk.messages });
    const carrier = ({ body }: Carried) => fetch(claude.url, { method: "POST", body: body ?? "" });
    const anthropic = anthropicCompatible({
      ...{ id: "far", baseUrl: "https://api.anthropic.com", models: [testModel], carrier },
    });
    await read(anthropic.stream(request("x", { context })));
    for (const server of [other, far, claude]) {
      const [seen] = server.seen;
      expect(seen?.body).toContain("ένα");
      expect(seen?.body).not.toContain(closed);
      expect(seen?.body).not.toContain('encrypted_content":');
    }
    // The model that has thought it gets it back, also after the others have spoken.
    const again = new Talk();
    again.messages = [...talk.messages.slice(0, 2)];
    await again.ask(throughPlayed(own), "δ");
    expect(thinkingOf(own)).toEqual([0, 1]);
  });

  it("stays away when a piece stands before it that the model did not have then", async () => {
    const server = await responsesServer(SAYS);
    const adapter = throughPlayed(server);
    const talk = new Talk();
    await talk.ask(adapter, "α");
    const first = talk.messages[1] as AssistantMessage;
    const content = first.content.filter(({ type }) => type !== "thinking");
    // The second answer is made without the thinking of the first one, as after a refusal.
    talk.messages = [user("α"), { ...first, content }];
    await talk.ask(adapter, "β");
    talk.messages[1] = first;
    await talk.ask(adapter, "γ");
    expect(thinkingOf(server)).toEqual([0, 0, 1]);
  });

  it("without a word about what stood before it is not sent, as in a record of an older program", async () => {
    const server = await responsesServer(SAYS);
    const adapter = throughPlayed(server);
    const talk = new Talk();
    await talk.ask(adapter, "α");
    const first = talk.messages[1] as AssistantMessage;
    const content = first.content.map((part) =>
      part.type === "thinking" ? { ...part, stoodBefore: undefined } : part,
    ) as AssistantMessage["content"];
    talk.messages[1] = { ...first, content };
    await talk.ask(adapter, "β");
    expect(thinkingOf(server)).toEqual([0, 0]);
    expect(server.seen[1]?.body).toContain("ένα");
  });
});

describe("what cannot go back", () => {
  /** Two questions to a server that answers the first one with these events. */
  const second = async (...events: Parameters<typeof responsesSse>[0]) => {
    const server = await rawServer(
      { body: responsesSse([begun, ...events]) },
      { body: responsesSse([begun, ...words(0, "ναι"), over("completed")]) },
    );
    const adapter = throughPlayed(server);
    const talk = new Talk();
    await talk.ask(adapter, "α");
    await talk.ask(adapter, "β");
    const [, seen] = server.seen;
    if (seen === undefined) throw new Error("nothing was sent");
    return bodyOf(seen).input;
  };

  it("is thinking with nothing behind it, which the provider refuses", async () => {
    const cut = over("incomplete", { incomplete_details: { reason: "max_output_tokens" } });
    const input = await second(...thought(0, "rs_1", "gAAAA"), cut);
    expect(input.map(({ role }) => role)).toEqual(["system", "user", "user"]);
  });

  it("is thinking that the server did not close, with the readable words that it gave instead", async () => {
    const open = { type: "reasoning", id: "rs_1", summary: [] };
    const content = [{ type: "reasoning_text", text: "μυστική σκέψη" }];
    const input = await second(
      added(0, open),
      done(0, { ...open, content }),
      ...words(1, "ένα", "output_text", { id: "msg_real" }),
      over("completed"),
    );
    expect(JSON.stringify(input)).not.toMatch(/reasoning|μυστική/);
    // Its ID would make the provider look for the thinking that led to it.
    expect(input).toMatchObject([{}, {}, { type: "message", role: "assistant" }, {}]);
    expect(input[2]?.id).toMatch(/^msg_said_\d+$/);
  });

  it("is a piece that could go, when another one of the same answer cannot", async () => {
    const input = await second(
      ...thought(0, "rs_1", "gAAAA"),
      ...words(1, "ένα", "output_text", { id: "msg_real" }),
      ...thought(2, "rs_2", null),
      ...words(3, "δύο", "output_text", { id: "msg_next" }),
      over("completed"),
    );
    expect(input.filter(({ type }) => type === "reasoning")).toEqual([]);
    const said = input.filter(({ role }) => role === "assistant");
    expect(said.map(({ content }) => JSON.stringify(content))).toEqual([
      expect.stringContaining("ένα"),
      expect.stringContaining("δύο"),
    ]);
    for (const { id } of said) expect(id).toMatch(/^msg_said_\d+$/);
  });

  it("is any other member of a piece", async () => {
    const item = { type: "reasoning", id: "rs_1", summary: [], encrypted_content: "gAAAA" };
    const content = [{ type: "reasoning_text", text: "μυστική σκέψη" }];
    const input = await second(
      added(0, item),
      done(0, { ...item, content, status: "completed", something_new: "x" }),
      ...words(1, "ένα"),
      over("completed"),
    );
    expect(input[2]).toEqual(item);
  });
});
