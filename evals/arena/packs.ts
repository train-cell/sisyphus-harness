/**
 * The tool packs of a trial, in the store of the attempt. The kernel starts the program of a part only out of its own store, and the store of an
 * attempt is empty. So the version that is judged is laid there as a candidate. Nobody proposes it, so it is in use nowhere: the run has it from its
 * folder, and only a run that is measured may ask a version that nobody has accepted.
 */
import { randomUUID } from "node:crypto";
import { messageOf } from "../../packages/cli/src/cause.ts";
import { partsIn } from "../../packages/cli/src/parts/in-use.ts";
import { isToolPack } from "../../packages/cli/src/parts/toolpacks.ts";
import { stage, versionOf } from "../../packages/cli/src/plugins/version.ts";
import { KERNEL_KIND, type OrganManifest, readTools } from "../../packages/organ-sdk/src/index.ts";
import { ExperimentError } from "../experiments/lib/errors.ts";
import type { Home } from "../experiments/lib/home.ts";

const ORIGIN = { kind: "harness", reference: "trial" } as const;

export async function storePacks({ system, owner, path }: Home, folder: string): Promise<void> {
  const shelf = await partsIn(folder);
  // The store takes a new part only while the owner lets the harness grow. This store belongs to one attempt and goes with it.
  const allow = (growth_enabled: boolean) =>
    owner.call("guards.set_killswitch", {
      ...{ command_id: randomUUID(), evolution_enabled: false, growth_enabled },
    });
  for (const id of shelf.ids) {
    // What cannot be read has been said already (`mustRead`), and is an error of the arm.
    const files = (await shelf.read(id))?.files;
    if (files === undefined || !isToolPack(files)) continue;
    try {
      const said: OrganManifest = JSON.parse(String(files.get("organ.json")));
      const { ring, version } = said;
      const about = { artifact_id: id, kind: KERNEL_KIND[said.kind], origin: ORIGIN };
      const given = [...files].map(([name, bytes]) => ({ path: name, bytes }));
      // A run goes on without a pack that it cannot read. In a trial that would be an answer about another version.
      readTools(given);
      await allow(true);
      await stage(system, path, versionOf(given, { ...about, ring, version }));
      await allow(false);
    } catch (error) {
      throw new ExperimentError("ERR_ARM_NOT_READY", `${id}: ${messageOf(error)}`);
    }
  }
}
