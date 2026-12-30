/**
 * The work of an arm of E4: a question is asked of the memory, and a model reads what was found. The program does not hand notes to a model by
 * itself yet, so the arm does that one step. Everything before it is the memory program as it is delivered. The meaning of the words comes from
 * the played vectors also when a model of the person reads.
 */
import { cpSync } from "node:fs";
import { join } from "node:path";
import {
  type EmbeddingServer,
  readVectors,
  startEmbeddingServer,
  MODEL as VECTOR_MODEL,
} from "./embedding-server.ts";
import { ExperimentError } from "./errors.ts";
import { type Found, MemoryProgram, type Waiting } from "./memory-program.ts";
import type { ModelServer } from "./model-server.ts";

const PROJECT = "shop";
/** So many hits the reader gets. */
const FIRST = 5;
/** Further questions to a program that is warm. The middle one counts. */
const WARM = 5;

export interface Search {
  readonly mode: string;
  readonly query: string;
  readonly prompt: string;
  /** The project with the folder `notes`, and the folder of the experiment. */
  readonly work: string;
  readonly folder: string;
  readonly home: string;
  readonly env: NodeJS.ProcessEnv;
  readonly reader: Reader;
  /** Gets the end of each thing that was started. */
  readonly opened: (() => Promise<unknown>)[];
}

/** What a reader has said. `answer` is null when it gave none, and then `why` says the reason. */
interface Told {
  readonly exit: number | null;
  readonly answer: string | null;
  readonly why: string;
}

/** `rule` says how to read, and `text` is the question with the notes. */
export type Reader = (question: { readonly rule: string; readonly text: string }) => Promise<Told>;

export interface Read extends Told {
  /** From the start of the memory program to the answer of the reader. */
  readonly ms: number;
  readonly more: Readonly<Record<string, number | string>>;
}

/** All that happens before somebody asks: the notes lie in the home, their owner has confirmed their own, and every one has its vector. */
export async function readyMemory(search: Search): Promise<EmbeddingServer> {
  const { work, folder, home, env, opened } = search;
  cpSync(join(work, "notes"), join(home, "memory"), { recursive: true });
  const vectors = await startEmbeddingServer(readVectors(join(folder, "vectors.json")));
  opened.push(() => vectors.close());
  const owner = new MemoryProgram(home, env, namedIn(vectors), true);
  try {
    // What the program has written by itself stays unconfirmed.
    for (const { note } of await owner.ask<Waiting[]>("waiting", { project: PROJECT }))
      if (note.origin_id === "user")
        await owner.ask("confirm", { note: note.note_id, claim_sha256: note.content_sha256 });
    while ((await owner.ask<{ left: number }>("learn")).left > 0);
  } finally {
    await owner.close();
    mustKnowAll(vectors);
  }
  return vectors;
}

const namedIn = ({ url }: EmbeddingServer): readonly string[] => [
  ...["--embedding-url", url, "--embedding-model", VECTOR_MODEL],
];

function mustKnowAll({ unknown: [text] }: EmbeddingServer): void {
  if (text !== undefined)
    throw new ExperimentError("ERR_RECORDING_GAP", `no vector for "${text.slice(0, 60)}"`);
}

export async function searchAndRead(search: Search, vectors: EmbeddingServer): Promise<Read> {
  const { mode, query, prompt, home, env, reader, opened } = search;
  const before = vectors.embedded;
  const began = performance.now();
  const memory = new MemoryProgram(home, env, namedIn(vectors));
  opened.push(() => memory.close());
  const ask = () => memory.ask<Found>("search", { project: PROJECT, query, mode, limit: FIRST });
  const found = await ask();
  const embedded = vectors.embedded - before;
  const notes = found.hits.map(({ title, passage }) => `## ${title}\n${passage}`).join("\n\n");
  const told = await reader({ rule: READER, text: `${prompt}\n\n# Notes\n\n${notes}` });
  const ms = Math.round(performance.now() - began);
  const times: number[] = [];
  for (let n = 0; n < WARM; n += 1) {
    const from = performance.now();
    await ask();
    times.push(performance.now() - from);
  }
  mustKnowAll(vectors);
  const middle = times.toSorted((one, other) => one - other)[Math.floor(WARM / 2)] ?? 0;
  return {
    ...{ ms, ...told },
    more: {
      hits: found.hits.map(({ note_id }) => note_id).join(" "),
      ...{ mode: found.mode, embedded },
      search_ms: Math.round(middle * 10) / 10,
      memory_mb: memory.megabytes(),
    },
  };
}

const READER =
  "Answer the question from these notes of the project and from nothing else. When they do not answer it, say so.";

/** The first answer of the played model to the question and the notes. */
export const playedReader =
  (server: ModelServer, model: string): Reader =>
  async ({ rule, text }) => {
    const said = await fetch(`${server.url}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...{ model, stream: true, stream_options: { include_usage: true } },
        messages: [
          { role: "system", content: rule },
          { role: "user", content: text },
        ],
      }),
    });
    const body = await said.text();
    const answer = body
      .split("\n")
      .filter((line) => line.startsWith("data: {"))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Piece)
      .map(({ choices }) => choices[0]?.delta?.content ?? "")
      .join("");
    return { exit: 0, answer: said.ok ? answer : "", why: "" };
  };

interface Piece {
  readonly choices: readonly { readonly delta?: { readonly content?: string } }[];
}
