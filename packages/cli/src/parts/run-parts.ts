/** Everything that the harness has learned and one run works with, and beside it what a change that is only watched would have chosen. */
import type { Room } from "@harness/context";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { codeOf, messageOf } from "../cause.ts";
import type { RunProfile } from "../work/profile.ts";
import type { SpentPart } from "../work/used.ts";
import { type PartShelf, partsIn, storedParts, type UsedPart } from "./in-use.ts";
import { type Count, choose, type Learned, learnedFor, type Policy, wordsOf } from "./rules.ts";
import { Shadows } from "./shadow.ts";
import { fittingSkill, memoryProgram, otherVersions } from "./skill.ts";
import { type Measured, measuredFor } from "./switches.ts";
import { type GrownPack, type GrownUse, isToolPack } from "./toolpacks.ts";

export interface RunPartsGiven {
  readonly system: Pick<KernelClient, "call">;
  readonly appHome: string;
  /** For a trial: the folder that has the parts, in place of the store. */
  readonly folder: string | undefined;
  /** Nothing that was learned counts, whatever is stored. */
  readonly allOff?: true | undefined;
  readonly contract: TaskContract;
  readonly modelId: string;
  /** The switches as they are stored. */
  readonly flags: readonly FeatureFlag[];
  readonly count: Count;
  readonly note: (text: string) => void;
}

type FeatureFlag = ContractTypes["FeatureFlag"];

/** A person has written these profiles, so nothing that was learned changes what they say. */
const OF_A_PERSON = ["owner", "project"];
const NO_PARTS: PartShelf = {
  ids: [],
  watched: [],
  read: async () => null,
  readWatched: async () => new Map(),
};

/** The parts of one run: a folder for a trial, else the ones of the store in the versions of its session. */
export async function shelfFor(given: {
  readonly system: Pick<KernelClient, "call">;
  readonly appHome: string;
  readonly folder: string | undefined;
  readonly allOff?: true | undefined;
  readonly runId: string;
  readonly note: (text: string) => void;
}): Promise<PartShelf> {
  const { system, appHome, folder, allOff, runId, note } = given;
  if (allOff === true) return NO_PARTS;
  if (folder !== undefined) return partsIn(folder);
  return storedParts(system, appHome, runId).catch((error: unknown) => {
    // The task of the person does not wait for this. It goes on as if nothing had been learned.
    note(`what was learned cannot be read, so this task goes without it: ${messageOf(error)}`);
    return NO_PARTS;
  });
}

export class RunParts {
  readonly #given: RunPartsGiven;
  readonly #shelf: PartShelf;
  readonly #learned: Learned;
  readonly #shadows: Shadows;
  /** The switches that count in this run: the stored ones, with the ones that were measured for its model. */
  readonly flags: readonly FeatureFlag[];
  readonly #used: UsedPart[] = [];
  readonly #spent: SpentPart[] = [];
  readonly #offered: string[] = [];

  static async open(given: RunPartsGiven): Promise<RunParts> {
    const { system, contract, modelId, note } = given;
    const { run_id, project } = contract;
    const { project_id: projectId } = project;
    const shelf = await shelfFor({ ...given, runId: run_id });
    const measured = await measuredFor({ shelf, modelId, rows: given.flags, note });
    const learned = await learnedFor({ shelf, modelId, projectId, note });
    const flags = { stored: given.flags, now: measured.rows };
    const shadows = await Shadows.open(shelf, { system, runId: run_id, projectId, modelId, flags });
    return new RunParts(given, shelf, measured, learned, shadows);
  }

  private constructor(
    given: RunPartsGiven,
    shelf: PartShelf,
    { rows, used }: Measured,
    learned: Learned,
    shadows: Shadows,
  ) {
    this.#given = given;
    this.#shelf = shelf;
    this.flags = rows;
    this.#learned = learned;
    this.#shadows = shadows;
    if (used === null) return;
    this.#used.push(used);
    if (used.sha256 === null) return;
    this.#offered.push(used.id);
    // It is a setting, so it adds no word to the prompt.
    this.#spent.push({ part_id: used.id, tokens: 0 });
  }

  /** The profile with the learned setting in it. */
  settle(profile: RunProfile): RunProfile {
    const { policy, used } = this.#learned;
    const isOverruled = OF_A_PERSON.includes(profile.source);
    const isPolicy = ({ id }: UsedPart) => id.startsWith("context.");
    const counting = used.filter((part) => !isPolicy(part) || !isOverruled);
    this.#used.push(...counting);
    this.#offered.push(...counting.filter(({ sha256 }) => sha256 !== null).map(({ id }) => id));
    if (policy === null || isOverruled) return profile;
    // It is a setting, so it adds no word to the prompt.
    this.#spent.push(...counting.filter(isPolicy).map(({ id }) => ({ part_id: id, tokens: 0 })));
    const { trigger_ratio, procedural_allowance_tokens } = policy;
    const settings = {
      ...profile.settings,
      compaction_point_ratio: trigger_ratio,
      procedural_allowance_tokens,
    };
    return { ...profile, settings };
  }

  /** The learned rules for the prompt, as far as they have room. */
  async words({ settings }: RunProfile): Promise<{ id: string; text: string }[]> {
    const { count, note } = this.#given;
    const policy = policyOf(settings);
    const chosen = await choose(this.#learned.rules, policy.procedural_allowance_tokens, count);
    if (chosen.leftOut > 0)
      note(
        `${chosen.leftOut === 1 ? "one learned rule has" : `${chosen.leftOut} learned rules have`} no room in the ${policy.procedural_allowance_tokens} tokens for them`,
      );
    await this.#shadows.see(this.#learned, policy, count);
    const words = wordsOf(chosen);
    for (const { id, text } of words) this.#spent.push({ part_id: id, tokens: await count(text) });
    return words;
  }

  /** The text of the skill that fits the goal, for the model. Null when there is none. */
  async skill(): Promise<string | null> {
    const { appHome, contract, note } = this.#given;
    const desk = memoryProgram(appHome);
    if (desk === null) {
      note("no skill was looked for: Python is not set up. In a checkout: scripts/setup.sh");
      return null;
    }
    const { goal, project } = contract;
    const [projectId, projectRoot] = [project.project_id, project.root];
    try {
      const shelf = this.#shelf;
      const found = await fittingSkill({ desk, shelf, goal, projectId, projectRoot, note });
      if (found?.used != null) this.#used.push(found.used);
      else if (found?.text != null) this.#used.push({ id: found.id, sha256: null, arm: "live" });
      if (found?.text != null)
        this.#spent.push({ part_id: found.id, tokens: await this.#given.count(found.text) });
      const versions = await otherVersions(shelf);
      // One that this session goes without is not there for it.
      this.#offered.push(
        ...shelf.ids.filter((id) => id.startsWith("skill.") && versions[id] !== ""),
      );
      await this.#shadows.seeSkills(found?.id ?? null, (more) =>
        desk.choose(goal, projectRoot, { ...versions, ...more }),
      );
      return found?.text ?? null;
    } finally {
      await desk.close();
    }
  }

  /** A tool pack counts as offered once for each run, whatever number of tools it has. */
  offer(artifact_id: string): void {
    if (!this.#offered.includes(artifact_id)) this.#offered.push(artifact_id);
  }

  /** The tool packs that this run may use, in the versions that the run works with. A part that cannot be read is left out, and said so. */
  async toolPacks(): Promise<GrownPack[]> {
    const packs: GrownPack[] = [];
    for (const id of this.#shelf.ids) {
      try {
        const part = await this.#shelf.read(id);
        if (part === null || part.sha256 === null || !isToolPack(part.files)) continue;
        const files = [...part.files].map(([path, bytes]) => ({ path, bytes }));
        packs.push({ artifact_id: id, sha256: part.sha256, arm: part.arm, files });
      } catch (error) {
        this.#given.note(`${id} cannot be read (${codeOf(error)}), so this task goes without it`);
      }
    }
    return packs;
  }

  /** An answer of a grown tool went into the run: the pack counts as used, with the tokens that its answer added. */
  async recordTool({ artifact_id, sha256, arm, text }: GrownUse): Promise<void> {
    if (!this.#used.some(({ id, sha256: seen }) => id === artifact_id && seen === sha256))
      this.#used.push({ id: artifact_id, sha256, arm });
    this.#spent.push({ part_id: artifact_id, tokens: await this.#given.count(text) });
  }

  /** What the run works with, for its record. */
  get used(): readonly UsedPart[] {
    return this.#used;
  }

  /** What of it had a part in the work, and how many tokens it added to the prompt. A rule without room is not in it. */
  get spent(): readonly SpentPart[] {
    return this.#spent;
  }

  /** Everything that the run could have worked with. */
  get offered(): readonly string[] {
    return this.#offered;
  }

  /** Before each request, with the profile of the run. */
  look(room: Room, policy: Policy): void {
    this.#shadows.look(room, policy);
  }

  close(): Promise<void> {
    return this.#shadows.close();
  }
}

/** The settings of a profile as the policy that they are. */
export const policyOf = (settings: RunProfile["settings"]): Policy => ({
  trigger_ratio: settings.compaction_point_ratio,
  template_id: "handoff-1",
  procedural_allowance_tokens: settings.procedural_allowance_tokens,
});
