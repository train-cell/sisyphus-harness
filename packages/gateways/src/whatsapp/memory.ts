/**
 * The memory of the owner from WhatsApp (plan §13, function 5, R5, R39). The channel reads the memory through one client: the memory program
 * (`MemoryProgram` of the runtime, `python -m harness_memory`), which the command gives to `memoryPortOf`. This module only reads the answers
 * of that client and says what they mean for the channel; it starts no program of its own. The phone's client never speaks for the owner.
 */
import { GatewayError } from "../core/errors.ts";

export interface MemoryHit {
  readonly title: string;
  readonly passage: string;
}

/** What the commands `/recall` and `/remember` need from the memory. */
export interface MemoryPort {
  search(project: string, query: string): Promise<readonly MemoryHit[]>;
  /** The note is kept in the waiting list until the owner confirms it. A note with `#noai` in it is refused with ERR_NOTE_HIDDEN. */
  remember(project: string, title: string, body: string): Promise<void>;
  /** The notes that wait for the owner's confirmation. */
  waiting(project: string): Promise<readonly WaitingNote[]>;
  /** The owner's yes to one note. Only a program that a person sits in front of can say it; the phone's program cannot. */
  confirm(noteId: string, contentSha256: string): Promise<void>;
  close(): Promise<void>;
}

/** A note that waits for the owner's confirmation. Its digest is the one the person is shown and confirms. */
export interface WaitingNote {
  readonly note_id: string;
  readonly title: string;
  readonly content_sha256: string;
}

/** The one client of the memory program: a question goes in with its operation, and the answer comes back as the program wrote it. */
export interface MemoryClient {
  ask(op: string, members: object): Promise<unknown>;
  close(): Promise<void>;
}

/** A string that a field of an answer must hold; anything else is an answer this module does not know. */
function stringOf(value: unknown, field: string): string {
  if (typeof value !== "string")
    throw new GatewayError("ERR_MEMORY_ANSWER", `the memory answered with a wrong ${field}`);
  return value;
}

/**
 * The port of the channel over one client. A refusal of the program keeps its code (for example ERR_NOTE_HIDDEN), so the channel answers the
 * same way whatever the client is.
 */
export function memoryPortOf(client: MemoryClient): MemoryPort {
  const ask = async (op: string, members: object): Promise<unknown> => {
    try {
      return await client.ask(op, members);
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      // The program's own message may name a note or a file, so the channel keeps only the code and says what it means itself.
      if (error instanceof Error && typeof code === "string")
        throw new GatewayError(code, `the memory program refused the request (${code})`);
      throw error;
    }
  };
  return {
    async search(project, query) {
      const answer = (await ask("search", { project, query })) as { hits?: unknown };
      if (!Array.isArray(answer.hits))
        throw new GatewayError("ERR_MEMORY_ANSWER", "the memory answered without hits");
      return answer.hits.map((hit: { title?: unknown; passage?: unknown }) => ({
        title: stringOf(hit.title, "title"),
        passage: typeof hit.passage === "string" ? hit.passage : "",
      }));
    },
    async remember(project, title, body) {
      await ask("remember", { claim: { project, layer: "semantic", title, body } });
    },
    async waiting(project) {
      const answer = (await ask("waiting", { project })) as unknown;
      if (!Array.isArray(answer))
        throw new GatewayError("ERR_MEMORY_ANSWER", "the memory answered without a list");
      return answer.map((item: unknown): WaitingNote => {
        const { note } = item as { readonly note: Record<string, unknown> };
        return {
          note_id: stringOf(note.note_id, "note_id"),
          title: stringOf(note.title, "title"),
          content_sha256: stringOf(note.content_sha256, "content_sha256"),
        };
      });
    },
    async confirm(noteId, contentSha256) {
      await ask("confirm", { note: noteId, claim_sha256: contentSha256 });
    },
    close: () => client.close(),
  };
}
