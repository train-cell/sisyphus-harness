/**
 * The text of the last documents that `read` gave, kept in memory and never on the disk. A page of a document asks for its text again, and
 * the program would parse the whole document for each page. So the text is kept by the digest of the bytes of the document: for the last few
 * documents, and within a bound of bytes of text together. A document whose text is over the bound is not kept at all.
 */
import { createHash } from "node:crypto";
import type { DocumentReader, DocumentText } from "./document.ts";

export interface DocumentCacheBounds {
  /** How many documents are kept. */
  readonly documents: number;
  /** How many bytes of text are kept together. */
  readonly bytes: number;
}

/** The last few documents of a run, and at most 16 MiB of their text. */
export const DOCUMENT_CACHE: DocumentCacheBounds = { documents: 4, bytes: 16 << 20 };

export function withDocumentCache(
  reader: DocumentReader,
  bounds: DocumentCacheBounds = DOCUMENT_CACHE,
): DocumentReader {
  // The order of the map is the order of use: the first entry is the one that was used least.
  const kept = new Map<string, DocumentText>();
  let bytes = 0;
  return async (content, signal) => {
    const key = createHash("sha256").update(content).digest("hex");
    const found = kept.get(key);
    if (found !== undefined) {
      kept.delete(key);
      kept.set(key, found);
      return found;
    }
    const answer = await reader(content, signal);
    const size = Buffer.byteLength(answer.text, "utf8");
    if (size <= bounds.bytes) {
      kept.set(key, answer);
      bytes += size;
      for (const [oldest, dropped] of kept) {
        if (kept.size <= bounds.documents && bytes <= bounds.bytes) break;
        kept.delete(oldest);
        bytes -= Buffer.byteLength(dropped.text, "utf8");
      }
    }
    return answer;
  };
}
