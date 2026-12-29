/**
 * A sign when it is the person's turn (extras §2): a task has ended or a question waits. A bell, or the notice of the terminal with
 * fixed words of ours. Never in the first 30 seconds, never in plain or json, never without a terminal, and never with a word of a model
 * or of a file.
 */
import { languageOf } from "../history/language.ts";

/** Before this time nothing is said: a short task needs no sign. */
export const NOTICE_AFTER_MS = 30_000;

export type NoticeSetting = "none" | "bell" | "terminal";
export type Turn = "ended" | "waiting";

export interface NoticeGiven {
  readonly setting: NoticeSetting;
  readonly elapsedMs: number;
  readonly isPlain: boolean;
  readonly isJson: boolean;
  readonly hasTerminal: boolean;
  readonly env: Readonly<Record<string, string | undefined>>;
}

const BELL = "\x07";

/** Fixed words of this program, in the language of the person. */
const WORDS = {
  en: { ended: "Your turn: the task has ended", waiting: "Your turn: a question waits" },
  el: { ended: "Η σειρά σου: η εργασία τελείωσε", waiting: "Η σειρά σου: μια ερώτηση περιμένει" },
} as const;

/** What to write to the terminal for this turn, or nothing. */
export function noticeOf(given: NoticeGiven, turn: Turn): string {
  if (given.setting === "none" || given.isPlain || given.isJson || !given.hasTerminal) return "";
  if (given.elapsedMs <= NOTICE_AFTER_MS) return "";
  if (given.setting === "bell") return BELL;
  const words = WORDS[languageOf(given.env)][turn];
  // OSC 9 is the notice of the terminal: its text is ours, and it ends with the bell.
  return `\x1b]9;${words}${BELL}`;
}
