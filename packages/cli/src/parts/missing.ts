/**
 * Parts that are in use by the record and whose files the store has no more (plan §10.4, H12): somebody has taken a folder away, or a disk has
 * lost it. A task goes on without such a part, so whoever looks has to hear of it, and of what brings it back.
 */
import { join } from "node:path";
import { type AnyChange, isDamaged } from "@harness/bff/wire";
import { BRAND, commandLine, type KernelClient, type ProposalPage } from "@harness/protocol";
import { idOf, shortChange } from "../history/about.ts";
import type { Language } from "../history/language.ts";
import { lookAt } from "../look-at.ts";
import { inTheStore } from "../plugins/standing.ts";

type System = Pick<KernelClient, "call">;

export interface MissingPart {
  readonly artifact_id: string;
  /** The first change of it that is in use. Taking it back takes the later ones along and needs no file. A later one would need one. */
  readonly candidate_id: string;
  /** When only the live files are gone: the folder of the version that the store has kept, and where it belongs. */
  readonly kept: { readonly from: string; readonly to: string } | null;
}

export async function missingParts(
  system: System,
  appHome: string,
): Promise<readonly MissingPart[]> {
  const first = new Map<string, string>();
  for await (const one of inUse(system))
    if (!(await isCore(system, one)))
      first.set(isDamaged(one) ? one.artifact_id : one.candidate.artifact_id, idOf(one));
  if (first.size === 0) return [];
  const { live, away } = await inTheStore(system);
  const missing: MissingPart[] = [];
  for (const [artifact_id, candidate_id] of first) {
    if (away.has(artifact_id)) continue;
    const sha256 = live.get(artifact_id);
    const folder = join(appHome, "store", "artifacts", artifact_id);
    const to = join(folder, "live");
    if (sha256 !== undefined && (await lookAt(to)) !== null) continue;
    const from = join(folder, "versions", sha256 ?? "");
    const isKept = sha256 !== undefined && (await lookAt(from)) !== null;
    missing.push({ artifact_id, candidate_id, kept: isKept ? { from, to } : null });
  }
  return missing;
}

/** The changes in use, the newest first. */
async function* inUse(system: System): AsyncGenerator<AnyChange> {
  let cursor: string | null = null;
  do {
    const page: ProposalPage = await system.call("promotion.candidates", {
      ...{ status: "promoted", limit: 100, cursor },
    });
    yield* page.items;
    yield* page.unreadable;
    cursor = page.next_cursor;
  } while (cursor !== null);
}

/** A change of the program's own code is in use in the code, and never in the store. */
async function isCore(system: System, one: AnyChange): Promise<boolean> {
  const { artifact_type } = isDamaged(one)
    ? await system.call("promotion.rollout", { candidate_id: one.candidate_id })
    : one.candidate;
  return artifact_type === "core_code";
}

/** The command that takes the change of it back, as a person types it. */
export const undoMissing = ({ candidate_id }: MissingPart): string =>
  `${BRAND.command} undo ${shortChange(candidate_id)}`;
/**
 * The command that brings the kept version back, as a person types it. A kept file is only for reading and a live one is not, and for the kernel
 * another mode is another file: so the modes are kept, whatever the shell gives a new file, and the right to write is added.
 */
export const copyKept = ({ kept }: MissingPart): string | null =>
  kept === null
    ? null
    : `cp -Rp ${commandLine([kept.from, kept.to])} && chmod -R u+w ${commandLine([kept.to])}`;

const EN = {
  is: (id: string) => `${id} is in use, and its files in the store are gone`,
  without: "so this task goes without it",
  bring: (command: string) => `The store has kept them. Bring them back: ${command}`,
  undo: (command: string) =>
    `Put its folder back from a copy that you have, or take the change back: ${command}`,
  look: (command: string) => `What brings it back: ${command}`,
};
const EL: typeof EN = {
  is: (id) => `Το ${id} είναι σε χρήση, αλλά τα αρχεία του στην αποθήκη έχουν χαθεί`,
  without: "οπότε αυτή η εργασία συνεχίζει χωρίς αυτό",
  bring: (command) => `Η αποθήκη έχει κρατήσει αντίγραφο. Φέρε τα πίσω: ${command}`,
  undo: (command) =>
    `Βάλε πίσω τον φάκελό του από δικό σου αντίγραφο, ή αναίρεσε την αλλαγή: ${command}`,
  look: (command) => `Πώς επιστρέφει: ${command}`,
};
const WORDS: Readonly<Record<Language, typeof EN>> = { en: EN, el: EL };

export const missingIs = (one: MissingPart, language: Language): string =>
  WORDS[language].is(one.artifact_id);
export function missingWay(one: MissingPart, language: Language): string {
  const copy = copyKept(one);
  return copy === null ? WORDS[language].undo(undoMissing(one)) : WORDS[language].bring(copy);
}
/** What is gone and what brings it back, for whoever looks at the parts. */
export const missingText = (one: MissingPart, language: Language): string =>
  `${missingIs(one, language)}. ${missingWay(one, language)}`;
/** The line of a task: it goes on, so it only says where the way back stands. */
export function missingInTask(missing: readonly MissingPart[], language: Language): string {
  const words = WORDS[language];
  const ids = missing.map(({ artifact_id }) => artifact_id).join(", ");
  return `${words.is(ids)}, ${words.without}. ${words.look(`${BRAND.command} doctor`)}`;
}
