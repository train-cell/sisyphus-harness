/**
 * A plugin folder as the SDK reads it: its manifest, its files with their checksums, its ring and its version digest. A source folder
 * is read as it is and its `files` are derived from the folder, so no one writes a checksum by hand. A package folder is a source
 * folder that was packed: its manifest and checksums must still match its files, or it is refused.
 */
import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { type ContractTypes, canonicalSha256, decode, parseStrict } from "@harness/protocol";
import { OrganError } from "./errors.ts";
import { type PluginFile, readFolder } from "./files.ts";
import { ORGAN_KINDS, PERMISSION_NAMES, type PermissionName } from "./kinds.ts";
import { checkKindRing, checkScopes } from "./policy.ts";
import { checkDeclaredRing, effectiveRing, type RingResult, SCRIPT_EXTENSIONS } from "./ring.ts";
import { decodeText, findingsOf, refuseFindings, scanBytes } from "./scan.ts";

export type OrganManifest = ContractTypes["OrganManifest"];
export type ArtifactFile = OrganManifest["files"][number];

/** Largest manifest that is read, in bytes. A manifest is a small text, so a large one is refused before it is parsed. */
const MAX_MANIFEST_BYTES = 256 * 1024;

export interface Plugin {
  readonly folder: string;
  readonly manifest: OrganManifest;
  /** The content of the plugin, sorted by path. The SDK files are not in it. */
  readonly files: readonly PluginFile[];
  /** The ring that the content and the rights of the plugin need. The manifest states a ring at least this strict. */
  readonly ring: RingResult;
  /** The version digest, the same one the kernel computes for the same files. */
  readonly digest: string;
}

/** The entry of the list of files, as the manifest and the kernel write it. */
export function toArtifactFile(file: PluginFile): ArtifactFile {
  return {
    path: file.path,
    sha256: file.sha256,
    bytes: file.bytes.length,
    executable: file.executable,
  };
}

/** Canonical SHA-256 of the file list sorted by path: the kernel's `version_digest`. */
export function versionDigest(files: readonly PluginFile[]): string {
  return canonicalSha256(files.map(toArtifactFile));
}

function parseManifest(text: string): Record<string, unknown> {
  refuseFindings(scanBytes("organ.json", new TextEncoder().encode(text)));
  let value: unknown;
  try {
    value = parseStrict(text, MAX_MANIFEST_BYTES);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "the text is not JSON";
    throw new OrganError("ERR_MANIFEST", `organ.json is not a strict JSON object: ${reason}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OrganError("ERR_MANIFEST", "organ.json must be one JSON object");
  }
  return value as Record<string, unknown>;
}

/** Rights come only from the manifest's list, never from the text of a file. An unknown name is refused, not ignored. */
function checkRightNames(value: Record<string, unknown>): void {
  const grants = Array.isArray(value.permissions) ? value.permissions : [];
  for (const grant of grants) {
    const name =
      typeof grant === "object" && grant !== null
        ? (grant as { permission?: unknown }).permission
        : undefined;
    if (typeof name !== "string" || !PERMISSION_NAMES.includes(name as PermissionName)) {
      throw new OrganError(
        "ERR_RIGHT_UNKNOWN",
        `the right ${JSON.stringify(name)} is not one that the harness knows`,
      );
    }
  }
}

function typed(value: Record<string, unknown>): OrganManifest {
  checkRightNames(value);
  if (typeof value.kind === "string" && !ORGAN_KINDS.includes(value.kind as never)) {
    throw new OrganError(
      "ERR_KIND",
      `the kind ${JSON.stringify(value.kind)} is not one of the eight kinds`,
    );
  }
  try {
    return decode("OrganManifest", value);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "the manifest does not match its type";
    throw new OrganError("ERR_MANIFEST", `organ.json does not match the organ type: ${reason}`);
  }
}

function assemble(
  folder: string,
  files: readonly PluginFile[],
  value: Record<string, unknown>,
): Plugin {
  refuseFindings(findingsOf(files));
  const manifest = typed({ ...value, files: files.map(toArtifactFile) });
  const permissions = manifest.permissions.map((grant) => grant.permission);
  // The programs of the plugin are the only things that a process_exec scope may name.
  const programs = files
    .map((file) => file.path)
    .filter((path) => SCRIPT_EXTENSIONS.includes(path.slice(path.lastIndexOf(".") + 1)));
  checkScopes(manifest.permissions, programs);
  checkKindRing(manifest.kind, manifest.ring);
  const ring = effectiveRing(manifest.kind, files, permissions);
  checkDeclaredRing(manifest.ring, ring.ring);
  return { folder, manifest, files, ring, digest: versionDigest(files) };
}

/** Reads a source folder. Its files are derived from the folder; a `files` list in organ.json is replaced. */
export function loadSource(folder: string): Plugin {
  const value = parseManifest(readText(join(folder, "organ.json")));
  return assemble(folder, readFolder(folder), value);
}

function readText(path: string): string {
  if (!existsSync(path)) throw new OrganError("ERR_MANIFEST", `there is no ${path}`);
  return decodeText(path, readFileSync(path));
}

/** Reads a package folder and checks that its manifest and its checksums still match its files. */
export function loadPackage(folder: string): Plugin {
  const value = parseManifest(readText(join(folder, "organ.json")));
  const files = readFolder(folder);
  const plugin = assemble(folder, files, value);
  const listed = Array.isArray(value.files) ? value.files : [];
  if (canonicalSha256(listed) !== canonicalSha256(plugin.manifest.files)) {
    throw new OrganError(
      "ERR_PACKAGE_DRIFT",
      "the files of organ.json are not the files of the folder",
    );
  }
  const sums = parseManifest(readText(join(folder, "checksums.json")));
  if (sums.version_sha256 !== plugin.digest) {
    throw new OrganError(
      "ERR_DIGEST",
      "checksums.json does not name the version digest of the files",
    );
  }
  return plugin;
}

/**
 * Builds a package folder: the content is copied with its modes, organ.json gets the files, and checksums.json names the version
 * digest. The destination must not exist, so a package is never written over another one.
 */
export function packFolder(source: string, destination: string): Plugin {
  if (existsSync(destination)) {
    throw new OrganError(
      "ERR_PACKAGE_EXISTS",
      "the package folder already exists, and it is not written over",
    );
  }
  const plugin = loadSource(source);
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  for (const file of plugin.files) {
    const target = join(destination, file.path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    copyFileSync(join(source, file.path), target);
    chmodSync(target, file.executable ? 0o755 : 0o644);
  }
  writeFileSync(join(destination, "organ.json"), `${JSON.stringify(plugin.manifest, null, 2)}\n`);
  writeFileSync(
    join(destination, "checksums.json"),
    `${JSON.stringify({ version_sha256: plugin.digest, files: plugin.manifest.files }, null, 2)}\n`,
  );
  return loadPackage(destination);
}
