/** Files that hold text and are no text files: PDF, what Word, Excel, PowerPoint and OpenDocument write, and notebooks. */
import { extname } from "node:path";

export interface DocumentText {
  readonly text: string;
  /** What is in the file and not in the text, for example macros. */
  readonly notes: readonly string[];
}

/** Opens a document behind a wall and gives its text (`python/harness_documents`). It throws a `ToolError` when it cannot. */
export type DocumentReader = (bytes: Buffer, signal: AbortSignal) => Promise<DocumentText>;

/** A document has pictures in it, so it is larger than a text of the same length. */
export const MAX_DOCUMENT_BYTES = 32 << 20;

const ENDINGS = new Set([
  ".pdf",
  ".docx",
  ".docm",
  ".xlsx",
  ".xlsm",
  ".pptx",
  ".pptm",
  ".odt",
  ".ods",
  ".odp",
  ".ipynb",
]);

export const isDocument = (path: string): boolean => ENDINGS.has(extname(path).toLowerCase());
