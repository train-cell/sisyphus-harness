/**
 * A command-line agent of somebody else, as a worker of a team (plan §8.6). It is started as its maker has published it. An adapter knows two
 * things about it: the words with which it is started, and the form of its answer. It knows nothing of its sign-in, and never asks for it.
 */

export interface Start {
  /** Where the program lies. */
  readonly program: string;
  /** What it is to do, in words. */
  readonly order: string;
  /** Node by a name that the sandbox can start, for a worker that has to be talked to. Null: whatever a command finds as `node`. */
  readonly node: string | null;
}

/** What the program has written until its end. */
export interface Wrote {
  readonly stdout: string;
  readonly stderr: string;
}

/** What it says itself. It is shown to people, and it decides nothing. */
export interface Said {
  /** Its last words. Empty when there are none that can be read. */
  readonly text: string;
  /** Why it could not work, or null when it does not speak of any trouble. */
  readonly trouble: string | null;
  /** It wants to sign in, or a password. Nobody gives it one here. */
  readonly wantsSignIn: boolean;
  /** Null when it has said nothing about it. */
  readonly reported: Reported | null;
}

/** Numbers of the worker about itself. Nobody has checked them, so they never go into a sum of ours. */
export interface Reported {
  readonly input_tokens: number | null;
  readonly output_tokens: number | null;
  readonly cost_usd: number | null;
}

export interface ExternalWorker {
  /** What the program is called. */
  readonly name: string;
  /** Whoever gets to read what it reads. */
  readonly company: string;
  /** The name of that company in the privacy rule of a task. No model of ours has it, so it opens nothing else. */
  readonly provider: string;
  command(start: Start): readonly string[];
  read(wrote: Wrote): Said;
}

const ASKS_FOR_A_KEY =
  /\/login\b|\bnot (?:logged|signed) in\b|\binvalid api key\b|\bauthentication_failed\b|\bplease (?:log|sign) ?in\b|\b(?:password|passphrase)\s*:/i;

export const speaksOfSignIn = (text: string): boolean => ASKS_FOR_A_KEY.test(text);

/** The last words on the way to a failure say most. */
export function endOfNoise({ stdout, stderr }: Wrote): string {
  const text = (stderr.trim() || stdout.trim()).replace(/\s+/g, " ");
  return [...text].slice(-300).join("");
}

export const countIn = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) && value >= 0 ? value : null;

export type Values = { readonly [name: string]: unknown };

export const valuesIn = (value: unknown): Values =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Values) : {};

/** The last line that is an object of JSON. A program may write other lines before it. */
export function lastObjectIn(text: string): Values | null {
  for (const line of text.trimEnd().split("\n").reverse()) {
    if (!line.trimStart().startsWith("{")) continue;
    try {
      return valuesIn(JSON.parse(line));
    } catch {
      // intentionally ignored: an earlier line may be whole
    }
  }
  return null;
}
