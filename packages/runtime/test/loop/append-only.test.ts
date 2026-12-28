/**
 * The conversation only grows (plan 7.1 step 2, 7.3): what was sent once is sent again letter by letter. Many random
 * runs, with refused answers, long outputs, steering, errors and repeats in them. The random numbers come from a seed, so
 * a failure can be repeated.
 */
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import { FlagSet } from "../../src/flags/registry.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  DIALECTS,
  replay,
  says,
  text,
} from "../support/replay.ts";
import { closePlaces, closeTasks, run } from "../support/task.ts";

// Each test is 60 whole runs with the real record. That is much work, and nobody waits for anything in it.
vi.setConfig({ testTimeout: 900_000 });
afterEach(closeReplays);
afterEach(closePlaces);
afterAll(closeTasks);

/** A small generator (mulberry32) with a seed. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}

const WORDS = [
  "σημείωση",
  "Σίσυφος",
  "file",
  "🙂",
  '"quoted"',
  "a\\b",
  "\u03b1\u0301",
  "ώρα\nτέλος",
];

function turnsFrom(random: () => number): unknown[] {
  const pick = <T>(list: readonly T[]): T => list[Math.floor(random() * list.length)] as T;
  let id = 0;
  const oneCall = () => {
    id += 1;
    const path = pick(["note.md", "λείπει.md", "b.md"]) + (random() < 0.5 ? "" : id);
    return pick([
      () => [call(`c${id}`, "read"), args({ path })],
      () => [call(`c${id}`, "write"), args({ text: pick(WORDS), path })],
      () => [call(`c${id}`, "read"), args(`{"path":"${id}","path":"${id}"}`)],
      () => [call(`c${id}`, `missing_${id}`), args({})],
    ])();
  };
  const turns = Array.from({ length: 3 + Math.floor(random() * 5) }, () => {
    if (random() < 0.15) return { chunks: [], finish: { error: { status: 429 } } };
    if (random() < 0.15) return { chunks: [text(pick(WORDS))], finish: "length" };
    if (random() < 0.15) return { chunks: [text(pick(WORDS))], finish: "cut" };
    const said = random() < 0.5 ? [text(`${pick(WORDS)} ${pick(WORDS)}`)] : [];
    const some = Array.from({ length: 1 + Math.floor(random() * 3) }, oneCall).flat();
    return calls(...said, ...some);
  });
  return [...turns, says(text("Έτοιμο"))];
}

/** What a body says of its conversation: `messages` in the two forms of chat, `input` at `/v1/responses`. */
const CONVERSATION = ["messages", "input"] as const;
/** The limit of the answer has one name in each form. */
const ANSWER_LIMITS = ["max_tokens", "max_completion_tokens", "max_output_tokens"] as const;

/** The parts of a body that stand before the new messages: the messages, and everything else but the output limit. */
function partsOf(body: string, cache: boolean): { rest: string; messages: string[] } {
  const whole = JSON.parse(body, cache ? withoutMark : undefined) as Record<string, unknown>;
  const conversation = CONVERSATION.find((name) => Array.isArray(whole[name]));
  const messages = conversation === undefined ? [] : (whole[conversation] as unknown[]);
  const rest = Object.entries(whole).filter(
    ([name]) => name !== conversation && !(ANSWER_LIMITS as readonly string[]).includes(name),
  );
  return {
    rest: JSON.stringify(Object.fromEntries(rest)),
    messages: messages.map((item) => JSON.stringify(item)),
  };
}

/**
 * Anthropic marks where the cache ends. The mark moves on with each request and is no part of the text. It needs a list, so
 * a text that carries the mark is sent as a list with one text. The API defines both forms as the same content.
 */
function withoutMark(key: string, value: unknown): unknown {
  if (key === "cache_control") return undefined;
  if (key !== "content" || !Array.isArray(value) || value.length !== 1) return value;
  const only = value[0] as { type?: unknown; text?: unknown };
  return only.type === "text" ? only.text : value;
}

describe.each(DIALECTS)("through %s", (dialect) => {
  it.each([false, true])(
    "every request begins with all of the one before (cache: %s)",
    async (cache) => {
      let compared = 0;
      for (let seed = 1; seed <= 60; seed += 1) {
        const random = randomFrom(seed);
        const { adapter, bodies } = await replay(dialect, turnsFrom(random));
        const files = { "note.md": "παλιό κείμενο", "b.md": "πολύ κείμενο\n".repeat(200) };
        const flags = new FlagSet("*", [
          {
            flag_id: "runtime.prompt_cache",
            model_id: "*",
            value: { kind: "switch", value: cache },
            default_value: { kind: "switch", value: false },
            proven_benefit: false,
            times_fired_30d: 0,
            updated_at: "2026-03-01T00:00:00Z",
          },
        ]);
        await run(adapter, {
          files,
          flags,
          settings: { maxToolOutputBytes: 500 },
          steering: async () => (random() < 0.2 ? [`Και ${WORDS[seed % WORDS.length]}`] : []),
        });
        for (let n = 1; n < bodies.length; n += 1) {
          const [before, after] = [bodies[n - 1] ?? "", bodies[n] ?? ""].map((body) =>
            partsOf(body, cache),
          );
          expect(after?.rest, `seed ${seed}, request ${n}`).toBe(before?.rest);
          const kept = after?.messages.slice(0, before?.messages.length);
          expect(kept, `seed ${seed}, request ${n}`).toEqual(before?.messages);
          compared += 1;
        }
        await closeReplays();
        await closePlaces();
      }
      expect(compared).toBeGreaterThan(150);
    },
  );
});
