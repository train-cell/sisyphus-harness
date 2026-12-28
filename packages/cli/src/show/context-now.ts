/**
 * What fills the window of the model, by the newest request of a run. The sizes of the prompt and of the conversation are those that the
 * harness has counted for that request. Who has written how much of the conversation is told by the length of the texts.
 */
import type { CacheMiss } from "@harness/bff";
import type { KernelClient, MethodResults } from "@harness/protocol";
import { askedOf, missesOf, type Said, SessionTrees } from "@harness/runtime";
import type { Language } from "../history/language.ts";
import { shortId } from "../runs.ts";
import { eventsOf } from "../work/split.ts";
import { storyOf } from "../work/story.ts";
import { contextOf } from "../work/turns.ts";
import { cells, type Look, wrapped } from "./look.ts";
import { missText } from "./run-costs.ts";

type Run = MethodResults["run.get"];
/** `talk` is the whole conversation where nobody can say any more who has written what of it. */
type Part = "prompt" | "person" | "model" | "tools" | "program" | "talk";

export interface ContextNow {
  readonly run_id: string;
  readonly session_id: string;
  /** Null when nobody has said how much the model can read at once. */
  readonly window: number | null;
  /** Kept free for the answer. */
  readonly answer: number;
  readonly free: number;
  /** A summary stands in the place of the oldest messages. */
  readonly was_shortened: boolean;
  readonly parts: readonly { readonly name: Part; readonly tokens: number }[];
  /** What the provider read of the newest request from its cache, and what the record knows when it read less than the one before. */
  readonly cache?:
    | { readonly cached: number | null; readonly miss: CacheMiss | null }
    | null
    | undefined;
}

/** Null when the run has asked no model yet. */
export async function contextNow(system: KernelClient, run: Run): Promise<ContextNow | null> {
  const { run_id, session_id } = run;
  const story = await storyOf(system, run_id);
  const last = story.turns.at(-1);
  const kept = last === undefined ? null : await contextOf(system, { run, story }, last.number);
  if (kept === null) return null;
  const counted = kept.tokens as Readonly<Record<string, number | undefined>>;
  const [prompt, history] = [counted.system ?? 0, counted.history ?? 0];
  const answer = counted.output_reserve ?? 0;
  const window = story.setup?.context_window ?? null;
  const was_shortened = await wasShortened(system, session_id);
  const { events } = await eventsOf(system, run_id);
  const asked = askedOf(events);
  // A miss is named only against the request before the newest one, and only when it read less from the cache.
  const [miss = null] = missesOf(asked.slice(-2));
  const newest = asked.at(-1);
  return {
    ...{ run_id, session_id, window, answer, was_shortened },
    cache: newest === undefined ? null : { cached: newest.cached, miss },
    free: window === null ? 0 : Math.max(0, window - prompt - history - answer),
    parts: [
      { name: "prompt", tokens: prompt },
      ...(was_shortened
        ? [{ name: "talk" as const, tokens: history }]
        : shared(await heard(system, run), history)),
    ],
  };
}

const PAGE = 100;

/** The record keeps every message, and the model has only the summary of the oldest ones. */
async function wasShortened(system: KernelClient, session_id: string): Promise<boolean> {
  for (let cursor: string | null = null; ; ) {
    const page: MethodResults["ledger.session_turns"] = await system.call("ledger.session_turns", {
      ...{ session_id, limit: PAGE, cursor },
    });
    if (page.items.some(({ is_compacted }) => is_compacted)) return true;
    if (page.next_cursor === null) return false;
    cursor = page.next_cursor;
  }
}

/** What the model had before its last answer. */
async function heard(system: KernelClient, { run_id, session_id }: Run): Promise<readonly Said[]> {
  const trees = new SessionTrees(system);
  const tree = await trees.read(session_id);
  const last = tree.nodes.findLast((node) => node.run_id === run_id);
  if (last === undefined) return [];
  const said = await trees.said(tree, last.entry.entry_id);
  const answered = said.findLastIndex(({ message }) => message.role === "assistant");
  return answered < 0 ? said : said.slice(0, answered);
}

const WRITERS = ["person", "model", "tools", "program"] as const;

function shared(said: readonly Said[], tokens: number): ContextNow["parts"] {
  const sizes = { person: 0, model: 0, tools: 0, program: 0 };
  for (const { node, message } of said) {
    const isOurs = ["program", "summary"].includes(node.entry.role);
    const name =
      message.role === "assistant"
        ? "model"
        : message.role === "toolResult"
          ? "tools"
          : isOurs
            ? "program"
            : "person";
    sizes[name] += sizeOf(message.content);
  }
  const all = Object.values(sizes).reduce((sum, size) => sum + size, 0);
  if (all === 0) return [{ name: "talk", tokens }];
  return WRITERS.map((name) => ({ name, tokens: Math.round((tokens * sizes[name]) / all) }));
}

/** The bytes of a picture say nothing about its tokens. */
const sizeOf = (content: unknown): number =>
  JSON.stringify(content, (name, value) => (name === "data" ? "" : value))?.length ?? 0;

const WORDS = {
  en: {
    head: (run: string, window: string | null) =>
      window === null
        ? `Run ${run}. How much its model can read at once is not known.`
        : `Run ${run}. Its model reads ${window} tokens at once.`,
    prompt: "the rules, the tools and the memory",
    person: "what you have written",
    model: "what the model has written",
    tools: "what the tools have answered",
    program: "what the harness has added",
    talk: "the conversation",
    answer: "kept for the next answer",
    free: "free",
    shortened: "The oldest messages have been replaced by a summary.",
    about: "Counted for its newest request. Inside the conversation the shares are about right.",
    large: (part: string) =>
      `Most of it is ${part}. To make room before the next request: /compact`,
  },
  el: {
    head: (run: string, window: string | null) =>
      window === null
        ? `Εκτέλεση ${run}. Δεν είναι γνωστό πόσα διαβάζει μαζί το μοντέλο της.`
        : `Εκτέλεση ${run}. Το μοντέλο της διαβάζει μαζί ${window} tokens.`,
    prompt: "οι κανόνες, τα εργαλεία και η μνήμη",
    person: "ό,τι έγραψες εσύ",
    model: "ό,τι έγραψε το μοντέλο",
    tools: "ό,τι απάντησαν τα εργαλεία",
    program: "ό,τι πρόσθεσε το harness",
    talk: "η συνομιλία",
    answer: "κρατημένα για την επόμενη απάντηση",
    free: "ελεύθερα",
    shortened: "Τα παλιότερα μηνύματα έχουν αντικατασταθεί από μια περίληψη.",
    about: "Μετρημένα για το τελευταίο της αίτημα. Μέσα στη συνομιλία τα μερίδια είναι περίπου.",
    large: (part: string) =>
      `Το περισσότερο είναι ${part}. Για χώρο πριν από το επόμενο αίτημα: /compact`,
  },
} as const;

/** From this share of the window on a part of the conversation is worth a word. */
const LARGE = 0.4;

export function contextNowText(now: ContextNow, look: Look): string {
  const words = WORDS[(look.language ?? "en") satisfies Language];
  const { window, parts, answer, free, was_shortened } = now;
  const number = (tokens: number) => tokens.toLocaleString("en-US");
  const rows = [
    ...parts.map(({ name, tokens }) => [words[name], tokens] as const),
    [words.answer, answer] as const,
    ...(window === null ? [] : [[words.free, free] as const]),
  ].map(([name, tokens]) => {
    const share =
      window === null ? "" : `  ${String(Math.round((100 * tokens) / window)).padStart(3)} %`;
    return [name, `${number(tokens).padStart(9)}${share}`] as const;
  });
  // The numbers stand below each other, and on a narrow terminal the names give way.
  const right = Math.max(...rows.map(([, numbers]) => numbers.length));
  const left = Math.min(Math.max(...rows.map(([name]) => cells(name))), look.width - right - 4);
  const table = rows.flatMap(([name, numbers]) => {
    const lines = wrapped(name, left).split("\n");
    return lines.map((line, at) => {
      if (at < lines.length - 1) return `  ${line}`;
      return `  ${line}${" ".repeat(Math.max(0, left - cells(line)))}  ${numbers}`;
    });
  });
  const largest = parts
    .filter(({ name }) => name !== "prompt")
    .reduce<{ name: Part; tokens: number } | null>(
      (most, one) => (most === null || one.tokens > most.tokens ? one : most),
      null,
    );
  const isLarge = window !== null && largest !== null && largest.tokens >= LARGE * window;
  const notes = [
    ...(was_shortened ? [words.shortened] : []),
    words.about,
    ...(isLarge ? [words.large(words[largest.name])] : []),
  ];
  // A view that was made without the cache (an older caller) has nothing to say about it.
  const cache = now.cache ?? null;
  const cacheLines =
    cache === null
      ? []
      : [
          cache.cached === null
            ? "The provider says nothing about its cache for the newest request."
            : `The provider read ${number(cache.cached)} tokens of the newest request from its cache.`,
          ...(cache.miss === null ? [] : missText(cache.miss)),
        ];
  return [
    look.strong(
      wrapped(words.head(shortId(now), window === null ? null : number(window)), look.width),
    ),
    ...table,
    ...notes.map((note) => look.quiet(wrapped(note, look.width))),
    ...cacheLines.map((line) => look.quiet(wrapped(line, look.width))),
  ].join("\n");
}
