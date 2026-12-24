// A fixed probe for the host. The kit copies this file into a folder of its own and runs it through the sandbox, to see what the
// host does with a plugin that fails, hangs or floods its output. The behavior comes from behavior.json, so no check writes new code.
import { readFileSync } from "node:fs";

const { mode, code = "ERR_PROBE" } = JSON.parse(
  readFileSync(new URL("./behavior.json", import.meta.url), "utf8"),
);

export async function run(input) {
  // Refuses every input with the same code: the generic refusal that the kit uses as a control.
  if (mode === "throw") throw Object.assign(new Error("the probe fails on purpose"), { code });
  // Keeps the process alive without answering, so the host must stop it. The timer refreshes itself: a real statement, not an empty body.
  if (mode === "hang")
    await new Promise(() => {
      const keep = setInterval(() => keep.refresh(), 1000);
    });
  // More than the host may return as an answer, written before the answer.
  if (mode === "flood") process.stdout.write(`${"x".repeat(1024 * 1024)}\n`);
  return { mode, input: input ?? null };
}
