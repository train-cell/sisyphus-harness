/**
 * A session as a tree (plan 7.6 "Session tree"). Every entry names the one before it, so a person can go back to any of them and
 * go on from there. Nothing is taken away: what came after stays where it was, as another branch.
 *
 * To go somewhere is to begin the next run there (`RunDeps.history`). Files are another matter: `Snapshots.rewind` brings them back.
 */
import type { Message } from "@earendil-works/pi-ai";
import type { EntryNode, KernelClient } from "@harness/protocol";
import { type Clock, systemClock } from "../clock.ts";
import { RuntimeError } from "../errors.ts";
import { digestIn, followsIn, type RunEvent } from "../kernel/run-store.ts";
import { saidByProgram, wholeUpTo } from "../loop/conversation.ts";
import type { History } from "../loop/ports.ts";
import { readRecorded } from "../loop/resume.ts";

const PAGE = 500;
/** A summary is short. The whole branch stays in the session. */
const MAX_SUMMARY_CHARS = 8_000;

export interface Said {
  readonly node: EntryNode;
  readonly message: Message;
}

export class SessionTree {
  readonly sessionId: string;
  /** Every entry of every branch, in the order in which they were written. */
  readonly nodes: readonly EntryNode[];
  /** Runs that have not ended. */
  readonly openRuns: readonly string[];
  readonly #byId: ReadonlyMap<string, EntryNode>;
  readonly #children: ReadonlyMap<string | null, readonly EntryNode[]>;

  constructor(sessionId: string, nodes: readonly EntryNode[], openRuns: readonly string[]) {
    this.sessionId = sessionId;
    this.nodes = nodes;
    this.openRuns = openRuns;
    this.#byId = new Map(nodes.map((node) => [node.entry.entry_id, node]));
    this.#children = Map.groupBy(nodes, ({ entry }) => entry.parent_entry_id);
  }

  get(entryId: string): EntryNode {
    const node = this.#byId.get(entryId);
    if (node !== undefined) return node;
    throw new RuntimeError("ERR_NOT_FOUND", `the session has no entry ${entryId}`);
  }

  /** The entries right after this one, or with null the beginnings of the session. */
  after(entryId: string | null): readonly EntryNode[] {
    return this.#children.get(entryId) ?? [];
  }

  /** The end of each branch. */
  get leaves(): readonly EntryNode[] {
    return this.nodes.filter(({ entry }) => !this.#children.has(entry.entry_id));
  }

  /** Where the session is: its newest entry. */
  get last(): EntryNode | null {
    return this.nodes.at(-1) ?? null;
  }

  /** From the beginning to this entry. */
  path(entryId: string): readonly EntryNode[] {
    const path: EntryNode[] = [];
    for (let at: string | null = entryId; at !== null; at = this.get(at).entry.parent_entry_id) {
      path.push(this.get(at));
    }
    return path.reverse();
  }

  /** What is left behind when somebody goes from one entry to another: the entries that the new place does not have. */
  between(from: string, to: string): readonly EntryNode[] {
    const stays = new Set(this.path(to).map(({ entry }) => entry.entry_id));
    return this.path(from).filter(({ entry }) => !stays.has(entry.entry_id));
  }
}

const phaseOf = (payload: RunEvent["payload"]): unknown =>
  (payload as { readonly phase?: unknown }).phase;

/** The conversation up to an entry that is there. */
type Placed = History & { readonly entry: string };

/** The ID of a conversation in which somebody has only asked something beside another one begins so. No list of conversations shows it. */
export const ASIDE = "aside-";

export class SessionTrees {
  readonly #kernel: Pick<KernelClient, "call">;
  readonly #clock: Clock;

  /** `kernel` is a connection of the system. */
  constructor(kernel: Pick<KernelClient, "call">, clock: Clock = systemClock) {
    this.#kernel = kernel;
    this.#clock = clock;
  }

  async read(sessionId: string): Promise<SessionTree> {
    const nodes: EntryNode[] = [];
    for (;;) {
      const page = await this.#kernel.call("ledger.session_entries", {
        session_id: sessionId,
        after: nodes.at(-1)?.seq ?? 0,
        limit: PAGE,
      });
      nodes.push(...page.nodes);
      if (page.nodes.length < PAGE) return new SessionTree(sessionId, nodes, page.open_runs);
    }
  }

  /**
   * The place from which the next run goes on. `summary` tells the model in a few words what happened on the branch that is
   * left. It becomes an entry of its own behind the target, so the branch and the target stay as they were.
   */
  async goTo(tree: SessionTree, entryId: string, summary?: string): Promise<Placed> {
    const { entry } = tree.get(entryId);
    if (summary === undefined) return this.#place(tree, entryId);
    if (summary.trim() === "" || summary.length > MAX_SUMMARY_CHARS) {
      throw new RuntimeError(
        "ERR_SUMMARY_INVALID",
        `the summary of a branch has 1 to ${MAX_SUMMARY_CHARS} characters`,
      );
    }
    const project = await this.#projectOf(tree.sessionId);
    const added = await this.#kernel.call("ledger.append_entry", {
      session_id: tree.sessionId,
      parent_entry_id: entryId,
      turn_index: entry.turn_index,
      role: "summary",
      body: summary,
      project_id: project,
    });
    return this.#place(await this.read(tree.sessionId), added.entry_id);
  }

  /**
   * A session of its own that begins with the way to this entry. It has the words and none of the rights: approvals and effects
   * belong to the runs of the first session, so every run of the fork asks for its own.
   */
  async fork(
    tree: SessionTree,
    entryId: string,
  ): Promise<{ readonly sessionId: string; readonly history: History }> {
    const { entry } = tree.get(entryId);
    const session = await this.#kernel.call("ledger.fork_session", {
      source_id: tree.sessionId,
      at_turn: entry.turn_index,
      at_entry: entryId,
    });
    const fork = await this.read(session.session_id);
    const { last } = fork;
    if (last === null) throw new RuntimeError("ERR_RECORD_GONE", "the fork has no entries");
    return {
      sessionId: session.session_id,
      history: await this.#place(fork, last.entry.entry_id),
    };
  }

  /** What the program itself has said to the model in one run, in its order. */
  async saidIn(tree: SessionTree, runId: string): Promise<readonly string[]> {
    const project = await this.#projectOf(tree.sessionId);
    const said: string[] = [];
    for (const node of tree.nodes) {
      if (node.run_id !== runId || node.entry.role !== "program") continue;
      const { content } = await this.#wordsOf(node, project);
      if (typeof content === "string") said.push(content);
    }
    return said;
  }

  /** Every message from the beginning to this entry, as the model had it, each with its place. */
  async said(tree: SessionTree, entryId: string): Promise<readonly Said[]> {
    const project = await this.#projectOf(tree.sessionId);
    const said: Said[] = [];
    for (const node of tree.path(entryId))
      said.push({ node, message: await this.#message(node, project) });
    return said;
  }

  /** The message of one entry alone, as the model had it or gave it. */
  async messageAt(tree: SessionTree, entryId: string): Promise<Message> {
    return this.#message(tree.get(entryId), await this.#projectOf(tree.sessionId));
  }

  /**
   * The conversation up to this entry as the model of the last run on the way had it, with whatever took the place of older messages. What was
   * added since then without a run, such as a command of the person, comes behind it. Null when only the entries say it: the run has given its
   * conversation no other form, it went on behind this place, another run has written in between, or the beginning of its record is gone.
   */
  async asSent(tree: SessionTree, entryId: string): Promise<Placed | null> {
    const path = tree.path(entryId);
    const last = path.findLastIndex(({ run_id }) => run_id !== null);
    const end = path[last];
    if (end === undefined || end.run_id === null) return null;
    const { run_id } = end;
    const isOwn = (node: EntryNode) => node.run_id === run_id;
    const first = path.findIndex(isOwn);
    if (!path.slice(first, last + 1).every(isOwn)) return null;
    if (tree.after(end.entry.entry_id).some(isOwn)) return null;
    const events = await this.#eventsOf(run_id);
    const from = events?.findLastIndex(({ payload }) => phaseOf(payload) === "context") ?? -1;
    if (events === null || from < 0) return null;
    // Its record begins where the way here does, so nothing that stands before it is missing.
    const began = events.map(followsIn).find((follows) => follows !== null);
    if ((began?.entry ?? null) !== (path[first - 1]?.entry.entry_id ?? null)) return null;
    const project = await this.#projectOf(tree.sessionId);
    const { messages } = await readRecorded(
      { events: events.slice(from) },
      { read: async (handles) => (await this.#kept(handles, project)).toString("utf8") },
    );
    const since: Message[] = [];
    for (const node of path.slice(last + 1)) since.push(await this.#message(node, project));
    return this.#placed(tree, entryId, project, [...messages, ...since]);
  }

  async #place(tree: SessionTree, entryId: string): Promise<Placed> {
    const messages = (await this.said(tree, entryId)).map(({ message }) => message);
    return this.#placed(tree, entryId, await this.#projectOf(tree.sessionId), messages);
  }

  #placed(
    tree: SessionTree,
    entryId: string,
    projectId: string,
    messages: readonly Message[],
  ): Placed {
    return {
      entry: entryId,
      // Behind the turns of every branch: the session has one snapshot for each turn (`ledger.save_turn_snapshot`).
      turn: tree.nodes.reduce((last, { entry }) => Math.max(last, entry.turn_index), 0),
      messages: wholeUpTo(messages, this.#clock.now()),
      // Only a message in one piece has the digest of its text as its name.
      kept: {
        projectId,
        handles: tree
          .path(entryId)
          .flatMap(({ message }) => (message?.length === 1 ? message : [])),
      },
    };
  }

  /** The record of a run without the frames of text. Null when its beginning is gone. */
  async #eventsOf(run_id: string): Promise<RunEvent[] | null> {
    const events: RunEvent[] = [];
    for (let after_seq = 0; ; ) {
      const page = await this.#kernel.call("run.events", { run_id, after_seq, limit: PAGE });
      if (page.reset !== undefined) return null;
      events.push(...page.events.filter(({ event_type }) => event_type !== "token_delta"));
      after_seq = page.last_seq;
      if (page.events.length === 0 || after_seq >= page.head_seq) return events;
    }
  }

  /** The message as the model had it, or the text of an entry that never was one. */
  async #message(node: EntryNode, project: string): Promise<Message> {
    const message = await this.#wordsOf(node, project);
    // The entry knows it for sure. A message from before the mark, or the goal that an agent wrote for another one, does not say it itself.
    return ["program", "summary"].includes(node.entry.role) ? saidByProgram(message) : message;
  }

  async #wordsOf({ entry, message }: EntryNode, project: string): Promise<Message> {
    if (message !== null)
      return JSON.parse((await this.#kept(message, project)).toString("utf8")) as Message;
    const text = (await this.#blob(entry.content_sha256, project)).toString("utf8");
    const content =
      entry.role === "summary"
        ? `The user went back to this point. What happened on the branch that was left:\n${text}`
        : text;
    return { role: "user", content, timestamp: Date.parse(entry.created_at) };
  }

  async #kept(handles: readonly string[], project: string): Promise<Buffer> {
    const pieces: Buffer[] = [];
    for (const handle of handles) pieces.push(await this.#blob(digestIn(handle), project));
    return Buffer.concat(pieces);
  }

  async #blob(sha256: string, project_id: string): Promise<Buffer> {
    const pieces: Buffer[] = [];
    for (let offset = 0; ; ) {
      const part = await this.#kernel.call("store.get_blob", { sha256, project_id, offset });
      pieces.push(Buffer.from(part.data_hex, "hex"));
      offset += part.length;
      if (offset >= part.total) return Buffer.concat(pieces);
    }
  }

  async #projectOf(session_id: string): Promise<string> {
    const { project_id } = await this.#kernel.call("ledger.session_get", { session_id });
    return project_id ?? "home";
  }
}
