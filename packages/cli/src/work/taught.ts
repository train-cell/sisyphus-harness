/**
 * Skills that the distillation has found (plan §9.4). Each lies in the store as a candidate with its proof beside it
 * (`python/harness_memory/distill/hand_over.py`), and no task gets it there. The yes of the person puts exactly these bytes among the skills of a
 * project, as `learn show` says for a workflow that was shown: the gate wants twelve examples of a weakness, and three are enough here.
 */
import { readdir, readFile, rm, rmdir } from "node:fs/promises";
import { join } from "node:path";
import {
  copyItems,
  headOfSkill,
  type Item,
  itemOf,
  readProject,
  sameName,
} from "@harness/importers";
import type { KernelClient, MethodResults } from "@harness/protocol";
import { type Files, SKILL_FILE, versionFiles } from "@harness/runtime";
import { placeOf } from "@harness/tools";
import { Refused } from "../errors.ts";

/** Its ID in the store (`TAUGHT` in `hand_over.py`). It is made of the content, so each has one version. */
export const TAUGHT = "skill.taught-";
/** Its origin and its proof. It goes along with the text, so whoever finds the skill in the project reads where it is from. */
const PROPOSAL = "proposal.json";
/** The folder of a project in which the harness reads skills, in two parts: `itemOf` makes the second one. */
const [AGENTS, SKILLS] = [".agents", "skills"];

interface Tally {
  readonly solved: number;
  readonly runs: number;
}

/** What the distillation has written down (`_proposal` in `python/harness_memory/distill/loop.py`), as far as the person reads it. */
interface Proof {
  readonly with_skill: readonly Tally[];
  readonly without: readonly Tally[];
  /** `tested-isolated`: the student was a script. */
  readonly level: string;
  readonly teacher: string;
  readonly student: { readonly model_id: string | null };
  readonly origin: { readonly run_id: string; readonly from_outside: readonly string[] };
  readonly like: readonly string[] | null;
}

export interface Taught {
  readonly artifact_id: string;
  readonly sha256: string;
  readonly name: string;
  readonly description: string;
  readonly files: Files;
  readonly text: string;
  readonly proof: Proof;
}

/** How a project stands to it. `here`: its own copy, also one that the person has changed since. `taken`: the place of what has its name. */
export type Standing =
  | { readonly is: "free" | "changed" | "here"; readonly at: string }
  | { readonly is: "taken"; readonly at: string };

/** Those that lie in the store. One that the person has put away is not among them. */
export async function taughtSkills(
  system: Pick<KernelClient, "call">,
  appHome: string,
): Promise<Taught[]> {
  const artifacts = join(appHome, "store", "artifacts");
  const found: Taught[] = [];
  let cursor: string | null = null;
  do {
    const page: MethodResults["store.list_artifacts"] = await system.call("store.list_artifacts", {
      limit: 200,
      cursor,
    });
    for (const { artifact_id } of page.items) {
      if (!artifact_id.startsWith(TAUGHT)) continue;
      for (const file of await readdir(join(artifacts, artifact_id, "manifests"))) {
        const sha256 = /^([0-9a-f]{64})\.json$/u.exec(file)?.[1];
        if (sha256 === undefined) continue;
        const manifest = await system.call("store.get_manifest", { artifact_id, sha256 });
        const files = await versionFiles(artifacts, manifest);
        const text = files.get(SKILL_FILE)?.toString("utf8") ?? "";
        const said = headOfSkill(text);
        const proof = files.get(PROPOSAL);
        if (typeof said === "string" || proof === undefined) continue;
        const { name, description } = said;
        found.push({
          ...{ artifact_id, sha256, name, description, files, text },
          proof: JSON.parse(proof.toString("utf8")) as Proof,
        });
      }
    }
    cursor = page.next_cursor;
  } while (cursor !== null);
  return found;
}

export async function standingIn(root: string, taught: Taught): Promise<Standing> {
  const at = `${AGENTS}/${SKILLS}/${taught.name}`;
  const { state } = await itemIn(root, taught);
  if (state === "same") return { is: "here", at };
  if (state === "different") {
    // intentionally ignored: without an origin that reads it is something else with this name
    const beside = await readFile(join(root, at, PROPOSAL)).catch(() => null);
    const isIts = taught.files.get(PROPOSAL)?.equals(beside ?? Buffer.alloc(0)) === true;
    return { is: isIts ? "changed" : "taken", at };
  }
  // Two skills whose names count as the same are both refused by that name, so a copy would take the use of the other one away.
  const { skills } = await readProject(root);
  const twin = skills.find(({ name }) => sameName(name) === sameName(taught.name));
  return twin === undefined ? { is: "free", at } : { is: "taken", at: twin.folder };
}

/** Puts it into the project, whole or not at all, and never over something that is there. */
export async function putInto(root: string, taught: Taught, signal: AbortSignal): Promise<void> {
  const { at } = await standingIn(root, taught);
  // Nobody reads a skill through a link, and one could lead to another project.
  if ((await placeOf(root, at)).relative !== at)
    throw new Refused("ERR_PATH_OUTSIDE", `${at} leads to another place through a link`);
  const item = await itemIn(root, taught);
  const preview = { items: [item], notes: [] };
  const [done] = await copyItems(preview, [item.id], join(root, AGENTS), { signal });
  if (done?.result !== "copied") throw new Refused("ERR_ALREADY_THERE", done?.why ?? at);
}

/** Takes the copy out again. Only what is byte for byte the one that the yes has put there goes. */
export async function takeOut(root: string, taught: Taught): Promise<void> {
  const { at, is } = await standingIn(root, taught);
  if (is !== "here") throw new TypeError(`${at} is no copy of ${taught.artifact_id}`);
  for (const path of taught.files.keys()) await rm(join(root, at, path));
  await rmdir(join(root, at));
}

const itemIn = (root: string, { artifact_id, name, files }: Taught): Promise<Item> =>
  itemOf(
    {
      ...{ kind: "skill", name, from: artifact_id },
      files: [...files].map(([path, bytes]) => ({ path, bytes })),
    },
    join(root, AGENTS),
  );
