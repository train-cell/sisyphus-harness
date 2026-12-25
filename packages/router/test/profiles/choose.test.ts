/** Which profile holds for a model, from which file, and what is said when none does (plan §8.1). */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decode } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  CAREFUL,
  chooseProfile,
  type Known,
  type ModelFacts,
  type ModelProfile,
  readProfiles,
  stampOf,
  swapNotice,
} from "../../src/index.ts";

const NOW = "2026-12-23T20:00:00Z";
const folders: string[] = [];
afterEach(() => {
  for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
});

const facts = (model_id: string, version = "v1"): ModelFacts => ({
  ...{ provider: "local", model_id, version, family: "ollama", revision: version },
  ...{ quantization: "Q4_K_M", context_window: null, trained_window: null, sent_to: null },
  unknown: [],
});

const profile = (model_id: string, more: Partial<ModelProfile> = {}): ModelProfile => ({
  ...{ profile_id: "mine", model_id, model_version: "v1", status: "unverified" },
  settings: { ...CAREFUL, edit_format: "replace" },
  ...{ updated_at: NOW, ...more },
});

function folderWith(files: Record<string, unknown>): string {
  const root = mkdtempSync(join(tmpdir(), "router-profiles-"));
  folders.push(root);
  mkdirSync(join(root, "profiles"));
  for (const [name, value] of Object.entries(files))
    writeFileSync(
      join(root, "profiles", name),
      typeof value === "string" ? value : JSON.stringify(value),
    );
  return root;
}

const NONE = { profiles: [], problems: [] };
async function known(given: {
  owner?: Record<string, unknown>;
  project?: Record<string, unknown>;
  stored?: ModelProfile[];
}): Promise<Known> {
  const read = async (source: "owner" | "project", files?: Record<string, unknown>) =>
    files === undefined ? NONE : readProfiles(source, folderWith(files));
  return {
    owner: await read("owner", given.owner),
    project: await read("project", given.project),
    stored: given.stored ?? [],
  };
}

describe("the profile of a model", () => {
  it("is careful and unverified for a model that nobody knows", async () => {
    const choice = chooseProfile(facts("Μοντέλο:7b"), await known({}), NOW);
    expect(choice).toMatchObject({ source: "careful", notes: [], problems: [] });
    expect(choice.profile).toMatchObject({ status: "unverified", model_id: "Μοντέλο:7b" });
    expect(choice.profile.settings).toMatchObject({ code_mode: false, deferred_tools: [] });
    expect(decode("ModelProfile", choice.profile)).toEqual(choice.profile);
  });

  it.each(["qwen3:8B", "qwen3:8b-instruct", "qwen3-8b", "qwen3:8b:latest", "library/qwen3:8b"])(
    "is never the one of %s for qwen3:8b",
    async (other) => {
      const choice = chooseProfile(
        facts("qwen3:8b"),
        await known({ stored: [profile(other, { status: "verified" })] }),
        NOW,
      );
      expect(choice.source).toBe("careful");
      expect(choice.profile.model_id).toBe("qwen3:8b");
    },
  );

  it("names a profile that nearly fits, and one of another version", async () => {
    const near = await known({ stored: [profile("qwen3-8b")] });
    expect(chooseProfile(facts("qwen3:8b"), near, NOW).notes).toEqual([
      "there is a profile for qwen3-8b. qwen3:8b is another model, so it is not used",
    ]);
    const older = await known({ stored: [profile("m", { status: "verified" })] });
    const choice = chooseProfile(facts("m", "v2"), older, NOW);
    expect(choice.source).toBe("careful");
    expect(choice.notes).toEqual([
      "the profile of m belongs to another version of it and is not used",
    ]);
  });

  it("comes from the owner before the project, and from the project before the measurement", async () => {
    const stored = [profile("m", { status: "verified", profile_id: "measured" })];
    const project = { "a.json": profile("m", { profile_id: "of-the-project" }) };
    const owner = { "a.json": profile("m", { profile_id: "of-the-owner" }) };
    const pick = async (given: Parameters<typeof known>[0]) => {
      const { source, profile: chosen } = chooseProfile(facts("m"), await known(given), NOW);
      return [source, chosen.profile_id];
    };
    expect(await pick({ stored })).toEqual(["measured", "measured"]);
    expect(await pick({ stored, project })).toEqual(["project", "of-the-project"]);
    expect(await pick({ stored, project, owner })).toEqual(["owner", "of-the-owner"]);
  });

  it("is not a proposal that waits for its proof, and not a retired one", async () => {
    const proposed = chooseProfile(facts("m"), await known({ stored: [profile("m")] }), NOW);
    expect(proposed.source).toBe("careful");
    expect(proposed.notes).toEqual(["a profile is proposed for m and waits for its proof"]);
    const retired = { "a.json": profile("m", { status: "retired" }) };
    expect(chooseProfile(facts("m"), await known({ owner: retired }), NOW).source).toBe("careful");
  });
});

describe("a file with a profile", () => {
  it("cannot say that it is proven", async () => {
    const claims = profile("m", { status: "verified", evidence_run_id: "run-1" });
    const { profiles } = await readProfiles("project", folderWith({ "a.json": claims }));
    expect(profiles[0]?.profile.status).toBe("unverified");
    expect(profiles[0]?.profile.evidence_run_id).toBeUndefined();
  });

  it("is refused as a whole when it is wrong, and named, while the others are used", async () => {
    const good = profile("Γειά σου");
    const { settings } = good;
    const root = folderWith({
      "extra.json": { ...good, favourite: true },
      "good.json": good,
      "half.json": '{"profile_id": "mine", ',
      "high.json": { ...good, settings: { ...settings, parallelism: 900 } },
      "note.txt": "no profile",
      "same.json": good,
      "twice.json": '{"model_id":"a","model_id":"b"}',
    });
    writeFileSync(join(root, "profiles", "bytes.json"), Buffer.from([0x7b, 0xff, 0x7d]));
    writeFileSync(join(root, "profiles", "long.json"), " ".repeat((256 << 10) + 1));
    symlinkSync(join(root, "profiles", "good.json"), join(root, "profiles", "link.json"));
    const { profiles, problems } = await readProfiles("owner", root);
    expect(profiles.map(({ path }) => path)).toEqual(["profiles/good.json"]);
    expect(problems.map(({ path }) => path)).toEqual(
      ["bytes", "extra", "half", "high", "link", "long", "same", "twice"].map(
        (name) => `profiles/${name}.json`,
      ),
    );
    expect(JSON.stringify(problems)).not.toContain(root);
    expect(problems.find(({ path }) => path.includes("same"))?.why).toContain("good.json");
  });

  it("is not needed", async () => {
    expect(await readProfiles("owner", join(tmpdir(), "nobody-has-made-this"))).toEqual(NONE);
  });
});

describe("a model that is another one now", () => {
  const before = stampOf(facts("m"));

  it("is told, with what can be done, and nothing is chosen", () => {
    expect(swapNotice(before, before)).toBeNull();
    expect(swapNotice(before, stampOf(facts("m", "v2")))).toEqual({
      kind: "changed",
      text: "local/m has the same name and is another version now: v1 → v2",
      choices: ["go_on", "other_model", "stop"],
    });
    expect(swapNotice(before, stampOf(facts("M")))).toMatchObject({ kind: "another" });
    expect(swapNotice(before, null)).toMatchObject({
      kind: "missing",
      choices: ["other_model", "stop"],
    });
  });
});
