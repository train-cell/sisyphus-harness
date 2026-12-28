/**
 * The boulder on its slope, in obsidian and amber (plan §14). It is worked out and not kept as text, so one drawing serves both sizes,
 * every place on the slope, and terminals with many, few or no colors. Each cell has two dots, one above the other.
 */
import type { Colors } from "../show/palette.ts";

export interface BoulderOptions {
  readonly size: "wide" | "compact";
  /** From 0 at the foot of the slope to its last place. A later one is the last place too. */
  readonly frame: number;
  readonly colors: Colors;
}

/** The boulder has arrived after so many pictures. */
export const FRAMES = 14;

interface Scene {
  readonly columns: number;
  readonly lines: number;
  readonly radius: number;
  /** Where the middle of the boulder is at the first and at the last picture. */
  readonly from: number;
  readonly to: number;
  /** The slope: its height in dots at the left edge, and how much it rises with each column. */
  readonly foot: number;
  readonly rise: number;
}

const SCENES: Readonly<Record<BoulderOptions["size"], Scene>> = {
  wide: { columns: 30, lines: 9, radius: 5.5, from: 10, to: 20, foot: 1.2, rise: 0.2 },
  compact: { columns: 15, lines: 4, radius: 2.6, from: 5.5, to: 10.5, foot: 0.6, rise: 0.12 },
};

/** What one dot is made of. `light` is from 0 to 1. */
type Dot = { readonly of: "stone" | "edge" | "ground" | "person"; readonly light: number } | null;

export function boulder({ size, frame, colors }: BoulderOptions): string[] {
  const scene = SCENES[size];
  const dots = drawn(scene, Math.min(1, Math.max(0, frame) / (FRAMES - 1)));
  return Array.from({ length: scene.lines }, (_, line) => {
    const cells = Array.from({ length: scene.columns }, (_, column) =>
      cellOf(dots(column, 2 * line), dots(column, 2 * line + 1), colors),
    );
    return cells.join("");
  });
}

/** The dot at a column and a row that is counted from above. */
function drawn(scene: Scene, way: number): (x: number, y: number) => Dot {
  const { lines, radius, from, to, foot, rise } = scene;
  // It is fast at the foot and slow at the top.
  const x0 = from + (to - from) * (1 - (1 - way) ** 2);
  const groundAt = (x: number) => 2 * lines - 1 - foot - rise * x;
  const y0 = groundAt(x0) - radius - 0.2;
  const turned = (x0 - from) / radius;
  const person = personAt(x0 - radius, groundAt, radius);
  return (x, y) => {
    const [dx, dy] = [(x - x0) / radius, (y - y0) / radius];
    const far = Math.hypot(dx, dy);
    if (far <= 1.02) return stoneAt(dx, dy, far, turned);
    if (person.has(`${x},${y}`)) return { of: "person", light: 1 };
    const depth = y - groundAt(x);
    return depth >= -0.5 && depth < 1 ? { of: "ground", light: depth < 0.5 ? 0.6 : 0.3 } : null;
  };
}

/** Flat faces, as obsidian breaks. They turn with the boulder, and the light stays where it is. */
function stoneAt(dx: number, dy: number, far: number, turned: number): Dot {
  const [cos, sin] = [Math.cos(turned), Math.sin(turned)];
  const [u, v] = [dx * cos + dy * sin, dy * cos - dx * sin];
  let nearest = Number.POSITIVE_INFINITY;
  let face = 0;
  FACES.forEach(([a, b], index) => {
    const away = (u - a) ** 2 + (v - b) ** 2;
    if (away < nearest) [nearest, face] = [away, index];
  });
  const lit = 0.62 * dx - 0.78 * dy;
  if (far > 0.8 && lit > 0.45) return { of: "edge", light: Math.min(1, 0.35 + lit * 0.65) };
  const own = ((face * 37) % 11) / 11;
  return { of: "stone", light: Math.min(1, Math.max(0, 0.22 + 0.3 * lit + 0.42 * own)) };
}

const FACES = [
  [0, 0.05],
  [0.62, 0.1],
  [-0.55, 0.25],
  [0.1, -0.65],
  [-0.4, -0.5],
  [0.25, 0.65],
  [-0.2, 0.7],
  [0.6, -0.5],
] as const;

/** Somebody small behind it, who leans into it. */
function personAt(
  edge: number,
  groundAt: (x: number) => number,
  radius: number,
): ReadonlySet<string> {
  const isBig = radius > 4;
  const places: readonly (readonly [number, number])[] = isBig
    ? // From the feet: leg, leg, hip, back, shoulders, arms, head.
      [
        [-5, 0],
        [-3, 0],
        [-4, -1],
        [-3, -1],
        [-3, -2],
        [-2, -3],
        [-1, -4],
        [0, -4],
        [1, -4],
        [-2, -5],
        [-1, -6],
      ]
    : [
        [-2, 0],
        [-1, -1],
        [0, -2],
      ];
  const x0 = Math.round(edge);
  const y0 = Math.floor(groundAt(x0 - 3)) - 1;
  return new Set(places.map(([x, y]) => `${x0 + x},${y0 + y}`));
}

function cellOf(above: Dot, below: Dot, colors: Colors): string {
  if (above === null && below === null) return " ";
  if (colors === "none") return shadeOf(above, below);
  const [up, down] = [above, below].map((dot) => (dot === null ? null : colorOf(dot, colors)));
  if (up == null) return `${ESC}[38;${down}m▄${ESC}[39m`;
  if (down == null) return `${ESC}[38;${up}m▀${ESC}[39m`;
  return `${ESC}[38;${up};48;${down}m▀${ESC}[39;49m`;
}

const ESC = "\u001b";
const SHADES = ["░", "▒", "▓", "█"] as const;

/** Without colors the stone is a shade, and whatever stands around it a half or a whole block. */
function shadeOf(above: Dot, below: Dot): string {
  const stone = [above, below].filter((dot) => dot?.of === "stone" || dot?.of === "edge");
  if (stone.length === 0) return above === null ? "▄" : below === null ? "▀" : "█";
  if (stone.length === 1) return stone[0] === above ? "▀" : "▄";
  const light = stone.reduce((sum, dot) => sum + brightness(dot), 0) / 2;
  return SHADES[Math.min(3, Math.floor(light * 4))] ?? "█";
}

const brightness = (dot: Dot): number =>
  dot === null ? 0 : dot.of === "edge" ? 0.6 + 0.4 * dot.light : 0.6 * dot.light;

type Rgb = readonly [number, number, number];
/** Dark to bright of each material. */
const PAINT: Readonly<Record<NonNullable<Dot>["of"], readonly [Rgb, Rgb]>> = {
  stone: [
    [24, 26, 33],
    [92, 97, 112],
  ],
  edge: [
    [122, 78, 22],
    [255, 196, 96],
  ],
  ground: [
    [58, 50, 40],
    [148, 108, 52],
  ],
  person: [
    [229, 160, 59],
    [229, 160, 59],
  ],
};

function colorOf({ of, light }: NonNullable<Dot>, colors: Colors): string {
  const [dark, bright] = PAINT[of];
  const mixed = dark.map((value, index) =>
    Math.round(value + ((bright[index] ?? 0) - value) * light),
  );
  const [r = 0, g = 0, b = 0] = mixed;
  if (colors === "full") return `2;${r};${g};${b}`;
  // The gray ones of the 256 have finer steps than the colored ones, and the nearest brown one looks green.
  if (of === "ground") return light < 0.5 ? "5;238" : "5;94";
  if (of === "stone") return `5;${232 + Math.min(23, Math.max(0, Math.round((r - 8) / 10)))}`;
  const step = (value: number) =>
    value < 48 ? 0 : value < 115 ? 1 : Math.floor((value - 35) / 40);
  return `5;${16 + 36 * step(r) + 6 * step(g) + step(b)}`;
}
