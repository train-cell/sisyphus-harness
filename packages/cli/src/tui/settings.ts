/** How the interface looks to this person: `$APP_HOME/config/terminal.json`, the environment and the options (plan §14, H13). */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseStrict } from "@harness/protocol";
import type { Given } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import { appHomeOf } from "../kernel.ts";
import { ONE_WORD } from "../one-word.ts";
import { writePrivate } from "../private-file.ts";
import { DARK, type Palette } from "../show/palette.ts";
import type { NoticeSetting } from "./notice.ts";
import { readTheme } from "./theme-files.ts";

export const TERMINAL_FILE = "config/terminal.json";
/** `less` is what the lines have always told; `more` adds the calls' full words and times, and the hour before each message. */
export const DETAILS = ["less", "more"] as const;
export type Details = (typeof DETAILS)[number];
/** `auto` links file names only in a terminal that says it can show links (OSC 8); `on` and `off` say it. */
export const LINKS = ["auto", "on", "off"] as const;
export type LinkSetting = (typeof LINKS)[number];
/** Whether to write links: the file says so, else the terminal says it can show them. */
export function linksOn(
  setting: LinkSetting,
  env: Readonly<Record<string, string | undefined>>,
): boolean {
  if (setting !== "auto") return setting === "on";
  const program = env.TERM_PROGRAM ?? "";
  return (
    ["iTerm.app", "WezTerm", "vscode", "ghostty", "Hyper", "WarpTerminal"].includes(program) ||
    env.KITTY_WINDOW_ID !== undefined ||
    env.WT_SESSION !== undefined ||
    Number(env.VTE_VERSION ?? 0) >= 5000
  );
}

/** `auto` begins the mode for screen readers only where the system says that one is there; `on` and `off` say it. */
export const READERS = ["auto", "on", "off"] as const;
export type ReaderSetting = (typeof READERS)[number];
/** The one word for it that a system can give each program without a question to anybody. Others are set in every session of a desktop. */
export const readerOn = (
  setting: ReaderSetting,
  env: Readonly<Record<string, string | undefined>>,
): boolean => (setting === "auto" ? env.ACCESSIBILITY_ENABLED === "1" : setting === "on");

/** The two that also count for the lines of the other commands. */
export async function lookSettings(
  env: Readonly<Record<string, string | undefined>>,
): Promise<{ readonly reader: boolean; readonly palette: Palette | null }> {
  let setting: ReaderSetting = DEFAULTS.reader;
  let palette: Palette | null = DARK;
  try {
    const appHome = appHomeOf(env);
    const { reader, theme } = await readTerminalSettings(appHome);
    setting = reader;
    palette = await readTheme(appHome, theme);
  } catch {
    // intentionally ignored: the interface and `config` say what is wrong with a file, and no other command stops for it
  }
  return { reader: readerOn(setting, env), palette };
}

/** The acts that have a key today, in the order of the screen. */
export const ACTS = [
  "cancel",
  "suspend",
  "changes",
  "leave",
  "editor",
  "earlier",
  "speak",
] as const;
export type Act = (typeof ACTS)[number];
/** Acts that came later. A file from before may have their key for another act, so they give way and have none then. */
const LATER: readonly Act[] = ["editor", "earlier", "speak"];

/** The facts that the lines around the conversation can show today, in the order they have. */
export const FACTS = [
  "project",
  "branch",
  "mode",
  "background",
  "model",
  "locality",
  "tokens",
  "money",
  "turn",
  "time",
  "context",
] as const;
export type Fact = (typeof FACTS)[number];

export interface TerminalSettings {
  readonly banner: boolean;
  readonly reduced_motion: boolean;
  /** The wheel scrolls. Without it the terminal itself selects text. */
  readonly mouse: boolean;
  /** The sign when it is the person's turn. */
  readonly notice: NoticeSetting;
  /** The key of each act. */
  readonly keys: Readonly<Record<Act, string>>;
  /** The facts of the line at the bottom, in this order. */
  readonly line: readonly Fact[];
  /** The title of the terminal: the project, and whether the task works, waits for an answer or is done. */
  readonly title: boolean;
  /** How much the lines tell: `/details` sets it and remembers it here. */
  readonly details: Details;
  /** Clickable file names in our own lines (the changes of a run): `auto` asks the terminal. */
  readonly links: LinkSetting;
  /** Whole lines with words in the place of signs, for a screen reader: `auto` asks the environment. */
  readonly reader: ReaderSetting;
  /** The colors: dark, light, none, or a file in `config/themes`. `/theme` sets it and remembers it here. */
  readonly theme: string;
  /** The keys of vim in the line for words: `/vim` sets it and remembers it here. */
  readonly vim: boolean;
  /** Pictures of a run are drawn, where the terminal says that it can. */
  readonly pictures: boolean;
  /** One request more after each task: what the person may want to say next. `/guess` sets it and remembers it here. */
  readonly guess: boolean;
}

export const DEFAULTS: TerminalSettings = {
  banner: true,
  reduced_motion: false,
  mouse: true,
  notice: "bell",
  keys: {
    ...{ cancel: "escape", suspend: "ctrl+z", changes: "ctrl+o", leave: "ctrl+d" },
    ...{ editor: "ctrl+g", earlier: "ctrl+r", speak: "ctrl+t" },
  },
  line: [...FACTS],
  title: true,
  details: "less",
  links: "auto",
  reader: "auto",
  theme: "dark",
  vim: false,
  pictures: true,
  guess: false,
};

export async function readTerminalSettings(appHome: string): Promise<TerminalSettings> {
  let text: string;
  try {
    text = await readFile(join(appHome, TERMINAL_FILE), "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return DEFAULTS;
    throw error;
  }
  return settingsIn(text);
}

/** Sets one thing that a command of the interface remembers. The other keys of the file stay as they are. */
export async function rememberTerminal<Name extends "details" | "guess" | "theme" | "vim">(
  appHome: string,
  name: Name,
  value: TerminalSettings[Name],
): Promise<void> {
  const path = join(appHome, TERMINAL_FILE);
  let text: string | null = null;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  let given: Record<string, unknown> = {};
  if (text !== null) {
    try {
      const value: unknown = JSON.parse(text);
      if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error();
      given = value as Record<string, unknown>;
    } catch {
      throw wrong("it is no JSON, so the setting cannot be remembered in it");
    }
  }
  await writePrivate(path, `${JSON.stringify({ ...given, [name]: value }, null, 2)}\n`);
}

const NOTICES: readonly NoticeSetting[] = ["none", "bell", "terminal"];
/** A key that a terminal sends for the name: a letter with control, and escape. */
const KEY = /^ctrl\+[a-z]$|^escape$/;
/** These have a meaning that no file may take: a terminal sends the same sign for the first four as for the key beside them. */
const TAKEN: Readonly<Record<string, string>> = {
  "ctrl+h": "a terminal sends the same for Backspace",
  "ctrl+i": "a terminal sends the same for Tab",
  "ctrl+j": "a terminal sends the same for a new line",
  "ctrl+m": "a terminal sends the same for Enter",
  "ctrl+c": "it always stops the task and leaves the program",
};

/** A key as it is called on the screen: Esc, Ctrl-X. */
export const keyName = (key: string): string =>
  key === "escape"
    ? "Esc"
    : key === ""
      ? "no key"
      : key.replace(/^ctrl\+(.)$/, (_all, sign: string) => `Ctrl-${sign.toUpperCase()}`);

function settingsIn(text: string): TerminalSettings {
  let value: unknown;
  try {
    value = parseStrict(text);
  } catch {
    throw wrong("it is no JSON, or it has a name twice");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value))
    throw wrong("it is no object");
  const given = value as Record<string, unknown>;
  for (const [name, one] of Object.entries(given)) {
    if (!Object.hasOwn(DEFAULTS, name)) throw wrong(`"${name}" means nothing here`);
    if (["notice", "details", "links", "reader", "theme"].includes(name)) continue;
    if (name === "keys" || name === "line") continue;
    if (typeof one !== "boolean") throw wrong(`${name} is true or false`);
  }
  const notice = given.notice ?? DEFAULTS.notice;
  if (!NOTICES.includes(notice as NoticeSetting))
    throw wrong(`notice is none, bell or terminal, not ${JSON.stringify(notice)}`);
  const links = given.links ?? DEFAULTS.links;
  if (!LINKS.includes(links as LinkSetting))
    throw wrong(`links is auto, on or off, not ${JSON.stringify(links)}`);
  const reader = given.reader ?? DEFAULTS.reader;
  if (!READERS.includes(reader as ReaderSetting))
    throw wrong(`reader is auto, on or off, not ${JSON.stringify(reader)}`);
  const theme = given.theme ?? DEFAULTS.theme;
  if (typeof theme !== "string" || !ONE_WORD.test(theme))
    throw wrong(`theme is a name, such as dark, light or none, not ${JSON.stringify(theme)}`);
  const details = given.details ?? DEFAULTS.details;
  if (!DETAILS.includes(details as Details))
    throw wrong(`details is less or more, not ${JSON.stringify(details)}`);
  return {
    ...DEFAULTS,
    ...(given as Partial<TerminalSettings>),
    notice: notice as NoticeSetting,
    details: details as Details,
    links: links as LinkSetting,
    reader: reader as ReaderSetting,
    theme,
    keys: keysIn(given.keys),
    line: lineIn(given.line),
  };
}

function keysIn(value: unknown): Readonly<Record<Act, string>> {
  const given = value ?? {};
  if (typeof given !== "object" || Array.isArray(given)) throw wrong("keys is an object");
  const keys: Record<Act, string> = { ...DEFAULTS.keys };
  for (const [act, key] of Object.entries(given)) {
    if (!(ACTS as readonly string[]).includes(act))
      throw wrong(`"${act}" is no act: the acts are ${ACTS.join(", ")}`);
    if (typeof key !== "string" || !KEY.test(key))
      throw wrong(
        `${JSON.stringify(key)} is no key for ${act}: take escape, or ctrl+ and a letter`,
      );
    const why = TAKEN[key];
    if (why !== undefined) throw wrong(`${key} cannot be the key for ${act}: ${why}`);
    keys[act as Act] = key;
  }
  for (const act of LATER)
    if (!Object.hasOwn(given, act) && ACTS.some((one) => one !== act && keys[one] === keys[act]))
      keys[act] = "";
  for (const [index, act] of ACTS.entries()) {
    const other = ACTS.find(
      (name, at) => at > index && keys[act] !== "" && keys[name] === keys[act],
    );
    if (other !== undefined) throw wrong(`${act} and ${other} both have ${keys[act]}`);
  }
  return keys;
}

function lineIn(value: unknown): readonly Fact[] {
  if (value === undefined) return [...FACTS];
  if (!Array.isArray(value)) throw wrong("line is a list of facts");
  const seen = new Set<string>();
  for (const fact of value) {
    if (!(FACTS as readonly string[]).includes(String(fact)))
      throw wrong(`"${String(fact)}" is no fact of the line: the facts are ${FACTS.join(", ")}`);
    if (seen.has(String(fact))) throw wrong(`${String(fact)} twice in the line`);
    seen.add(String(fact));
  }
  return value as Fact[];
}

const wrong = (why: string): UsageError => new UsageError(`${TERMINAL_FILE}: ${why}`);

export interface Preferences {
  readonly hasArt: boolean;
  /** Nothing moves by itself. */
  readonly isStill: boolean;
  readonly mouse: boolean;
}

export function preferencesOf(
  given: Pick<Given, "noBanner" | "plain">,
  env: Readonly<Record<string, string | undefined>>,
  file: Pick<TerminalSettings, "banner" | "reduced_motion" | "mouse">,
): Preferences {
  const asked = env.REDUCED_MOTION ?? "";
  return {
    hasArt: file.banner && !given.noBanner && !given.plain,
    isStill: file.reduced_motion || given.plain || !["", "0", "false", "no"].includes(asked),
    mouse: file.mouse,
  };
}
