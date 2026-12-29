/**
 * Every setting of the person in one list, for `config` (plan §14): what it is, how it stands, where that is written and which command changes
 * it. It only reads. A file that can hold something private, such as an address or the name of a key, is named here and its content is not.
 */
import { lstat, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type JsonValue, KernelError } from "@harness/protocol";
import type { KernelDoor } from "../kernel.ts";
import { MODELS_FILE, readModels } from "../models/settings.ts";
import type { TerminalSettings } from "../tui/settings.ts";
import { EVERY_MODEL, KNOWN_FLAGS, storedFlags } from "../work/flags.ts";
import { chosenStyle, NO_STYLE, STANDARD_STYLE } from "../work/style.ts";

export interface Setting {
  readonly key: string;
  readonly what: string;
  /** Null: nothing is set. */
  readonly value: JsonValue;
  /** `default`, `switches` for what `flags set` has written, or the file. */
  readonly from: string;
  /** The command that changes it. Null: the file is changed by hand. */
  readonly change: string | null;
}

const LIMITS_FILE = "config/limits.json";

const TERMINAL_WORDS: Readonly<Record<keyof TerminalSettings, string>> = {
  banner: "The picture at the beginning of the interface",
  reduced_motion: "Nothing moves in the interface",
  mouse: "The wheel scrolls the conversation. Without it the terminal selects text itself",
  notice: "The sign when it is your turn: none, bell or terminal",
  keys: "The key of each act of the interface",
  line: "The facts in the line at the bottom, in their order",
  title: "The title of the terminal says the project and how the task stands",
  details: "How much the lines of the interface tell: less or more",
  links: "File names in the changes are links: auto, on or off",
  reader: "Whole lines with words in the place of signs, for a screen reader: auto, on or off",
  theme: "The colors: dark, light, none, or a file of your own in config/themes",
  vim: "The keys of vim in the line for words",
  pictures: "Pictures of a run are drawn in the interface, where the terminal can",
  guess: "One request more after each task: what you may want to say next, in the empty line",
};

const LIMIT_WORDS: Readonly<Record<string, string>> = {
  turn: "one turn",
  day: "all runs of a day",
  month: "all runs of a month",
  provider_day: "one provider in a day, when it has no limit of its own",
};

/** The files that have more than one value each. `private` ones are only named. */
const FILES: readonly {
  readonly file: string;
  readonly what: string;
  readonly change: string | null;
}[] = [
  { file: "config/mcp.json", what: "Your own MCP servers", change: "servers add" },
  { file: "config/search.json", what: "The search service of the tool web", change: null },
  {
    file: "config/browser.json",
    what: "The addresses that the browser of a run may open",
    change: null,
  },
  {
    file: "config/network.json",
    what: "The proxy and the certificates of a company, for providers, pages, searches, the radar and tool servers",
    change: null,
  },
  {
    file: "config/copies.json",
    what: "What each new copy of a project gets although git does not know it",
    change: "copies",
  },
  {
    file: "config/worktrees.json",
    what: "The command of a project that gets each new copy of it ready",
    change: null,
  },
  {
    file: "config/formatters.json",
    what: "Your command that formats a kind of file after each edit of a model",
    change: null,
  },
  {
    file: "config/line.json",
    what: "Your own command for a line at the bottom of the interface",
    change: null,
  },
  { file: "config/voice.json", what: "The programs that hear and speak", change: null },
  {
    file: "config/sandbox.json",
    what: "The folders and services that commands may use",
    change: null,
  },
  {
    file: "config/places.json",
    what: "The containers and other computers for commands",
    change: "places add",
  },
  {
    file: "config/external.json",
    what: "The programs of others that may do a part of a task",
    change: "external on",
  },
  { file: "config/hooks.json", what: "The hooks that you have approved", change: "hooks approve" },
  {
    file: "config/agents.json",
    what: "The helpers of projects that you have said yes to",
    change: "agents approve",
  },
  { file: "config/rules.toml", what: "Your own permission rules", change: null },
  { file: "config/code.json", what: "The language servers for reading code", change: null },
  { file: "config/router.json", what: "Your own rules for the choice of a model", change: null },
  {
    file: "config/webhooks.json",
    what: "Who may knock at this computer, and what happens then",
    change: null,
  },
  {
    file: "config/telemetry.json",
    what: "The place to which traces are sent, if you want that",
    change: null,
  },
  {
    file: "config/private-words.toml",
    what: "Words that may never leave this computer",
    change: null,
  },
  {
    file: "config/killswitch.json",
    what: "The two switches that stop every change of the harness by itself",
    change: null,
  },
];

/** `kernel` null: there is no app folder yet, so everything stands as the program has it. */
export async function allSettings(kernel: KernelDoor): Promise<Setting[]> {
  const { appHome } = kernel;
  const system = kernel.hasHome ? await kernel.system() : null;
  const stored = system === null ? [] : await storedFlags(system);
  const switches = KNOWN_FLAGS.flatMap(({ flag_id, what, off }): Setting[] => {
    const change = `flags set ${flag_id} VALUE`;
    const rows = stored.filter((row) => row.flag_id === flag_id);
    const every = rows.find(({ model_id }) => model_id === EVERY_MODEL);
    const own = rows.filter(({ model_id }) => model_id !== EVERY_MODEL);
    return [
      {
        ...{ key: flag_id, what, change },
        value: (every?.value ?? off).value,
        from: every === undefined ? "default" : "switches",
      },
      ...own.map(({ model_id, value }) => ({
        ...{ key: `${flag_id} (${model_id})`, what, value: value.value, from: "switches" },
        change: `${change} --model ${model_id}`,
      })),
    ];
  });
  return [
    ...(await modelSettings(appHome)),
    ...(await terminalSettings(appHome)),
    await styleSetting(appHome),
    ...(await limitSettings(system)),
    ...(await Promise.all(
      FILES.map(async ({ file, what, change }) => fileSetting(appHome, file, what, change)),
    )),
    ...switches,
  ];
}

async function modelSettings(appHome: string): Promise<Setting[]> {
  const file = await readModels(appHome);
  const has = await isThere(appHome, MODELS_FILE);
  const { routing } = file;
  const row = (
    key: string,
    what: string,
    value: JsonValue,
    isSet: boolean,
    change: string | null,
  ) => ({
    ...{ key, what, value, change },
    from: isSet && has ? MODELS_FILE : "default",
  });
  return [
    row(
      "models.default",
      "The model of the next runs",
      file.default,
      file.default !== null,
      "models use PROVIDER/MODEL",
    ),
    row(
      "models.providers",
      "The model servers that are set up, by their names",
      file.providers.map(({ id }) => id),
      file.providers.length > 0,
      "models add",
    ),
    row(
      "models.routing.prefer",
      "How much is spent on a task when you do not say it: economy, balanced or thorough",
      routing?.prefer ?? "balanced",
      routing !== null,
      null,
    ),
    row(
      "models.routing.models",
      "The models among which one is chosen for each task",
      [...(routing?.models ?? [])],
      routing !== null,
      null,
    ),
    row(
      "models.routing.local_only",
      "Nothing of a task leaves this computer when a model is chosen for you",
      routing?.local_only ?? true,
      routing !== null,
      null,
    ),
    row(
      "models.routing.planner",
      "The model that plans and splits a task",
      routing?.planner ?? null,
      routing?.planner != null,
      null,
    ),
    row(
      "models.routing.reviewer",
      "The model that answers for you about commands",
      routing?.reviewer ?? null,
      routing?.reviewer != null,
      null,
    ),
    row(
      "models.routing.advisor",
      "The model that a run may ask a short question while it works. Without one no run asks",
      routing?.advisor ?? null,
      routing?.advisor != null,
      null,
    ),
  ];
}

async function styleSetting(appHome: string): Promise<Setting> {
  const { name } = await chosenStyle(appHome, null);
  return {
    key: "style",
    what: "The form of the answers in every conversation without its own: short, explaining, teaching, or one of your own",
    value: name,
    from: name === NO_STYLE ? "default" : STANDARD_STYLE,
    change: "/style NAME --standard",
  };
}

async function terminalSettings(appHome: string): Promise<Setting[]> {
  // No other command waits for a file of the interface.
  const { DEFAULTS, readTerminalSettings, TERMINAL_FILE } = await import("../tui/settings.ts");
  const now = await readTerminalSettings(appHome);
  const written = await keysIn(appHome, TERMINAL_FILE);
  return (Object.keys(DEFAULTS) as (keyof TerminalSettings)[]).map((name) => ({
    key: `terminal.${name}`,
    what: TERMINAL_WORDS[name],
    value: now[name] as JsonValue,
    from: written.has(name) ? TERMINAL_FILE : "default",
    change:
      name === "details"
        ? "/details less, or /details more"
        : name === "theme"
          ? "/theme NAME"
          : name === "vim" || name === "guess"
            ? `/${name}`
            : null,
  }));
}

/** The kernel reads the limits, so what it says is what holds. A file that it cannot read is said, and no limit is made up. */
async function limitSettings(
  system: Awaited<ReturnType<KernelDoor["system"]>> | null,
): Promise<Setting[]> {
  if (system === null) return [];
  try {
    const { limits } = await system.call("guards.owner_budget", {
      provider_id: "",
      tokens_high: 0,
    });
    return limits.flatMap(({ path, value, set_by }) => {
      const [, place = "", name = "", what = ""] = path.split("/");
      const cap = what === "" ? name : what;
      if (cap !== "max_tokens" && cap !== "max_cost_usd") return [];
      const whose = LIMIT_WORDS[place] ?? `the provider ${name} in a day`;
      return [
        {
          key: `limits${path.replaceAll("/", ".")}`,
          what: `The most ${cap === "max_tokens" ? "tokens" : "money, in US dollars,"} for ${whose}. Null is no limit`,
          value,
          from: set_by === "owner" ? LIMITS_FILE : "default",
          change: null,
        },
      ];
    });
  } catch (error) {
    if (!(error instanceof KernelError) || error.code !== "ERR_SETTINGS_INVALID") throw error;
    const what = `What you allow. The file cannot be read, so nothing is allowed: ${error.message}`;
    return [{ key: "limits", what, value: null, from: LIMITS_FILE, change: null }];
  }
}

const fileSetting = async (
  appHome: string,
  file: string,
  what: string,
  change: string | null,
): Promise<Setting> => {
  const has = await isThere(appHome, file);
  return {
    key: file.replace(/^config\//, "").replace(/\.\w+$/, ""),
    // Whether it is there, and never what is in it.
    ...{ what, value: has ? "set" : null, from: has ? file : "default", change },
  };
};

const isThere = async (appHome: string, file: string): Promise<boolean> => {
  try {
    return (await lstat(join(appHome, file))).isFile();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
    throw error;
  }
};

/** What the person has written themselves. The file was read and found right a moment ago. */
async function keysIn(appHome: string, file: string): Promise<ReadonlySet<string>> {
  if (!(await isThere(appHome, file))) return new Set();
  return new Set(Object.keys(JSON.parse(await readFile(join(appHome, file), "utf8")) as object));
}
