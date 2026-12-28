/** Stand-in servers for a test, with the harness around them. Everything that is started here is ended here. */
import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import type { Approver } from "@harness/tools";
import {
  removeFolders,
  type World,
  type WorldOptions,
  world,
} from "../../../tools/test/support/world.ts";
import { McpServers, type McpServersOptions } from "../../src/servers.ts";
import type { HttpSettings, ProgramSettings, ServerSettings } from "../../src/settings.ts";
import type { Behavior } from "../stand-ins/behavior.ts";

const PROGRAM = new URL("../stand-ins/server.ts", import.meta.url).href;
/** The kernel asks about each command that names a place outside of the project, whatever the owner has allowed. So it lies inside. */
const INSIDE = "server.mjs";
const HTTP_PROGRAM = fileURLToPath(new URL("../stand-ins/http-server.ts", import.meta.url));

export interface StandIn<S extends ServerSettings = ServerSettings> {
  readonly settings: S;
  /** What came in, in order. */
  log(): Entry[];
  /** The lines that the tool `note` wrote. */
  notes(): string[];
}

export interface Entry {
  readonly method?: string;
  readonly pid?: number;
  readonly params?: { readonly [name: string]: unknown };
  readonly headers?: { readonly [name: string]: string };
  readonly http?: string;
}

const folders: string[] = [];
/** What each program does, by the name that its file has in the project. */
const behaviors = new Map<string, string>();
const children: ChildProcess[] = [];
const open: McpServers[] = [];

/** A new folder, which goes away with the servers. */
export function folder(): string {
  const made = realpathSync(mkdtempSync(join(tmpdir(), "mcp-")));
  folders.push(made);
  return made;
}

/** Ends the servers first, then the stand-ins, and only then removes the folders that they write to. */
export async function closeServers(): Promise<void> {
  for (const servers of open.splice(0)) await servers.close();
  for (const child of children.splice(0)) {
    child.stdin?.end();
    if (child.exitCode === null && child.signalCode === null) await once(child, "exit");
  }
  behaviors.clear();
  for (const made of folders.splice(0)) rmSync(made, { recursive: true, force: true });
  await removeFolders();
}

function prepare(behavior: Partial<Behavior>) {
  const place = folder();
  const file = join(place, "behavior.json");
  const [log, notes] = [join(place, "log.jsonl"), join(place, "notes.txt")];
  writeFileSync(file, JSON.stringify({ mode: "good", log, notes, ...behavior }));
  const lines = (path: string) =>
    existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line !== "")
      : [];
  return {
    file,
    log: () => lines(log).map((line) => JSON.parse(line) as Entry),
    notes: () => lines(notes),
  };
}

export function program(
  behavior: Partial<Behavior> = {},
  extra: Partial<ProgramSettings> = {},
): StandIn<ProgramSettings> {
  const { file, log, notes } = prepare(behavior);
  const name = `behavior-${behaviors.size + 1}.json`;
  behaviors.set(name, file);
  return {
    settings: {
      kind: "stdio",
      name: "demo",
      command: process.execPath,
      args: [INSIDE, name],
      ...extra,
    },
    log,
    notes,
  };
}

/** Puts the programs of these servers into the project of a run, where their commands look for them. */
export function bring(root: string, settings: readonly ServerSettings[]): void {
  for (const one of settings) {
    if (one.kind !== "stdio") continue;
    const [, name = ""] = one.args ?? [];
    const file = behaviors.get(name);
    if (file === undefined) continue;
    writeFileSync(join(root, INSIDE), `import ${JSON.stringify(PROGRAM)};\n`);
    writeFileSync(join(root, name), readFileSync(file));
  }
}

export async function overHttp(
  behavior: Partial<Behavior> = {},
  extra: Partial<HttpSettings> = {},
): Promise<StandIn<HttpSettings>> {
  const { file, log, notes } = prepare(behavior);
  const child = spawn(process.execPath, [HTTP_PROGRAM, file], {
    stdio: ["pipe", "pipe", "inherit"],
  });
  children.push(child);
  const [port] = (await once(createInterface({ input: child.stdout }), "line")) as [string];
  return {
    settings: { kind: "http", name: "demo", url: `http://127.0.0.1:${port}/mcp`, ...extra },
    log,
    notes,
  };
}

export interface McpWorld extends World {
  readonly servers: McpServers;
}

/** stands in: a person who says yes to everything. */
export const saysYes: Approver = { ask: async () => ({ yes: true }) };

/** The command that starts a program, as the kernel is asked about it. */
export const argvOf = ({ command, args = [] }: ProgramSettings): string[] => [command, ...args];

/**
 * A run with these servers under the real kernel. The owner has a rule that allows the calls of each program, unless the test wants none.
 * About a server at an address the kernel always asks.
 */
export async function withServers(
  settings: readonly ServerSettings[],
  options: WorldOptions & {
    readonly begin?: boolean;
    /** Nobody is there who could say yes to a start. */
    readonly nobody?: boolean;
    /** The owner has written nothing about these programs. */
    readonly hasNoRules?: boolean;
  } & Partial<Pick<McpServersOptions, "fetch" | "off">> = {},
): Promise<McpWorld> {
  const { begin = true, nobody = false, hasNoRules = false, fetch, off = [], ...rest } = options;
  // A program never starts without a person, so in most tests there is one.
  const approver = nobody ? {} : { approver: rest.approver ?? saysYes };
  const made: McpServers[] = [];
  const at = await world({
    ...rest,
    ...approver,
    fill: async ({ registry, kernel, contract, rules }) => {
      bring(contract.project.root, settings);
      for (const one of settings) {
        if (one.kind === "stdio" && !hasNoRules) rules.command("allow", argvOf(one));
      }
      const servers = new McpServers({
        servers: settings,
        contract,
        kernel,
        registry,
        homes: folder(),
        off,
        ...approver,
        ...(fetch === undefined ? {} : { fetch }),
      });
      open.push(servers);
      made.push(servers);
      if (begin) await servers.start(new AbortController().signal);
      return undefined;
    },
  });
  const [servers] = made;
  if (servers === undefined) throw new Error("the registry was not filled");
  return { ...at, servers };
}

/** A signal that comes when the server has the call, however long that takes on a busy computer. */
export function stopWhenCalled(server: StandIn): AbortSignal {
  const stop = new AbortController();
  const look = setInterval(() => {
    if (!server.log().some(({ method }) => method === "tools/call")) return;
    clearInterval(look);
    stop.abort();
  }, 20);
  look.unref();
  return stop.signal;
}

/** Whether a program is there. The signal 0 only asks. */
export function isAlive(pid: number | undefined): boolean {
  if (pid === undefined) throw new Error("no process id was written down");
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    // intentionally ignored: not being there is the answer
    return false;
  }
}
