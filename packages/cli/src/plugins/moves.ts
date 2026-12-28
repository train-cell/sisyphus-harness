/**
 * What a person does with a plugin: into the archive, out of it, and on again (plan §10.7, H3). The engine moves the files and writes the
 * account of the plugin together, so the 30 days of one that came back begin anew. The terminal and the page both go through here.
 */
import type { KernelClient } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { Refused } from "../errors.ts";
import { hasPython } from "../trials/python.ts";
import { engineSays, type Moved } from "./engine.ts";

type Hands = Pick<Invocation, "io" | "kernel">;

export const putAway = (hands: Hands, id: string): Promise<Moved> =>
  engineSays<Moved>(hands, "review", "--archive", id);

export const bringBack = (hands: Hands, id: string): Promise<Moved> =>
  engineSays<Moved>(hands, "review", "--restore", id);

/**
 * Turns on what the owner has turned off. Null: the kernel did it alone, because there is no account to write. That is so for a part that the
 * engine does not look after, for example a skill, and in a place without the engine. What was not turned off the kernel refuses.
 */
export async function turnOn(
  hands: Hands,
  id: string,
  command: { readonly command_id?: string } = {},
): Promise<Moved | null> {
  if (hasPython() && (await isOff(await hands.kernel.system(), id)))
    try {
      return await bringBack(hands, id);
    } catch (error) {
      if (!(error instanceof Refused) || error.code !== "ERR_NOT_FOUND") throw error;
    }
  const owner = await hands.kernel.owner();
  await owner.call("store.enable_organ", { ...command, artifact_id: id });
  return null;
}

async function isOff(system: KernelClient, id: string): Promise<boolean> {
  let cursor: string | null = null;
  do {
    const page: { disabled: readonly string[]; next_cursor: string | null } = await system.call(
      "store.list_organs",
      { limit: 200, ...(cursor === null ? {} : { cursor }) },
    );
    if (page.disabled.includes(id)) return true;
    cursor = page.next_cursor;
  } while (cursor !== null);
  return false;
}
