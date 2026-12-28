/** The colors of the interface (plan D). A color never says anything alone: beside it stands a word or a sign. */
import type { Look } from "../show/look.ts";
import { type Colors, DARK, type Palette, paintsOf } from "../show/palette.ts";

export interface Theme extends Look {
  readonly colors: Colors;
}

const asIs = (text: string): string => text;

export function themeOf(given: {
  readonly width: number;
  readonly colors: Colors;
  /** Null is a theme without colors. */
  readonly palette?: Palette | null;
}): Theme {
  const { width, colors, palette = DARK } = given;
  if (palette === null || colors === "none") {
    const none = { strong: asIs, quiet: asIs, good: asIs, bad: asIs, warn: asIs, amber: asIs };
    return { width, colors: "none", ...none };
  }
  return { width, colors, ...paintsOf(palette, colors) };
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape sign begins each color
const COLOR = /\u001b\[[0-9;]*m/g;
export const plainOf = (text: string): string => text.replace(COLOR, "");
