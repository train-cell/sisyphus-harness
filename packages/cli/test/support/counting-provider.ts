/**
 * A model server that really counts: a tokenizer file, which the harness does not know for this model, counts everything that a request has.
 * It is the one with which the learning is tested in Rust (`crates/harness-tokenizer/tests/growth`), and the kernel does the counting under
 * the name of another model.
 * stands in: the provider, because no test may ask a real one.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { KernelClient } from "@harness/protocol";

const GROWTH = join(import.meta.dirname, "../../../../crates/harness-tokenizer/tests/growth");
const KINDS = ["english", "greek", "code", "json"] as const;
/** The model whose tokenizer file counts. No run uses it. */
const COUNTER = "counter";

/** The texts of one part: 1 is what the learning sees, and 2 is what nobody has seen. */
export function textsOf(part: 1 | 2): Record<(typeof KINDS)[number], string[]> {
  const of = (kind: string) =>
    readFileSync(join(GROWTH, `texts/${kind}.txt`), "utf8")
      .split("\f")
      .filter((_, at) => at % 3 === part)
      .map((text) => text.replace(/^\n+|\n+$/g, ""));
  return { english: of("english"), greek: of("greek"), code: of("code"), json: of("json") };
}

/** The letter that stands for a byte in a byte-level vocabulary (the table of GPT-2). */
function letters(): string[] {
  const isShown = (byte: number) =>
    (byte >= 33 && byte <= 126) || (byte >= 161 && byte <= 172) || byte >= 174;
  let hidden = 0;
  return Array.from({ length: 256 }, (_, byte) =>
    String.fromCodePoint(isShown(byte) ? byte : 256 + hidden++),
  );
}

function tokenizerOf(joins: string): unknown {
  const merges = joins
    .split("\n")
    .filter((line) => line.includes(" "))
    .map((line) => line.split(" "));
  const vocab = [...new Set([...letters(), ...merges.map((pair) => pair.join(""))])];
  const special = (id: number, content: string) => ({
    ...{ id, content, single_word: false, lstrip: false, rstrip: false },
    ...{ normalized: false, special: true },
  });
  const bytes = { type: "ByteLevel", add_prefix_space: false, trim_offsets: true, use_regex: true };
  return {
    ...{ version: "1.0", truncation: null, padding: null, normalizer: null, post_processor: null },
    added_tokens: [special(vocab.length, "<|start|>"), special(vocab.length + 1, "<|end|>")],
    ...{ pre_tokenizer: bytes, decoder: bytes },
    model: {
      ...{ type: "BPE", dropout: null, unk_token: null, continuing_subword_prefix: null },
      ...{ end_of_word_suffix: null, fuse_unk: false, byte_fallback: false, ignore_merges: false },
      vocab: Object.fromEntries(vocab.map((token, id) => [token, id])),
      merges,
    },
  };
}

interface Message {
  readonly role: string;
  readonly content: string | readonly { readonly text?: string }[] | null;
  readonly tool_calls?: readonly { readonly function: unknown }[];
}

/** What a server makes of a request before its model reads it. */
function promptOf(body: { messages: readonly Message[]; tools?: readonly unknown[] }): string {
  const messages = body.messages.map(({ role, content, tool_calls = [] }) => {
    const said =
      typeof content === "string" ? content : (content ?? []).map(({ text }) => text).join("\n");
    const calls = tool_calls.map((one) => `\n${JSON.stringify(one.function)}`).join("");
    return `<|start|>${role}\n${said}${calls}<|end|>\n`;
  });
  return `${messages.join("")}${JSON.stringify(body.tools ?? [])}`;
}

/** What the model says next: a call of `read`, the end, or that the request was too long. */
export type Says =
  { readonly read: string } | { readonly text: string } | { readonly refuses: string };

interface Asked {
  readonly body: string;
  readonly tokens: number;
  readonly seen: unknown;
  /** Whether it came with a key, so through the kernel. */
  readonly hasKey: boolean;
}

export interface CountingProvider {
  readonly url: string;
  /** Each request to the model, as it came: its bytes, what they really had in tokens, and what `look` saw while it was on its way. */
  readonly asked: readonly Asked[];
  says(turns: readonly Says[]): void;
  /** Puts another tokenizer behind the same name. */
  counts(joins: "today" | "yesterday"): Promise<void>;
  close(): Promise<void>;
}

export async function countingProvider(
  system: Pick<KernelClient, "call">,
  folder: string,
  look: () => unknown,
): Promise<CountingProvider> {
  let profile_id = "";
  let turns: Says[] = [];
  /** The calls since the last `says`: the same turns have the same names in the next run. */
  let calls = 0;
  const asked: Asked[] = [];
  const counts = async (joins: string) => {
    const place = join(folder, COUNTER);
    mkdirSync(place, { recursive: true });
    const file = tokenizerOf(readFileSync(join(GROWTH, `${joins}.merges`), "utf8"));
    writeFileSync(join(place, "tokenizer.json"), JSON.stringify(file));
    const wish = { root: folder, model_id: COUNTER };
    const { profiles } = await system.call("tokenizer.discover_local", wish);
    profile_id = profiles[0]?.profile.profile_id ?? "";
  };
  await counts("today");
  const server = createServer(async (request, response) => {
    const pieces: Buffer[] = [];
    for await (const piece of request) pieces.push(piece as Buffer);
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const body = Buffer.concat(pieces).toString("utf8");
    const { tokens } = await system.call("tokenizer.count", {
      profile_id,
      text: promptOf(JSON.parse(body)),
      serialized: true,
    });
    const hasKey = request.headers.authorization !== undefined;
    asked.push({ body, tokens, seen: look(), hasKey });
    const turn = turns.shift() ?? { text: "Έτοιμο." };
    calls += 1;
    if ("refuses" in turn) {
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify({ error: { message: turn.refuses } }));
      return;
    }
    const delta =
      "text" in turn
        ? { content: turn.text }
        : {
            tool_calls: [
              {
                ...{ index: 0, id: `call-${calls}`, type: "function" },
                function: { name: "read", arguments: JSON.stringify({ path: turn.read }) },
              },
            ],
          };
    const finish_reason = "text" in turn ? "stop" : "tool_calls";
    const usage = { prompt_tokens: tokens, completion_tokens: 9, total_tokens: tokens + 9 };
    const chunk = (more: object) =>
      `data: ${JSON.stringify({ id: "a", object: "chat.completion.chunk", model: "played", ...more })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.write(chunk({ choices: [{ index: 0, delta: { role: "assistant", ...delta } }] }));
    response.write(chunk({ choices: [{ index: 0, delta: {}, finish_reason }] }));
    response.end(`${chunk({ choices: [], usage })}data: [DONE]\n\n`);
  });
  await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    asked,
    says: (next) => {
      turns = [...next];
      calls = 0;
    },
    counts,
    close: () =>
      new Promise((done) => {
        server.close(() => done());
        server.closeAllConnections();
      }),
  };
}
