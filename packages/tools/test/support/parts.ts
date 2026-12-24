/** What a test of the tools gives to them: a folder, a contract and a tool of a stranger. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { TaskContract } from "@harness/runtime";
import { DEFAULT_LIMITS, type Tool } from "../../src/tool.ts";

const made: string[] = [];

export function folderWith(files: Readonly<Record<string, string>> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tools-")));
  made.push(root);
  fill(root, files);
  return root;
}

export function fill(root: string, files: Readonly<Record<string, string>>): void {
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
}

export function dropFolders(): void {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
}

export const read = (root: string, name: string): string => readFileSync(join(root, name), "utf8");

export function contractFor(root: string, extra: Partial<TaskContract> = {}): TaskContract {
  return {
    run_id: "run-1",
    session_id: "session-1",
    project: { project_id: "demo", root, display_name: "Δοκιμή" },
    base_revision: null,
    contract_revision: 1,
    goal: "Διόρθωσε τη σημείωση.",
    acceptance_checks: [
      { check_id: "c", kind: "person", description: "ok", target: "-", required: true },
    ],
    mode: "accept_edits",
    editable_scope: ["."],
    tool_classes: ["read", "search", "edit", "write", "shell", "code", "session", "mcp", "network"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    ...extra,
  };
}

/** stands in: a tool of a stranger, for the shelf. What it asks for stays in the harness, so the kernel allows it without a question. */
export function toolOf(name: string, extra: Partial<Tool> = {}): Tool {
  return {
    name,
    source: "mcp:test",
    toolClass: "mcp",
    changes: false,
    description: `Does ${name}.`,
    parameters: { type: "object", properties: { text: { type: "string" } } },
    limits: DEFAULT_LIMITS,
    asks: async () => [{ permission: "session_read", tool_class: "mcp" }],
    prepare: async (values) => ({
      summary: name,
      effects: [],
      run: async () => ({ ok: true, text: `${name} says ${JSON.stringify(values)}` }),
    }),
    ...extra,
  };
}
