/**
 * What somebody has found in a change that no task of the harness has made: each finding with its place, so that a person and a program can go
 * there. It is said in one line of JSON at the end, as a verdict is, and whatever cannot be read is no answer.
 */
import { visible } from "@harness/tools";

export const SEVERITIES = ["high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly severity: Severity;
  /** What is wrong. */
  readonly what: string;
  /** What happens because of it. */
  readonly effect: string;
  /** What to do about it. */
  readonly repair: string;
}

export const FINDINGS_FORM = `End your answer with one line of JSON and nothing after it: {"findings": [{"file": "src/a.ts", "line": 12, "severity": "high", "what": "what is wrong", "effect": "what happens because of it", "repair": "what to do about it"}]}. line is the line of the file as it is now. severity is high (it does harm, or does not do what it says), medium (it goes wrong in a case that will come) or low. When you have found nothing: {"findings": []}. Name only what you have seen in the change or in the files, never what might be.`;

const MOST_FINDINGS = 50;
const MOST_LETTERS = 1_000;

export interface SaidFindings {
  /** The worst first. */
  readonly findings: readonly Finding[];
  /** So many more were said, and nobody can read them: a part is missing, or is none. */
  readonly unreadable: number;
}

/** The marks of a block of code, and nothing: a line that says nothing itself. */
const EMPTY = /^\s*(?:```\w*)?\s*$/u;

/**
 * The answer with its last JSON on one line. The form asks for one line, and some models write it over several, as for a person: `{` and `}` stand
 * alone at the edge of the page then, and only what is JSON as a whole is put together.
 */
export function onOneLine(answer: string): string {
  const lines = answer.split("\n");
  const from = lines.lastIndexOf("{");
  const to = lines.indexOf("}", from);
  if (from === -1 || to === -1) return answer;
  try {
    const one = JSON.stringify(JSON.parse(lines.slice(from, to + 1).join("\n")));
    return [...lines.slice(0, from), one, ...lines.slice(to + 1)].join("\n");
  } catch {
    // intentionally ignored: it is a piece of code, or half an answer, and stays what it was
    return answer;
  }
}

/**
 * Null when the answer has none in this form. The last line that speaks of findings counts and no earlier one, because the change can have such a
 * line in it, and whoever reads the change repeats it.
 */
export function findingsIn(answer: string): SaidFindings | null {
  const lines = onOneLine(answer)
    .split("\n")
    .filter((line) => !EMPTY.test(line));
  const at = lines.findLastIndex((line) => line.includes('"findings"'));
  const line = lines[at]?.replace(/^[\s`]+|[\s`]+$/gu, "") ?? "";
  const all = listIn(/\{.*\}/u.exec(line)?.[0] ?? "");
  if (all === null) return null;
  // That nothing was found is said at the end and with nothing beside it.
  if (all.length === 0)
    return at === lines.length - 1 && /^\{.*\}$/u.test(line)
      ? { findings: [], unreadable: 0 }
      : null;
  const read = all.flatMap((one) => findingOf(one) ?? []);
  // Whoever says that something is wrong and cannot be understood has not said that nothing is.
  if (read.length === 0) return null;
  const findings = read
    .toSorted((a, b) => SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity))
    .slice(0, MOST_FINDINGS);
  return { findings, unreadable: all.length - read.length };
}

function listIn(text: string): readonly unknown[] | null {
  try {
    const { findings } = (JSON.parse(text) ?? {}) as { findings?: unknown };
    return Array.isArray(findings) ? findings : null;
  } catch {
    // intentionally ignored: what is no JSON has no findings, and the caller says so
    return null;
  }
}

function findingOf(value: unknown): Finding | null {
  if (typeof value !== "object" || value === null) return null;
  const { file, line, severity, what, effect, repair } = value as Record<string, unknown>;
  const known = SEVERITIES.find((one) => one === severity);
  if (typeof file !== "string" || !Number.isSafeInteger(line) || known === undefined) return null;
  const said = textOf(what);
  if (said === "") return null;
  return {
    ...{ file: visible(file).replace(/^\.\//, ""), line: Number(line), severity: known },
    ...{ what: said, effect: textOf(effect), repair: textOf(repair) },
  };
}

const textOf = (value: unknown): string =>
  typeof value === "string"
    ? visible(value).replace(/\s+/g, " ").trim().slice(0, MOST_LETTERS)
    : "";

/** The lines that a change shows, by file: the new side of each piece, and the old side of a file that is gone. */
export type Shown = ReadonlyMap<string, readonly (readonly [from: number, to: number])[]>;

/** Reads what git shows with `--no-renames`. `names` are the files of the change, so that a line of a text is never taken for a head. */
export function shownIn(patch: string, names: readonly string[]): Shown {
  const known = new Set(names);
  const shown = new Map<string, [number, number][]>();
  let file: string | null = null;
  let [oldLeft, newLeft, isGone] = [0, 0, false];
  for (const line of patch.split("\n")) {
    if (oldLeft > 0 || newLeft > 0) {
      // Inside of a piece every line belongs to its text, whatever it says.
      if (line.startsWith("-")) oldLeft -= 1;
      else if (line.startsWith("+")) newLeft -= 1;
      else if (!line.startsWith("\\")) [oldLeft, newLeft] = [oldLeft - 1, newLeft - 1];
      continue;
    }
    if (line.startsWith("diff --git ")) [file, isGone] = [null, false];
    else if (line.startsWith("--- ")) file = nameIn(line.slice(4), known);
    else if (line.startsWith("+++ ")) {
      isGone = line === "+++ /dev/null";
      file = isGone ? file : nameIn(line.slice(4), known);
    } else {
      const head = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
      if (head === null) continue;
      const [oldFrom, newFrom] = [Number(head[1]), Number(head[3])];
      [oldLeft, newLeft] = [Number(head[2] ?? 1), Number(head[4] ?? 1)];
      if (file === null) continue;
      const [from, count] = isGone ? [oldFrom, oldLeft] : [newFrom, newLeft];
      // Where lines have only gone away, the ones around the place are meant.
      const piece: [number, number] = [Math.max(1, from), Math.max(1, from + count - 1)];
      shown.set(file, [...(shown.get(file) ?? []), piece]);
    }
  }
  return shown;
}

/** `a/src/x.ts`, or in quotes when a sign in it is special, and with a tab at the end when it has a blank. */
function nameIn(text: string, known: ReadonlySet<string>): string | null {
  const [, inQuotes] = /^"(.*)"$/u.exec(text) ?? [];
  const whole = inQuotes === undefined ? text.replace(/\t$/u, "") : unquoted(inQuotes);
  const plain = whole.replace(/^[ab]\//u, "");
  return known.has(plain) ? plain : null;
}

const SIGNS: Readonly<Record<string, string>> = {
  ...{ a: "\u0007", b: "\b", t: "\t", n: "\n", v: "\v", f: "\f", r: "\r" },
};

/** Git writes a sign that a terminal obeys as `\t` or as three digits. */
const unquoted = (text: string): string =>
  text.replace(/\\(?:([0-7]{3})|(.))/gu, (_all, digits: string | undefined, sign: string) =>
    digits === undefined ? (SIGNS[sign] ?? sign) : String.fromCharCode(Number.parseInt(digits, 8)),
  );
