/** The tools for the places that the owner has stored (plan H9, D71). Each is there only while its flag is on and it has a place. */
import {
  type Container,
  DOCKER_FLAG,
  DOCKER_SOURCE,
  dockerTool,
  type Remote,
  SSH_FLAG,
  SSH_SOURCE,
  sshTool,
} from "@harness/backends";
import { type KernelClient, KernelError } from "@harness/protocol";
import type { KernelAccess, Tool, ToolRegistry } from "@harness/tools";
import { type FeatureFlag, isOn } from "./flags.ts";

export interface PlaceToolsOptions {
  readonly system: KernelClient;
  readonly kernel: KernelAccess;
  readonly modelId: string;
  readonly rows: readonly FeatureFlag[];
  note(text: string): void;
}

/** Puts them into the registry. Without a flag nothing is asked and nothing changes. */
export async function addPlaceTools(
  registry: ToolRegistry,
  options: PlaceToolsOptions,
): Promise<void> {
  for (const [source, tool] of await placeTools(options)) registry.replace(source, [tool]);
}

async function placeTools(options: PlaceToolsOptions): Promise<[source: string, Tool][]> {
  const { system, kernel, modelId, rows, note } = options;
  const hasDocker = isOn(DOCKER_FLAG.flag_id, modelId, rows);
  const hasSsh = isOn(SSH_FLAG.flag_id, modelId, rows);
  if (!hasDocker && !hasSsh) return [];
  try {
    const { places } = await system.call("trust.place_list", {});
    const containers: Container[] = [];
    const computers: Remote[] = [];
    for (const { place } of places) {
      if (place.kind === "container") containers.push(place);
      else computers.push(place);
    }
    const found: [string, Tool][] = [];
    if (hasDocker && containers.length > 0) {
      found.push([DOCKER_SOURCE, dockerTool(kernel, containers)]);
    }
    if (hasSsh && computers.length > 0) found.push([SSH_SOURCE, sshTool(kernel, computers)]);
    return found;
  } catch (error) {
    // A file that does not hold takes the places away. The run can do its work without them.
    if (!(error instanceof KernelError)) throw error;
    note(`the stored places cannot be used: ${error.message}`);
    return [];
  }
}
