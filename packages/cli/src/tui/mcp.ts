/**
 * `/mcp`: the MCP servers of this project and of the person (plan M8.2). A server lives in the runs of a task, and no other place starts one:
 * so what a server offers, `/mcp again` and the state of each are there while a task works in this program, and the words say so at any
 * other time. `/mcp off` and `/mcp on` count for the next tasks of the conversation and for the one that works.
 */
import { type McpServers, npxSentence, type ServerStatus } from "@harness/mcp";
import type { Outcome } from "@harness/tools";
import { type Row, serversFor } from "../commands/servers-list.ts";
import { UsageError } from "../errors.ts";
import { languageOf } from "../history/language.ts";
import type { TaskServers } from "../work/task-servers.ts";
import type { Desk } from "./desk.ts";

const WORDS = {
  en: {
    none: "No MCP server is set up. Your own are in config/mcp.json of the app folder, the project's in .mcp.json.",
    noProject: "There is no project here, so its servers are not known.",
    program: "a program",
    npx: npxSentence,
    where: { "your own": "your own", "of the project": "of the project" },
    off: "off for this conversation",
    offNow: (name: string) => `${name} is off for the tasks of this conversation`,
    onNow: (name: string) => `${name} is on again for the tasks of this conversation`,
    unknown: (name: string) => `there is no MCP server named ${name} here`,
    usage:
      "/mcp lists them. /mcp NAME shows what one offers, /mcp again NAME connects to it anew, /mcp off NAME and /mcp on NAME switch it",
    seen: "Nothing is started here. What a server offers is seen while a task works.",
    onlyAtWork: (name: string) =>
      `a server lives in the task that works, and none works in this window now: /mcp ${name} is for then`,
    notInTask: (name: string) => `the task that works has no server ${name}`,
    again: (name: string) => `${name} is connected anew`,
    states: {
      waiting: "not started yet",
      ready: "ready",
      idle: "it has ended, and starts with the next call",
      failed: "failed",
      closed: "closed",
      off: "off for this conversation",
    },
    tools: (names: readonly string[]) =>
      names.length === 0 ? "tools: none" : `tools: ${names.join(", ")}`,
    refused: (name: string, why: string) => `not taken: ${name} (${why})`,
    starts: "You start these by their name. Their words are the server's:",
    resources: "You name these in a message, and their text goes along:",
    noMore: "what else it offers could not be read",
    later: "a tool that is new counts at the latest from the next task on",
    elsewhere: "The task that works in another program keeps it as it is",
  },
  el: {
    none: "Δεν έχει ρυθμιστεί κανένας διακομιστής MCP. Οι δικοί σας είναι στο config/mcp.json του φακέλου της εφαρμογής, του έργου στο .mcp.json.",
    noProject: "Δεν υπάρχει έργο εδώ, άρα οι διακομιστές του δεν είναι γνωστοί.",
    program: "πρόγραμμα",
    npx: (word: "npx" | "npm") =>
      `Το ${word === "npm" ? "npm exec" : word} κοιτά πρώτα μέσα στο έργο, άρα αρχεία του μπορούν να ορίσουν ποιο πρόγραμμα είναι αυτό: το --prefix=/ αμέσως μετά το ${word} το σταματά, εκτός αν ο διακομιστής χρειάζεται πακέτο ή αποθετήριο πακέτων του έργου.`,
    where: { "your own": "δικός σας", "of the project": "του έργου" },
    off: "εκτός για αυτή τη συνομιλία",
    offNow: (name: string) => `το ${name} είναι εκτός για τις εργασίες αυτής της συνομιλίας`,
    onNow: (name: string) =>
      `το ${name} είναι ξανά σε λειτουργία για τις εργασίες αυτής της συνομιλίας`,
    unknown: (name: string) => `δεν υπάρχει διακομιστής MCP με το όνομα ${name} εδώ`,
    usage:
      "/mcp δείχνει όλους. /mcp ΟΝΟΜΑ δείχνει τι προσφέρει ένας, /mcp again ΟΝΟΜΑ συνδέεται ξανά, /mcp off ΟΝΟΜΑ και /mcp on ΟΝΟΜΑ τον αλλάζουν",
    seen: "Τίποτα δεν ξεκινά εδώ. Το τι προσφέρει ένας διακομιστής φαίνεται όσο δουλεύει μια εργασία.",
    onlyAtWork: (name: string) =>
      `ένας διακομιστής ζει μέσα στην εργασία που δουλεύει, και τώρα δεν δουλεύει καμία σε αυτό το παράθυρο: το /mcp ${name} είναι για τότε`,
    notInTask: (name: string) => `η εργασία που δουλεύει δεν έχει διακομιστή ${name}`,
    again: (name: string) => `το ${name} συνδέθηκε ξανά`,
    states: {
      waiting: "δεν ξεκίνησε ακόμη",
      ready: "έτοιμος",
      idle: "τελείωσε, και ξεκινά με την επόμενη κλήση",
      failed: "απέτυχε",
      closed: "έκλεισε",
      off: "εκτός για αυτή τη συνομιλία",
    },
    tools: (names: readonly string[]) =>
      names.length === 0 ? "εργαλεία: κανένα" : `εργαλεία: ${names.join(", ")}`,
    refused: (name: string, why: string) => `δεν το πήραμε: ${name} (${why})`,
    starts: "Αυτά τα ξεκινάτε με το όνομά τους. Τα λόγια τους είναι του διακομιστή:",
    resources: "Αυτά τα ονομάζετε σε ένα μήνυμα, και το κείμενό τους πάει μαζί:",
    noMore: "τα υπόλοιπα που προσφέρει δεν διαβάστηκαν",
    later: "ένα νέο εργαλείο μετρά το αργότερο από την επόμενη εργασία",
    elsewhere: "Η εργασία που δουλεύει σε άλλο πρόγραμμα τον κρατά όπως είναι",
  },
} as const;
type Text = (typeof WORDS)["en" | "el"];

const VERBS = ["off", "on", "again"];

export async function mcp(desk: Desk, words: readonly string[]): Promise<void> {
  const text = WORDS[languageOf(desk.env)];
  const root = desk.facts?.project?.ref.root ?? desk.choices.folder;
  if (root === undefined) return desk.say(text.noProject);
  const { rows, notes } = await serversFor(root, desk.kernel.appHome);
  const [first, second, ...more] = words;
  if (first === undefined) return list(desk, rows, notes, text);
  if (more.length > 0) throw new UsageError(text.usage);
  const has = (name: string) => rows.some((row) => row.name === name);
  // A server can be called `off`. Then the word alone is its name.
  if (second === undefined) {
    const row = rows.find(({ name }) => name === first);
    if (row !== undefined) return show(desk, row, text);
    if (VERBS.includes(first)) throw new UsageError(text.usage);
    return desk.say(text.unknown(first));
  }
  if (!VERBS.includes(first)) throw new UsageError(text.usage);
  if (!has(second)) return desk.say(text.unknown(second));
  if (first === "again") return again(desk, second, text);
  return setOn(desk, second, first === "on", text);
}

/** The servers of the task that works in this window, or null. */
const live = (desk: Desk): TaskServers | null => desk.task?.servers ?? null;

const lineOf = (row: Row, state: string | null, text: Text): string =>
  [
    row.name,
    row.kind === "program" ? text.program : row.origin,
    text.where[row.where],
    ...(state === null ? [] : [state]),
  ].join("  ");

const stateOf = (status: ServerStatus | undefined, text: Text): string | null =>
  status === undefined
    ? null
    : [text.states[status.state], ...(status.problem === null ? [] : [status.problem])].join(": ");

function list(desk: Desk, rows: readonly Row[], notes: readonly string[], text: Text) {
  for (const note of notes) desk.say(note);
  if (rows.length === 0) return desk.say(text.none);
  const states = live(desk)?.status() ?? [];
  const off = new Set(desk.choices.offServers);
  for (const row of rows) {
    const state = stateOf(
      states.find(({ name }) => name === row.name),
      text,
    );
    desk.view.note(lineOf(row, off.has(row.name) ? text.off : state, text));
    if (row.looks_into_project !== undefined) desk.say(text.npx(row.looks_into_project));
  }
  if (states.length === 0) desk.view.note(text.seen);
}

/** What one server offers, asked now of the server itself. */
async function show(desk: Desk, row: Row, text: Text): Promise<void> {
  const servers = live(desk);
  const its = servers?.of(row.name) ?? null;
  const status = its?.status().find(({ name }) => name === row.name);
  if (its === null || status === undefined) {
    desk.view.note(lineOf(row, desk.choices.offServers.includes(row.name) ? text.off : null, text));
    if (row.looks_into_project !== undefined) desk.say(text.npx(row.looks_into_project));
    return desk.say(servers === null ? text.onlyAtWork(row.name) : text.notInTask(row.name));
  }
  const lines = [lineOf(row, stateOf(status, text), text)];
  if (status.state === "ready") {
    lines.push(text.tools(status.tools));
    for (const { tool, why } of status.refused) lines.push(text.refused(tool, why));
    lines.push(...(await desk.command((stop) => offered(its, status, text, stop))));
  }
  desk.view.page(row.name, lines.join("\n"));
}

async function offered(
  servers: McpServers,
  { name, offers }: ServerStatus,
  text: Text,
  signal: AbortSignal,
): Promise<string[]> {
  const parts: [string, Outcome][] = [[text.starts, await servers.starts(name, signal)]];
  if (offers.resources) parts.push([text.resources, await servers.resources(name, signal)]);
  return parts.flatMap(([title, outcome]) => {
    if (!outcome.ok) return ["", `${text.noMore}: ${outcome.text}`];
    return outcome.text === "" ? [] : ["", title, outcome.text];
  });
}

/** Each start is asked for, as every start of a server is. */
async function again(desk: Desk, name: string, text: Text): Promise<void> {
  const servers = live(desk);
  if (servers === null) return desk.say(text.onlyAtWork(`again ${name}`));
  const end = await desk.command((stop) => servers.again(name, stop));
  tellEnd(desk, end, { done: text.again(name), missing: text.notInTask(name) }, text);
}

/** For the next tasks of the conversation, and for the one that works. */
async function setOn(desk: Desk, name: string, on: boolean, text: Text): Promise<void> {
  if (on) desk.choices.onServer(name);
  else desk.choices.offServer(name);
  const done = on ? text.onNow(name) : text.offNow(name);
  const servers = live(desk);
  if (servers === null)
    return desk.view.note(desk.task === null ? done : `${done}. ${text.elsewhere}`);
  const end = await desk.command((stop) => servers.setOn(name, on, stop));
  // A task without this server has nothing to switch, and the next one has it as the person wants it.
  tellEnd(desk, end, { done, missing: done, isOff: !on }, text);
}

function tellEnd(
  desk: Desk,
  end: Outcome | null,
  {
    done,
    missing,
    isOff = false,
  }: { readonly done: string; readonly missing: string; readonly isOff?: boolean },
  text: Text,
) {
  if (end === null) return desk.view.note(missing);
  if (!end.ok) return desk.say(end.text);
  desk.view.note(isOff ? done : `${done}. ${text.later}`);
}
