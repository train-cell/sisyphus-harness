/** Thinking goes back only behind what it was made for (plan H8, §7.3): models of today refuse it anywhere else. */
import type { AssistantMessage, Message } from "@earendil-works/pi-ai";
import { normalizeContext } from "@earendil-works/pi-ai/utils/transcript";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { SessionTrees } from "../../src/interaction/tree.ts";
import type { ContextDoor } from "../../src/loop/ports.ts";
import { anthropicCompatible } from "../../src/providers/adapter.ts";
import { boundTo, withBoundThinking } from "../../src/providers/bound.ts";
import type { Carried } from "../../src/providers/transport.ts";
import type { ProviderAdapter } from "../../src/providers/types.ts";
import { claudeServer, type Step, thinkingIn } from "../support/claude-server.ts";
import { closeRawServers, type RawServer, rawServer } from "../support/raw-server.ts";
import { read, request, testModel } from "../support/replay.ts";
import { closePlaces, closeTasks, Place, payloads, sharedKernel } from "../support/task.ts";
import { user } from "../support/worker-extras.ts";

afterEach(async () => {
  await closePlaces();
  await closeRawServers();
});
afterAll(closeTasks);

const PRICE = { inputPerMtok: 1, cachedInputPerMtok: 1, outputPerMtok: 1, asOf: "2026-03-01" };
const FAR = { modelId: "claude" };
const readA = (id: string): Step => ({ call: id, name: "read", input: { path: "note.md" } });
const DONE: Step = { say: "έτοιμο" };

function throughPlayed(server: RawServer): ProviderAdapter {
  // stands in: the kernel, which has the key and asks the real address. This one asks the played server in the place of it.
  const carrier = ({ path, body }: Carried) =>
    fetch(`${server.url}/${path}`, { method: "POST", body: body ?? "" });
  const model = { ...testModel, id: "claude", price: PRICE };
  const baseUrl = "https://api.anthropic.com";
  return anthropicCompatible({ id: "far", baseUrl, models: [model], carrier });
}

async function placeFor(more: object = {}): Promise<Place> {
  const privacy = { local_only: false, allowed_providers: ["far"] };
  const at = await Place.make({ contract: { privacy, ...more } });
  at.limits({ day: { max_cost_usd: 1_000 } });
  return at;
}

describe("thinking of a model that binds it to its conversation", () => {
  it.each([false, true])("goes back whole in one run (redacted: %s)", async (redacted) => {
    const server = await claudeServer([readA("c1"), readA("c2"), DONE], { redacted });
    const at = await placeFor();
    const { receipt } = await at.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1, 2]);
  });

  it("goes back also from the worker that goes on with the run", async () => {
    const server = await claudeServer([readA("c1"), DONE]);
    const at = await placeFor();
    // watches: the real record, whose connection ends when the tool has given its result.
    at.after.set("read", async () => {
      await at.store.close();
    });
    await expect(at.run(throughPlayed(server), FAR)).rejects.toMatchObject({ code: "ERR_CLOSED" });
    const next = await at.takeOver();
    const { receipt } = await next.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1]);
  });

  it("stays away when the conversation was made shorter, and what came after that goes back", async () => {
    const server = await claudeServer([readA("c1"), readA("c2"), readA("c3"), DONE]);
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
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1, 0, 1]);
  });

  it("stays away from a run with other instructions, and nothing of the talk is missing there", async () => {
    const first = await claudeServer([readA("c1"), DONE]);
    const at = await placeFor();
    await at.run(throughPlayed(first), FAR);
    const { project, privacy, session_id } = at.contract;
    const { system } = await sharedKernel();
    const trees = new SessionTrees(system);
    const tree = await trees.read(session_id);
    const { sessionId, history } = await trees.fork(tree, tree.last?.entry.entry_id ?? "");
    const next = await Place.make({ contract: { session_id: sessionId, project, privacy } });
    next.limits({ day: { max_cost_usd: 1_000 } });
    const second = await claudeServer([readA("c3"), DONE]);
    const { receipt } = await next.run(throughPlayed(second), {
      ...{ ...FAR, history },
      systemPrompt: "Other instructions than those of the run before.",
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(second.seen).toHaveLength(2);
    const [asked] = second.seen;
    expect(asked?.body).toContain('"id":"c1"');
    expect(asked?.body).toContain("έτοιμο");
    expect(second.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1]);
  });

  // The words of the page, and those with which their server refuses a signature that is not theirs and thinking that somebody has changed.
  it.each([
    ": this thinking block is bound to a different conversation",
    ": Invalid `signature` in `thinking` block",
    ": `thinking` or `redacted_thinking` blocks in the latest assistant message cannot be modified.",
  ])("is left out of one more request when the server refuses it all the same%s", async (says) => {
    const steps = [readA("c1"), readA("c2"), DONE];
    const server = await claudeServer(steps, { changedOnTheWay: true, says });
    const at = await placeFor();
    const { receipt, events } = await at.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).toBe("succeeded");
    // What was made before stays away for the rest of the run, and what is made now goes back.
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1, 0, 1]);
    expect(payloads(events, "retry")).toMatchObject([{ reason: "thinking_not_taken" }]);
  });

  // The marks for the cache wander to the newest message, and one word becomes a list for them.
  it("goes back whole also when each request has its marks for the cache", async () => {
    const server = await claudeServer([{ say: "ένα" }, { say: "δύο" }, { say: "τρία" }]);
    const talk = new Talk(server);
    for (const words of ["α", "β", "γ"]) await talk.ask(words);
    expect(server.seen[2]?.body).toContain("cache_control");
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1, 2]);
  });

  it("stays away when a piece stands before it that the model did not have then", async () => {
    const server = await claudeServer([{ say: "ένα" }, { say: "δύο" }, { say: "τρία" }]);
    const talk = new Talk(server);
    await talk.ask("α");
    const [, first] = talk.messages;
    // The second answer is made without the thinking of the first one, as after a refusal.
    talk.messages = [user("α"), withoutThinking(first as AssistantMessage)];
    await talk.ask("β");
    talk.messages[1] = first as AssistantMessage;
    const last = await talk.ask("γ");
    expect(last.stopReason).toBe("stop");
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 0, 1]);
  });

  it("stays away when a tool was changed in a member that has the name of a mark for the cache", async () => {
    const server = await claudeServer([{ say: "ένα" }, { say: "δύο" }, { say: "τρία" }]);
    const talk = new Talk(server);
    const sender = (type: string) => {
      const parameters = { type: "object", properties: { cache_control: { type } } };
      return [{ name: "send", description: "Sends a page", parameters }];
    };
    await talk.ask("α", sender("string"));
    expect((await talk.ask("β", sender("string"))).stopReason).toBe("stop");
    expect((await talk.ask("γ", sender("boolean"))).stopReason).toBe("stop");
    expect(server.seen.map((seen) => thinkingIn(seen).length)).toEqual([0, 1, 0]);
  });

  it("without a word about what stood before it is not sent, as in a record of an older program", async () => {
    const server = await claudeServer([DONE]);
    const adapter = throughPlayed(server);
    const thought = { type: "thinking", thinking: "", thinkingSignature: "sig-old" };
    const answer = {
      ...{
        role: "assistant",
        api: "anthropic-messages",
        provider: "endpoint:far",
        model: "claude",
      },
      content: [thought, { type: "text", text: "Από πριν." }],
      usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 },
      stopReason: "stop",
      timestamp: 0,
    };
    const messages = [user("α"), answer, user("β")] as Given["messages"];
    const model = { ...testModel, id: "claude" };
    const { message } = await read(
      adapter.stream(request("x", { model, context: normalizeContext({ messages }) })),
    );
    expect(message.stopReason).toBe("stop");
    expect(server.seen.map(thinkingIn)).toEqual([[]]);
    expect(server.seen[0]?.body).toContain("Από πριν.");
  });

  // Thinking that nobody can bind is kept, hidden thinking of another conversation is not sent, and a message that has nothing left goes out.
  it("keeps thinking that has no signature, since nobody can bind it", () => {
    const messages = [
      { role: "assistant", content: [{ type: "thinking", thinking: "σκέψη", signature: "" }] },
    ];
    expect(withBoundThinking({ messages }, []).body.messages).toEqual(messages);
  });

  it("does not send hidden thinking that this conversation did not make", () => {
    const hidden = "δεδομένα-κρυπτογραφημένα";
    const messages = [
      {
        role: "assistant",
        content: [
          { type: "redacted_thinking", data: hidden },
          { type: "text", text: "ans" },
        ],
      },
    ];
    const sent = JSON.stringify(withBoundThinking({ messages }, []).body.messages);
    expect(sent).not.toContain(hidden);
    expect(sent).toContain("ans");
  });

  it("leaves out a message that has nothing left once its thinking is left out", () => {
    const messages = [
      { role: "assistant", content: [{ type: "thinking", thinking: "σκέψη", signature: "Ζ" }] },
    ];
    expect(withBoundThinking({ messages }, []).body.messages).toEqual([]);
  });

  it("does not send thinking behind a message of another speaker that has the same words", () => {
    const before = withBoundThinking(
      { messages: [{ role: "user", content: "x" }] },
      [],
    ).stoodBefore;
    const conversation = [
      {
        role: "assistant",
        content: [
          { type: "thinking", thinking: "σκέψη", thinkingSignature: "S", stoodBefore: before },
          { type: "text", text: "ans" },
        ],
      },
    ] as unknown as Message[];
    const asked = withBoundThinking(
      {
        messages: [
          { role: "assistant", content: "x" },
          {
            role: "assistant",
            content: [
              { type: "thinking", thinking: "σκέψη", signature: "S" },
              { type: "text", text: "ans" },
            ],
          },
        ],
      },
      conversation,
    );
    const sent = JSON.stringify(asked.body.messages);
    expect(sent).not.toContain("σκέψη");
    expect(sent).toContain("ans");
  });

  it("does not repeat a refusal of thinking that had nothing new to leave out", async () => {
    const refusal = JSON.stringify({
      type: "error",
      error: { type: "invalid_request_error", message: "Invalid `signature` in `thinking` block" },
    });
    const server = await rawServer({
      status: 400,
      headers: { "content-type": "application/json" },
      body: refusal,
    });
    const at = await placeFor();
    const { receipt } = await at.run(throughPlayed(server), FAR);
    expect(receipt.terminal_state).not.toBe("succeeded");
    expect(server.seen).toHaveLength(1);
  });

  it("does not leave out thinking and ask again when no shared try is left", async () => {
    const server = await claudeServer([readA("c1"), DONE], { changedOnTheWay: true });
    const at = await placeFor();
    const settings = { sharedRetries: 0 };
    const { receipt } = await at.run(throughPlayed(server), { ...FAR, settings });
    expect(receipt.terminal_state).not.toBe("succeeded");
    expect(server.seen).toHaveLength(2);
  });
});

const withoutThinking = (message: AssistantMessage): AssistantMessage => ({
  ...message,
  content: message.content.filter(({ type }) => type !== "thinking"),
});

type Given = Parameters<typeof normalizeContext>[0];

/** A conversation as the loop leads it, one request after another, with the prefix in the cache. */
class Talk {
  messages: Message[] = [];
  readonly #adapter: ProviderAdapter;

  constructor(server: RawServer) {
    this.#adapter = throughPlayed(server);
  }

  async ask(words: string, tools?: Given["tools"]): Promise<AssistantMessage> {
    this.messages.push(user(words));
    const given: Given = { systemPrompt: "Σύντομα.", messages: this.messages };
    const context = normalizeContext(tools === undefined ? given : { ...given, tools });
    const model = { ...testModel, id: "claude" };
    const attempt = this.#adapter.stream(request("x", { model, context, cache: true }));
    const { message } = await read(attempt);
    const kept = boundTo(message, attempt.stoodBefore());
    this.messages.push(kept);
    return kept;
  }
}
