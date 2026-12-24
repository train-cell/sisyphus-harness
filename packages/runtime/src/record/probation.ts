/**
 * The draft goes on probation as every other skill does: as a candidate in the store of the kernel. It waits there until the
 * promotion gate has decided, and no AI sees it before. Nothing here can put it into use.
 */
import { canonicalSha256, type KernelClient } from "@harness/protocol";
import { codeOf, RuntimeError } from "../errors.ts";
import { manifestOf, stage, sweep, type ToStore } from "../learning/candidate.ts";
import { withSection } from "../learning/draft.ts";
import { locked, STORE_LOCK } from "../learning/lock.ts";
import { newestOf } from "../learning/place.ts";
import {
  type Manifest,
  nextVersion,
  type Shelved,
  SKILL_FILE,
  StoreShelf,
} from "../learning/shelf.ts";
import type { Draft } from "./draft.ts";
import { SHOWN } from "./edit.ts";
import { sameName } from "./words.ts";

export interface Candidate {
  readonly artifact_id: string;
  readonly version: string;
  readonly sha256: string;
  /** False when a version of the skill says exactly the same already. Then nothing was stored. */
  readonly is_new: boolean;
}

export interface Probation {
  /**
   * The text as it would be stored. What corrections have added to a skill since it was shown stays in it, and the person has
   * to see that before the yes.
   */
  whole(draft: Draft, text: string): Promise<string>;
  /** Stores this very text, or throws when it is not the whole one any more. */
  stage(draft: Draft, text: string, bare: string): Promise<Candidate>;
}

/** What is shown again under the same title is a new version of the same skill, and no second one. */
export const artifactIdOf = (draft: Draft): string =>
  draft.replaces ??
  `${SHOWN}${canonicalSha256({ title: sameName(draft.title ?? "") }).slice(0, 16)}`;

export class KernelProbation implements Probation {
  readonly #system: KernelClient;
  readonly #appHome: string;
  readonly #shelf: StoreShelf;

  constructor(system: KernelClient, appHome: string) {
    this.#system = system;
    this.#appHome = appHome;
    // Only what the store has is asked here, so there is no project and nobody who chooses skills.
    this.#shelf = new StoreShelf(system, appHome, appHome, null);
  }

  async whole(draft: Draft, text: string): Promise<string> {
    return wholeOf(draft, text, await this.#shelved(draft));
  }

  async stage(draft: Draft, text: string, bare: string): Promise<Candidate> {
    const { signal } = new AbortController();
    // Somebody else may store another version of this skill at the same time, also in another program.
    return locked(this.#system, STORE_LOCK, signal, async () => {
      const shelved = await this.#shelved(draft);
      if (wholeOf(draft, bare, shelved) !== text) {
        throw new RuntimeError(
          "ERR_RECORD_NOT_SEEN",
          "the skill has changed since the person looked",
        );
      }
      const base = shelved === null ? null : newestOf(shelved);
      const live = shelved?.live ?? null;
      const files = new Map([...(base?.files ?? []), [SKILL_FILE, Buffer.from(text, "utf8")]]);
      const next: ToStore = {
        artifact_id: artifactIdOf(draft),
        kind: "skill",
        version: base === null ? "1.0.0" : nextVersion(base.version),
        files,
        live: live?.sha256 == null ? null : { version: live.version, sha256: live.sha256 },
      };
      const reference = `shown once in ${draft.recording_id}`;
      const { artifact_id, sha256 } = manifestOf(next, reference, "ring_2a");
      const known = await this.#known(artifact_id, sha256);
      if (known !== null) return { artifact_id, version: known.version, sha256, is_new: false };
      await sweep(this.#appHome);
      await stage(this.#system, this.#appHome, next, reference, signal);
      return { artifact_id, version: next.version, sha256, is_new: true };
    });
  }

  async #shelved(draft: Draft): Promise<Shelved | null> {
    const found = await this.#shelf.named(artifactIdOf(draft));
    if (found === null && draft.replaces !== null) {
      throw new RuntimeError("ERR_RECORD_EDIT", "there is no such skill to show anew");
    }
    return found;
  }

  /** The version with exactly these files, whether it is in use, waits or was put away. */
  async #known(artifact_id: string, sha256: string): Promise<Manifest | null> {
    try {
      return await this.#system.call("store.get_manifest", { artifact_id, sha256 });
    } catch (error) {
      if (codeOf(error) === "ERR_NOT_FOUND") return null;
      throw error;
    }
  }
}

function wholeOf(draft: Draft, text: string, shelved: Shelved | null): string {
  const lessons = shelved === null ? [] : newestOf(shelved).lessons;
  return lessons.length === 0 ? text : withSection(text, lessons, draft.language);
}
