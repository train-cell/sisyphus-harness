/**
 * The text of the last documents that `read` gave, kept in memory and never on the disk. A page of a document asks for its text again, and
 * the program would parse the whole document for each page. So the text is kept by the digest of the bytes of the document: for the last few
 * documents, and within a bound of bytes of text together. A document whose text is over the bound is not kept at all. Pages that are read at
 * the same moment wait for one reader.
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
  /** What is parsed right now, each with the stop of whoever asked first: a model asks for several pages in one answer. */
  const parsing = new Map<
    string,
    { readonly text: Promise<DocumentText>; readonly stop: AbortSignal }
  >();

  const keep = (key: string, answer: DocumentText) => {
    const size = Buffer.byteLength(answer.text, "utf8");
    if (size > bounds.bytes) return;
    kept.set(key, answer);
    bytes += size;
    for (const [oldest, dropped] of kept) {
      if (kept.size <= bounds.documents && bytes <= bounds.bytes) break;
      kept.delete(oldest);
      bytes -= Buffer.byteLength(dropped.text, "utf8");
    }
  };

  return async (content, signal) => {
    const key = createHash("sha256").update(content).digest("hex");
    for (let other = parsing.get(key); other !== undefined; other = parsing.get(key)) {
      try {
        return await before(signal, other.text);
      } catch (error) {
        // A document that cannot be read is the same for everybody. A reader that was stopped has said nothing about it.
        if (signal.aborted || !other.stop.aborted) throw error;
      }
    }
    const found = kept.get(key);
    if (found !== undefined) {
      kept.delete(key);
      kept.set(key, found);
      return found;
    }
    const text = reader(content, signal).finally(() => parsing.delete(key));
    parsing.set(key, { text, stop: signal });
    const answer = await text;
    keep(key, answer);
    return answer;
  };
}

/** The answer of somebody else's work, or the stop of the one who waits for it, whichever comes first. */
async function before<T>(signal: AbortSignal, work: Promise<T>): Promise<T> {
  signal.throwIfAborted();
  const { promise: stopped, reject } = Promise.withResolvers<never>();
  const stop = () => reject(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  try {
    return await Promise.race([work, stopped]);
  } finally {
    signal.removeEventListener("abort", stop);
  }
}
