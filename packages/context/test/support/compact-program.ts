/**
 * One compaction as a program of its own, so that a test can kill it. It builds the session again from the snapshot of
 * turn 1, compacts it as turn 2, and writes what came out. `HARNESS_FAULT` names the step at which it dies.
 */
import { KernelClient } from "@harness/protocol";
import { defineFaultPoint, faultPoint } from "@harness/testkit";
import { COMPACTION_STEPS, compact } from "../../src/compaction/compact.ts";
import { KernelHandoffs } from "../../src/compaction/handoffs.ts";
import { KernelSnapshots } from "../../src/compaction/snapshots.ts";
import { extractSummary } from "../../src/compaction/summary.ts";
import { KernelCounter } from "../../src/counting/counter.ts";
import { KernelEvidence } from "../../src/evidence/store.ts";
import { pinnedOf } from "./contract.ts";
import { model, usage } from "./session.ts";

const [appHome = "", sessionId = "", said = ""] = process.argv.slice(2);
const pointOf = (step: string) => `context.compaction.${step}`;
for (const step of COMPACTION_STEPS) defineFaultPoint(pointOf(step), `after the step ${step}`);

const kernel = await KernelClient.connect({ appHome, as: "system" });
const snapshots = new KernelSnapshots(kernel, new KernelEvidence(kernel));
const pinned = pinnedOf();
const at = { projectId: pinned.project_id, sessionId, model, effort: null };
const conversation = await snapshots.restore({ ...at, turnIndex: 1 });
if (conversation === null) throw new Error("turn 1 has no snapshot");
const result = await compact(
  {
    conversation,
    turnIndex: 2,
    keepTokens: 300,
    tokenizerProfileId: "estimate-without-tokenizer",
    usage,
  },
  {
    readState: async () => pinned,
    handoffs: new KernelHandoffs(kernel),
    snapshots,
    counter: new KernelCounter(kernel, model.id),
    // Other words each time, as a model would write them.
    writer: async (input, signal) => `${await extractSummary(input, signal)}\n${said}`,
    onStep: (step) => faultPoint(pointOf(step)),
  },
);
kernel.close();
const { outcome, conversation: next } = result;
process.stdout.write(`${JSON.stringify({ outcome, epoch: next.epoch, digest: next.digest })}\n`);
