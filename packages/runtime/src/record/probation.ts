/**
 * The draft goes on probation as every other skill does: as a candidate in the store of the kernel. It waits there until the
 * promotion gate has decided, and no AI sees it before. Nothing here can put it into use.
 */
import { createHash } from "node:crypto";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { type ContractTypes, canonicalSha256, type KernelClient } from "@harness/protocol";
import type { Draft } from "./draft.ts";
import { SHOWN } from "./edit.ts";
import { plain } from "./words.ts";

type Manifest = ContractTypes["ArtifactManifest"];

export interface Candidate {
  readonly artifact_id: string;
  readonly version: string;
  readonly sha256: string;
  /** False when the skill that is in use says exactly the same. Then nothing was stored. */
  readonly is_new: boolean;
}

export interface Probation {
  stage(draft: Draft, text: string): Promise<Candidate>;
}

const FILE = "SKILL.md";

/** What is shown again under the same title is a new version of the same skill, and no second one. */
export const artifactIdOf = (draft: Draft): string =>
  draft.replaces ?? `${SHOWN}${canonicalSha256({ title: plain(draft.title ?? "") }).slice(0, 16)}`;

export class KernelProbation implements Probation {
  readonly #system: KernelClient;
  readonly #appHome: string;

  constructor(system: KernelClient, appHome: string) {
    this.#system = system;
    this.#appHome = appHome;
  }

  async stage(draft: Draft, text: string): Promise<Candidate> {
    const bytes = Buffer.from(text, "utf8");
    const digest = createHash("sha256").update(bytes).digest("hex");
    const files = [{ path: FILE, sha256: digest, bytes: bytes.length, executable: false }];
    const sha256 = canonicalSha256(files);
    const artifact_id = artifactIdOf(draft);
    const live = await this.#live(artifact_id);
    if (live?.sha256 === sha256) {
      return { artifact_id, version: live.version, sha256, is_new: false };
    }
    const manifest: Manifest = {
      artifact_id,
      kind: "skill",
      // Text only. The store looks at the files and refuses a ring that is too low for them.
      ring: "ring_2a",
      version: live === null ? "1.0.0" : nextVersion(live.version),
      sha256,
      // The harness wrote it, also when a person showed it. So the switches of the owner count.
      origin: { kind: "harness", reference: `shown once in ${draft.recording_id}` },
      ...(live === null ? {} : { previous_version: live.version, previous_sha256: live.sha256 }),
      files,
    };
    // The folder and the command have the name of the content. A second call after a crash does the same thing again.
    const candidate = `shown-${canonicalSha256(manifest).slice(0, 32)}`;
    const folder = join(this.#appHome, "candidates", candidate);
    await rm(folder, { recursive: true, force: true });
    try {
      await mkdir(folder, { recursive: true, mode: 0o700 });
      await writeFile(join(folder, FILE), bytes, { flag: "wx", mode: 0o600 });
      await this.#system.call("store.stage_candidate", {
        candidate,
        manifest,
        command_id: candidate,
      });
      return { artifact_id, version: manifest.version, sha256, is_new: true };
    } finally {
      await rm(folder, { recursive: true, force: true });
    }
  }

  async #live(artifactId: string): Promise<Manifest | null> {
    let cursor: string | null = null;
    do {
      const page: {
        items: { artifact_id: string; current_sha256: string | null }[];
        next_cursor: string | null;
      } = await this.#system.call("store.list_artifacts", { limit: 200, cursor });
      const found = page.items.find((item) => item.artifact_id === artifactId);
      if (found !== undefined) {
        if (found.current_sha256 === null) return null;
        const ref = { artifact_id: artifactId, sha256: found.current_sha256 };
        return await this.#system.call("store.get_manifest", ref);
      }
      cursor = page.next_cursor;
    } while (cursor !== null);
    return null;
  }
}

/** A text that was shown again is no break and no mere repair. */
function nextVersion(version: string): string {
  const [major = 1, minor = 0] = (version.split("-")[0] ?? "").split(".").map(Number);
  return `${major}.${minor + 1}.0`;
}
