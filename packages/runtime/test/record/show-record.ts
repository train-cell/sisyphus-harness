/**
 * Shows the whole way of "Show me once" with the real kernel and the real memory program: from a file with recorded events to
 * a skill on probation.
 *
 *   node packages/runtime/test/record/show-record.ts                     the Greek recording
 *   node packages/runtime/test/record/show-record.ts <file of events>    another one
 *
 * It looks at no screen. The home of the kernel is a new folder that is removed at the end. The yes at the end comes from
 * this script, where a surface would ask the person.
 */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { KernelClient } from "@harness/protocol";
import {
  killKernel,
  makeHome,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { MemoryFinder, MemoryRules } from "../../src/record/memory.ts";
import { KernelProbation } from "../../src/record/probation.ts";
import { FileRecorder } from "../../src/record/recorder.ts";
import { Recordings } from "../../src/record/recordings.ts";
import { type Look, ShowOnce } from "../../src/record/show-once.ts";
import { python, recorded } from "./support.ts";

const say = (title: string, text: string) => process.stdout.write(`\n== ${title}\n${text}\n`);
const lines = (all: readonly string[]) => (all.length === 0 ? "(nothing)" : all.join("\n"));

function sayLook({ draft, gaps, faults, like, ...look }: Look): void {
  say("Steps that the person sees", lines(draft.steps.map(({ id, text }) => `${id}  ${text}`)));
  say("Inputs", lines(draft.inputs.map(({ name, about }) => `{${name}}  ${about}`)));
  say("Questions", lines(draft.questions.map(({ about, text }) => `${about}: ${text}`)));
  say(
    "What stands in the way",
    JSON.stringify({ gaps, faults, private: look.private, like }, null, 1),
  );
}

const home = await makeHome();
const kernel = await startKernel(home);
const owner = await KernelClient.connect({ appHome: home, as: "owner" });
const system = await KernelClient.connect({ appHome: home, as: "system" });
const recordings = await Recordings.open(home, {
  onProblem: (error) => say("Problem", String(error)),
});
try {
  await owner.call("guards.set_killswitch", { growth_enabled: true, evolution_enabled: true });
  const at = new ShowOnce({
    recordings,
    probation: new KernelProbation(system, home),
    rules: new MemoryRules(python),
    finder: new MemoryFinder(python, home),
  });
  const recorder = await FileRecorder.open(process.argv[2] ?? recorded("invoice-el"));
  const done = await at.record(recorder.order, recorder, new AbortController().signal);
  const raw = join(home, "recordings");
  say("Recorded", JSON.stringify(done));
  say(
    "What is on the disk until the decision",
    readFileSync(join(raw, `${done.recording_id}.jsonl`), "utf8").trimEnd(),
  );

  const review = await at.review(done.recording_id);
  if (review.kind === "mixed") {
    const parts = review.parts.map(
      ({ number, apps, steps }) => `${number}  ${apps.join(", ")}\n   ${steps.join("\n   ")}`,
    );
    say(review.question, lines(parts));
  } else {
    sayLook(review);
    if (review.sha256 === null) {
      say("No skill", "Something is still open, so there is nothing to say yes to.");
    } else {
      const [candidate] = await at.accept(done.recording_id, [
        { draft: review.draft, seen: review.sha256 },
      ]);
      if (candidate === undefined) throw new Error("nothing was stored");
      const { artifact_id, sha256 } = candidate;
      const { items } = await owner.call("store.list_artifacts", {});
      const manifest = await owner.call("store.get_manifest", { artifact_id, sha256 });
      const folder = join(home, "store", "artifacts", artifact_id, "versions", sha256);
      say("In the store (current_sha256 null: on probation)", JSON.stringify(items));
      say("Its manifest", JSON.stringify(manifest, null, 1));
      say("Its text", readFileSync(join(folder, "SKILL.md"), "utf8"));
    }
  }
  say("Raw events that are left", lines(readdirSync(raw)));
} finally {
  recordings.close();
  owner.close();
  system.close();
  await killKernel(kernel);
  await removeHomes();
}
