/** A skill that was shown goes on probation in the real kernel, as every other skill does (plan §9.2, §9.3, D24). */
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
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
import { stage } from "../../src/learning/candidate.ts";
import { draftOf } from "../../src/learning/draft.ts";
import { type KeptLesson, LESSONS_FILE, readLessons } from "../../src/learning/kept.ts";
import { nextVersion, StoreShelf } from "../../src/learning/shelf.ts";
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

  const titled = (title: string, ...more: Edit[]): Edit[] => [{ edit: "describe", title }, ...more];
  const versionsOf = async (artifact_id: string) => {
    const folder = join(home, "store", "artifacts", artifact_id, "manifests");
    const refs = readdirSync(folder).map((name) => name.replace(".json", ""));
    const all = refs.map((sha256) => owner.call("store.get_manifest", { artifact_id, sha256 }));
    return (await Promise.all(all)).map((manifest) => manifest.version).sort();
  };

  it("goes on from the version that waits, and says nothing twice", async () => {
    const edits = titled("Count the weeks");
    const first = onlyOne(await yes(await shown("report-en", ...edits)));
    const less = await shown("report-en", ...edits, { edit: "remove", step: "s2" });
    const second = onlyOne(await yes(less));
    expect(second).toMatchObject({ artifact_id: first.artifact_id, version: "1.1.0" });
    // What waits already is not stored again, whichever of the two it is.
    for (const known of [first, second]) {
      const again = known === first ? await shown("report-en", ...edits) : less;
      expect(onlyOne(await yes(again))).toEqual({ ...known, is_new: false });
    }
    expect(await versionsOf(first.artifact_id)).toEqual(["1.0.0", "1.1.0"]);
  });

  it("gets a number of its own from each of two programs that store at the same time", async () => {
    const other = new ShowOnce({
      recordings,
      probation: new KernelProbation(system, home),
      rules: new MemoryRules(python),
      finder: null,
    });
    const edits = titled("Two at once");
    const looks = [
      await shown("report-en", ...edits),
      await shown("report-en", ...edits, { edit: "remove", step: "s2" }),
    ];
    const stored = await Promise.all(
      looks.map(({ id, look }, index) =>
        (index === 0 ? at : other).accept(id, [{ draft: look.draft, seen: look.sha256 ?? "" }]),
      ),
    );
    expect(stored.map((all) => onlyOne(all).version).sort()).toEqual(["1.0.0", "1.1.0"]);
  });

  it("keeps what corrections have taught it since, and the person sees that too", async () => {
    const edits = titled("Export for the office");
    const { artifact_id } = onlyOne(await yes(await shown("report-en", ...edits)));
    const lesson: KeptLesson = {
      project_id: "demo",
      line: "Use `csv`, not `pdf`.",
      claim: {
        uses: ["csv"],
        avoids: ["pdf"],
        leaves: [],
        only: [],
        limits: [],
        language: null,
        when: null,
      },
      test: { test_id: "lesson-1", request: "Export it.", needs_work: true, expects: [] },
      source: "session://s/0",
      why: "same_kind_of_work",
    };
    const target = await new StoreShelf(system, home, home, null).named(artifact_id);
    if (target === null) throw new Error("it is not in the store");
    const decision = { kind: "update", reason: "same_kind_of_work", target, replaces: [] } as const;
    const taught = draftOf({ lesson, decision, language: "en", skill: null });
    await stage(system, home, taught, "session://s/0", never);

    const again = await shown("report-en", ...edits, { edit: "remove", step: "s2" });
    expect(again.look.text).toContain("- In the project `demo`: Use `csv`, not `pdf`.");
    const { version, sha256 } = onlyOne(await yes(again));
    expect(version).toBe("1.2.0");
    const folder = join(home, "store", "artifacts", artifact_id, "versions", sha256);
    expect(readFileSync(join(folder, "SKILL.md"), "utf8")).toBe(again.look.text);
    expect(readLessons(readFileSync(join(folder, LESSONS_FILE)))).toEqual([lesson]);
  });

  it("is not stored when a correction has changed it after the person had looked", async () => {
    const edits = titled("Export for the boss");
    const first = await shown("report-en", ...edits);
    const { artifact_id } = onlyOne(await yes(first));
    const again = await shown("report-en", ...edits, { edit: "remove", step: "s2" });
    const target = await new StoreShelf(system, home, home, null).named(artifact_id);
    if (target?.waiting == null) throw new Error("it does not wait");
    const { files, version } = target.waiting;
    const lessons = Buffer.from(
      `{"format":1,"lessons":[${JSON.stringify({
        project_id: "demo",
        line: "Use `csv`.",
        claim: { uses: ["csv"], avoids: [], leaves: [], only: [], limits: [] },
        test: { test_id: "lesson-1", request: "Export it.", needs_work: true, expects: [] },
        source: "session://s/0",
        why: "same_kind_of_work",
      })}]}`,
    );
    const taught = {
      artifact_id,
      kind: "skill",
      version: nextVersion(version),
      live: null,
      files: new Map([...files, [LESSONS_FILE, lessons]]),
    } as const;
    await stage(system, home, taught, "session://s/0", never);
    await expect(yes(again)).rejects.toMatchObject({ code: "ERR_RECORD_NOT_SEEN" });
    expect(raw()).toContain(`${again.id}.jsonl`);
    await at.refuse(again.id);
  });

  it("cannot take the place of one that is not there", async () => {
    const wrong = shown("report-en", { edit: "update", skill: "skill.shown-0123456789abcdef" });
    await expect(wrong).rejects.toMatchObject({ code: "ERR_RECORD_EDIT" });
    for (const file of raw()) await at.refuse(file.replace(".jsonl", ""));
  });

  it("takes away what a stopped program has left on its way to the store", async () => {
    const left = join(home, "candidates", `learn-${"0a".repeat(16)}`);
    mkdirSync(left, { recursive: true });
    writeFileSync(join(left, "SKILL.md"), "half of a sk");
    onlyOne(await yes(await shown("report-en", ...titled("Save the numbers"))));
    expect(candidates()).toEqual([]);
  });
});
