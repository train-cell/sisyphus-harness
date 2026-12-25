/**
 * The host of a plugin: a small Node program that runs inside the kernel's sandbox. It checks that each file of the plugin still has the
 * digest that the SDK loaded, then calls `run(input)` of the entry module, prints one line of JSON and ends. What the plugin has left
 * behind, a timer or an open connection, ends with it. Node's permission model is on: the host reads only the folder of the plugin,
 * writes there only for a plugin that declares it, and starts no program. The kernel's sandbox stays the real boundary.
 */
export const HOST_SCRIPT = `
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const request = JSON.parse(Buffer.concat(chunks).toString("utf8"));
const answer = (value) => process.stdout.write(JSON.stringify(value) + "\\n", () => process.exit(0));
try {
  for (const file of request.files) {
    const digest = createHash("sha256").update(readFileSync(file.path)).digest("hex");
    if (digest !== file.sha256) throw Object.assign(new Error("a file changed after it was loaded"), { code: "ERR_DIGEST" });
  }
  const entry = await import(pathToFileURL(resolve(process.argv[1])).href);
  const result = await entry.run(request.input);
  answer({ ok: true, answer: result ?? null });
} catch (error) {
  answer({ ok: false, code: typeof error?.code === "string" ? error.code : "ERR_PLUGIN", message: String(error?.message ?? error).slice(0, 200) });
}
`;
