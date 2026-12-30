/**
 * The notes of the memory for the person at the terminal (plan §8): the list, one note, a search, and what only a person decides. It is the
 * program of the page (`web/memory.ts`), so both say the same. Whoever decides sees the text first, and the yes counts for that text only.
 */
import type { KernelClient, MethodResults } from "@harness/protocol";
import { type MemoryProgram, RuntimeError } from "@harness/runtime";
import { OWN_TOOL_FLAGS, oneLine } from "@harness/tools";
import { NotAvailable, Refused, UsageError } from "../errors.ts";
import { memoryProgramOf, NOT_SET_UP } from "../web/memory.ts";
import { storedFlags } from "./flags.ts";

type Node = MethodResults["memory.graph"]["nodes"][number];

/** The most that the kernel lists at once, the pinned ones first and then the newest. */
const MOST = 2_000;
const SHORTEST = 4;
/** What the harness may do with the notes and with what was said before, each behind its own switch. */
const SWITCHES = [OWN_TOOL_FLAGS.recall, OWN_TOOL_FLAGS.past, OWN_TOOL_FLAGS.note];

/** `waits`: for a yes. `counts`: a run may find it. `ended`: corrected, refused or over. */
export type Standing = "waits" | "counts" | "ended";

export interface NoteRow {
  readonly note_id: string;
  readonly title: string;
  readonly layer: Node["layer"];
  readonly standing: Standing;
  readonly pinned: boolean;
  readonly rel_path: string;
  readonly updated_at: string;
}

/** A note as it is shown before anybody decides about it. */
export interface SeenNote {
  readonly note_id: string;
  readonly title: string;
  readonly layer: Node["layer"];
  readonly standing: Standing;
  readonly rel_path: string;
  readonly valid_from: string;
  readonly valid_to: string | null;
  /** `user`, or the program that has written it. */
  readonly origin: string;
  readonly body: string;
  /** The digest of what stands here. */
  readonly content_sha256: string;
}

export interface NoteList {
  readonly remembers: Readonly<Record<string, boolean>>;
  readonly notes: readonly NoteRow[];
  /** Notes of the project that are not in the list. */
  readonly left_out: number;
  /** How many wait for a yes, also when the list is shorter. */
  readonly waiting: number;
  /** Files that could not be read, by their place, with the reason and without their words. */
  readonly unread: readonly { readonly rel_path: string; readonly reason: string }[];
}

export interface NoteHit {
  readonly note_id: string;
  readonly title: string;
  readonly rel_path: string;
  readonly passage: string;
  /** Other notes that count too and say something else about the same subject, as the ledger knows it from their headers. */
  readonly disagrees_with: readonly string[];
}

type System = Pick<KernelClient, "call">;

/** The program lives as long as `act`. Only one that is started `asOwner` may do what a person decides. */
export async function withMemory<T>(
  appHome: string,
  act: (program: MemoryProgram) => Promise<T>,
  options: { readonly asOwner?: boolean } = {},
): Promise<T> {
  const program = memoryProgramOf(appHome, options);
  if (program === null) throw new NotAvailable(NOT_SET_UP);
  try {
    return await act(program);
  } catch (error) {
    if (error instanceof RuntimeError && error.code === "ERR_NOT_FOUND")
      throw new UsageError(error.message);
    throw error;
  } finally {
    await program.close();
  }
}

/** Which of the three switches are on for every model or for one of them. */
export async function remembersOf(system: System): Promise<Record<string, boolean>> {
  const rows = await storedFlags(system as KernelClient);
  return Object.fromEntries(
    SWITCHES.map(({ flag_id }) => [
      flag_id,
      rows.some(
        ({ flag_id: id, value }) => id === flag_id && value.kind === "switch" && value.value,
      ),
    ]),
  );
}

export async function listNotes(
  system: System,
  program: MemoryProgram,
  project_id: string,
  limit = MOST,
): Promise<NoteList> {
  const unread = await readFiles(program);
  const { nodes, left_out } = await system.call("memory.graph", { project_id, limit: MOST });
  const rows = nodes.map(rowOf).toSorted((a, b) => RANK[a.standing] - RANK[b.standing]);
  const notes = rows.slice(0, limit);
  return {
    remembers: await remembersOf(system),
    notes,
    left_out: left_out + rows.length - notes.length,
    waiting: rows.filter(({ standing }) => standing === "waits").length,
    unread,
  };
}

/**
 * The note that a person means: its ID, or the beginning of it. A person gives these IDs, so `port` and `port-2` can stand side by side.
 * `isWhole`: nobody reads which one it is before something happens to it, and then the beginning of a name is none.
 */
export async function noteNamed(
  system: System,
  program: MemoryProgram,
  project_id: string,
  typed: string,
  { isWhole = false } = {},
): Promise<string> {
  await readFiles(program);
  const { nodes } = await system.call("memory.graph", { project_id, limit: MOST });
  const ids = nodes.map(({ note_id }) => note_id);
  if (ids.includes(typed)) return typed;
  const like = typed.length < SHORTEST ? [] : ids.filter((id) => id.startsWith(typed));
  const [only, second] = like;
  if (second !== undefined)
    throw new UsageError(`"${typed}" is the beginning of ${like.length} notes. Type more of it`);
  if (only === undefined) throw new UsageError(`this project has no note "${typed}"`);
  if (isWhole)
    throw new UsageError(
      `this project has no note "${typed}". ${oneLine(only, 200)} begins like that, and without a question only a whole name counts`,
    );
  return only;
}

export async function seeNote(program: MemoryProgram, note: string): Promise<SeenNote> {
  const value = await program.ask("inspect", { note });
  if (!isObject(value) || !isObject(value.note) || typeof value.body !== "string")
    throw strange("inspect");
  // The header has passed the reader of the contract in the memory program, so its members have their types.
  const header = value.note as unknown as Header;
  return {
    note_id: header.note_id,
    title: header.title,
    layer: header.layer,
    standing: standingOf(header),
    rel_path: header.rel_path,
    valid_from: header.valid_from,
    valid_to: header.valid_to ?? null,
    origin: header.origin_id,
    body: value.body,
    content_sha256: header.content_sha256,
  };
}

/** What a run finds for these words: a note that waits, has ended or stays private is not among it. */
export async function findNotes(
  program: MemoryProgram,
  project: string,
  query: string,
  limit: number,
): Promise<NoteHit[]> {
  await readFiles(program);
  const value = await program.ask("search", { project, query, limit });
  if (!isObject(value) || !Array.isArray(value.hits)) throw strange("search");
  return value.hits.map((hit: Record<string, unknown>) => ({
    note_id: String(hit.note_id),
    title: String(hit.title ?? ""),
    rel_path: String(hit.rel_path),
    passage: String(hit.passage ?? ""),
    disagrees_with: Array.isArray(hit.conflicts_with) ? hit.conflicts_with.map(String) : [],
  }));
}

/** The three words of a person about a note. Each needs the program of the owner, and counts only for the text that was `seen`. */
export type Decision = "confirm" | "refuse" | "forget";

/** Refuses a decision that has no sense for this note, before anybody is asked. */
export function mustFit(decision: Decision, { note_id, standing }: SeenNote): void {
  if (decision !== "forget" && standing !== "waits")
    throw new UsageError(
      `${note_id} does not wait for your yes: ${standing === "counts" ? "it counts already" : "it has ended"}`,
    );
}

/** What the program says of it afterwards. */
export async function decide(
  owner: MemoryProgram,
  decision: Decision,
  { note_id: note, content_sha256 }: SeenNote,
  reason: string,
): Promise<string> {
  if (decision === "refuse") {
    await owner.ask("reject", { note, claim_sha256: content_sha256, reason });
    return "";
  }
  if (decision === "confirm") {
    const done = await owner.ask("confirm", { note, claim_sha256: content_sha256 });
    // Only when an earlier claim still counts beside it there is something to say.
    const others = isObject(done) && Array.isArray(done.still_in_force) ? done.still_in_force : [];
    return others.length === 0 ? "" : explanationOf(done);
  }
  // Forgetting takes no digest, so the file is looked at once more: the yes was for the text that stood there.
  if ((await seeNote(owner, note)).content_sha256 !== content_sha256)
    throw new Refused("ERR_STALE", `${note} has changed since you read it. Nothing was forgotten`);
  return explanationOf(await owner.ask("forget", { note }));
}

interface Header {
  readonly note_id: string;
  readonly title: string;
  readonly layer: Node["layer"];
  readonly probation: boolean;
  readonly rel_path: string;
  readonly valid_from: string;
  readonly valid_to?: string | null;
  readonly expired_reason?: string | null;
  readonly origin_id: string;
  readonly content_sha256: string;
}

const RANK: Readonly<Record<Standing, number>> = { waits: 0, counts: 1, ended: 2 };

function standingOf(note: {
  readonly probation: boolean;
  readonly valid_to?: string | null | undefined;
}): Standing {
  const end = note.valid_to ?? null;
  if (end !== null && Date.parse(end) <= Date.now()) return "ended";
  return note.probation ? "waits" : "counts";
}

const rowOf = (node: Node): NoteRow => ({
  note_id: node.note_id,
  title: node.title,
  layer: node.layer,
  standing: standingOf(node),
  pinned: node.pinned,
  rel_path: node.rel_path,
  updated_at: node.updated_at,
});

/** The program brings its index in line with the files first, and names the ones that it could not read. */
async function readFiles(program: MemoryProgram): Promise<NoteList["unread"]> {
  const found = await program.ask("problems");
  if (!Array.isArray(found)) throw strange("problems");
  return found.map((one: Record<string, unknown>) => ({
    rel_path: String(one.rel_path),
    reason: String(one.reason),
  }));
}

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const explanationOf = (value: unknown): string =>
  isObject(value) && typeof value.explanation === "string" ? value.explanation : "";

const strange = (op: string) =>
  new RuntimeError("ERR_MEMORY_PROGRAM", `the memory answered ${op} in another form`);
