/**
 * Which profile holds for one exact model (plan §8.1). Its ID and its version decide, letter by letter. A profile of a similar name, or of
 * another revision, is named and never used: what works for one model has made another one slower.
 */
import type { ModelProfile } from "./careful.ts";
import { carefulProfile } from "./careful.ts";
import type { ModelFacts } from "./facts.ts";
import type { FileProblem, FileSource, ProfileFiles } from "./files.ts";

export type ProfileSource = FileSource | "measured" | "careful";

export interface ProfileChoice {
  readonly profile: ModelProfile;
  readonly source: ProfileSource;
  /** What the person should know: a file that was not used, or a profile that nearly fits. */
  readonly notes: readonly string[];
  readonly problems: readonly FileProblem[];
}

export interface Known {
  readonly owner: ProfileFiles;
  readonly project: ProfileFiles;
  /** The rows of the kernel. */
  readonly stored: readonly ModelProfile[];
}

/** The word of the owner comes first, then what the project says, and then what was measured and has passed the gate. */
export function chooseProfile(facts: ModelFacts, known: Known, nowUtc: string): ProfileChoice {
  const files = [...known.owner.profiles, ...known.project.profiles];
  const problems = [...known.owner.problems, ...known.project.problems];
  const isExact = ({ model_id, model_version }: ModelProfile) =>
    model_id === facts.model_id && model_version === facts.version;
  const file = files.find(({ profile }) => isExact(profile) && profile.status !== "retired");
  const mine = known.stored.filter(isExact);
  const verified = mine.find(({ status }) => status === "verified");
  const notes = notesOn(facts, [...files.map(({ profile }) => profile), ...known.stored]);
  if (file !== undefined)
    return { profile: file.profile, source: file.source, notes: [], problems };
  if (verified !== undefined) return { profile: verified, source: "measured", notes: [], problems };
  if (mine.some(({ status }) => status === "unverified"))
    notes.unshift(`a profile is proposed for ${facts.model_id} and waits for its proof`);
  return { profile: carefulProfile(facts, nowUtc), source: "careful", notes, problems };
}

function notesOn(facts: ModelFacts, others: readonly ModelProfile[]): string[] {
  const alive = others.filter(({ status }) => status !== "retired");
  if (
    alive.some(
      ({ model_id, model_version: v }) => model_id === facts.model_id && v !== facts.version,
    )
  )
    return [`the profile of ${facts.model_id} belongs to another version of it and is not used`];
  const near = alive.find(({ model_id }) => isNear(model_id, facts.model_id));
  return near === undefined
    ? []
    : [
        `there is a profile for ${near.model_id}. ${facts.model_id} is another model, so it is not used`,
      ];
}

/** The same but for case, the marks between words, the form of its letters, or an end such as `:latest`. */
function isNear(one: string, other: string): boolean {
  const [a, b] = [one, other].map((name) =>
    name
      .normalize("NFKC")
      .toLowerCase()
      .replace(/[\s_.:/-]+/gu, ""),
  ) as [string, string];
  return one !== other && a !== "" && b !== "" && (a === b || a.startsWith(b) || b.startsWith(a));
}
