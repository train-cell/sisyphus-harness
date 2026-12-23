/**
 * All tools that a run could use, by the one who made them (plan §7.2). A source can change its tools while a run goes on,
 * for example a server. What the model was told before stays as it was; the difference is told to whoever listens.
 */
import { searchCatalog } from "@earendil-works/pi-codemode/discovery";
import { ToolError } from "./errors.ts";
import { didYouMean } from "./names.ts";
import { admit, shown } from "./schema/admit.ts";
import { folded } from "./text.ts";
import type { Tool } from "./tool.ts";

export interface ToolChange {
  readonly source: string;
  readonly added: readonly string[];
  readonly removed: readonly string[];
  /** The same name with another schema, another description or other rights. */
  readonly changed: readonly string[];
}

export class ToolRegistry {
  readonly #tools = new Map<string, Tool>();
  readonly #listeners = new Set<(change: ToolChange) => void>();

  constructor(tools: readonly Tool[] = []) {
    for (const source of new Set(tools.map((tool) => tool.source))) {
      this.replace(
        source,
        tools.filter((tool) => tool.source === source),
      );
    }
  }

  /**
   * The tools of one source, in place of the ones that it had. All of them come in or none. A name that another source has
   * is refused, so no server can put its tool in the place of `read`.
   */
  replace(source: string, tools: readonly Tool[]): ToolChange {
    const names = new Set<string>();
    for (const tool of tools) {
      admit(tool);
      const other = this.#tools.get(tool.name);
      const taken = names.has(tool.name) || (other !== undefined && other.source !== source);
      if (taken || tool.source !== source) {
        const why = `the name ${shown(tool.name)} of ${source} belongs to another tool`;
        throw new ToolError("ERR_TOOL_NAME_TAKEN", why, "none");
      }
      names.add(tool.name);
    }
    const before = this.of(source);
    const change: ToolChange = {
      source,
      added: tools.filter((tool) => !this.#tools.has(tool.name)).map((tool) => tool.name),
      removed: before.filter((tool) => !names.has(tool.name)).map((tool) => tool.name),
      changed: tools
        .filter((tool) => {
          const own = this.#tools.get(tool.name);
          return own !== undefined && definition(own) !== definition(tool);
        })
        .map((tool) => tool.name),
    };
    for (const tool of before) this.#tools.delete(tool.name);
    for (const tool of tools) this.#tools.set(tool.name, tool);
    if (change.added.length + change.removed.length + change.changed.length > 0) {
      for (const listener of this.#listeners) listener(change);
    }
    return change;
  }

  remove(source: string): ToolChange {
    return this.replace(source, []);
  }

  onChange(listener: (change: ToolChange) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get(name: string): Tool | undefined {
    return this.#tools.get(name);
  }

  /** Every tool, always in the same order. */
  all(): Tool[] {
    return [...this.#tools.values()].sort((a, b) => (a.name < b.name ? -1 : 1));
  }

  of(source: string): Tool[] {
    return this.all().filter((tool) => tool.source === source);
  }
}

/** The best matches for some words among these tools, the best first. Accents and capitals do not count. */
export function search(tools: readonly Tool[], words: string, limit: number): Tool[] {
  const catalog = tools.map((tool) => ({
    name: tool.name,
    description: folded(`${tool.line ?? ""} ${tool.description}`),
    inputSchema: tool.parameters as { [key: string]: unknown },
  }));
  const found = searchCatalog({ tools: catalog, namespaces: [] }, folded(words), limit);
  return found.flatMap((hit) => tools.find((tool) => tool.name === hit.name) ?? []);
}

/** The error for a name that nobody has, with the names that are close to it. */
export function unknownTool(name: string, known: readonly string[]): ToolError {
  const text = `there is no tool ${shown(name)}.${didYouMean(name, known)}`;
  return new ToolError("ERR_TOOL_UNKNOWN", text, "none");
}

function definition(tool: Tool): string {
  const { name, description, parameters, toolClass, changes } = tool;
  return JSON.stringify([name, description, parameters, toolClass, changes]);
}
