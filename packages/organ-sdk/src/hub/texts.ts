/**
 * Skills and model profiles in a place: a whole setup has them beside its plugins (plan §12 "Bundles", §16.5). They have no `organ.json`, ask for no
 * right and hold no program, so they never go through the store: a person who takes one gets a copy among their own files. They are read and searched
 * like a plugin, and end at the same steps.
 */
import { join, posix } from "node:path";
import { type ContractTypes, decode, parseStrict } from "@harness/protocol";
import { OrganError } from "../errors.ts";
import { type PluginFile, readFolder, readOwn, sha256Of } from "../files.ts";
import { versionDigest } from "../plugin.ts";
import { contentRing } from "../ring.ts";
import { findingsOf, refuseFindings } from "../scan.ts";
import { type Concern, concernsOfFiles, inText } from "./concerns.ts";
import type { ListedProfile, ListedSkill } from "./index-file.ts";
import { mustHaveNoLink, type Place, type Room, type Stopped, stopAt } from "./place.ts";

export type ModelProfile = ContractTypes["ModelProfile"];

export interface SeenSkill {
  readonly sort: "skill";
  readonly listed: ListedSkill;
  /** Empty when it could not be read. */
  readonly files: readonly PluginFile[];
  readonly stopped: Stopped | null;
  readonly concerns: readonly Concern[];
}

export interface SeenProfile {
  readonly sort: "profile";
  readonly listed: ListedProfile;
  /** The text of the file, and what it says. Null when it could not be read. */
  readonly text: string | null;
  readonly profile: ModelProfile | null;
  readonly stopped: Stopped | null;
  readonly concerns: readonly Concern[];
}

export type SeenText = SeenSkill | SeenProfile;

/** The file that makes a folder a skill. */
export const SKILL_FILE = "SKILL.md";
const EVERY_FILE: ReadonlySet<string> = new Set();
const MOST_PROFILE_BYTES = 256 * 1024;

/** Looks at the skill or the profile with this name, or gives null when the index has none. */
export function lookAtText(place: Place, id: string, known: readonly string[]): SeenText | null {
  const { skills = [], profiles = [] } = place.index ?? {};
  const skill = skills.find((one) => one.id === id);
  if (skill !== undefined) return skillIn(place, skill, known);
  const profile = profiles.find((one) => one.id === id);
  return profile === undefined ? null : profileIn(place, profile);
}

/** Looks at every one of them, as long as there is room. */
export function lookThroughTexts(place: Place, known: readonly string[], room: Room): SeenText[] {
  const { skills = [], profiles = [] } = place.index ?? {};
  const [none, full] = [{ concerns: [] }, () => room.stop()];
  return [
    ...skills.map((listed): SeenSkill => {
      const seen = room.isFull ? null : skillIn(place, listed, known);
      if (seen !== null && room.takes(seen.files)) return seen;
      return { sort: "skill", listed, files: [], stopped: full(), ...none };
    }),
    ...profiles.map((listed): SeenProfile => {
      const seen = room.isFull ? null : profileIn(place, listed);
      const bytes = new TextEncoder().encode(seen?.text ?? "");
      if (seen !== null && room.takes([{ bytes }])) return seen;
      return { sort: "profile", listed, text: null, profile: null, stopped: full(), ...none };
    }),
  ];
}

function skillIn(place: Place, listed: ListedSkill, known: readonly string[]): SeenSkill {
  let files: readonly PluginFile[] = [];
  try {
    mustHaveNoLink(place.folder, listed.folder);
    files = readFolder(join(place.folder, listed.folder), EVERY_FILE);
    refuseFindings(findingsOf(files));
    if (!files.some(({ path }) => path === SKILL_FILE))
      throw new OrganError("ERR_MANIFEST", `there is no ${SKILL_FILE} in it`);
    const [reason] = contentRing("skill_hook", files).reasons;
    if (reason !== undefined)
      throw new OrganError(
        "ERR_RING_NOT_ALLOWED",
        `${reason.path} is no text that is only read. A skill with a program comes as a plugin`,
      );
  } catch (error) {
    return { sort: "skill", listed, files: [], stopped: stopAt(error), concerns: [] };
  }
  const isOther = versionDigest(files) !== listed.sha256;
  return {
    ...{ sort: "skill", listed, files },
    stopped: isOther ? stopAt(notTheOne()) : null,
    concerns: concernsOfFiles(listed.id, files, new Set(), { known, license: listed.license }),
  };
}

function profileIn(place: Place, listed: ListedProfile): SeenProfile {
  const [folder, name] = [posix.dirname(listed.file), posix.basename(listed.file)];
  try {
    if (folder !== ".") mustHaveNoLink(place.folder, folder);
    const text = readOwn(join(place.folder, folder), name);
    if (text === null) throw new OrganError("ERR_NOT_A_FILE", `there is no file ${listed.file}`);
    const bytes = new TextEncoder().encode(text);
    refuseFindings(findingsOf([{ path: listed.file, bytes }]));
    const profile = profileOf(listed.file, text);
    const { model_id, model_version } = profile;
    const isOther = model_id !== listed.model_id || model_version !== listed.model_version;
    const stopped =
      sha256Of(bytes) !== listed.sha256 ? stopAt(notTheOne()) : isOther ? OTHER_MODEL : null;
    const concerns = inText(listed.file, text);
    return { sort: "profile", listed, text, profile, stopped, concerns };
  } catch (error) {
    const stopped = stopAt(error);
    return { sort: "profile", listed, text: null, profile: null, stopped, concerns: [] };
  }
}

function profileOf(path: string, text: string): ModelProfile {
  try {
    return decode("ModelProfile", parseStrict(text, MOST_PROFILE_BYTES));
  } catch (error) {
    const why = error instanceof Error ? error.message : "it does not match its type";
    throw new OrganError("ERR_MANIFEST", `${path} is no profile of a model: ${why}`);
  }
}

const OTHER_MODEL: Stopped = {
  ...{ step: "index", code: "ERR_INDEX" },
  detail: "the index names another model, or another version of it",
};
const notTheOne = (): OrganError =>
  new OrganError(
    "ERR_DIGEST",
    "the files are not the ones that the index means: their checksum is another one",
  );
