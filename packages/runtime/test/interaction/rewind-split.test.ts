/**
 * A change of 5,000 files, and its rewind, through the real kernel (plan §7.6). The records of the change and of the rewind are written
 * in parts of at most 200 files, so that no event is above 4 MiB; the rewind takes every file away, and a rewind of the rewind brings
 * them back. The stand-in tool stands in for the sandbox of a model, which needs a model and an approval; the change is a real change
 * of 5,000 files in deep folders with long Greek names, and the records are the kernel's.
 */
import { mkdirSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { killKernel, removeHomes } from "../../../protocol/test/client/support/real-kernel.ts";
import { BEGIN } from "../../src/interaction/file-log.ts";
import { applyRewind, planRewind } from "../../src/interaction/rewind.ts";
import { withSnapshots } from "../../src/interaction/snapshots.ts";
import { KernelRunStore, keptBytes } from "../../src/kernel/kernel-store.ts";
import type { PlannedCall, ToolHost, ToolOutcome, ToolSpec } from "../../src/loop/ports.ts";
import { eventsOf, type KernelHome, kernelHome, submit } from "../support/kernel-run.ts";

let at: KernelHome;
let root: string;
const PROJECT = "demo";
const FOLDERS = 50;
const PER_FOLDER = 100;
const LIMIT = 4 * 1024 * 1024;
/** Eleven levels: a file lies about 700 bytes deep, so each path is long, and each event of 200 files passes the limit only in parts. */
const DEEP = Array.from({ length: 11 }, (_, level) => `βάθος-${level}-φάκελος-με-μακρύ-όνομα`).join(
  "/",
);

beforeAll(async () => {
  at = await kernelHome();
  root = join(dirname(at.home), "έργο");
  mkdirSync(root);
});
afterAll(async () => {
  at.system.close();
  at.owner.close();
  await killKernel(at.kernel);
  await removeHomes();
});

const EDIT: ToolSpec = {
  name: "bash",
  description: "a command of the test",
  parameters: {},
  toolClass: "shell",
  changes: true,
};

/** The tool host of the test: the work of the call, with nothing else. stands in: the sandbox of a model, which needs a model and an approval. */
function standIn(work: () => Promise<void>): ToolHost {
  return {
    tools: [],
    plan: () => Promise.reject(new Error("the test plans nothing")),
    run: async (): Promise<ToolOutcome> => {
      await work();
      return { ok: true, text: "done", effect: "done" };
    },
  };
}

/** Every file under a folder. */
function filesUnder(dir: string): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) found.push(...filesUnder(path));
    else if (statSync(path).isFile()) found.push(path);
  }
  return found;
}

/** Every event of a record is within the limit of a line, and the number of parts that began a change. */
function partsOf(events: readonly { payload: unknown }[]): { within: boolean; begins: number } {
  const within = events.every((event) => JSON.stringify(event).length < LIMIT);
  const begins = events.filter(
    (event) => (event.payload as { phase?: string }).phase === BEGIN,
  ).length;
  return { within, begins };
}

describe("a change of 5,000 files through the kernel", () => {
  it("is recorded in parts, rewound, and the rewind is undone", async () => {
    const project = { project_id: PROJECT, root, display_name: "Δοκιμή" };
    const made = await submit(at.system, "run-split", { project });
    const record = await KernelRunStore.connect({ appHome: at.home, grant: made.grant });
    await record.open();

    const call: PlannedCall = {
      contract: made.contract,
      turn: 1,
      callId: "c-split",
      tool: EDIT,
      values: {},
      plan: { summary: "5,000 files", effects: [] },
    };
    const host = withSnapshots({
      host: standIn(async () => {
        for (let k = 0; k < FOLDERS; k++) {
          const dir = join(root, `φάκελος-${k}`, DEEP);
          await mkdir(dir, { recursive: true });
          for (let i = 0; i < PER_FOLDER; i++) {
            writeFileSync(
              join(dir, `αρχείο-${k}-${i}-μακρύ-όνομα-για-το-δοκιμαστικό-τέλος.txt`),
              "x",
            );
          }
        }
      }),
      store: record,
      scratch: join(at.home, "scratch"),
    });
    const outcome = await host.run(call, new AbortController().signal);
    await host.close();
    expect(outcome).toMatchObject({ ok: true });
    expect(filesUnder(root)).toHaveLength(FOLDERS * PER_FOLDER);

    const changeEvents = await eventsOf(at.system, "run-split");
    expect(partsOf(changeEvents).within).toBe(true);

    const plan = await planRewind(root, [{ runId: "run-split", events: changeEvents }], {
      session: made.contract.session_id,
      run: "run-split",
    });
    expect(plan.actions).toHaveLength(FOLDERS * PER_FOLDER);

    const rewindId = "run-split-rewind";
    const back = await submit(at.system, rewindId, { project });
    const rewindRecord = await KernelRunStore.connect({ appHome: at.home, grant: back.grant });
    await rewindRecord.open();
    const done = await applyRewind(
      root,
      plan,
      { record: rewindRecord, read: (handles) => keptBytes(at.system, PROJECT, handles) },
      rewindId,
    );
    expect(done.failed).toEqual([]);
    expect(done.removed).toHaveLength(FOLDERS * PER_FOLDER);
    expect(filesUnder(root)).toHaveLength(0);

    const rewindEvents = await eventsOf(at.system, rewindId);
    expect(partsOf(rewindEvents).within).toBe(true);
    expect(partsOf(rewindEvents).begins).toBeGreaterThanOrEqual((FOLDERS * PER_FOLDER) / 200);

    // The rewind of the rewind: the record of the rewind, read back, brings every file back.
    const undoing = await submit(at.system, "run-split-undo", { project });
    const undoRecord = await KernelRunStore.connect({ appHome: at.home, grant: undoing.grant });
    await undoRecord.open();
    const undo = await planRewind(root, [{ runId: rewindId, events: rewindEvents }], {
      session: made.contract.session_id,
      run: rewindId,
    });
    expect(undo.actions).toHaveLength(FOLDERS * PER_FOLDER);
    const undone = await applyRewind(
      root,
      undo,
      { record: undoRecord, read: (handles) => keptBytes(at.system, PROJECT, handles) },
      "run-split-undo",
    );
    expect(undone.failed).toEqual([]);
    expect(filesUnder(root)).toHaveLength(FOLDERS * PER_FOLDER);
  }, 600_000);
});
