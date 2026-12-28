/**
 * The stand-in MCP server of the MCP tests, written into a project as its own `demo` server: a program that offers the resource
 * `demo://notes` and the prompt `review`, and that a run starts with the yes of the person. Its logs go beside the project.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

const STAND_IN = pathToFileURL(
  join(import.meta.dirname, "../../../mcp/test/stand-ins/server.ts"),
).href;

export function demoServerIn(root: string, home: string): void {
  const logs = join(home, "..", "mcp-logs");
  mkdirSync(logs, { recursive: true });
  writeFileSync(join(root, "server.mjs"), `import ${JSON.stringify(STAND_IN)};\n`);
  writeFileSync(
    join(root, "behavior-1.json"),
    JSON.stringify({
      mode: "good",
      log: join(logs, "log.jsonl"),
      notes: join(logs, "notes.txt"),
    }),
  );
  writeFileSync(
    join(root, ".mcp.json"),
    JSON.stringify({
      mcpServers: { demo: { command: "node", args: ["server.mjs", "behavior-1.json"] } },
    }),
  );
}
