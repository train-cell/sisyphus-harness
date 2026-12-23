/** The profile that a run works with (plan §8.1): the one of exactly its model, and the plain baseline when nobody has made one. */
import { join } from "node:path";
import { BRAND, type KernelClient } from "@harness/protocol";
import {
  chooseProfile,
  type ModelFacts,
  type ModelProfile,
  type ProfileSettings,
  readProfiles,
} from "@harness/router";

export interface RunProfile {
  readonly id: string;
  readonly source: string;
  readonly status: string;
  readonly settings: ProfileSettings;
}

export interface RunProfileOptions {
  readonly system: Pick<KernelClient, "call">;
  readonly appHome: string;
  /** The project of the run. */
  readonly root: string;
  readonly facts: ModelFacts;
  readonly note: (text: string) => void;
}

export async function runProfile(options: RunProfileOptions): Promise<RunProfile> {
  const { system, appHome, root, facts, note } = options;
  const known = {
    owner: await readProfiles("owner", appHome),
    project: await readProfiles("project", join(root, BRAND.homeDir)),
    stored: await storedProfiles(system),
  };
  const { profile, source, notes, problems } = chooseProfile(
    facts,
    known,
    new Date().toISOString(),
  );
  for (const { path, why, source: from } of problems)
    note(`${path} of the ${from} is not used: ${why}`);
  for (const text of notes) note(text);
  return { id: profile.profile_id, source, status: profile.status, settings: profile.settings };
}

export async function storedProfiles(system: Pick<KernelClient, "call">): Promise<ModelProfile[]> {
  const rows: ModelProfile[] = [];
  let after: string | undefined;
  do {
    const page = await system.call("profiles.list", after === undefined ? {} : { cursor: after });
    rows.push(...page.items);
    after = page.next_cursor ?? undefined;
  } while (after !== undefined);
  return rows;
}
