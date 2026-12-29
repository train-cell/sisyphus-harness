/**
 * What a session costs in things that can be counted (plan §19.9): the tokens of its requests, how many of them no cache can have, how often
 * its conversation is shortened, and what a turn asks of the kernel. The same code gives the same numbers, however busy the computer is.
 *
 *   node packages/cli/test/speed/counts.ts [--with FLAG] [--keep FOLDER]
 *
 * --with switches one flag on for all of it, and --keep writes the requests of each session into a folder.
 *
 * The runs, the kernel and the tokenizer are real. The tokenizer is the one of the tests and of no model that anybody uses, so its numbers
 * compare one state of the harness with another one, and say nothing about a bill.
 * stands in: the server of the counting provider, for a model, which would cost money and say something else each time.
 */
import { ChildProcess } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { KernelClient } from "@harness/protocol";
import { ShortenWishes } from "@harness/runtime";
import { closeReplays, says, text } from "../../../runtime/test/support/replay.ts";
import { type CountingProvider, countingProvider } from "../support/counting-provider.ts";
import { Workshop } from "../support/workshop.ts";

const LANGUAGES = ["en", "el"] as const;
type Language = (typeof LANGUAGES)[number];
/** The same words in both languages, so that only the language is another one. */
const WORDS = {
  en: {
    goal: (task: number) => `Read the files of part ${task} and tell me what they have in common`,
    line: (at: number) =>
      `Order ${at}: the customer has paid, and the parcel leaves tomorrow morning.`,
    end: "All of them speak about orders that have been paid.",
  },
  el: {
    goal: (task: number) => `Διάβασε τα αρχεία του μέρους ${task} και πες μου τι κοινό έχουν`,
    line: (at: number) =>
      `Παραγγελία ${at}: ο πελάτης έχει πληρώσει και το δέμα φεύγει αύριο το πρωί.`,
    end: "Όλα μιλούν για παραγγελίες που έχουν πληρωθεί.",
  },
} as const;

const TASKS = 5;
const FILES = 3;
const LINES = 40;
/** So small that it is full in the second task, and so large that it never is. */
const SMALL = 16_384;
const LARGE = 128_000;
/** After this task the person asks for a shorter conversation. */
const ASKED_AFTER = 2;

export interface SessionCounts {
  readonly requests: number;
  /** In all requests of the session together. */
  readonly tokens: number;
  /** What stood in no request before at the same place, so that no provider can have it in its cache. */
  readonly fresh: number;
  readonly shortened: number;
  /** The tokens of the first request of each task. */
  readonly first: readonly number[];
  /** How many of the tasks before it the last task still knows by the words of the person, in its first request. */
  readonly known: number;
  /** The texts that were written into the store before the first request of each task. */
  readonly stored: readonly number[];
}

export interface Counts {
  /** The first request of a new conversation. */
  readonly begins: Readonly<Record<Language, Readonly<Record<"tools" | "rules" | "talk", number>>>>;
  /** Five tasks, one after the other, in a window that they fill. */
  readonly full: Readonly<Record<Language, SessionCounts>>;
  /** Five tasks in a window that they do not fill. After the second one the person asks for a shorter conversation. */
  readonly asked: SessionCounts;
  /** On average for each task of the session above: the calls of the kernel before its first request, and for each turn after that. */
  readonly calls: {
    readonly start: Readonly<Record<string, number>>;
    readonly turn: Readonly<Record<string, number>>;
  };
}

/** What the harness does: each call of the kernel and each program that it starts, by name. */
const acts: string[] = [];
/** The connection of this program and of the played server. What they ask is no work of the harness. */
let ours: unknown = null;
function watch(): void {
  const client = KernelClient.prototype as unknown as {
    call(method: string, ...rest: unknown[]): Promise<unknown>;
  };
  const { call } = client;
  // watches: every call of the real kernel
  client.call = function (this: unknown, method, ...rest) {
    if (this !== ours) acts.push(method);
    return call.call(this, method, ...rest);
  };
  const programs = ChildProcess.prototype as unknown as {
    spawn(this: ChildProcess, options: { readonly args?: readonly string[] }): unknown;
  };
  const { spawn } = programs;
  // watches: every program that is started
  programs.spawn = function (options) {
    acts.push(`program ${(options.args?.[0] ?? "").split("/").at(-1)}`);
    return spawn.call(this, options);
  };
}

interface Body {
  readonly messages: readonly { readonly role: string }[];
  readonly tools?: readonly unknown[];
}

class Counter {
  readonly shop: Workshop;
  readonly provider: CountingProvider;
  readonly #profile: string;

  constructor(shop: Workshop, provider: CountingProvider, profile: string) {
    this.shop = shop;
    this.provider = provider;
    this.#profile = profile;
  }

  static async open(folder: string): Promise<Counter> {
    const shop = await Workshop.open();
    await shop.scene([says(text("Nobody asks this one."))]);
    const { system } = shop.at;
    ours = system;
    // Where the work of the harness stands when a request comes in.
    const provider = await countingProvider(system, folder, () => acts.length);
    const { profiles } = await system.call("tokenizer.discover_local", {
      ...{ root: folder, model_id: "counter" },
    });
    return new Counter(shop, provider, profiles[0]?.profile.profile_id ?? "");
  }

  async tokens(words: string): Promise<number> {
    if (words === "") return 0;
    const { tokens } = await this.shop.at.system.call("tokenizer.count", {
      ...{ profile_id: this.#profile, text: words, serialized: true },
    });
    return tokens;
  }

  window(context_window: number): void {
    const models = [{ id: "played", context_window, max_output_tokens: 1_024 }];
    const base_url = `${this.provider.url}/v1`;
    this.shop.models({
      default: "near/played",
      providers: [{ id: "near", dialect: "openai", base_url, models }],
    });
  }
}

/** A request as a provider reads it: the tools, then every message. */
function piecesOf(body: string): string[] {
  const { tools = [], messages } = JSON.parse(body) as Body;
  return [JSON.stringify(tools), ...messages.map((message) => JSON.stringify(message))];
}

async function beginsOf(counter: Counter, body: string) {
  const [tools = "", rules = "", ...talk] = piecesOf(body);
  return {
    tools: await counter.tokens(tools),
    rules: await counter.tokens(rules),
    talk: await counter.tokens(talk.join("\n")),
  };
}

interface Session {
  readonly counts: SessionCounts;
  readonly bodies: readonly string[];
  readonly starts: readonly (readonly string[])[];
  readonly turns: readonly (readonly string[])[];
}

/** A session of its own, in a folder of its own. */
async function session(
  counter: Counter,
  language: Language,
  { window, isAsked = false }: { readonly window: number; readonly isAsked?: boolean },
): Promise<Session> {
  const { shop, provider } = counter;
  const words = WORDS[language];
  await shop.scene([says(text("Nobody asks this one."))]);
  counter.window(window);
  const from = provider.asked.length;
  const first: number[] = [];
  const starts: string[][] = [];
  const turns: string[][] = [];
  let shortened = 0;
  for (let task = 1; task <= TASKS; task += 1) {
    mkdirSync(shop.inProject(`part${task}`));
    const files = Array.from({ length: FILES }, (_, at) => `part${task}/${at}.txt`);
    for (const [at, file] of files.entries()) {
      const lines = Array.from({ length: LINES }, (_, n) =>
        words.line(task * 1_000 + at * 100 + n),
      );
      writeFileSync(shop.inProject(file), `${lines.join("\n")}\n`);
    }
    provider.says([...files.map((read) => ({ read })), { text: words.end }]);
    const [begins, asks] = [acts.length, provider.asked.length];
    const said = await shop.cli(["run", ...(task === 1 ? [] : ["--continue"]), words.goal(task)]);
    if (said.exit !== 0) throw new Error(`task ${task} did not end as it should: ${said.err}`);
    shortened += `${said.out}${said.err}`.split("the conversation was shortened").length - 1;
    const marks = provider.asked.slice(asks).map(({ seen }) => seen as number);
    starts.push(acts.slice(begins, marks[0]));
    for (const [at, mark] of marks.slice(1).entries()) turns.push(acts.slice(marks[at], mark));
    first.push(asks - from);
    if (isAsked && task === ASKED_AFTER) {
      const { system } = shop.at;
      const { sessions } = await system.call("ledger.session_list", { limit: 1 });
      await new ShortenWishes(system, sessions[0]?.session_id ?? "").ask("counts");
    }
  }
  const bodies = provider.asked.slice(from).map(({ body }) => body);
  const sizes: number[] = [];
  let fresh = 0;
  let before: readonly string[] = [];
  for (const body of bodies) {
    const pieces = piecesOf(body);
    const same = pieces.findIndex((piece, at) => piece !== before[at]);
    const kept = await counter.tokens(pieces.slice(0, same < 0 ? pieces.length : same).join("\n"));
    const all = await counter.tokens(pieces.join("\n"));
    sizes.push(all);
    fresh += all - kept;
    before = pieces;
  }
  const last = bodies[first.at(-1) ?? 0] ?? "";
  const earlier = Array.from({ length: TASKS - 1 }, (_, at) => words.goal(at + 1));
  const counts = {
    requests: bodies.length,
    tokens: sizes.reduce((sum, size) => sum + size, 0),
    fresh,
    shortened,
    first: first.map((at) => sizes[at] ?? 0),
    known: earlier.filter((goal) => last.includes(goal)).length,
    stored: starts.map((done) => done.filter((act) => act === "store.put_blob").length),
  };
  return { counts, bodies, starts, turns };
}

/** How often each act was done, on average for one of these stretches. */
function meanOf(stretches: readonly (readonly string[])[]): Record<string, number> {
  const all = Object.entries(Object.groupBy(stretches.flat(), (act) => act));
  return Object.fromEntries(
    all
      .map(([act, times = []]) => [act, times.length / stretches.length] as const)
      .sort(([a, one], [b, other]) => other - one || (a < b ? -1 : 1)),
  );
}

export async function count(
  flag?: string,
  keep?: (name: string, bodies: readonly string[]) => void,
): Promise<Counts> {
  const folder = mkdtempSync(join(tmpdir(), "counts-"));
  watch();
  const counter = await Counter.open(folder);
  try {
    if (flag !== undefined) {
      const { exit, err } = await counter.shop.cli(["flags", "set", flag, "on"]);
      if (exit !== 0) throw new Error(err);
    }
    const en = await session(counter, "en", { window: SMALL });
    const el = await session(counter, "el", { window: SMALL });
    const asked = await session(counter, "en", { window: LARGE, isAsked: true });
    for (const [name, { bodies }] of Object.entries({ en, el, asked })) keep?.(name, bodies);
    return {
      begins: {
        en: await beginsOf(counter, en.bodies[0] ?? "{}"),
        el: await beginsOf(counter, el.bodies[0] ?? "{}"),
      },
      full: { en: en.counts, el: el.counts },
      asked: asked.counts,
      calls: { start: meanOf(asked.starts), turn: meanOf(asked.turns) },
    };
  } finally {
    await counter.provider.close();
    await closeReplays();
    await counter.shop.close();
    rmSync(folder, { recursive: true, force: true });
  }
}

if (import.meta.main) {
  const options = { with: { type: "string" }, keep: { type: "string" } } as const;
  const { with: flag, keep } = parseArgs({ options }).values;
  const counts = await count(flag, (name, bodies) => {
    if (keep !== undefined) writeFileSync(join(keep, `${name}.json`), JSON.stringify(bodies));
  });
  console.log(JSON.stringify(counts, null, 2));
}
