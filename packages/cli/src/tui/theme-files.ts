/**
 * The themes of the person: `config/themes/NAME.json`, one object of color names and `#rrggbb`. A file gives nothing but colors, so nobody asks
 * who may change it, and what is wrong in one is said with its line.
 */
import type { Stats } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { oneLine } from "@harness/tools/text";
import { UsageError } from "../errors.ts";
import { DARK, forBackground, LIGHT, type Palette, TONES, toneOf } from "../show/palette.ts";

export const THEMES_FOLDER = "config/themes";
const MOST_BYTES = 16 << 10;
const MOST_THEMES = 100;
/** No name leads into another folder. */
export const THEME_NAME = /^[\p{L}\p{N}][\p{L}\p{N}_-]{0,39}$/u;
const BUILT_IN = ["dark", "light", "none"] as const;
const isBuiltIn = (name: string): boolean => (BUILT_IN as readonly string[]).includes(name);
const NAMES = [...TONES, "background"] as const;

/** A sign of the file, a text in quotes, or anything else. */
const PART = /\s*(?:([{}:,])|("(?:[^"\\\n]|\\.)*")|(\S[^\s{}:,"]*))/uy;

/** The colors of a file, by their names. It is read here and not as any JSON, so that each fault has its line. */
export function colorsIn(text: string, file: string): ReadonlyMap<string, string> {
  let at = 0;
  const lineAt = (place: number) => text.slice(0, place).split("\n").length;
  const wrong = (why: string, place = at) =>
    new UsageError(`${file}, line ${lineAt(place)}: ${why}`);
  const next = (): string => {
    PART.lastIndex = at;
    const found = PART.exec(text);
    if (found === null) {
      at = text.length;
      return "";
    }
    at = PART.lastIndex;
    return found[1] ?? found[2] ?? found[3] ?? "";
  };
  const sign = (wanted: string, what: string) => {
    const found = next();
    if (found !== wanted)
      throw wrong(
        found === "" ? `it ends before ${what}` : `${what} is missing before ${shown(found)}`,
      );
  };
  const words = (found: string, what: string): string => {
    if (found === "") throw wrong(`it ends before ${what}`);
    try {
      const value: unknown = JSON.parse(found);
      if (typeof value === "string") return value;
    } catch {
      // intentionally ignored: it is said below, with its line
    }
    throw wrong(`${what} stands in quotes, and ${shown(found)} does not`);
  };
  const colors = new Map<string, string>();
  sign("{", "the sign {");
  let part = next();
  while (part !== "}" || colors.size > 0) {
    const name = words(part, "the name of a color");
    if (!(NAMES as readonly string[]).includes(name))
      throw wrong(`"${oneLine(name, 40)}" is no color name: the names are ${NAMES.join(", ")}`);
    if (colors.has(name)) throw wrong(`"${name}" twice`);
    sign(":", "the sign :");
    const value = words(next(), "a color");
    const isWord = name === "background" && (value === "dark" || value === "light");
    if (!isWord && !/^#[0-9a-f]{6}$/iu.test(value))
      throw wrong(
        `"${oneLine(value, 40)}" is no color: write #rrggbb${name === "background" ? ", dark or light" : ""}`,
      );
    colors.set(name, value.toLowerCase());
    part = next();
    if (part === "}") break;
    if (part !== ",")
      throw wrong(
        part === "" ? "it ends before the sign }" : `a comma is missing before ${shown(part)}`,
      );
    part = next();
  }
  const rest = next();
  if (rest !== "") throw wrong(`${shown(rest)} stands behind the end`);
  return colors;
}

const shown = (part: string): string => oneLine(part, 40);

function paletteOf(name: string, colors: ReadonlyMap<string, string>): Palette {
  const said = colors.get("background") ?? "dark";
  const background =
    said === "dark" || said === "light" ? { dark: DARK, light: LIGHT }[said] : null;
  const standard = background ?? forBackground(said);
  const tones = [...colors].flatMap(([one, hex]) =>
    one === "background" ? [] : [[one, toneOf(hex)] as const],
  );
  return {
    ...standard,
    // Whoever changes the amber means the warnings too, which have the same color.
    ...(colors.has("amber") ? { warn: toneOf(colors.get("amber") ?? "") } : {}),
    ...Object.fromEntries(tones),
    name,
    background: background?.background ?? said,
  };
}

const fileOf = (name: string): string => `${THEMES_FOLDER}/${name}.json`;

/** The colors of a theme, or null for `none`. */
export async function readTheme(appHome: string, name: string): Promise<Palette | null> {
  if (name === "none") return null;
  if (name === "dark") return DARK;
  if (name === "light") return LIGHT;
  if (!THEME_NAME.test(name))
    throw new UsageError(`"${oneLine(name, 60)}" is no name of a theme: letters, digits, - and _`);
  const place = join(appHome, fileOf(name));
  let found: Stats;
  try {
    found = await stat(place);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
    throw new UsageError(`there is no theme "${name}": it would be the file ${fileOf(name)}`);
  }
  if (!found.isFile() || found.size > MOST_BYTES)
    throw new UsageError(`${fileOf(name)} is no file of at most ${MOST_BYTES >> 10} KiB`);
  return paletteOf(name, colorsIn(await readFile(place, "utf8"), fileOf(name)));
}

export interface KnownTheme {
  readonly name: string;
  /** Null for the ones that are built in. */
  readonly file: string | null;
  readonly palette: Palette | null;
  /** Why it cannot be chosen. */
  readonly problem: string | null;
}

/** All of them: first the ones that are built in. */
export async function themesOf(appHome: string): Promise<KnownTheme[]> {
  const known: KnownTheme[] = [];
  for (const name of BUILT_IN)
    known.push({ name, file: null, palette: await readTheme(appHome, name), problem: null });
  let files: string[] = [];
  try {
    files = await readdir(join(appHome, THEMES_FOLDER));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const names = files.flatMap((file) => (file.endsWith(".json") ? [file.slice(0, -5)] : [])).sort();
  for (const name of names.slice(0, MOST_THEMES)) {
    const said = oneLine(name, 60);
    const one = { name: said, file: fileOf(said) };
    if (isBuiltIn(name)) {
      const problem = `${one.file}: a built in theme has this name, so give the file another one`;
      known.push({ ...one, palette: null, problem });
      continue;
    }
    try {
      known.push({ ...one, palette: await readTheme(appHome, name), problem: null });
    } catch (error) {
      known.push({ ...one, palette: null, problem: (error as Error).message });
    }
  }
  return known;
}
