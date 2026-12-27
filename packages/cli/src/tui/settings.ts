/** How the interface looks to this person: `$APP_HOME/config/terminal.json`, the environment and the options (plan §14, H13). */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { parseStrict } from "@harness/protocol";
import type { Given } from "../arguments.ts";
import { UsageError } from "../errors.ts";
import type { NoticeSetting } from "./notice.ts";

export const TERMINAL_FILE = "config/terminal.json";

export interface TerminalSettings {
  readonly banner: boolean;
  readonly reduced_motion: boolean;
  /** The wheel scrolls. Without it the terminal itself selects text. */
  readonly mouse: boolean;
  /** The sign when it is the person's turn. */
  readonly notice: NoticeSetting;
}

export const DEFAULTS: TerminalSettings = {
  banner: true,
  reduced_motion: false,
  mouse: true,
  notice: "bell",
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

const NOTICES: readonly NoticeSetting[] = ["none", "bell", "terminal"];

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
    if (name === "notice") continue;
    if (typeof one !== "boolean") throw wrong(`${name} is true or false`);
  }
  const notice = given.notice ?? DEFAULTS.notice;
  if (!NOTICES.includes(notice as NoticeSetting))
    throw wrong(`notice is none, bell or terminal, not ${JSON.stringify(notice)}`);
  return { ...DEFAULTS, ...(given as Partial<TerminalSettings>), notice: notice as NoticeSetting };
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
  file: TerminalSettings,
): Preferences {
  const asked = env.REDUCED_MOTION ?? "";
  return {
    hasArt: file.banner && !given.noBanner && !given.plain,
    isStill: file.reduced_motion || given.plain || !["", "0", "false", "no"].includes(asked),
    mouse: file.mouse,
  };
}
