/** An editor as a program of its own, so that a test can kill it. It opens a folder, says one thing and waits. */
import { Editor } from "./editor.ts";

const [cwd = "", home = "", text = ""] = process.argv.slice(2);
const env = JSON.parse(home) as Record<string, string>;
const editor = new Editor({ env, cwd });
await editor.starts();
const sessionId = await editor.opens(cwd);
process.stdout.write(`${JSON.stringify({ sessionId, server: editor.child.pid })}\n`);
await editor.says(sessionId, text);
