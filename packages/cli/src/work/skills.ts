/**
 * The skills for a project as a person sees them (plan §7.7, §10.7): where each is from, what its line costs, when a task used it last, and
 * whether it is locked. The memory program lists them, as it does for the page, and the kernel has counted their use.
 */
import { readOwn, readProject } from "@harness/importers";
import type { KernelClient } from "@harness/protocol";
import { estimateTokens, RuntimeError } from "@harness/runtime";
import { oneLine, skillList } from "@harness/tools";
import { UsageError } from "../errors.ts";
import type { KernelDoor } from "../kernel.ts";
import { skillsIn } from "../web/memory.ts";
import { skillLine } from "./adds.ts";
import { OBSERVE, storedFlags } from "./flags.ts";
import { withMemory } from "./notes.ts";

/** `project`: read in place. `own`: of the person, called by its name. The harness writes neither of the two. */
export type SkillSource = "project" | "own" | "installed" | "harness";

export interface SkillRow {
  readonly skill: string;
  readonly name: string;
  readonly description: string;
  readonly source: SkillSource;
  readonly is_locked: boolean;
  /** What its line adds to each request of a run in this project. 0: the list of a run does not name it. */
  readonly line_tokens: number;
  /** Tasks that got its text. Null when nobody counts. */
  readonly uses: number | null;
  readonly last_used_utc: string | null;
}

export interface SkillRows {
  /** Whether the use of the skills of the harness is counted now. */
  readonly counts_use: boolean;
  readonly skills: readonly SkillRow[];
  /** What was put away, by its ID. */
  readonly away: readonly string[];
  /** Folders that are no usable skill, and names that lead to two of them. */
  readonly problems: readonly { readonly where: string; readonly reason: string }[];
}

const SOURCES: Readonly<Record<string, SkillSource>> = {
  project: "project",
  installed: "installed",
  "built-in": "harness",
};
const ORDER: readonly SkillSource[] = ["project", "own", "installed", "harness"];
/** Before every task that there can be. */
const EVER = "1970-01-01T00:00:00.000Z";

export type SkillUse = Pick<SkillRow, "uses" | "last_used_utc">;

export interface SkillsUse {
  readonly counts_use: boolean;
  /** `source` as the memory program names it. */
  readonly of: (one: { readonly skill: string; readonly source: string }) => SkillUse;
}

/** How often tasks got each skill, as the kernel has counted it. The terminal and the page say the same. */
export async function skillsUse(system: KernelClient): Promise<SkillsUse> {
  const [use, counts_use] = await Promise.all([
    system.call("ledger.organ_usage", { since_utc: EVER }),
    isCounted(system),
  ]);
  const used = new Map(use.map((one) => [one.organ_id, one]));
  return {
    counts_use,
    of: ({ skill, source }) => {
      const seen = used.get(skill);
      // The model opens a file of the project by itself, and a task that ended while nobody counted is in no account.
      const isKnown = source !== "project" && (counts_use || seen !== undefined);
      return {
        uses: isKnown ? (seen?.uses ?? 0) : null,
        last_used_utc: seen?.last_used_utc ?? null,
      };
    },
  };
}

export async function skillsFor(kernel: KernelDoor, root: string): Promise<SkillRows> {
  const system = await kernel.system();
  const [list, use, project, own] = await Promise.all([
    withMemory(kernel.appHome, async (program) =>
      skillsIn(await program.ask("skills", { project_root: root })),
    ),
    skillsUse(system),
    readProject(root),
    readOwn(kernel.appHome),
  ]);
  const costs = new Map(
    project.skills
      .filter(({ isOnlyByName }) => !isOnlyByName)
      .map((found) => [found.name, lineTokens(skillLine(found))]),
  );
  const rows = list.skills.map((one): SkillRow => {
    const source = SOURCES[one.source] ?? "installed";
    return {
      ...{ skill: one.skill, name: one.name, description: oneLine(one.description, 1_000), source },
      is_locked: one.is_pinned,
      line_tokens: source === "project" ? (costs.get(one.name) ?? 0) : 0,
      ...use.of(one),
    };
  });
  const mine = own.skills.map(
    ({ name, description }): SkillRow => ({
      ...{ skill: `own.${name}`, name, description, source: "own", is_locked: false },
      ...{ line_tokens: 0, uses: null, last_used_utc: null },
    }),
  );
  const rank = ({ source }: SkillRow) => ORDER.indexOf(source);
  return {
    counts_use: use.counts_use,
    skills: [...rows, ...mine].sort(
      (a, b) => rank(a) - rank(b) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0),
    ),
    away: list.away,
    problems: list.problems.map(({ where, reason }) => ({ where, reason })),
  };
}

/**
 * The harness proposes no change of a locked skill: no better words, no lesson, no merge, and it does not put it away. It is the same mark as a
 * pin on the page, and only a person sets it.
 */
export async function lockSkill(
  { appHome }: Pick<KernelDoor, "appHome">,
  root: string,
  typed: string,
  isLocked: boolean,
): Promise<NamedSkill> {
  const found = await skillOfHarness(appHome, root, typed);
  await withMemory(
    appHome,
    (program) => program.ask("pin_skill", { skill: found.skill, pinned: isLocked }),
    { asOwner: true },
  );
  return found;
}

/** Puts a skill away in the person's name. It stays in the store with every byte, and `restoreSkill` brings it back. */
export async function archiveSkill(
  { appHome }: Pick<KernelDoor, "appHome">,
  root: string,
  typed: string,
): Promise<NamedSkill> {
  const found = await skillOfHarness(appHome, root, typed);
  await withMemory(
    appHome,
    (program) => decided(program.ask("archive_skill", { skill: found.skill })),
    {
      asOwner: true,
    },
  );
  return found;
}

/** Brings one back that somebody has put away, the curator or the person. Its account begins again today. */
export async function restoreSkill(
  { appHome }: Pick<KernelDoor, "appHome">,
  typed: string,
): Promise<NamedSkill> {
  return withMemory(
    appHome,
    async (program) => {
      const { away } = skillsIn(await program.ask("skills", {}));
      const skill = away.find((one) => one === typed || one === `skill.${typed}`);
      if (skill === undefined)
        throw new UsageError(
          `no skill ${JSON.stringify(typed)} is put away${away.length === 0 ? ", and no other one either" : `. These are: ${away.map(nameIn).join(", ")}`}`,
        );
      await decided(program.ask("restore_skill", { skill }));
      return { skill, name: nameIn(skill) };
    },
    { asOwner: true },
  );
}

export interface NamedSkill {
  readonly skill: string;
  readonly name: string;
}

const nameIn = (skill: string): string => skill.replace(/^skill\./u, "");

/** Two skills have this name, one is put away or locked: the program says which, and what to do. */
async function decided<T>(answer: Promise<T>): Promise<T> {
  try {
    return await answer;
  } catch (error) {
    if (error instanceof RuntimeError && /^ERR_SKILL_/.test(error.code))
      throw new UsageError(error.message);
    throw error;
  }
}

/** The skill that the person names, when the harness may change it at all. */
async function skillOfHarness(appHome: string, root: string, typed: string): Promise<NamedSkill> {
  const own = await readOwn(appHome);
  if (own.skills.some(({ name }) => name === typed))
    throw new UsageError(`${typed} is a file of your own. The harness never changes it`);
  const asked = { skill: typed, project_root: root, asked_by_person: true };
  const found = await withMemory(appHome, async (program) =>
    openedIn(await decided(program.ask("open_skill", asked))),
  );
  if (found.source === "project")
    throw new UsageError(`${found.name} is a file of this project. The harness never changes it`);
  return { skill: found.skill, name: found.name };
}

function openedIn(value: unknown): { skill: string; name: string; source: string } {
  const { skill, name, source } = (value ?? {}) as Readonly<Record<string, unknown>>;
  if (typeof skill !== "string" || typeof name !== "string" || typeof source !== "string")
    throw new RuntimeError("ERR_MEMORY_PROGRAM", "the memory answered a skill in another form");
  return { skill, name, source };
}

async function isCounted(system: KernelClient): Promise<boolean> {
  return (await storedFlags(system)).some(
    ({ flag_id, value }) => flag_id === OBSERVE && value.kind === "switch" && value.value,
  );
}

/** Its line alone: the heading of the list is there with the first skill already. */
const lineTokens = (line: Parameters<typeof skillList>[0][number]): number => {
  const [, own = ""] = skillList([line]).text.split("\n");
  return estimateTokens(Buffer.byteLength(`${own}\n`));
};
