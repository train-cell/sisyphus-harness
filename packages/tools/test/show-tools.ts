/**
 * Shows the tools over the real kernel: what the model gets, what a script does, and how long our own part takes (§7.8).
 *
 *   node packages/tools/test/show-tools.ts
 *
 * HARNESS_KERNEL_BIN names another kernel, for example a release build.
 */
import { corePrompt } from "../src/prompt/system.ts";
import type { ActionRequest } from "../src/tool.ts";
import { closeKernelWorlds, kernelWorld } from "./support/kernel-world.ts";

const ROUNDS = 200;

async function measured(name: string, rounds: number, act: () => Promise<unknown>): Promise<void> {
  const times: number[] = [];
  for (let round = 0; round < rounds; round += 1) {
    const began = performance.now();
    await act();
    times.push(performance.now() - began);
  }
  times.sort((a, b) => a - b);
  const part = (share: number) => (times[Math.floor(times.length * share)] ?? 0).toFixed(1);
  console.log(`${name.padEnd(44)} p50 ${part(0.5)} ms, p95 ${part(0.95)} ms`);
}

try {
  const at = await kernelWorld({ "src/a.ts": "one\n", "σημείωση.md": "παλιό\n", ".env": "KEY=1" });
  console.log(corePrompt({ contract: at.contract }));
  console.log(`\ndirect tools: ${at.tools.tools.map(({ name }) => name).join(", ")}\n`);
  const show = async (name: string, values: object) => {
    const { ok, code, text } = await at.call(name, values);
    console.log(`> ${name} ${JSON.stringify(values)}\n${ok ? "ok" : code}: ${text}\n`);
  };
  await show("read", { path: "σημείωση.md" });
  await show("read", { path: ".env" });
  await show("bash", { command: "ls -a; cat σημείωση.md" });
  await show("tool_search", { query: "κατάσταση state of the run" });
  await show("code", {
    script: `const said = await tools.read({ path: ".env" }).catch((error) => error.message);
const note = await tools.read({ path: "σημείωση.md" });
const { digest } = await tools.write({ path: "σημείωση.md", digest: note.digest, text: "νέο\\n" });
return { said, before: note.text, digest };`,
  });
  const { events } = await at.system.call("run.events", { run_id: at.contract.run_id, limit: 500 });
  for (const event of events) {
    console.log(String(event.run_seq).padStart(3), event.event_type, JSON.stringify(event.payload));
  }
  const go = new AbortController().signal;
  const request: ActionRequest = { permission: "fs_read", tool_class: "read", paths: [at.root] };
  console.log("");
  await measured("a permission check in the kernel", ROUNDS, () => at.kernel.check(request, go));
  await measured("a whole `read` with its two checks", ROUNDS, () =>
    at.call("read", { path: "src/a.ts" }),
  );
  await measured("a script that calls nothing", 50, () => at.call("code", { script: "return 1" }));
  await measured("a script with ten reads", 50, () =>
    at.call("code", {
      script: 'for (let i = 0; i < 10; i++) await tools.read({ path: "src/a.ts" })',
    }),
  );
} finally {
  await closeKernelWorlds();
}
