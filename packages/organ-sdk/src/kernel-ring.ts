/**
 * The ring that the kernel computes for the files of a plugin. The kernel answers only whether a declared ring is enough, so the
 * least ring it accepts is its effective ring: it is refused below that, with `ERR_RING_TOO_LOW`, and accepts at it and above.
 * The files are staged the way any worker stages a candidate, under `candidates/` of the kernel's home.
 */
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import { KERNEL_KIND, type OrganRing } from "./kinds.ts";
import type { Plugin } from "./plugin.ts";
import { toArtifactFile } from "./plugin.ts";

/** Rings from the least strict to the most strict that a manifest may declare. */
const DECLARABLE: readonly OrganRing[] = ["ring_2a", "ring_2b", "ring_1"];

export type KernelClientLike = Pick<KernelClient, "call">;

/**
 * Stages the content of `plugin` in the kernel and returns the least ring that the kernel accepts. `name` must be a safe folder name
 * and an artifact ID of the kernel; each probe uses its own ID, so a refusal leaves nothing behind.
 */
export async function kernelRingOf(
  client: KernelClientLike,
  home: string,
  plugin: Plugin,
  name: string,
): Promise<OrganRing> {
  const folder = join(home, "candidates", name);
  rmSync(folder, { recursive: true, force: true });
  for (const file of plugin.files) {
    const target = join(folder, file.path);
    mkdirSync(join(target, ".."), { recursive: true });
    copyFileSync(join(plugin.folder, file.path), target);
  }
  for (const [index, declared] of DECLARABLE.entries()) {
    const manifest: ContractTypes["ArtifactManifest"] = {
      artifact_id: `${name}-${index}`,
      kind: KERNEL_KIND[plugin.manifest.kind],
      ring: declared,
      version: plugin.manifest.version,
      sha256: plugin.digest,
      origin: { kind: "human", reference: "organ-sdk conformance" },
      files: plugin.files.map(toArtifactFile),
    };
    try {
      await client.call("store.stage_candidate", { candidate: name, manifest });
      return declared;
    } catch (error) {
      if (!isRingRefusal(error)) throw error;
    }
  }
  throw new OrganError(
    "ERR_RING_TOO_LOW",
    "the kernel refuses every ring, so it does not accept this content",
  );
}

function isRingRefusal(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    (error as { code?: unknown }).code === "ERR_RING_TOO_LOW"
  );
}
