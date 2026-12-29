/**
 * A version of a plugin as the store takes it, for `plugin try` and `plugin add` alike: the bytes that the kit has judged, with the manifest that
 * it has read. Nothing is read from the folder of the person a second time, so what lies there later cannot come into the store with this yes.
 */
import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  checkPlugin,
  kernelKindOf,
  type OrganManifest,
  type PermissionName,
  type Plugin,
} from "@harness/organ-sdk";
import { canonicalSha256, type KernelClient, type MethodParams } from "@harness/protocol";
import type { Invocation } from "../command.ts";
import { neededKernel } from "../kernel.ts";
import { isNameOfOurs } from "../parts/in-use.ts";
import { ROOT } from "../trials/python.ts";

type Manifest = MethodParams["store.stage_candidate"]["manifest"];

/** The files of a version of a plugin, as the store takes them: each with its digest and its size, none of them executable. */
export interface StoredFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly sha256: string;
}

export interface StoredVersion {
  readonly files: readonly StoredFile[];
  readonly manifest: Manifest;
}

export function storedVersion(plugin: Plugin, origin: Manifest["origin"]): StoredVersion {
  const organ = Buffer.from(`${JSON.stringify(plugin.manifest, null, 2)}\n`);
  const { organ_id: artifact_id, ring, version } = plugin.manifest;
  const about = { artifact_id, kind: kernelKindOf(plugin), ring, version, origin };
  return versionOf([...plugin.files, { path: "organ.json", bytes: organ }], about);
}

/** These files as they are, and what the store is to know about them. */
export function versionOf(
  given: readonly { readonly path: string; readonly bytes: Uint8Array }[],
  { artifact_id, kind, ring, version, origin }: Omit<Manifest, "files" | "sha256">,
): StoredVersion {
  // Sorted by path, as the kernel sorts the list that its digest is taken over.
  const files = given
    .map(({ path, bytes }) => ({
      path,
      bytes,
      sha256: createHash("sha256").update(bytes).digest("hex"),
    }))
    .sort((a, b) => (a.path < b.path ? -1 : 1));
  const listed = files.map(({ path, sha256, bytes }) => ({
    path,
    sha256,
    bytes: bytes.length,
    executable: false,
  }));
  const sha256 = canonicalSha256(listed);
  return { files, manifest: { artifact_id, kind, ring, version, sha256, origin, files: listed } };
}

/** Whether a plugin with this ID would get the place of a part that the harness writes for itself, or of a skill that comes with it. */
export const isKeptName = (organ_id: string): boolean =>
  isNameOfOurs(organ_id) ||
  (organ_id.startsWith("skill.") &&
    isFolder(join(ROOT, "defaults", "skills", organ_id.slice("skill.".length))));

/** The rights that the owner gives with `--rights a,b`, or all that the plugin declares. A name that it does not declare is refused by the kit. */
export function rightsAsked(given: unknown, { permissions }: OrganManifest): PermissionName[] {
  const names =
    typeof given === "string"
      ? given.split(",").map((name) => name.trim())
      : permissions.map(({ permission }) => permission);
  return [...new Set(names)].filter((name) => name !== "") as PermissionName[];
}

/** Puts it into the store as a candidate. Nobody has proposed it then, and nothing uses it. */
export async function stage(
  system: Pick<KernelClient, "call">,
  appHome: string,
  { files, manifest }: StoredVersion,
): Promise<void> {
  const candidates = join(appHome, "candidates");
  // A name of its own: the engine may be writing a candidate of the same part at this moment.
  const candidate = `plugin-${randomUUID()}`;
  const folder = join(candidates, candidate);
  try {
    writeTree(folder, files);
    await system.call("store.stage_candidate", { candidate, manifest });
  } finally {
    rmSync(folder, { recursive: true, force: true });
    removeIfEmpty(candidates);
  }
}

/**
 * The kit's check, in a scratch folder that is gone when it returns. The kit gets the kernel that this command finds, and not the one that the
 * process environment names: it would be another one, or none.
 */
export async function checkWithKit({ io }: Invocation, plugin: Plugin) {
  const binary = neededKernel(io.env);
  // Short on purpose: the socket of the kit's kernel lies in this folder, and the system allows about 100 bytes for the whole path.
  const scratch = realpathSync(mkdtempSync(join(tmpdir(), "kit-")));
  return checkPlugin(plugin, { scratch, kernelBinary: binary }).finally(() =>
    rmSync(scratch, { recursive: true, force: true }),
  );
}

/** A folder that a command made, and that nothing else is in, goes away with it: it leaves nothing in the home when it ends. */
export function removeIfEmpty(folder: string): void {
  try {
    rmdirSync(folder);
  } catch {
    // intentionally ignored: something else is in it, or it is not there
  }
}

export function isFolder(path: string): boolean {
  try {
    return statSync(path).isDirectory();
  } catch {
    // intentionally ignored: a path that cannot be read is not a folder that a person can give
    return false;
  }
}

export function writeTree(root: string, files: readonly StoredFile[]): void {
  rmSync(root, { recursive: true, force: true });
  for (const { path, bytes } of files) {
    const target = join(root, path);
    mkdirSync(join(target, ".."), { recursive: true });
    writeFileSync(target, bytes, { mode: 0o644 });
  }
}
