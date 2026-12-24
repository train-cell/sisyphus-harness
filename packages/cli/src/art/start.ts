/** The start screen: the boulder, the signs of life and the answers to the four questions (plan §14, H15). */
import { BRAND } from "@harness/protocol";
import { cells, wrapped } from "../show/look.ts";
import type { Theme } from "../tui/theme.ts";
import { boulder } from "./boulder.ts";
import { card, type Row, rowLines } from "./card.ts";
import type { Persona } from "./persona.ts";

export interface StartScreen {
  readonly vitals: readonly Row[];
  /** What the agent works on, may do, does or waits for, and what proves its last result. */
  readonly answers: readonly Row[];
  readonly persona: Persona | null;
  readonly width: number;
  /** Lines that the terminal has for it. The answers count more than the picture. */
  readonly rows: number;
  readonly hasArt: boolean;
  /** Where the boulder is. */
  readonly frame: number;
  readonly theme: Theme;
}

export const WIDE_FROM = 80;
/** With less room between them the card would be only a column of single words. */
const PICTURE = { wide: 30, compact: 15 } as const;

export function startLines(screen: StartScreen): string[] {
  const { vitals, answers, width, rows, hasArt, frame, theme } = screen;
  const said = rowLines(answers, width, theme);
  const words = headOf(screen);
  if (hasArt && width >= WIDE_FROM) {
    const picture = boulder({ size: "wide", frame, colors: theme.colors });
    const beside = card(BRAND.name, vitals, Math.min(width, 100) - PICTURE.wide - 2, theme);
    const both = side(picture, beside, PICTURE.wide);
    if (both.length + said.length + 1 <= rows) return [...both, "", ...said];
  }
  const all = rowLines([...vitals, ...answers], width, theme);
  if (hasArt) {
    const picture = boulder({ size: "compact", frame, colors: theme.colors });
    const room = width - PICTURE.compact - 2;
    const beside = words.flatMap((line) => wrapped(line, room).split("\n")).slice(0, 3);
    const top = side(
      picture,
      ["", ...beside.map((line, at) => (at === 0 ? theme.strong(line) : theme.quiet(line)))],
      PICTURE.compact,
    );
    if (top.length + all.length <= rows) return [...top, ...all];
  }
  if (1 + all.length <= rows) return [theme.strong(words[0] ?? BRAND.name), ...all];
  return [...said];
}

/** The name of the program or of the persona, and one sentence. */
const headOf = ({ persona }: StartScreen): string[] => [
  persona?.name ?? BRAND.name,
  persona === null ? BRAND.tagline : (persona.words ?? ""),
];

/** Two columns, the lower one in the middle of the other. */
function side(left: readonly string[], right: readonly string[], columns: number): string[] {
  const lines = Math.max(left.length, right.length);
  const [above, below] = [left, right].map((part) => Math.floor((lines - part.length) / 2));
  return Array.from({ length: lines }, (_, at) => {
    const picture = left[at - (above ?? 0)] ?? " ".repeat(columns);
    const text = right[at - (below ?? 0)] ?? "";
    return cells(text) === 0 ? picture.trimEnd() : `${picture}  ${text}`;
  });
}
