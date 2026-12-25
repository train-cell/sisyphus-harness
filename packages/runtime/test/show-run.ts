/**
 * Shows a whole task over the replay server and the real kernel: every event as the kernel has it, then the receipt.
 *
 *   node packages/runtime/test/show-run.ts          one task with reads, a change, a refused answer and a cut stream
 *   node packages/runtime/test/show-run.ts 100      100 turns, and how long the runtime itself needs for one
 *
 * The answers come from a script, so this shows how the runtime behaves. It says nothing about a model.
 */
import { args, call, calls, closeReplays, replay, says, text } from "./support/replay.ts";
import { closeTasks, OLD_NOTE, Place } from "./support/task.ts";

const many = Number(process.argv[2] ?? 0);

const task = () => [
  calls(
    text("Κοιτάζω τη σημείωση. "),
    call("r1", "read"),
    args({ path: "note.md" }),
    call("r2", "read"),
    args({ path: "λείπει.md" }),
  ),
  calls(call("e1", "write"), args('{"path":"note.md","path":"other.md","text":"x"}')),
  { chunks: [text("Τώρα διορθ")], finish: "cut" },
  calls(call("e2", "write"), args({ ...OLD_NOTE, text: "διορθωμένο" })),
  says(text("Έτοιμο: the note is fixed.")),
];
const long = (turns: number) => [
  ...Array.from({ length: turns - 1 }, (_, index) =>
    calls(text("Διαβάζω. "), call(`r${index}`, "read"), args({ path: "note.md" })),
  ),
  says(text("Έτοιμο.")),
];

try {
  const at = await Place.make({ contract: { run_id: "shown" } });
  const { adapter } = await replay("openai", many > 0 ? long(many) : task());
  const begins: number[] = [];
  const { receipt, events } = await at.run(adapter, {
    observe: (written) => {
      if (written.kind === "event" && written.event.payload.phase === "request") {
        begins.push(performance.now());
      }
    },
  });
  if (many > 0) {
    const turns = begins.slice(1).map((time, index) => time - (begins[index] ?? time));
    const sorted = turns.sort((a, b) => a - b);
    const part = (share: number) => (sorted[Math.floor(sorted.length * share)] ?? 0).toFixed(1);
    console.log(`${receipt.terminal_state}, ${begins.length} turns`);
    console.log(`one turn, with the replay server: p50 ${part(0.5)} ms, p95 ${part(0.95)} ms`);
  } else {
    for (const event of events) {
      console.log(
        String(event.run_seq).padStart(3),
        event.event_type,
        JSON.stringify(event.payload),
      );
    }
    console.log(JSON.stringify(receipt, null, 2));
    console.log(`note.md: ${at.text("note.md")}`);
  }
} finally {
  await closeReplays();
  await closeTasks();
}
