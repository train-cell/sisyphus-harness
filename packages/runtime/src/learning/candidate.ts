/**
 * Hands a draft to the store of the kernel as a candidate. That is the only thing it can do: a candidate waits until the
 * promotion gate has decided, and nothing here can put a version into use.
 */
import { createHash } from "node:crypto";
import { chmod, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  type ContractTypes,
  canonicalSha256,
  compareCodePoints,
  type KernelClient,
} from "@harness/protocol";
import { codeOf, RuntimeError } from "../errors.ts";
import type { Draft } from "./draft.ts";

type Manifest = ContractTypes["ArtifactManifest"];

/** `reference` is the turn that taught it. */
export function manifestOf(draft: Draft, reference: string, ring: Manifest["ring"]): Manifest {
  const files = [...draft.files]
    .map(([path, bytes]) => ({
      path,
      sha256: createHash("sha256").update(bytes).digest("hex"),
      bytes: bytes.length,
      executable: false,
    }))
    .sort((a, b) => compareCodePoints(a.path, b.path));
  const { live } = draft;
  return {
    artifact_id: draft.artifact_id,
    kind: draft.kind,
    ring,
    version: draft.version,
    sha256: canonicalSha256(files),
    // The harness wrote it, also when a person taught it. So the switches of the owner count.
    origin: { kind: "harness", reference },
    ...(live === null ? {} : { previous_version: live.version, previous_sha256: live.sha256 }),
    files,
  };
}

/** True when the owner lets the harness write such a version. The kernel asks the same again. */
export async function mayWrite(system: KernelClient, isInUse: boolean): Promise<boolean> {
  const status = await system.call("guards.killswitch_status", {});
  return isInUse ? status.evolution_enabled : status.growth_enabled;
}

/** From the ring for text upwards. A skill may bring a script, and then it needs more approval. */
const RINGS = ["ring_2a", "ring_2b", "ring_1"] as const;

/**
 * Stages the draft and returns its digest. The folder and the command have the name of the content, so a second call after
 * a crash does the same thing again and makes no second candidate.
 */
export async function stage(
  system: KernelClient,
  appHome: string,
  draft: Draft,
  reference: string,
  signal: AbortSignal,
): Promise<string> {
  const { files, ...rest } = manifestOf(draft, reference, RINGS[0]);
  const candidate = `learn-${canonicalSha256({ ...rest, files }).slice(0, 32)}`;
  const folder = join(appHome, "candidates", candidate);
  // What a stopped program left there has the same name and is ours.
  await rm(folder, { recursive: true, force: true });
  try {
    for (const [path, bytes] of draft.files) {
      signal.throwIfAborted();
      await mkdir(dirname(join(folder, path)), { recursive: true, mode: 0o700 });
      await writeFile(join(folder, path), bytes, { flag: "wx" });
      await chmod(join(folder, path), 0o600);
    }
    return await inItsRing(async (ring) => {
      signal.throwIfAborted();
      const staged = await system.call("store.stage_candidate", {
        candidate,
        manifest: { ...rest, ring, files },
        command_id: `${candidate}.${ring}`,
      });
      return staged.sha256;
    });
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

/** The store knows which ring the files need, so it is asked and its list is not kept here a second time. */
async function inItsRing(send: (ring: Manifest["ring"]) => Promise<string>): Promise<string> {
  for (const ring of RINGS) {
    try {
      return await send(ring);
    } catch (error) {
      if (codeOf(error) !== "ERR_RING_TOO_LOW" || ring === RINGS.at(-1)) throw error;
    }
  }
  throw new RuntimeError("ERR_INTERNAL", "no ring was tried");
}
