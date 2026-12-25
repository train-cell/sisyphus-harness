/** The colors of the interface (plan D). A color never says anything alone: beside it stands a word or a sign. */
import type { Io } from "../io.ts";
import type { Look } from "../show/look.ts";

type Paint = (text: string) => string;
/** `some` are the 256 colors of old terminals. */
export type Colors = "none" | "some" | "full";

export interface Theme extends Look {
  readonly colors: Colors;
}

const ESC = "\u001b";
const asIs: Paint = (text) => text;
const between =
  (on: string, off: string): Paint =>
  (text) =>
    text === "" ? "" : `${ESC}[${on}m${text}${ESC}[${off}m`;

/** Amber, pass and fail of the plan, each with its nearest one of the 256. */
const AMBER = ["38;2;229;160;59", "38;5;179"] as const;
const PASS = ["38;2;63;185;124", "38;5;72"] as const;
const FAIL = ["38;2;245;123;123", "38;5;210"] as const;

export function themeOf(given: { readonly width: number; readonly colors: Colors }): Theme {
  const { width, colors } = given;
  if (colors === "none") {
    const none = { strong: asIs, quiet: asIs, good: asIs, bad: asIs, warn: asIs, amber: asIs };
    return { width, colors, ...none };
  }
  const color = ([full, some]: readonly [string, string]) =>
    between(colors === "full" ? full : some, "39");
  return {
    width,
    colors,
    strong: between("1", "22"),
    // Dimmed, not gray: it is readable on a light terminal too.
    quiet: between("2", "22"),
    good: color(PASS),
    bad: color(FAIL),
    warn: color(AMBER),
    amber: color(AMBER),
  };
}

export function colorsOf({ env, stdout }: Pick<Io, "env" | "stdout">): Colors {
  if (stdout.isTTY !== true || env.NO_COLOR || env.TERM === "dumb") return "none";
  return /^(?:truecolor|24bit)$/i.test(env.COLORTERM ?? "") ? "full" : "some";
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sign begins each color
const COLOR = /\u001b\[[0-9;]*m/g;
export const plainOf = (text: string): string => text.replace(COLOR, "");
