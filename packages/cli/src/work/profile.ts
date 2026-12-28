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
import type { ModelInfo } from "@harness/runtime";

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
  /** What was measured and has passed the gate does not count then. The files of the person and of the project do. */
  readonly allOff?: true | undefined;
  readonly note: (text: string) => void;
}

export async function runProfile(options: RunProfileOptions): Promise<RunProfile> {
  const { system, appHome, root, facts, allOff, note } = options;
  const known = {
    owner: await readProfiles("owner", appHome),
    project: await readProfiles("project", join(root, BRAND.homeDir)),
    stored: allOff === true ? [] : await storedProfiles(system),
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

/**
 * The same profile inside of what the server gives. A profile comes from a file, also from one of the project, and nobody has compared it with
 * the window of this model. A token holds at least one byte, so a result of so many bytes fits into the window. Most servers cut the
 * beginning of a longer request without a word.
 */
export function fitted(
  profile: RunProfile,
  { contextWindow, maxOutputTokens }: ModelInfo,
): RunProfile {
  const { output_limits } = profile.settings;
  const max_tool_output_bytes = Math.min(output_limits.max_tool_output_bytes, contextWindow);
  // Where nobody has measured the model, its owner knows best how long an answer may be. The thinking of a model counts into it.
  const max_output_tokens =
    profile.source === "careful" ? maxOutputTokens : output_limits.max_output_tokens;
  const settings = {
    ...profile.settings,
    output_limits: { max_output_tokens, max_tool_output_bytes },
  };
  return { ...profile, settings };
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
