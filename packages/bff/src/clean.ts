/**
 * No answer and no stream of this server shows a stored secret (plan Appendix B "Redaction"). Every text goes through the redactor of
 * the kernel, which alone knows the secrets, on its way into the one writer of the answers (`routes/web.ts`) and the one of the streams
 * (`stream/clean.ts`). So a new route has it without doing anything. The kernel is asked once for an answer, with all its texts. When it
 * cannot be asked, nothing is shown: an answer that nobody has looked at is no answer.
 */
import type { MethodParams, MethodResults } from "@harness/protocol";
import { ApiError, apiErrorOf } from "./errors.ts";
import { read } from "./kernel.ts";
import type { KernelLine } from "./sessions.ts";
import { NEEDS } from "./table.ts";

export type Piece = MethodParams["trust.redact_many"]["pieces"][number];
export type PieceShown = MethodResults["trust.redact_many"]["pieces"][number];

/** What stands where a secret was. */
const MARK = "***";
/** No secret has fewer bytes, so a shorter text has none. */
const SMALLEST = 8;
/** So many bytes go to the kernel in one question. It takes a line of 4 MiB, and the pieces of a stream come on top. */
const MOST_BYTES = 2_500_000;
/** The parts in which one long base64 text is asked for, and how far each reaches into the next: the longest secret in base64 has fewer letters. */
const PART_LETTERS = 2_000_000;
const REACH_LETTERS = 100_000;

const NO_NAMES: ReadonlySet<string> = new Set();

export interface Cleaned {
  /** The texts that had a secret, and how each may be seen. */
  readonly changed: ReadonlyMap<string, string>;
  readonly pieces: readonly PieceShown[];
  readonly settled: number;
}

export class Cleaner {
  readonly #line: KernelLine | null;

  /** `line` is the connection of the system: the kernel shows its redactor to nobody else. */
  constructor(line: KernelLine | null) {
    this.#line = line;
  }

  /** Asks for all these texts, and for the pieces of one text that is still written. */
  async ask(texts: Iterable<string>, pieces: readonly Piece[] = []): Promise<Cleaned> {
    const line = this.#line;
    const groups = groupsOf(texts);
    if (pieces.length > 0 && groups.length === 0) groups.push([]);
    if (groups.length === 0) return { changed: new Map(), pieces: [], settled: 0 };
    if (line === null) throw new ApiError(503, "ERR_UNAVAILABLE", NEEDS.system);
    const found = await Promise.all(
      groups.map((group, at) =>
        read(line, (kernel) =>
          kernel.call("trust.redact_many", { texts: group, pieces: at === 0 ? pieces : [] }),
        ),
      ),
    );
    const changed = found.flatMap((one, at) =>
      one.changed.map((text) => [groups[at]?.[text.at] ?? "", text.text] as const),
    );
    const [first] = found;
    return {
      changed: new Map(changed),
      pieces: first?.pieces ?? [],
      settled: first?.settled ?? 0,
    };
  }

  /**
   * A value as it may be seen: every text in it and every name of a member. Texts and not their JSON, because an escape in the JSON would
   * hide a secret. `asIs` names members that hold what this program itself has made for this reader.
   */
  async value<T>(
    value: T,
    asIs: ReadonlySet<string> = NO_NAMES,
  ): Promise<{ readonly value: T; readonly isChanged: boolean }> {
    const texts = new Set<string>();
    gather(value, asIs, texts);
    const { changed } = await this.ask(texts);
    if (changed.size === 0) return { value, isChanged: false };
    return { value: rebuilt(value, asIs, changed) as T, isChanged: true };
  }

  /**
   * Whether bytes that are shown as they are, such as those of a picture, have a secret in them. Nobody can put stars into a picture. They
   * are asked for in base64, in which the kernel finds a secret at any place, because a text can hold no other bytes.
   */
  async isIn(bytes: Buffer): Promise<boolean> {
    const text = bytes.toString("base64");
    const parts: string[] = [];
    for (let at = 0; at < text.length; at += PART_LETTERS)
      parts.push(text.slice(at, at + PART_LETTERS + REACH_LETTERS));
    return (await this.ask(parts)).changed.size > 0;
  }

  /**
   * Whether a text that was shown may be saved over the real one. It may not when a secret was hidden in what is there now, `now`, and the
   * mark of that stands in what comes, `next`: the real text would be lost.
   */
  async mayReplace(now: unknown, next: unknown): Promise<void> {
    if (hasMark(next) && (await this.value(now)).isChanged) throw starsInPlace();
  }

  /**
   * Whether a text may be saved while the page also shows an older version, `before`, that can be brought back. It may not when it has a
   * line of that version in which a secret was hidden. Stars that a person has written into another line are their own.
   */
  async mayBringBack(before: string, next: string): Promise<void> {
    if (!hasMark(next)) return;
    const shown = await this.value(before);
    const lines = new Set(next.split("\n"));
    if (shown.isChanged && shown.value.split("\n").some((one) => hasMark(one) && lines.has(one)))
      throw starsInPlace();
  }

  /** A failure as the page may read it. Its words can name anything: a file, a project, or what somebody has typed. */
  async failure(error: unknown): Promise<ApiError> {
    const { status, code, message, retry } = apiErrorOf(error);
    try {
      return new ApiError(status, code, (await this.value(message)).value, retry);
    } catch {
      // The code still says what it was.
      const words = "the reason cannot be shown now: the kernel does not answer";
      return new ApiError(status, code, words, retry);
    }
  }
}

const starsInPlace = () =>
  new ApiError(
    409,
    "ERR_HAS_SECRET",
    `a secret is hidden in what you have seen (${MARK}), and saving this would put the stars in its place. Change the file at your computer, or write that part anew`,
  );

/** Whether a text of this value has the mark of a hidden secret. */
function hasMark(value: unknown): boolean {
  const texts = new Set<string>();
  gather(value, NO_NAMES, texts);
  return [...texts].some((text) => text.includes(MARK));
}

/** Every text of a value, each once. */
export function gather(value: unknown, asIs: ReadonlySet<string>, found: Set<string>): void {
  if (typeof value === "string") found.add(value);
  else if (Array.isArray(value)) for (const item of value) gather(item, asIs, found);
  else if (value !== null && typeof value === "object")
    for (const [name, item] of Object.entries(value)) {
      if (asIs.has(name)) continue;
      found.add(name);
      gather(item, asIs, found);
    }
}

/** The value with the changed texts in it. */
export function rebuilt(
  value: unknown,
  asIs: ReadonlySet<string>,
  changed: ReadonlyMap<string, string>,
): unknown {
  if (typeof value === "string") return changed.get(value) ?? value;
  if (Array.isArray(value)) return value.map((item) => rebuilt(item, asIs, changed));
  if (value === null || typeof value !== "object") return value;
  const members = new Map<string, unknown>();
  for (const [name, item] of Object.entries(value)) {
    let shown = changed.get(name) ?? name;
    // Two names that were different can look the same now. None of the two members is lost.
    while (members.has(shown)) shown += "*";
    members.set(shown, asIs.has(name) ? item : rebuilt(item, asIs, changed));
  }
  return Object.fromEntries(members);
}

/** The texts that could have a secret, each once, in groups that fit into one question. */
function groupsOf(texts: Iterable<string>): string[][] {
  const groups: string[][] = [];
  let left = 0;
  for (const text of new Set(texts)) {
    if (Buffer.byteLength(text) < SMALLEST) continue;
    // As the line to the kernel counts it: an escape has up to six signs.
    const bytes = Buffer.byteLength(JSON.stringify(text)) + 1;
    if (groups.length === 0 || bytes > left) {
      groups.push([]);
      left = MOST_BYTES;
    }
    groups.at(-1)?.push(text);
    left -= bytes;
  }
  return groups;
}
