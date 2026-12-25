/**
 * The ring that the kernel computes for the files of a plugin. The kernel answers only whether a declared ring is enough, so the
 * least ring it accepts is its effective ring: it is refused below that, with `ERR_RING_TOO_LOW`, and accepts at it and above.
 * The files are staged the way any worker stages a candidate, under `candidates/` of the kernel's home.
 */
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { ContractTypes, KernelClient } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import { type ArtifactKind, KERNEL_KIND, type OrganRing } from "./kinds.ts";
import type { Plugin } from "./plugin.ts";
import { toArtifactFile } from "./plugin.ts";
import { HOOK_FILE } from "./ring.ts";

/** Rings from the least strict to the most strict that a manifest may declare. */
const DECLARABLE: readonly OrganRing[] = ["ring_2a", "ring_2b", "ring_1"];

/** The kind under which the kernel stores a plugin. One that brings a hook is a hook, so that its command counts. */
export function kernelKindOf(plugin: Plugin): ArtifactKind {
  const bringsHook = plugin.files.some((file) => file.path.split("/").at(-1) === HOOK_FILE);
  return bringsHook && plugin.manifest.kind === "skill_hook"
    ? "hook"
    : KERNEL_KIND[plugin.manifest.kind];
}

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
  try {
    // The bytes that were digested are the bytes that are written: the folder is not read again, so no file can change in between.
    for (const file of plugin.files) {
      const target = join(folder, file.path);
      mkdirSync(join(target, ".."), { recursive: true });
      writeFileSync(target, file.bytes, { mode: file.executable ? 0o755 : 0o644 });
    }
    for (const [index, declared] of DECLARABLE.entries()) {
      const manifest: ContractTypes["ArtifactManifest"] = {
        artifact_id: `${name}-${index}`,
        kind: kernelKindOf(plugin),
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
  } finally {
    // The candidate is the kit's own copy, so it is removed whatever the answer was.
    rmSync(folder, { recursive: true, force: true });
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
