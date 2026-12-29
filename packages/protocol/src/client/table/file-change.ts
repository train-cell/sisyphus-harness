/** A change of files that waits for the yes of a person (`methods/file_questions.rs`, D225): what a tool tells the kernel, and what the question keeps. */
import type { ContractTypes } from "../../contracts.generated.ts";
import { int, list, nullable, object, oneOf, optional, str } from "../checks.ts";

type ApprovalRecord = ContractTypes["ApprovalRecord"];

/** The bytes from `at` on that go, and the text that comes in their place. */
export interface FileEdit {
  readonly at: number;
  readonly gone: number;
  readonly text: string;
}

/** Why a question shows no lines of a file. */
export type UntoldLines = "too_large" | "private";

export interface FileToChange {
  /** Null for a file that is not there yet. */
  readonly before_sha256: string | null;
  readonly after_sha256: string;
  /** For the question. Whoever uses the yes names only the digests. */
  readonly edit?: FileEdit;
  readonly why?: UntoldLines;
}

export interface FilesChange {
  readonly tool: string;
  /** One for each path of the request, in the same order. */
  readonly files: readonly FileToChange[];
}

export const filesChange = object<FilesChange>({
  tool: str,
  files: list(
    object<FileToChange>({
      before_sha256: nullable(str),
      after_sha256: str,
      edit: optional(object<FileEdit>({ at: int, gone: int, text: str })),
      why: optional(oneOf("too_large", "private")),
    }),
  ),
});

/** One file as the person is asked about it. */
export interface AskedFile {
  /** As the project names it. */
  readonly path: string;
  readonly before_sha256: string | null;
  readonly after_sha256: string;
  /** Null when its lines are not shown. */
  readonly added: number | null;
  readonly removed: number | null;
  /** So many of its lines had no room. */
  readonly missing: number;
  /** So many of the shown lines are not whole: a stored secret is covered in them, or they are longer than 2,000 characters. */
  readonly partial: number;
  readonly why: UntoldLines | null;
}

export interface AskedFiles {
  readonly tool: string;
  readonly files: readonly AskedFile[];
  /** The digest of the lines (`ChangedLines[]`) in the store, for the project of the question. */
  readonly lines: string;
}

/** The lines of one file, in the order of `AskedFiles.files`. `~`: some equal lines are left out here. */
export interface ChangedLines {
  readonly path: string;
  readonly lines: readonly {
    readonly sign: " " | "+" | "-" | "~";
    readonly old: number | null;
    readonly now: number | null;
    readonly text: string;
  }[];
}

/** The files that a question would change, or null when it is about something else. The kernel has written and sealed them. */
export function askedFiles({
  scopes,
  payload,
}: Pick<ApprovalRecord, "scopes" | "payload">): AskedFiles | null {
  if (!scopes.some((scope) => scope === "fs_write")) return null;
  const { file_change: change } = payload as { file_change?: Partial<AskedFiles> };
  return Array.isArray(change?.files) && typeof change.lines === "string"
    ? (change as AskedFiles)
    : null;
}
