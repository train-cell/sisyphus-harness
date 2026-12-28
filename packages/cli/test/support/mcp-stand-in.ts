/**
 * The stand-in MCP server of the MCP tests, written into a project as its own `demo` server: a program that offers the resource
 * `demo://notes` and the prompt `review`, and that a run starts with the yes of the person. Its logs go beside the project.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import type { Behavior } from "../../../mcp/test/stand-ins/behavior.ts";

const STAND_IN = pathToFileURL(
  join(import.meta.dirname, "../../../mcp/test/stand-ins/server.ts"),
).href;

export interface DemoServer {
  /** The method of every message that came in, and `started` for each start of the program. */
  methods(): string[];
  /** The lines that its tool `note` wrote. */
  notes(): string[];
}

let made = 0;

/** `behavior`: what it does in another way than a good server. */
export function demoServerIn(
  root: string,
  home: string,
  behavior: Partial<Behavior> = {},
): DemoServer {
  made += 1;
  const logs = join(home, "..", "mcp-logs");
  const [log, notes] = [join(logs, `log-${made}.jsonl`), join(logs, `notes-${made}.txt`)];
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(root, "server.mjs"), `import ${JSON.stringify(STAND_IN)};\n`);
  writeFileSync(
    join(root, "behavior-1.json"),
    JSON.stringify({ mode: "good", ...behavior, log, notes }),
  );
  writeFileSync(
    join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: { demo: { command: "node", args: ["server.mjs", "behavior-1.json"] } },
    }),
  );
  const linesOf = (path: string) =>
    existsSync(path)
      ? readFileSync(path, "utf8")
          .split("\n")
          .filter((line) => line !== "")
      : [];
  return {
    methods: () => linesOf(log).map((line) => (JSON.parse(line) as { method: string }).method),
    notes: () => linesOf(notes),
  };
}
