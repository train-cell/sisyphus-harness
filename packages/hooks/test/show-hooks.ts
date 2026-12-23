/**
 * Shows hooks at work: a task over the replay server, the real kernel and the two hooks of the product.
 *
 *   node packages/hooks/test/show-hooks.ts          every event of the run, every hook, and the list for the owner
 *   node packages/hooks/test/show-hooks.ts 100      one call with 100 hooks, and how long each of them takes
 */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { KernelRunStore } from "@harness/runtime";
import { FolderHost } from "../../runtime/test/support/folder-host.ts";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { allowAll, passes } from "../../runtime/test/support/task.ts";
import { runWithHooks } from "../src/run.ts";
import { listHooks } from "../src/set.ts";
import {
  approveDefault,
  approveScript,
  endScene,
  hooksFor,
  runOf,
  scene,
} from "./kernel/support.ts";
import { inputOf, never } from "./support/world.ts";

const many = Number(process.argv[2] ?? 0);
const at = await scene();
try {
  if (many > 0) {
    const yes = `process.stdout.write('{"action":"allow","reason":"ναι"}');`;
    for (let index = 0; index < many; index += 1) await approveScript(at, `hook-${index}`, {}, yes);
    const { grant } = await runOf(at);
    const { hooks } = await hooksFor(at, grant.run);
    const begin = performance.now();
    const { session_id, run_id } = grant.run;
    const { verdict } = await hooks.dispatch(inputOf({ session_id, run_id }), never);
    const all = performance.now() - begin;
    const own = hooks.log.executions(0).map(({ duration_ms }) => duration_ms);
    const middle = own.sort((a, b) => a - b)[Math.floor(own.length / 2)];
    console.log(`${verdict} after ${own.length} hooks in ${(all / 1_000).toFixed(1)} s`);
    console.log(`one hook: ${(all / own.length).toFixed(0)} ms, its program ${middle} ms (p50)`);
  } else {
    await approveDefault(at, "protected-path");
    await approveDefault(at, "secret-in-command");
    const tell = `process.stdout.write('{"action":"log","reason":"τέλος"}');`;
    await approveScript(at, "goodbye", { event: "Stop", security: false }, tell);
    for (const { hook_id, state } of await listHooks({ appHome: at.home, folders: [at.folder] })) {
      console.log(`hook ${hook_id}: ${state}`);
    }
    writeFileSync(join(at.project, "note.md"), "παλιό κείμενο");
    const { contract, grant } = await runOf(at);
    const { adapter } = await replay("openai", [
      calls(text("Πρώτα το κλειδί. "), call("e1", "edit"), args({ path: "a/.env", text: "x" })),
      calls(call("e2", "edit"), args({ path: "note.md", text: "νέο κείμενο" })),
      says(text("Έτοιμο.")),
    ]);
    const store = await KernelRunStore.connect({ appHome: at.home, grant });
    const { hooks } = await hooksFor(at, grant.run);
    const result = await runWithHooks(
      contract,
      {
        provider: adapter,
        modelId: "replay-model",
        systemPrompt: "Είσαι βοηθός.",
        host: new FolderHost(at.project, join(at.folder, "writes.log")),
        gate: allowAll,
        checks: passes,
        store,
      },
      { hooks },
    );
    await store.close();
    const { run_id } = contract;
    const { events } = await at.system.call("run.events", { run_id, limit: 500 });
    for (const { run_seq, event_type, payload } of events) {
      console.log(String(run_seq).padStart(3), event_type, JSON.stringify(payload).slice(0, 220));
    }
    for (const { attributes, status } of await at.system.call("ledger.query_trace", {
      trace_id: run_id,
    })) {
      console.log(status, JSON.stringify(attributes));
    }
    console.log(
      `${result.receipt.terminal_state}; note.md: ${readFileSync(join(at.project, "note.md"), "utf8")}`,
    );
    for (const problem of at.problems) console.log(JSON.stringify(problem));
  }
} finally {
  await closeReplays();
  await endScene(at);
}
