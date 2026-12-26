/**
 * The cron blueprints that the store has live (plan §12, point 5). The CLI copies each live part of kind `cron_blueprint` into a version
 * folder, `<version>/<artifact_id>/blueprint.json` (the files of the part, as the store has them now). An offer is a blueprint that reads: it is
 * listed beside the jobs of the owner, and it never registers a job. Only the owner's own yes, through `save`, makes a job of it.
 */
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { type Blueprint, parseBlueprint } from "./blueprint.ts";

export const OFFER_FILE = "blueprint.json";

export interface Offer {
  readonly artifact_id: string;
  /** null: the part has no blueprint that reads, and `problem` says why. */
  readonly blueprint: Blueprint | null;
  readonly problem: string | null;
}

/** Every offer in the version folders, by artifact ID. A part whose blueprint does not read is an offer with a problem, not a missing one. */
export async function readOffers(folders: readonly string[]): Promise<Offer[]> {
  const offers: Offer[] = [];
  for (const folder of folders) {
    for (const artifact_id of await namesIn(folder)) {
      try {
        const text = await readFile(join(folder, artifact_id, OFFER_FILE), "utf8");
        offers.push({ artifact_id, blueprint: parseBlueprint(JSON.parse(text)), problem: null });
      } catch (error) {
        offers.push({ artifact_id, blueprint: null, problem: messageOf(error) });
      }
    }
  }
  return offers.sort((a, b) =>
    a.artifact_id < b.artifact_id ? -1 : a.artifact_id > b.artifact_id ? 1 : 0,
  );
}

/** The folders of parts in a version folder, as the copy writes them: never a staging folder, which starts with a dot. */
async function namesIn(folder: string): Promise<string[]> {
  try {
    return (await readdir(folder)).filter((name) => !name.startsWith(".")).sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);
