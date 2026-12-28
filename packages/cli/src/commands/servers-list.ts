/**
 * `servers`: the MCP servers that a run of this project would start, and where each one is set up (plan M1.5, §7.2). It reads the files
 * that a run reads, in the same order, and starts nothing and asks nobody. An address is shown with its origin only, so that a key in its
 * query or its path stays out of the words, and a program is shown without its command, which may hold a key.
 */
import { OWN, readOwn, readProject, SERVER_FILES, serverNotes } from "@harness/importers";
import type { ServerSettings } from "@harness/mcp";
import { BRAND } from "@harness/protocol";
import { byForm, oneLine } from "@harness/tools";
import { textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import type { Look } from "../show/look.ts";
import { chooseProject } from "../work/choose.ts";

export const serversList: Command = {
  name: "servers",
  places: [],
  options: { project: { type: "string", short: "C" } },
  summary: "the MCP servers that a run of this project would start, and where each one is set up",
  help: `Each server is named by its file: your own (config/mcp.json of the app folder) or the project's (.mcp.json). A server of your own
with the same name hides the project's, as in a run. A server that no run starts, because its file is wrong or holds a key, is named with
the reason. Nothing is started here, so nothing is said about whether a server answers: a run asks before it starts one.
  ${BRAND.command} servers
  ${BRAND.command} servers --json
  -C, --project DIR   the project (the folder you are in)`,
  run: list,
};

export interface Row {
  readonly name: string;
  readonly kind: "program" | "address";
  readonly where: "your own" | "of the project";
  readonly origin?: string;
  /** The names of the stored keys that it gets. */
  readonly keys?: readonly string[];
}

export interface Listed {
  readonly rows: readonly Row[];
  /** A server that stands in a file and that no run starts, or only without a part of it, and why. */
  readonly notes: readonly string[];
}

/** The servers that a run of the project would start, in the order of a run, each as a person may see it. */
export async function serversFor(projectRoot: string, appHome: string): Promise<Listed> {
  const [setup, own] = [await readProject(projectRoot), await readOwn(appHome)];
  const mine = new Set(own.servers.map(({ settings }) => settings.name));
  const rows = [
    ...own.servers.map(({ settings }) => rowOf(settings, "your own")),
    ...setup.servers
      .filter(({ settings }) => !mine.has(settings.name))
      .map(({ settings }) => rowOf(settings, "of the project")),
  ];
  const told = [
    ...serverNotes(own.notes, [OWN.servers]),
    ...serverNotes(
      setup.notes,
      SERVER_FILES.map(([file]) => file),
    ),
  ];
  // The names in a file are the words of whoever wrote it.
  return { rows, notes: told.map(({ path, text }) => oneLine(byForm(`${path}: ${text}`), 400)) };
}

async function list(invocation: Invocation): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  const found = await chooseProject(invocation, textOf(given, "project"), "");
  const { rows, notes } = await serversFor(found.ref.root, kernel.appHome);
  for (const one of notes) output.note(look.warn(`! ${one}`));
  output.result({ servers: rows, notes }, () => text(rows, look));
  return EXIT.success;
}

/** What a person may see of a server: its name, what kind it is, where it is set up, and for an address its origin alone. */
function rowOf(settings: ServerSettings, where: Row["where"]): Row {
  if (settings.kind === "stdio") {
    const { name, keys } = settings;
    return {
      ...{ name, kind: "program", where },
      ...(keys === undefined ? {} : { keys: Object.values(keys) }),
    };
  }
  const { name, url, key } = settings;
  const origin = new URL(url).origin;
  return {
    ...{ name, kind: "address", where, origin },
    ...(key === undefined ? {} : { keys: [key.name] }),
  };
}

export function text(rows: readonly Row[], look: Look): string {
  if (rows.length === 0)
    return "No MCP server is set up. Your own are in config/mcp.json of the app folder, the project's in .mcp.json.";
  const lines = rows.map(({ name, kind, where, origin, keys = [] }) =>
    [
      ...[name, kind === "program" ? "a program" : origin],
      ...keys.map((key) => `with your key ${JSON.stringify(key)}`),
      look.quiet(where),
    ].join("  "),
  );
  return [...lines, look.quiet("Nothing is started here. A run asks before it starts one.")].join(
    "\n",
  );
}
