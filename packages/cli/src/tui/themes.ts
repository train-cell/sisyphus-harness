/** `/theme` (plan §14, H13): the colors of the interface, at once and for good. A list says which ones there are and what is hard to read. */
import { UsageError } from "../errors.ts";
import { type Language, languageOf } from "../history/language.ts";
import { type Faint, faintIn, LEAST_RATIO, type Palette, TONES } from "../show/palette.ts";
import type { Desk } from "./desk.ts";
import { rememberTerminal } from "./settings.ts";
import { themeOf } from "./theme.ts";
import { type KnownTheme, readTheme, THEMES_FOLDER, themesOf } from "./theme-files.ts";

const WORDS = {
  en: {
    takes: "/theme takes one name, or nothing for the list",
    is: (name: string) => `the theme is ${name}, and the program remembers it in terminal.json`,
    faint: ({ name, ratio }: Faint, on: string) =>
      `${name} has ${ratio}:1 on ${on}: words need ${LEAST_RATIO}:1 to be read well`,
    noColor: "NO_COLOR is set, so nothing has a color here",
    plain: "there are no colors here",
    now: "now",
    built: { dark: "for a dark background", light: "for a light background", none: "no colors" },
    on: (background: string) => `for ${background}`,
    hard: "hard to read",
    choose: `/theme NAME chooses one. Your own are files in ${THEMES_FOLDER}, such as mine.json:`,
  },
  el: {
    takes: "Το /theme παίρνει ένα όνομα, ή τίποτα για τον κατάλογο",
    is: (name: string) => `το θέμα είναι ${name}, και το πρόγραμμα το θυμάται στο terminal.json`,
    faint: ({ name, ratio }: Faint, on: string) =>
      `το ${name} έχει ${ratio}:1 πάνω στο ${on}: τα λόγια θέλουν ${LEAST_RATIO}:1 για να διαβάζονται καλά`,
    noColor: "Το NO_COLOR είναι ορισμένο, οπότε τίποτα δεν έχει χρώμα εδώ",
    plain: "εδώ δεν υπάρχουν χρώματα",
    now: "τώρα",
    built: { dark: "για σκούρο φόντο", light: "για ανοιχτό φόντο", none: "χωρίς χρώματα" },
    on: (background: string) => `για ${background}`,
    hard: "διαβάζεται δύσκολα",
    choose: `Το /theme ΟΝΟΜΑ διαλέγει ένα. Τα δικά σου είναι αρχεία στο ${THEMES_FOLDER}, όπως το mine.json:`,
  },
} as const satisfies Record<Language, unknown>;

const EXAMPLE = '{ "background": "light", "amber": "#875009", "quiet": "#5c6270" }';

export async function theme(desk: Desk, typed: readonly string[]): Promise<void> {
  const language = languageOf(desk.env);
  const words = WORDS[language];
  const [name, ...more] = typed;
  if (more.length > 0) throw new UsageError(words.takes);
  const { appHome } = desk.kernel;
  if (name === undefined) return desk.view.page("theme", await listText(desk, language));
  const palette = await readTheme(appHome, name);
  await desk.inTurnOfFile(() => rememberTerminal(appHome, "theme", name));
  desk.view.palette = palette;
  desk.view.note(words.is(name));
  for (const one of palette === null ? [] : faintIn(palette))
    desk.view.note(words.faint(one, palette?.background ?? ""), "warn");
  if (palette !== null && desk.front.look().colors === "none")
    desk.view.note(desk.env.NO_COLOR ? words.noColor : words.plain);
}

async function listText(desk: Desk, language: Language): Promise<string> {
  const words = WORDS[language];
  const { width, colors } = desk.front.look();
  const now = desk.view.palette?.name ?? "none";
  const row = ({ name, file, palette, problem }: KnownTheme): string => {
    if (problem !== null) return `✗ ${name}  ${problem}`;
    const about =
      file === null
        ? words.built[name as keyof typeof words.built]
        : `${file}, ${words.on(palette?.background ?? "")}`;
    const faint = palette === null ? [] : faintIn(palette);
    const hard =
      faint.length === 0
        ? ""
        : ` · ${words.hard}: ${faint.map((one) => `${one.name} ${one.ratio}:1`).join(", ")}`;
    const mark = file === null || problem === null ? (name === now ? ` (${words.now})` : "") : "";
    return `${samples(palette, width, colors)}${name}${mark}  ${about}${hard}`;
  };
  const rows = (await themesOf(desk.kernel.appHome)).map(row);
  return [...rows, "", words.choose, `  ${EXAMPLE}`].join("\n");
}

/** Its colors beside each other, where the terminal has any. */
function samples(
  palette: Palette | null,
  width: number,
  colors: ReturnType<Desk["front"]["look"]>["colors"],
): string {
  if (colors === "none") return "";
  const look = themeOf({ width, colors, palette });
  return `${TONES.map((name) => look[name]("■")).join("")} `;
}
