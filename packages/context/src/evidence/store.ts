/**
 * Long content behind handles (plan 7.1 step 5, H4 step 5). The whole text lies in the blob store of the kernel, and
 * `evidence://<id>` names it. A handle is no key: whoever reads it says for which project, and the kernel gives the
 * content of another project to nobody.
 */
import { createHash } from "node:crypto";
import type { KernelClient } from "@harness/protocol";
import { ContextError, codeOf } from "../errors.ts";

export interface EvidenceStore {
  /**
   * Keeps a text for a project. The same text has the same handles. A long text has several, in order, and whoever writes
   * about it names all of them: the kernel keeps only what somebody names.
   */
  keep(projectId: string, text: string): Promise<readonly string[]>;
  /** The text behind the handles, joined. One handle of several gives its piece. */
  read(projectId: string, handles: string | readonly string[]): Promise<string>;
}

const HANDLE = /^evidence:\/\/([0-9a-f]{64})$/;
/** The largest content of one call of the kernel. */
export const PIECE_BYTES = 1 << 20;

const handleOf = (sha256: string): string => `evidence://${sha256}`;

function digestIn(handle: string): string {
  const digest = HANDLE.exec(handle)?.[1];
  if (digest === undefined) {
    throw new ContextError("ERR_EVIDENCE_HANDLE", "this is no handle of kept content");
  }
  return digest;
}

/** Every handle that a text names, in order. */
export function handlesIn(text: string): string[] {
  return [...new Set(text.match(/evidence:\/\/[0-9a-f]{64}(?![0-9a-f])/g) ?? [])];
}

const missing = () =>
  // Nobody says whether another project has it.
  new ContextError("ERR_EVIDENCE_NOT_FOUND", "this project has no content with this handle");

function piecesOf(text: string): Buffer[] {
  const bytes = Buffer.from(text, "utf8");
  const count = Math.max(1, Math.ceil(bytes.length / PIECE_BYTES));
  return Array.from({ length: count }, (_, at) =>
    bytes.subarray(at * PIECE_BYTES, (at + 1) * PIECE_BYTES),
  );
}

/** Reads piece after piece. A letter may be cut between two of them, so they are joined as bytes. */
async function joined(
  handles: string | readonly string[],
  read: (sha256: string) => Promise<Buffer>,
): Promise<string> {
  const pieces: Buffer[] = [];
  for (const handle of [handles].flat()) pieces.push(await read(digestIn(handle)));
  return Buffer.concat(pieces).toString("utf8");
}

export class KernelEvidence implements EvidenceStore {
  readonly #kernel: Pick<KernelClient, "call">;

  constructor(kernel: Pick<KernelClient, "call">) {
    this.#kernel = kernel;
  }

  async keep(projectId: string, text: string): Promise<readonly string[]> {
    const handles: string[] = [];
    for (const piece of piecesOf(text)) {
      const stored = await this.#kernel.call("store.put_blob", {
        project_id: projectId,
        retention_class: "session",
        data_hex: piece.toString("hex"),
      });
      handles.push(handleOf(stored.sha256));
    }
    return handles;
  }

  read(projectId: string, handles: string | readonly string[]): Promise<string> {
    return joined(handles, async (sha256) => {
      try {
        const blob = await this.#kernel.call("store.get_blob", { sha256, project_id: projectId });
        if (blob.length !== blob.total) {
          throw new ContextError("ERR_EVIDENCE_CUT", "the kept content is longer than one piece");
        }
        return Buffer.from(blob.data_hex, "hex");
      } catch (error) {
        throw codeOf(error) === "ERR_NOT_FOUND" ? missing() : error;
      }
    });
  }
}

/** Kept content in memory, for tests and for a session without a kernel. It has the same rule about projects. */
export class MemoryEvidence implements EvidenceStore {
  readonly #kept = new Map<string, Buffer>();

  async keep(projectId: string, text: string): Promise<readonly string[]> {
    return piecesOf(text).map((piece) => {
      const sha256 = createHash("sha256").update(piece).digest("hex");
      this.#kept.set(`${projectId}\n${sha256}`, piece);
      return handleOf(sha256);
    });
  }

  read(projectId: string, handles: string | readonly string[]): Promise<string> {
    return joined(handles, async (sha256) => {
      const piece = this.#kept.get(`${projectId}\n${sha256}`);
      if (piece === undefined) throw missing();
      return piece;
    });
  }
}
