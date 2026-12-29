/**
 * Fifty turns through the real runtime, the real tools and the replay server (card M1.4, plan 7.3): every request begins with the
 * same bytes until a compaction. The date, git and file news change all the time, and they are messages.
 */
import { createHash } from "node:crypto";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { closeKernelWorlds } from "../../tools/test/support/kernel-world.ts";
import { realRun } from "../../tools/test/support/real-run.ts";
import { compact } from "../src/compaction/compact.ts";
import { readStateMessage } from "../src/compaction/state-message.ts";
import { Conversation } from "../src/conversation.ts";
import type { ContextMessage } from "../src/messages.ts";
import { type Moment, Notices, withNotices } from "../src/prefix/notices.ts";
import { buildPrefix, type PrefixSource, type StablePrefix } from "../src/prefix/prefix.ts";
import { testKernel } from "./support/kernel.ts";
import { model, usage, work } from "./support/session.ts";

afterEach(closeReplays);
// It removes every home, so it comes last: this hook is the first one here, and the last one that runs.
afterAll(closeKernelWorlds);
/** Where the compactions are kept. Each run has a kernel of its own. */
const kernel = testKernel();

const TURNS = 50;
const source: PrefixSource = {
  version: "policy-3.1",
  system: "Είσαι βοηθός. Answer in the language of the user.",
  projectFiles: [{ path: "AGENTS.md", text: "Τα ποσά μένουν σε ακέραια λεπτά." }],
};

/** Another day, another state of git and another file after each turn with a tool. After the last answer nothing is new. */
function news() {
  let asked = 0;
  return async (): Promise<Moment> => {
    if (asked === TURNS - 1) return {};
    asked += 1;
    return {
      date: `2026-12-${String((asked % 28) + 1).padStart(2, "0")}`,
      git: { branch: "main", head: String(asked % 10).repeat(40), changed: [`f${asked}.md`] },
      ...(asked % 7 === 0 ? { changedFiles: [`σημείωση ${asked}.md`] } : {}),
    };
  };
}

/**
 * The conversation of a request: `messages` in the two forms of chat, `input` at `/v1/responses`, where the prompt is an item of its own too.
 */
const conversationOf = (request: Record<string, unknown>): { role: string; content: unknown }[] =>
  (request.messages ?? request.input ?? []) as { role: string; content: unknown }[];

/** The bytes of a request before its first message of the conversation: tools, and the prompt in each dialect. */
function headOf(body: string): string {
  const request = JSON.parse(body) as Record<string, unknown>;
  const prompt =
    request.system ??
    conversationOf(request).find(({ role }) => role === "system" || role === "developer")?.content;
  return createHash("sha256")
    .update(JSON.stringify([request.tools, prompt]))
    .digest("hex");
}

/** The messages of a request, without the marks of a cache, which go along with the end of the conversation. */
const saidIn = (body: string): unknown[] =>
  conversationOf(JSON.parse(body, (name, value) => (name === "cache_control" ? undefined : value)));

const turns = Array.from({ length: TURNS - 1 }, (_, at) =>
  calls(
    text(`Βήμα ${at}`),
    call(`c${at}`, at % 5 === 4 ? "write" : "read"),
    args(
      at % 5 === 4 ? { path: `n${at}.md`, text: "νέο" } : { path: at === 11 ? "none" : "note.md" },
    ),
  ),
);

describe.each(DIALECTS)("fifty turns through %s", (dialect) => {
  /** Runs the turns with this prefix. Returns the requests and the conversation as the record has it. */
  async function fifty(prefix: StablePrefix, first?: string) {
    const { adapter, bodies } = await replay(dialect, [...turns, says(text("Έτοιμο"))]);
    const said = first === undefined ? [] : [first];
    let looks = 0;
    const { at, result, events } = await realRun(adapter, {
      files: { "note.md": "κείμενο ".repeat(40) },
      deps: () => ({
        systemPrompt: prefix.text,
        // A word of the user in the middle, beside the news.
        steering: withNotices(new Notices(), news(), async () => {
          looks += 1;
          return looks === 21 ? ["Δες και το δεύτερο αρχείο"] : said.splice(0);
        }),
      }),
    });
    const { terminal_state, state_reason } = result.receipt;
    expect([terminal_state, state_reason]).toEqual(["succeeded", undefined]);
    // Every fifth call has written a file, by the record of the kernel.
    expect(await at.effects()).toHaveLength(9);
    expect(bodies).toHaveLength(TURNS);
    // Each request says again what the one before it has said, and only adds to its end.
    let before: unknown[] = [];
    for (const now of bodies.map(saidIn)) {
      expect(now.slice(0, before.length)).toEqual(before);
      expect(now.length).toBeGreaterThan(before.length);
      before = now;
    }
    const messages: ContextMessage[] = [];
    for (const { payload } of events) {
      const handles = (payload as { message?: string[] }).message;
      if (handles !== undefined) messages.push(JSON.parse(await at.store.read(handles)));
    }
    return { bodies, messages: messages.filter(({ role }) => role !== "system") };
  }

  it("have one prefix until the compaction, and one after it", async () => {
    const prefix = buildPrefix(source);
    const before = await fifty(prefix);
    const heads = new Set(before.bodies.map(headOf));
    expect(heads.size).toBe(1);
    // The news are in the requests, and none of them is in the prefix.
    expect(before.bodies.at(-1)).toContain("Date: 2026-12-");
    // Also a tool that failed and words of the user in the middle changed nothing before them.
    expect(before.bodies.at(-1)).toContain("Δες και το δεύτερο αρχείο");
    const failed = before.messages.filter(({ isError }) => isError === true);
    expect(failed).toHaveLength(1);
    expect(prefix.text).not.toContain("2026-12-");

    const session = await kernel.session();
    const conversation = new Conversation({
      sessionId: session.id,
      model,
      effort: null,
      prefix,
      messages: before.messages,
    });
    expect(conversation.messages.length).toBeGreaterThan(TURNS * 2);
    const ports = session.ports();
    const input = {
      conversation,
      turnIndex: TURNS,
      keepTokens: 300,
      tokenizerProfileId: "estimate-without-tokenizer",
      usage,
    };
    const kept = await compact(input, ports);
    expect(kept.outcome).toBe("compacted");
    expect(readStateMessage(kept.conversation.messages[0])?.epoch).toBe(1);
    // Nothing of the prefix has changed, so its cache serves the next epoch too.
    expect(kept.conversation.prefix.sha256).toBe(prefix.sha256);

    // A rule that came during the session enters the prefix with the next compaction, and not before it.
    const changed = buildPrefix({
      ...source,
      projectFiles: [
        { path: "AGENTS.md", text: "Τα ποσά μένουν σε ακέραια λεπτά. Χωρίς νέες εξαρτήσεις." },
      ],
    });
    // The session has gone on for a while. Without new messages a second compaction would gain nothing.
    const longer = new Conversation({
      ...{ sessionId: session.id, model, effort: null, prefix: kept.conversation.prefix },
      epoch: kept.conversation.epoch,
      messages: [...kept.conversation.messages, ...work()],
    });
    const next = await compact(
      {
        ...input,
        conversation: longer,
        turnIndex: TURNS + 1,
        keepTokens: 0,
        prefix: changed,
      },
      ports,
    );
    const after = await fifty(
      next.conversation.prefix,
      next.conversation.messages[0]?.content as string,
    );
    const later = new Set(after.bodies.map(headOf));
    expect(session.handoffs()).toEqual([1, 2]);
    expect(later.size).toBe(1);
    expect([...later][0]).not.toBe([...heads][0]);
    expect(after.bodies[0]).toContain("session_state");
  });
});
