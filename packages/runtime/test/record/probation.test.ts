/** A skill that was shown goes on probation in the real kernel, as every other skill does (plan §9.2, §9.3, D24). */
import { spawnSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { KernelClient } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  kernelBinary,
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../../protocol/test/client/support/real-kernel.ts";
import { change, type Edit } from "../../src/record/edit.ts";
import { MemoryFinder, MemoryRules } from "../../src/record/memory.ts";
import { type Candidate, KernelProbation } from "../../src/record/probation.ts";
import { FileRecorder } from "../../src/record/recorder.ts";
import { Recordings } from "../../src/record/recordings.ts";
import { type Look, ShowOnce } from "../../src/record/show-once.ts";
import { python, recorded } from "./support.ts";

const never = new AbortController().signal;
let home: string;
let kernel: RunningKernel;
let system: KernelClient;
let owner: KernelClient;
let recordings: Recordings;
let at: ShowOnce;

async function start(): Promise<void> {
  kernel = await startKernel(home);
  system = await KernelClient.connect({ appHome: home, as: "system" });
  owner = await KernelClient.connect({ appHome: home, as: "owner" });
  recordings = await Recordings.open(home, { onProblem: (error) => expect.fail(String(error)) });
  at = new ShowOnce({
    recordings,
    probation: new KernelProbation(system, home),
    rules: new MemoryRules(python),
    finder: new MemoryFinder(python, home),
  });
}
async function stop(): Promise<void> {
  recordings.close();
  system.close();
  owner.close();
  await killKernel(kernel);
}

/** Makes a version live, as the promotion gate will do it. The switch is the one of the store. */
async function promoted({ artifact_id, sha256 }: Candidate): Promise<void> {
  await stop();
  const probe = join(dirname(kernelBinary()), "store-probe");
  const { status } = spawnSync(probe, [join(home, "store"), "promote", artifact_id, sha256]);
  expect(status).toBe(0);
  await start();
}

beforeAll(async () => {
  home = await makeHome();
  await start();
});
afterAll(async () => {
  await stop();
  await removeHomes();
});

async function shown(name: string, ...edits: Edit[]): Promise<{ id: string; look: Look }> {
  const recorder = await FileRecorder.open(recorded(name));
  const { recording_id: id } = await at.record(recorder.order, recorder, never);
  const review = await at.review(id);
  if (review.kind !== "draft") throw new Error("the recording is mixed");
  return { id, look: await at.look(edits.reduce(change, review.draft)) };
}
const yes = ({ id, look }: { id: string; look: Look }) =>
  at.accept(id, [{ draft: look.draft, seen: look.sha256 ?? "" }]);
const raw = () => readdirSync(join(home, "recordings"));
const candidates = () => {
  const folder = join(home, "candidates");
  return existsSync(folder) ? readdirSync(folder) : [];
};
const listed = async () => (await owner.call("store.list_artifacts", {})).items;
const onlyOne = (all: Candidate[]): Candidate => {
  expect(all).toHaveLength(1);
  return all[0] as Candidate;
};

describe("a skill that was shown", () => {
  it("is not stored while the owner has growth switched off, and can be given again", async () => {
    const ready = await shown("invoice-el");
    await expect(yes(ready)).rejects.toMatchObject({ code: expect.stringMatching(/^ERR_/) });
    expect(await listed()).toEqual([]);
    expect(candidates()).toEqual([]);
    expect(raw()).toEqual([`${ready.id}.jsonl`]);
    await at.refuse(ready.id);
  });

  it("waits in the store as a candidate that no AI sees, and its events are gone", async () => {
    await owner.call("guards.set_killswitch", { growth_enabled: true, evolution_enabled: true });
    const ready = await shown("invoice-el");
    const { artifact_id, sha256, version } = onlyOne(await yes(ready));
    expect(version).toBe("1.0.0");
    // It has no version in use, and that is what probation is.
    expect(await listed()).toEqual([{ artifact_id, current_sha256: null }]);
    const manifest = await owner.call("store.get_manifest", { artifact_id, sha256 });
    expect(manifest).toMatchObject({
      kind: "skill",
      ring: "ring_2a",
      origin: { kind: "harness", reference: `shown once in ${ready.id}` },
      files: [{ path: "SKILL.md", executable: false }],
    });
    const stored = join(home, "store", "artifacts", artifact_id, "versions", sha256, "SKILL.md");
    expect(readFileSync(stored, "utf8")).toBe(ready.look.text);
    expect(await new MemoryFinder(python, home).find("Στείλε τιμολόγιο στον πελάτη")).toEqual([]);
    expect(raw()).toEqual([]);
    expect(candidates()).toEqual([]);

    // A yes that is given again after a crash makes no second one.
    expect(onlyOne(await yes(ready))).toMatchObject({ artifact_id, sha256 });
    expect(await listed()).toHaveLength(1);
  });

  it("is found when it is in use, and what is shown again is its next version", async () => {
    const first = onlyOne(await yes(await shown("report-en")));
    await promoted(first);
    const finder = new MemoryFinder(python, home);
    expect(await finder.find("please export the weekly report")).toEqual([first.artifact_id]);

    const same = onlyOne(await yes(await shown("report-en")));
    expect(same).toEqual({ ...first, is_new: false });

    const again = onlyOne(await yes(await shown("report-en", { edit: "remove", step: "s2" })));
    expect(again).toMatchObject({ artifact_id: first.artifact_id, version: "1.1.0", is_new: true });
    const { artifact_id, sha256 } = again;
    expect(await owner.call("store.get_manifest", { artifact_id, sha256 })).toMatchObject({
      previous_version: "1.0.0",
      previous_sha256: first.sha256,
    });
    // The one in use stays in use.
    expect(await listed()).toContainEqual({ artifact_id, current_sha256: first.sha256 });

    const other = await shown("report-en", {
      edit: "describe",
      title: "Weekly report",
      triggers: ["export the weekly report"],
    });
    expect(other.look).toMatchObject({ like: [first.artifact_id], gaps: ["like"] });
    await at.refuse(other.id);
    expect(raw()).toEqual([]);
  });
});
