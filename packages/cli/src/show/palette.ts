/** The colors that a person can choose (plan §14, H13, Appendix D): amber, pass and fail, and what they are read on. */
import type { Io } from "../io.ts";

type Rgb = readonly [number, number, number];
type Paint = (text: string) => string;
/** `some` are the 256 colors of old terminals. */
export type Colors = "none" | "some" | "full";

export interface Tone {
  readonly hex: string;
  /** The codes of a terminal, for all colors and for the 256 of old ones. */
  readonly full: string;
  readonly some: string;
}

/** The names that a theme can give a color, in the order of the lists. */
export const TONES = ["amber", "good", "bad", "warn", "quiet", "strong"] as const;
export type ToneName = (typeof TONES)[number];

export interface Palette {
  readonly name: string;
  /** What the colors are made for. The terminal keeps its own background: nothing paints one. */
  readonly background: string;
  readonly amber: Tone;
  readonly good: Tone;
  readonly bad: Tone;
  readonly warn: Tone;
  /** Without a color of its own what is quiet is dimmed, and what is strong is bold. */
  readonly quiet: Tone | null;
  readonly strong: Tone | null;
}

/** WCAG 2.2, 1.4.3: words of this size. */
export const LEAST_RATIO = 4.5;

const rgbOf = (hex: string): Rgb =>
  [1, 3, 5].map((at) => Number.parseInt(hex.slice(at, at + 2), 16)) as unknown as Rgb;

/** The six steps of each color in the 256 of old terminals. */
const STEPS = [0, 95, 135, 175, 215, 255];

/** The nearest one of the 256: of the cube, or of the 24 gray ones. */
function nearest(rgb: Rgb): number {
  const far = (other: readonly number[]) =>
    rgb.reduce((sum, value, at) => sum + (value - (other[at] ?? 0)) ** 2, 0);
  const steps = rgb.map((value) =>
    STEPS.reduce((best, step, at) => {
      const other = STEPS[best] ?? 0;
      return Math.abs(step - value) < Math.abs(other - value) ? at : best;
    }, 0),
  );
  const [r = 0, g = 0, b = 0] = steps;
  const cube = 16 + 36 * r + 6 * g + b;
  const middle = rgb.reduce((sum, value) => sum + value, 0) / 3;
  const gray = Math.min(23, Math.max(0, Math.round((middle - 8) / 10)));
  const isGray = far(Array(3).fill(8 + 10 * gray)) < far(steps.map((step) => STEPS[step] ?? 0));
  return isGray ? 232 + gray : cube;
}

/** `some` is given where an eye has chosen a better one than the nearest. */
export function toneOf(hex: string, some?: number): Tone {
  const rgb = rgbOf(hex);
  return {
    hex: hex.toLowerCase(),
    full: `38;2;${rgb.join(";")}`,
    some: `38;5;${some ?? nearest(rgb)}`,
  };
}

/** The standard. */
export const DARK: Palette = {
  ...{ name: "dark", background: "#0c0d10" },
  amber: toneOf("#e5a03b", 179),
  warn: toneOf("#e5a03b", 179),
  good: toneOf("#3fb97c", 72),
  bad: toneOf("#f57b7b", 210),
  // Dimmed, not gray: it is readable on a light terminal too.
  ...{ quiet: null, strong: null },
};

export const LIGHT: Palette = {
  ...{ name: "light", background: "#f7f5f0" },
  amber: toneOf("#875009"),
  warn: toneOf("#875009"),
  good: toneOf("#11673c"),
  bad: toneOf("#ab3030"),
  quiet: toneOf("#5c6270"),
  strong: null,
};

function lightOf(hex: string): number {
  const [r = 0, g = 0, b = 0] = rgbOf(hex).map((value) => {
    const part = value / 255;
    return part <= 0.04045 ? part / 12.92 : ((part + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** How far two colors stand apart, as WCAG 2.2 counts it: from 1 to 21. */
export function ratioOf(one: string, other: string): number {
  const [low = 0, high = 0] = [lightOf(one), lightOf(other)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
}

/** The standard one for a background, whose colors a theme has where it names none. */
export const forBackground = (hex: string): Palette =>
  ratioOf(hex, "#ffffff") < ratioOf(hex, "#000000") ? LIGHT : DARK;

export interface Faint {
  readonly name: ToneName;
  /** With one digit, and never rounded up to one that would be enough. */
  readonly ratio: string;
}

/** The colors that are hard to read on the background for which the theme is made. */
export const faintIn = (palette: Palette): Faint[] =>
  TONES.flatMap((name) => {
    const tone = palette[name];
    // The warnings have the amber, unless a theme gives them a color of their own. Then it is said once.
    if (name === "warn" && tone?.hex === palette.amber.hex) return [];
    const ratio = tone === null ? Number.POSITIVE_INFINITY : ratioOf(tone.hex, palette.background);
    return ratio < LEAST_RATIO ? [{ name, ratio: (Math.floor(ratio * 10) / 10).toFixed(1) }] : [];
  });

export function colorsOf({ env, stdout }: Pick<Io, "env" | "stdout">): Colors {
  if (stdout.isTTY !== true || env.NO_COLOR || env.TERM === "dumb") return "none";
  return /^(?:truecolor|24bit)$/i.test(env.COLORTERM ?? "") ? "full" : "some";
}

const ESC = "\u001b";
const between =
  (on: string, off: string): Paint =>
  (text) =>
    text === "" ? "" : `${ESC}[${on}m${text}${ESC}[${off}m`;

/** How the lines are painted in these colors. */
export function paintsOf(palette: Palette, colors: "some" | "full"): Record<ToneName, Paint> {
  const color = (tone: Tone) => between(tone[colors], "39");
  const { quiet, strong } = palette;
  const bold = between("1", "22");
  const painted = strong === null ? null : color(strong);
  return {
    strong: painted === null ? bold : (text) => bold(painted(text)),
    quiet: quiet === null ? between("2", "22") : color(quiet),
    good: color(palette.good),
    bad: color(palette.bad),
    warn: color(palette.warn),
    amber: color(palette.amber),
  };
}
