/**
 * Which tools a run has, and which of them the model was shown (plan §7.2). The direct ones are fixed when the run begins,
 * because they are part of the prefix. Everything else is on the shelf: it can be found, loaded and called, and nothing of
 * that touches the prefix.
 */
import type { TaskContract } from "@harness/runtime";
import { CORE, CORE_TOOLS } from "../core/names.ts";
import { ToolError } from "../errors.ts";
import { search, type ToolRegistry, unknownTool } from "../registry.ts";
import type { ToolSettings } from "../settings.ts";
import type { Tool } from "../tool.ts";

const MAX_NOTICES = 20;
const MAX_NAMES = 10;

export class Shelf {
  /** Direct tools of the registry, as they were when the run began. */
  readonly direct: readonly Tool[];
  readonly #registry: ToolRegistry;
  readonly #contract: TaskContract;
  readonly #settings: ToolSettings;
  readonly #loaded = new Set<string>();
  readonly #notices: string[] = [];
  readonly #stopListening: () => void;

  constructor(registry: ToolRegistry, contract: TaskContract, settings: ToolSettings) {
    this.#registry = registry;
    this.#contract = contract;
    this.#settings = settings;
    this.direct = inOrder(this.available().filter((tool) => this.#isDirect(tool)));
    this.#stopListening = registry.onChange((change) => {
      const mine = (names: readonly string[]) =>
        names.filter((name) => !this.direct.some((tool) => tool.name === name));
      for (const name of [...change.removed, ...change.changed]) this.#loaded.delete(name);
      const parts = [
        // Without `tool_search` nobody could call them before the next run.
        ["New", settings.deferral ? mine(change.added) : []],
        ["Changed, so load them again", mine(change.changed)],
        ["Gone", change.removed],
      ] as const;
      const told = parts.filter(([, names]) => names.length > 0);
      if (told.length === 0 || this.#notices.length >= MAX_NOTICES) return;
      // Only names go into the conversation. The words of a server come when the model asks for them.
      const text = told.map(([what, names]) => `${what}: ${listed(names)}.`).join(" ");
      this.#notices.push(`[harness] The tools of ${change.source} have changed. ${text}`);
    });
  }

  close(): void {
    this.#stopListening();
  }

  /** Every tool of the registry that this run may use now. */
  available(): Tool[] {
    return this.#registry.all().filter((tool) => this.#may(tool));
  }

  /** The tools that the model was not shown in full. */
  deferred(): Tool[] {
    if (!this.#settings.deferral) return [];
    return this.available().filter((tool) => !this.direct.some(({ name }) => name === tool.name));
  }

  /** Whether `tool_search` can call a tool of this name now. */
  has(name: string): boolean {
    return this.deferred().some((tool) => tool.name === name);
  }

  /** The tool as it is now. A name that nobody has gets the names that are close to it. */
  find(name: string): Tool {
    const tool = this.#registry.get(name);
    if (tool === undefined) {
      throw unknownTool(
        name,
        this.available().map((item) => item.name),
      );
    }
    if (!this.#may(tool)) {
      const text = `this run has no right to ${tool.name}: its contract has no tools of the class ${tool.toolClass}, or it only plans`;
      throw new ToolError("ERR_TOOL_UNAVAILABLE", text, "none");
    }
    return tool;
  }

  search(words: string, limit: number): Tool[] {
    return search(this.deferred(), words, limit);
  }

  load(name: string): Tool {
    const tool = this.find(name);
    this.#loaded.add(name);
    return tool;
  }

  /** Whether the model has seen the definition of the tool. */
  knows(name: string): boolean {
    return this.#loaded.has(name) || this.direct.some((tool) => tool.name === name);
  }

  /** What changed since the last question, for the conversation. Each text is given out once. */
  notices(): string[] {
    return this.#notices.splice(0);
  }

  #may(tool: Tool): boolean {
    const { mode, tool_classes } = this.#contract;
    return tool_classes.includes(tool.toolClass) && !(mode === "plan" && tool.changes);
  }

  #isDirect(tool: Tool): boolean {
    const { deferral, direct, deferred } = this.#settings;
    if (!deferral) return true;
    if (tool.source !== CORE || !CORE_TOOLS.includes(tool.name)) return direct.includes(tool.name);
    return !deferred.includes(tool.name);
  }
}

/** The six in their order, then the others by name. The order is part of the prefix. */
function inOrder(tools: readonly Tool[]): Tool[] {
  const place = (tool: Tool) => {
    const at = CORE_TOOLS.indexOf(tool.name);
    return at === -1 ? CORE_TOOLS.length : at;
  };
  return [...tools].sort((a, b) => place(a) - place(b) || (a.name < b.name ? -1 : 1));
}

function listed(names: readonly string[]): string {
  const more = names.length - MAX_NAMES;
  return `${names.slice(0, MAX_NAMES).join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}
