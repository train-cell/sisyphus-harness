/**
 * All servers of a run (plan H4). Each one is started only after the kernel, or somebody whom it asks, has said yes to it.
 * Its tools go on the shelf, and when it changes them the shelf changes: what the model was sent before stays as it is.
 */
import {
  type Decision,
  type Judges,
  mayHappen,
  mayStartOutside,
  ToolError,
  type ToolRegistry,
} from "@harness/tools";
import { type ConnectionPlace, McpConnection } from "./connection.ts";
import { wordsOf } from "./errors.ts";
import type { ProgramEnd } from "./program.ts";
import {
  checkSettings,
  type ProgramSettings,
  requestFor,
  type ServerSettings,
} from "./settings.ts";
import { type Refused, sourceOf, toolsOf } from "./tools.ts";

export interface McpServersOptions extends Judges {
  readonly servers: readonly ServerSettings[];
  readonly registry: ToolRegistry;
  /** A private folder of the harness. Each program gets one below it as its home. */
  readonly homes: string;
  readonly fetch?: ConnectionPlace["fetch"];
}

export interface ServerStatus {
  readonly name: string;
  /** `waiting`: it was not started yet. `idle`: it has ended and starts again with the next call. */
  readonly state: "waiting" | "ready" | "idle" | "failed" | "closed";
  readonly tools: readonly string[];
  readonly refused: readonly Refused[];
  /** Why it has failed, in words for a person. */
  readonly problem: string | null;
}

interface Server {
  readonly connection: McpConnection;
  refused: readonly Refused[];
  problem: string | null;
  hasBegun: boolean;
}

export class McpServers {
  readonly #options: McpServersOptions;
  readonly #servers: readonly Server[];
  #closed = false;

  constructor(options: McpServersOptions) {
    const { servers, contract, homes } = options;
    servers.forEach(checkSettings);
    // `a-b` and `a_b` would give the same names to their tools.
    const names = servers.map(({ name }) => name.replaceAll("-", "_").toLowerCase());
    if (new Set(names).size !== names.length) {
      throw new ToolError("ERR_MCP_SETTINGS", "two MCP servers have the same name", "none");
    }
    this.#options = options;
    this.#servers = servers.map((settings) => {
      const place: ConnectionPlace = {
        project: contract.project.root,
        homes,
        ...(options.fetch === undefined ? {} : { fetch: options.fetch }),
        mayStart: async (isAgain, signal) => {
          const decision = await this.#mayStart(settings, isAgain, signal);
          if (decision.allow) server.hasBegun = true;
          return decision;
        },
      };
      const server: Server = {
        connection: new McpConnection(settings, place, (listed) => {
          const { tools, refused } = toolsOf(server.connection, listed);
          server.refused = refused;
          if (!this.#closed) options.registry.replace(sourceOf(settings.name), tools);
        }),
        refused: [],
        problem: null,
        hasBegun: false,
      };
      return server;
    });
  }

  /** Starts all of them side by side. One that fails is named in its status, and the others work without it. */
  async start(signal: AbortSignal): Promise<readonly ServerStatus[]> {
    await Promise.all(
      this.#servers.map(async (server) => {
        try {
          await this.#start(server, signal);
          server.problem = null;
        } catch (error) {
          server.problem = `${codeIn(error)}: ${wordsOf(error)}`;
        }
      }),
    );
    return this.status();
  }

  async #start({ connection }: Server, signal: AbortSignal): Promise<void> {
    if (!this.#options.contract.tool_classes.includes("mcp")) {
      throw new ToolError(
        "ERR_TOOL_UNAVAILABLE",
        "the contract of this run has no MCP tools",
        "none",
      );
    }
    await connection.open(signal);
  }

  async #mayStart(
    settings: ServerSettings,
    isAgain: boolean,
    signal: AbortSignal,
  ): Promise<Decision> {
    const about = { tool: sourceOf(settings.name), request: requestFor(settings) };
    if (settings.kind === "stdio") {
      const folder = this.#options.contract.project.root;
      const summaryFor = (isAllowed: boolean) => startOf(settings, folder, isAgain, isAllowed);
      return mayStartOutside(this.#options, { ...about, summaryFor }, signal);
    }
    // The same address again. Nothing of it is here, so nothing can have changed here.
    if (isAgain) return { allow: true };
    const summary = `Connect to the MCP server ${settings.name}: ${settings.url}`;
    return mayHappen(this.#options, { ...about, summary }, signal);
  }

  status(): readonly ServerStatus[] {
    return this.#servers.map(({ connection, refused, problem, hasBegun }) => {
      const { name } = connection.settings;
      const tools = this.#options.registry.of(sourceOf(name)).map((tool) => tool.name);
      const state = this.#closed
        ? "closed"
        : connection.isOpen
          ? "ready"
          : problem !== null
            ? "failed"
            : hasBegun
              ? "idle"
              : "waiting";
      return { name, state, tools, refused, problem: problem ?? connection.trouble };
    });
  }

  /** Ends every server and takes its tools from the shelf. Says for each program whether it has ended. */
  async close(): Promise<ReadonlyMap<string, ProgramEnd | null>> {
    this.#closed = true;
    const ends = await Promise.all(
      this.#servers.map(async ({ connection }) => {
        const end = await connection.close();
        return [connection.settings.name, end] as const;
      }),
    );
    for (const { connection } of this.#servers) {
      this.#options.registry.remove(sourceOf(connection.settings.name));
    }
    return new Map(ends);
  }
}

/** Everything that a person has to know before a program runs with their own rights. */
function startOf(
  { name, command, args = [], env = {} }: ProgramSettings,
  folder: string,
  isAgain: boolean,
  isAllowed: boolean,
): string {
  const added = Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`);
  return [
    `Start the MCP server ${name}${isAgain ? " again," : ""} outside the sandbox:`,
    `${JSON.stringify([command, ...args])} in ${folder}${added.length > 0 ? `, with ${added.join(" ")}` : ""}.`,
    "It can read, change, send and start whatever you can.",
    "This run may have changed files that it uses.",
    isAllowed
      ? "The rules allow the calls of its tools without another question."
      : "Each call of its tools is asked about by itself.",
  ].join(" ");
}

function codeIn(error: unknown): string {
  const code = (error as { code?: unknown } | null)?.code;
  return typeof code === "string" && code.startsWith("ERR_") ? code : "ERR_MCP_START";
}
