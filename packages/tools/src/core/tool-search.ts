/**
 * The direct tool `tool_search` (plan §7.2): it finds tools that the model has seen only by name, shows their definition,
 * and calls them. The definition comes as an answer in the conversation, so what was sent before stays byte for byte.
 */
import type { Values } from "@harness/runtime";
import { ToolError } from "../errors.ts";
import { ASK_MS } from "../own/ask.ts";
import { withoutRights } from "../run/pipeline.ts";
import type { Shelf } from "../run/shelf.ts";
import { firstSentence, visible } from "../text.ts";
import { limitsOf, type Outcome, type Tool } from "../tool.ts";
import { CORE, TOOL_SEARCH } from "./names.ts";

const MAX_HITS = 8;
const MAX_LOADS = 8;
export const MAX_LINE = 100;

/** Longer than any tool that it can call, and each of these has its own limit: `ask` waits longest, for a person. */
const TIMEOUT_MS = ASK_MS + 60_000;

/** The way that works with every provider: some take no call of a tool that the request does not list. */
const HOW_TO_RUN = `Loaded. Run it through ${TOOL_SEARCH}, with call and arguments.`;

/** Room for what stands around the definitions. */
const FRAME_BYTES = 600;

/** `outputBytes`: what the model reads of one result. A definition is shown whole or not at all. */
export function toolSearchTool(shelf: Shelf, changes: boolean, outputBytes: number): Tool {
  const room = outputBytes - FRAME_BYTES;
  return withoutRights({
    name: TOOL_SEARCH,
    source: CORE,
    toolClass: "search",
    changes,
    description:
      "Finds and uses tools beyond the ones you have. query finds by words, load shows definitions by name, call runs a loaded tool with arguments. Give one of the three.",
    parameters: {
      type: "object",
      properties: {
        query: { type: "string", minLength: 1 },
        load: { type: "array", items: { type: "string" }, minItems: 1, maxItems: MAX_LOADS },
        call: { type: "string", minLength: 1 },
        arguments: { type: "object" },
      },
      additionalProperties: false,
    },
    limits: { timeoutMs: TIMEOUT_MS, maxOutputBytes: 4 << 20 },
    // Many models call a tool by its name as soon as they have seen its definition. The list of tools in the request stays as it was.
    takes: (name, values) => (shelf.has(name) ? { call: name, arguments: values } : null),
    asks: async () => [],
    async prepare(values) {
      const way = wayOf(values);
      if (way === "query") {
        const words = String(values.query);
        return done(`tool_search ${words}`, async () => found(shelf, words));
      }
      if (way === "load") {
        const names = values.load as string[];
        const load = async () => loaded(shelf, names, room, HOW_TO_RUN);
        return done(`tool_search load ${names.join(", ")}`, load);
      }
      const name = String(values.call);
      const tool = shelf.find(name);
      const mustKnow = async () => {
        if (shelf.knows(name)) return;
        const text = `you have not seen the definition of ${name}. Here it is, so call it again if it fits.\n${await loaded(shelf, [name], room)}`;
        throw new ToolError("ERR_TOOL_NOT_LOADED", text, "none");
      };
      await mustKnow();
      return {
        summary: `tool_search call ${tool.name}`,
        effects: [],
        async run(context) {
          // Its source can have changed it since the plan.
          await mustKnow();
          const { value: _data, ...outcome } = await context.inside(name, values.arguments ?? {}, {
            reader: "model",
          });
          // Its changes are in the record by themselves. When it has not begun, nothing at all has happened here.
          return { ...outcome, effect: outcome.effect === "none" ? "none" : "done" };
        },
      };
    },
  });
}

function done(summary: string, work: () => Promise<string>) {
  return {
    summary,
    effects: [],
    run: async (): Promise<Outcome> => ({ ok: true, text: await work(), effect: "done" }),
  };
}

function wayOf(values: Values): "query" | "load" | "call" {
  const ways = (["query", "load", "call"] as const).filter((name) => values[name] !== undefined);
  const [way] = ways;
  if (way === undefined || ways.length > 1 || (way !== "call" && values.arguments !== undefined)) {
    const text = "give one of query, load and call, and arguments only with call";
    throw new ToolError("ERR_TOOL_ARGUMENTS", text, "none");
  }
  return way;
}

function found(shelf: Shelf, words: string): string {
  const hits = shelf.search(words, MAX_HITS);
  if (hits.length === 0) {
    return `No tool fits. There are ${shelf.deferred().length} beyond the ones you have. Try other words, in English too.`;
  }
  return [...hits.map(lineOf), "Load the ones you need."].join("\n");
}

/** So many tools are given before anybody has asked for one. More of them would be the whole catalog again. */
const MOST_LISTED = 3;

/** The tools whose words fit the goal, with their definitions. The model has seen them then, so it can call them at once. */
export function shortlist(
  shelf: Shelf,
  goal: string,
  outputBytes: number,
): { readonly names: readonly string[]; readonly text: string } | null {
  let room = outputBytes - FRAME_BYTES;
  const names: string[] = [];
  const shown: string[] = [];
  for (const tool of shelf.search(goal, MOST_LISTED)) {
    const text = define(tool);
    const size = Buffer.byteLength(text) + 1;
    // One that is too long can still be found and loaded.
    if (size > room) continue;
    room -= size;
    shelf.load(tool.name);
    names.push(tool.name);
    shown.push(text);
  }
  if (names.length === 0) return null;
  const head = `[harness] These tools may fit this task. They are loaded: ${TOOL_SEARCH} runs them with call and arguments.`;
  return { names, text: [head, ...shown].join("\n") };
}

/** `then`: a line behind the definitions. */
async function loaded(
  shelf: Shelf,
  names: readonly string[],
  room: number,
  then?: string,
): Promise<string> {
  // All of them or none, so a wrong name is not lost behind the others.
  const found = names.map((name) => ({ name, text: define(shelf.find(name)) }));
  const shown: string[] = [];
  const left: string[] = [];
  let used = 0;
  for (const { name, text } of found) {
    const size = Buffer.byteLength(text) + 1;
    if (size > room) {
      const why = `the definition of ${name} has ${size} bytes, more than you can be shown (${room})`;
      throw new ToolError("ERR_TOOL_TOO_LARGE", why, "none");
    }
    if (used + size > room) {
      left.push(name);
      continue;
    }
    used += size;
    shown.push(text);
    shelf.load(name);
  }
  if (then !== undefined) shown.push(then);
  if (left.length > 0)
    shown.push(`Not loaded, because the answer would be too long: ${left.join(", ")}.`);
  return shown.join("\n");
}

/** The definition in the form in which a provider would get it, with what the harness knows about the tool. */
export function define(tool: Tool): string {
  const { name, description, parameters, changes, source } = tool;
  const seconds = Math.round(limitsOf(tool).timeoutMs / 1_000);
  const about = `${changes ? "can change something" : "only reads"}, by ${source}, at most ${seconds} s`;
  return `${JSON.stringify({ name, description: visible(description), parameters })}\n(${about})`;
}

/** Name and one line. */
export function lineOf(tool: Tool): string {
  return `${tool.name}: ${firstSentence(tool.line ?? tool.description, MAX_LINE)}`;
}
