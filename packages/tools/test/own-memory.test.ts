/**
 * What the tools of the harness do when the memory program is not there, does not answer or answers with something else (plan §7.2, H4 "An
 * unavailable tool returns a typed error"). The kernel, the loop and the client are the real ones.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryProgram } from "@harness/runtime";
import { afterAll, afterEach, expect, it, onTestFinished } from "vitest";
import {
  args,
  call,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { closePlaces, closeTasks, Place, payloads } from "../../runtime/test/support/task.ts";
import type { MemoryDesk } from "../src/own/memory.ts";
import { noteTool } from "../src/own/note.ts";
import { recallTool } from "../src/own/recall.ts";

const ROOT = fileURLToPath(new URL("../../..", import.meta.url));
const programs: MemoryProgram[] = [];
afterEach(closeReplays);
afterEach(closePlaces);
afterEach(async () => {
  for (const program of programs.splice(0)) await program.close();
});
afterAll(closeTasks);

const program = (command: string, ...words: string[]): MemoryProgram => {
  const started = new MemoryProgram({ command, args: words, cwd: ROOT, stopMs: 100 });
  programs.push(started);
  return started;
};
/** stands in: a memory program that is broken in one way. No order makes the real one do that. */
const broken = program;

const ASKS = calls(call("c1", "recall"), args({ query: "θύρα" }));

async function recalledFrom(desk: MemoryDesk | null, signal?: AbortSignal) {
  const { adapter, server } = await replay("openai", [ASKS, says(text("Εντάξει."))]);
  const at = await Place.make({
    more: [recallTool(desk)],
    contract: { tool_classes: ["read", "memory"] },
  });
  const ran = await at.run(adapter, signal === undefined ? {} : { signal });
  const told = server.player.requests[1]?.request.messages.at(-1)?.text ?? "";
  return { ...ran, told, result: payloads(ran.events, "tool_result")[0] };
}

it("without the program the model hears what is missing, and never that there are no notes", async () => {
  const { told, result } = await recalledFrom(null);
  expect(result).toMatchObject({ ok: false, code: "ERR_UNAVAILABLE" });
  expect(told).toContain("the memory program is not set up");
  expect(told).not.toContain("No note of this project fits");
});

it.each([
  ["cannot be started", "/nowhere/python", "could not be started"],
  ["ends without an answer", "/usr/bin/true", "ended"],
  // It says each question again, so its answer has no result.
  ["answers with something else", "/bin/cat", "answered search in another form"],
])("a program that %s is named", async (_what, command, words) => {
  const { told, result } = await recalledFrom(broken(command));
  expect(result).toMatchObject({ ok: false, code: "ERR_MEMORY_PROGRAM" });
  expect(told).toContain(words);
});

it("a program that ended while the next question was on its way has ended, whichever of the two is heard first", async () => {
  const desk = broken("/usr/bin/true");
  const first = desk.ask("search", {});
  // As on a busy computer: nothing here hears of the end before the second question is written.
  spawnSync("/bin/sleep", ["1"]);
  const second = desk.ask("search", {});
  for (const asked of await Promise.allSettled([first, second]))
    expect(asked).toMatchObject({ reason: { message: "the memory program ended" } });
});

it("one that goes on without listening is ended, and it is told so", async () => {
  const folder = mkdtempSync(join(tmpdir(), "deaf-"));
  onTestFinished(() => rmSync(folder, { recursive: true, force: true }));
  const isDeaf = join(folder, "deaf");
  const desk = broken("/bin/sh", "-c", 'exec 0<&-; echo $$ > "$0"; exec sleep 600', isDeaf);
  const first = desk.ask("search", {});
  await expect.poll(() => existsSync(isDeaf), { timeout: 30_000 }).toBe(true);
  const second = desk.ask("search", {});
  for (const asked of await Promise.allSettled([first, second]))
    expect(asked).toMatchObject({ reason: { message: "the memory program does not listen" } });
  // Before, it stayed for ever: nobody knew it any more.
  const pid = Number(readFileSync(isDeaf, "utf8"));
  expect(() => process.kill(pid, 0)).toThrow("ESRCH");
});

it("a run that is stopped does not wait for the answer", async () => {
  const stop = new AbortController();
  const desk = broken("/bin/sleep", "100");
  // watches: the client itself, and stops the run as soon as the question is on its way.
  const watched: MemoryDesk = {
    ask: (op, members) => {
      const answer = desk.ask(op, members);
      stop.abort();
      return answer;
    },
  };
  const begun = Date.now();
  const { receipt, result } = await recalledFrom(watched, stop.signal);
  expect(receipt.terminal_state).toBe("cancelled");
  expect(result).toMatchObject({ ok: false, code: "ERR_TOOL_STOPPED" });
  expect(Date.now() - begun).toBeLessThan(20_000);
});

it.each([
  ["the run may only work here", true, false, "ERR_APPROVAL_REQUIRED"],
  ["the model works here", false, true, "ERR_APPROVAL_REQUIRED"],
  // Then nothing is in the way but the program, which is not there.
  ["the words leave this computer", false, false, "ERR_UNAVAILABLE"],
])("a note of the day when %s", async (_when, local_only, worksHere, code) => {
  const day = args({ kind: "day", title: "Έκδοση", text: "Σήμερα βγήκε η έκδοση." });
  const { adapter } = await replay("openai", [calls(call("c1", "note"), day), says(text("Ναι."))]);
  const at = await Place.make({
    more: [noteTool({ memory: null, worksHere, hasSecret: async () => false })],
    contract: {
      tool_classes: ["read", "memory"],
      privacy: { local_only, allowed_providers: ["local-replay"] },
    },
  });
  const { events } = await at.run(adapter);
  expect(payloads(events, "tool_result")[0]).toMatchObject({ ok: false, code });
});

/**
 * The answer that says that a note is kept can get lost. The real memory program works here.
 */
it.each([
  ["after the note was kept", true, "it happened", 1],
  ["before anybody kept it", false, "it did not happen", 0],
])(
  "an answer that is lost %s is looked up, and nothing is kept twice",
  async (_when, isKept, seen, count) => {
    const keep = calls(
      call("c1", "note"),
      args({ kind: "fact", title: "Θύρα", text: "Η θύρα είναι 8123." }),
    );
    const { adapter, server } = await replay("openai", [keep, says(text("Εντάξει."))]);
    const { home, grant } = await Place.submit({ contract: { tool_classes: ["read", "memory"] } });
    const python = join(ROOT, ".venv/bin/python");
    const real = program(python, "-m", "harness_memory", "--app-home", home.home);
    // stands in: the way back from the real program, which breaks right after the note was kept, or before.
    const memory: MemoryDesk = {
      async ask(op, members) {
        if (op !== "remember") return real.ask(op, members);
        if (isKept) await real.ask(op, members);
        throw Object.assign(new Error("the program is gone"), { code: "ERR_MEMORY_PROGRAM" });
      },
    };
    const at = await Place.hold(home, grant, [
      noteTool({ memory, worksHere: false, hasSecret: async () => false }),
    ]);
    const { effects } = await at.run(adapter);
    expect(effects.map(({ kind, state }) => [kind, state])).toEqual([
      ["memory_note", "reconciled"],
    ]);
    expect(server.player.requests[1]?.request.messages.at(-1)?.text).toContain(seen);
    const { project_id: project } = at.contract.project;
    expect(await real.ask("waiting", { project })).toHaveLength(count);
  },
);
