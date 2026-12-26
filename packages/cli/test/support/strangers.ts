/** Plugins of somebody else, as folders outside of the home: a copy of a folder with other words, rights or files. */
import { createHash } from "node:crypto";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { loadSource } from "@harness/organ-sdk";
import type { Workshop } from "./workshop.ts";

/** A skill with a hook. It has no tools, so its version says nothing in a run. */
export const TEMPLATE = fileURLToPath(
  new URL("../../../../templates/organs/skill_hook_template", import.meta.url),
);
/** A tool pack with one tool, which gives back its text. */
export const ECHO = fileURLToPath(new URL("../parts/fixtures/echo-pack", import.meta.url));
export const GREEK = { LC_ALL: "", LC_MESSAGES: "", LANG: "el_GR.UTF-8" };

export type Organ = Record<string, unknown>;

export class Strangers {
  readonly #folders: string[] = [];

  /** A copy of `origin` with another ID. `edit` changes its organ.json as whoever wrote it could. */
  folder(origin: string, id: string, edit: (organ: Organ) => void = () => {}): string {
    const folder = mkdtempSync(join(tmpdir(), "stranger-"));
    this.#folders.push(folder);
    cpSync(origin, folder, { recursive: true });
    this.edit(folder, (organ) => {
      organ.organ_id = id;
      edit(organ);
    });
    return folder;
  }

  edit(folder: string, edit: (organ: Organ) => void): void {
    const place = join(folder, "organ.json");
    const organ = JSON.parse(readFileSync(place, "utf8")) as Organ;
    edit(organ);
    // Whoever wants to hide a sign writes its number, and a search through the letters of the file does not find it.
    const hidden = /[\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2060-\u2069]/g;
    const numbered = (sign: string) => `\\u${sign.charCodeAt(0).toString(16).padStart(4, "0")}`;
    writeFileSync(place, `${JSON.stringify(organ, null, 2).replace(hidden, numbered)}\n`);
  }

  /** The program of the plugin is another one: one more line at its end. */
  addLine(folder: string, line: string): void {
    const place = join(folder, "entry.mjs");
    writeFileSync(place, `${readFileSync(place, "utf8")}\n${line}\n`);
  }

  close(): void {
    for (const folder of this.#folders) rmSync(folder, { recursive: true, force: true });
  }
}

/** The changes of this part at the gate, the newest first. */
export async function candidatesOf({ at }: Workshop, artifact_id: string) {
  const { items } = await at.system.call("promotion.candidates", { artifact_id, limit: 100 });
  return items.map(({ candidate, contract }) => ({ ...candidate, contract }));
}

/** The same, each with what the store holds of it: its manifest, and the digest of its organ.json. */
export async function changesOf(shop: Workshop, artifact_id: string) {
  return Promise.all(
    (await candidatesOf(shop, artifact_id)).map(async (candidate) => {
      const sha256 = candidate.candidate_sha256;
      const manifest = await shop.at.system.call("store.get_manifest", { artifact_id, sha256 });
      const organ = manifest.files.find(({ path }) => path === "organ.json");
      return { ...candidate, manifest, organSha256: organ?.sha256 };
    }),
  );
}

/**
 * The digest of the organ.json that the store must hold for this folder with these rights: the kit's own reading of the folder, with only
 * the rights that are allowed. The store holds bytes, not a reading, so the digest is what says which rights it holds.
 */
export function organDigestOf(folder: string, rights: readonly string[]): string {
  const { manifest } = loadSource(folder);
  const permissions = manifest.permissions.filter(({ permission }) => rights.includes(permission));
  return createHash("sha256")
    .update(`${JSON.stringify({ ...manifest, permissions }, null, 2)}\n`)
    .digest("hex");
}

/** Every version of a part that the store holds, whether anybody has proposed it or not. */
export const isInStore = async ({ at }: Workshop, id: string): Promise<boolean> =>
  (await at.system.call("store.list_artifacts", { limit: 200 })).items.some(
    ({ artifact_id }) => artifact_id === id,
  );
