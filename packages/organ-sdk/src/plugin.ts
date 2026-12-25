/**
 * A plugin folder as the SDK reads it: its manifest, its files with their checksums, its ring and its version digest. A source folder
 * is read as it is and its `files` are derived from the folder, so no one writes a checksum by hand. A package folder is a source
 * folder that was packed: its manifest and checksums must still match its files, or it is refused.
 */
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  type ContractTypes,
  canonicalSha256,
  decode,
  PROTOCOL_VERSION,
  type ProtocolVersion,
  parseStrict,
} from "@harness/protocol";
import { OrganError } from "./errors.ts";
import {
  CHECKSUMS_FILE,
  MANIFEST_FILE,
  type PluginFile,
  readFolder,
  readOwn,
  sha256Of,
} from "./files.ts";
import { ORGAN_KINDS, PERMISSION_NAMES, type PermissionName } from "./kinds.ts";
import { checkKindRing, checkScopes } from "./policy.ts";
import { checkDeclaredRing, effectiveRing, type RingResult, SCRIPT_EXTENSIONS } from "./ring.ts";
import { findingsOf, refuseFindings, scanBytes } from "./scan.ts";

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
  /** The digest of the content: the one that the kernel computes for the same files. The manifest is not in it. */
  readonly digest: string;
  /** The digest of everything that the plugin says and holds: its manifest with its rights, and the digest of each file. */
  readonly pin: string;
  /** The digest of organ.json as it lies in the folder. */
  readonly manifestSha256: string;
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

/** One of the two files of the SDK, as a JSON object. It is scanned like the content. */
function readObject(
  folder: string,
  name: string,
): { value: Record<string, unknown>; text: string } {
  const text = readOwn(folder, name);
  if (text === null) throw new OrganError("ERR_MANIFEST", `there is no ${name}`);
  refuseFindings(scanBytes(name, new TextEncoder().encode(text)));
  let value: unknown;
  try {
    value = parseStrict(text, MAX_MANIFEST_BYTES);
  } catch (error) {
    const reason = error instanceof Error ? error.message : "the text is not JSON";
    throw new OrganError("ERR_MANIFEST", `${name} is not a strict JSON object: ${reason}`);
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new OrganError("ERR_MANIFEST", `${name} must be one JSON object`);
  }
  return { value: value as Record<string, unknown>, text };
}

const isAfter = (a: ProtocolVersion, b: ProtocolVersion): boolean =>
  a.major === b.major ? a.minor > b.minor : a.major > b.major;

/** Refuses a plugin that was not written for the protocol of this harness. */
function checkCompatible({ protocol_min, protocol_max }: OrganManifest["compatibility"]): void {
  const text = ({ major, minor }: ProtocolVersion) => `${major}.${minor}`;
  if (isAfter(protocol_min, PROTOCOL_VERSION) || isAfter(PROTOCOL_VERSION, protocol_max))
    throw new OrganError(
      "ERR_COMPATIBILITY",
      `the plugin is for the protocol ${text(protocol_min)} to ${text(protocol_max)}, and this harness speaks ${text(PROTOCOL_VERSION)}`,
    );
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

function assemble(folder: string, value: Record<string, unknown>, text: string): Plugin {
  const files = readFolder(folder);
  refuseFindings(findingsOf(files));
  const manifest = typed({ ...value, files: files.map(toArtifactFile) });
  checkCompatible(manifest.compatibility);
  const permissions = manifest.permissions.map((grant) => grant.permission);
  // The programs of the plugin are the only things that a process_exec scope may name.
  const programs = files
    .map((file) => file.path)
    .filter((path) => SCRIPT_EXTENSIONS.includes(path.slice(path.lastIndexOf(".") + 1)));
  checkScopes(manifest.permissions, programs);
  checkKindRing(manifest.kind, manifest.ring);
  const ring = effectiveRing(manifest.kind, files, permissions);
  checkDeclaredRing(manifest.ring, ring.ring);
  return {
    folder,
    manifest,
    files,
    ring,
    digest: versionDigest(files),
    pin: canonicalSha256(manifest),
    manifestSha256: sha256Of(new TextEncoder().encode(text)),
  };
}

/** Reads a source folder. Its files are derived from the folder; a `files` list in organ.json is replaced. */
export function loadSource(folder: string): Plugin {
  const { value, text } = readObject(folder, MANIFEST_FILE);
  // Checksums that lie in the folder count for nothing here, and nobody may hide anything in them.
  const sums = readOwn(folder, CHECKSUMS_FILE);
  if (sums !== null) refuseFindings(scanBytes(CHECKSUMS_FILE, new TextEncoder().encode(sums)));
  return assemble(folder, value, text);
}

/** Reads a package folder and checks that its manifest and its checksums still match its files. */
export function loadPackage(folder: string): Plugin {
  const { value, text } = readObject(folder, MANIFEST_FILE);
  const plugin = assemble(folder, value, text);
  const listed = Array.isArray(value.files) ? value.files : [];
  if (canonicalSha256(listed) !== canonicalSha256(plugin.manifest.files)) {
    throw new OrganError(
      "ERR_PACKAGE_DRIFT",
      "the files of organ.json are not the files of the folder",
    );
  }
  const { value: sums } = readObject(folder, CHECKSUMS_FILE);
  if (sums.version_sha256 !== plugin.digest || sums.plugin_sha256 !== plugin.pin) {
    throw new OrganError(
      "ERR_DIGEST",
      "checksums.json does not name the digests of the files and of organ.json",
    );
  }
  return plugin;
}

/**
 * Writes the plugin as it was read into a new folder: the bytes that were digested, and not the files that lie in its folder now. `other`
 * gives files another text, and null leaves one out.
 */
export function layOut(
  plugin: Plugin,
  destination: string,
  other: Readonly<Record<string, string | null>> = {},
): void {
  mkdirSync(destination, { recursive: true, mode: 0o755 });
  for (const { path, bytes, executable } of plugin.files) {
    const body = other[path] === undefined ? bytes : other[path];
    if (body === null) continue;
    const target = join(destination, path);
    mkdirSync(dirname(target), { recursive: true, mode: 0o755 });
    writeFileSync(target, body, { mode: executable ? 0o755 : 0o644 });
  }
  const manifest = `${JSON.stringify(plugin.manifest, null, 2)}\n`;
  writeFileSync(join(destination, MANIFEST_FILE), manifest);
}

/**
 * Builds a package folder: the content with its modes, organ.json with the list of the files, and checksums.json with both digests. The
 * destination must not exist, so a package is never written over another one.
 */
export function packFolder(source: string, destination: string): Plugin {
  return packPlugin(loadSource(source), destination);
}

export function packPlugin(plugin: Plugin, destination: string): Plugin {
  if (existsSync(destination)) {
    throw new OrganError(
      "ERR_PACKAGE_EXISTS",
      "the package folder already exists, and it is not written over",
    );
  }
  layOut(plugin, destination);
  const { digest: version_sha256, pin: plugin_sha256, manifest } = plugin;
  writeFileSync(
    join(destination, CHECKSUMS_FILE),
    `${JSON.stringify({ version_sha256, plugin_sha256, files: manifest.files }, null, 2)}\n`,
  );
  return loadPackage(destination);
}
