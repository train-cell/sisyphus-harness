/**
 * `servers`: the MCP servers that a run of this project would start, and where each one is set up (plan M1.5, §7.2). It reads the files
 * that a run reads, in the same order, and starts nothing and asks nobody. An address is shown with its origin only, so that a key in its
 * query or its path stays out of the words, and a program is shown without its command, which may hold a key.
 */
import { readOwn, readProject } from "@harness/importers";
import type { ServerSettings } from "@harness/mcp";
import { BRAND } from "@harness/protocol";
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
with the same name hides the project's, as in a run. Nothing is started here, so nothing is said about whether a server answers: a run
asks before it starts one.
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
}

/** The servers that a run of the project would start, in the order of a run, each as a person may see it. */
export async function serverRowsOf(projectRoot: string, appHome: string): Promise<Row[]> {
  const [setup, own] = [await readProject(projectRoot), await readOwn(appHome)];
  const mine = new Set(own.servers.map(({ settings }) => settings.name));
  return [
    ...own.servers.map(({ settings }) => rowOf(settings, "your own")),
    ...setup.servers
      .filter(({ settings }) => !mine.has(settings.name))
      .map(({ settings }) => rowOf(settings, "of the project")),
  ];
}

async function list(invocation: Invocation): Promise<ExitCode> {
  const { given, output, kernel, look } = invocation;
  const found = await chooseProject(invocation, textOf(given, "project"), "");
  const rows = await serverRowsOf(found.ref.root, kernel.appHome);
  output.result({ servers: rows }, () => text(rows, look));
  return EXIT.success;
}

/** What a person may see of a server: its name, what kind it is, where it is set up, and for an address its origin alone. */
function rowOf(settings: ServerSettings, where: Row["where"]): Row {
  if (settings.kind === "stdio") return { name: settings.name, kind: "program", where };
  return { name: settings.name, kind: "address", where, origin: new URL(settings.url).origin };
}

export function text(rows: readonly Row[], look: Look): string {
  if (rows.length === 0)
    return "No MCP server is set up. Your own are in config/mcp.json of the app folder, the project's in .mcp.json.";
  const lines = rows.map(({ name, kind, where, origin }) =>
    [name, kind === "program" ? "a program" : origin, look.quiet(where)].join("  "),
  );
  return [...lines, look.quiet("Nothing is started here. A run asks before it starts one.")].join(
    "\n",
  );
}
