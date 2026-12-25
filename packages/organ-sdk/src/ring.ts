/**
 * The ring of a plugin's content (H3, Appendix B, decision D44). Ring 2A is only for text that the harness reads as data: UTF-8 without a
 * zero byte, with one of the data endings below. Any other file is at least Ring 2B, because nobody can say what it does. Some files are
 * programs whatever their bytes are: host code is Ring 1, and a script, a file with the executable bit, a file with a shebang or an
 * archive is Ring 2B. The harness starts a command from a JSON file only when that file is a hook, so only `hook.json` counts as a
 * program. The kernel has the same rule, and `evals/contracts/rings.json` is the table of cases that both have to pass.
 */
import { OrganError } from "./errors.ts";
import {
  KIND_FLOOR,
  type OrganKind,
  type OrganRing,
  type PermissionName,
  RIGHT_RAISES,
  RING_RANK,
} from "./kinds.ts";

export interface RingFile {
  readonly path: string;
  readonly bytes: Uint8Array;
  readonly executable: boolean;
}

export type RingRule =
  | "kind"
  | "host_code"
  | "executable_bit"
  | "shebang"
  | "script_extension"
  | "archive"
  | "hook_command"
  | "not_data"
  | "right";

export interface RingReason {
  readonly path: string;
  readonly rule: RingRule;
  readonly ring: OrganRing;
}

export interface RingResult {
  readonly ring: OrganRing;
  /** Every rule that raised the ring, the strictest first. Empty reasons mean the kind floor alone. */
  readonly reasons: readonly RingReason[];
}

/** Extensions of host code: a new file of this kind is always Ring 1. The kernel keeps the same list. */
export const HOST_EXTENSIONS: readonly string[] = [
  "rs",
  "c",
  "cc",
  "cpp",
  "h",
  "hpp",
  "go",
  "swift",
  "java",
  "kt",
  "zig",
];

/** Extensions of scripts. Each of them is started by an interpreter, so each is Ring 2B. */
export const SCRIPT_EXTENSIONS: readonly string[] = [
  "sh",
  "bash",
  "zsh",
  "py",
  "rb",
  "pl",
  "js",
  "mjs",
  "cjs",
  "ts",
  "ps1",
  "command",
];

/** The only endings of Ring 2A: text that the harness reads as data. Everything else is at least Ring 2B. */
export const DATA_EXTENSIONS: readonly string[] = ["md", "json", "toml", "yaml", "yml", "txt"];

/** Files without an ending that every imported plugin has to bring along. Nobody starts them, and they are text. */
const LEGAL_NAMES: readonly string[] = ["LICENSE", "NOTICE"];

const HOOK_FILE = "hook.json";

const ARCHIVE_EXTENSIONS: readonly string[] = ["zip", "tar", "gz", "tgz", "7z", "rar", "xz", "bz2"];

/** Heads of archive formats: zip, gzip, 7z, rar, xz. The tar head is at byte 257, handled apart. */
const MAGIC: readonly Uint8Array[] = [
  Uint8Array.of(0x50, 0x4b, 0x03, 0x04),
  Uint8Array.of(0x1f, 0x8b),
  Uint8Array.of(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c),
  Uint8Array.of(0x52, 0x61, 0x72, 0x21),
  Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00),
];
const TAR_MAGIC = Uint8Array.of(0x75, 0x73, 0x74, 0x61, 0x72);
const NO_RAISE: OrganRing = "ring_2a";

const nameOf = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

/** The manifest of a hook names the command that the harness starts at an event. The disk of a Mac does not tell capital letters apart. */
export const isHookFile = (path: string): boolean => nameOf(path).toLowerCase() === HOOK_FILE;

const extensionOf = (path: string): string | null => {
  const name = nameOf(path);
  const dot = name.lastIndexOf(".");
  return dot === -1 ? null : name.slice(dot + 1).toLowerCase();
};

const startsWith = (bytes: Uint8Array, head: Uint8Array, at = 0): boolean =>
  bytes.length >= at + head.length && head.every((value, index) => bytes[at + index] === value);

/** True for bytes that are UTF-8 text without a NUL byte. This is the only content that can be Ring 2A. */
export function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return true;
  } catch {
    // intentionally ignored: bytes that are not UTF-8 are not text, and the caller decides what that means
    return false;
  }
}

function isArchive(bytes: Uint8Array): boolean {
  return MAGIC.some((head) => startsWith(bytes, head)) || startsWith(bytes, TAR_MAGIC, 257);
}

function contentRules(file: RingFile): RingReason[] {
  const found: RingReason[] = [];
  const add = (rule: RingRule, ring: OrganRing) => found.push({ path: file.path, rule, ring });
  const extension = extensionOf(file.path);
  if (extension !== null && HOST_EXTENSIONS.includes(extension)) add("host_code", "ring_1");
  if (file.executable) add("executable_bit", "ring_2b");
  if (startsWith(file.bytes, Uint8Array.of(0x23, 0x21))) add("shebang", "ring_2b");
  if (extension !== null && SCRIPT_EXTENSIONS.includes(extension))
    add("script_extension", "ring_2b");
  if ((extension !== null && ARCHIVE_EXTENSIONS.includes(extension)) || isArchive(file.bytes))
    add("archive", "ring_2b");
  const hasDataName =
    LEGAL_NAMES.includes(nameOf(file.path)) ||
    (extension !== null && DATA_EXTENSIONS.includes(extension));
  if (!hasDataName || !isText(file.bytes)) add("not_data", "ring_2b");
  if (isHookFile(file.path)) add("hook_command", "ring_2b");
  return found;
}

/** The strictest ring of a list of reasons. Without a reason it is the least ring there is. */
function strictest(reasons: readonly RingReason[]): OrganRing {
  return reasons.reduce<OrganRing>(
    (ring, reason) => (RING_RANK[reason.ring] > RING_RANK[ring] ? reason.ring : ring),
    NO_RAISE,
  );
}

/**
 * The ring that the content of a plugin can justify, without its rights. This is what the kernel computes from the same files,
 * so the test that compares the two uses this function.
 */
export function contentRing(kind: OrganKind, files: readonly RingFile[]): RingResult {
  const reasons = files.flatMap(contentRules).sort((a, b) => RING_RANK[b.ring] - RING_RANK[a.ring]);
  const floor = KIND_FLOOR[kind];
  const kindReasons: RingReason[] =
    floor === NO_RAISE ? [] : [{ path: "(kind)", rule: "kind", ring: floor }];
  const all = [...kindReasons, ...reasons].sort((a, b) => RING_RANK[b.ring] - RING_RANK[a.ring]);
  return { ring: strictest(all), reasons: all };
}

/** The ring of a plugin: its content and kind, and every right that can act outside its own inputs. */
export function effectiveRing(
  kind: OrganKind,
  files: readonly RingFile[],
  permissions: readonly PermissionName[],
): RingResult {
  const content = contentRing(kind, files);
  const rights: RingReason[] = permissions
    .filter((name) => RIGHT_RAISES[name])
    .map((name) => ({ path: `(right ${name})`, rule: "right", ring: "ring_2b" }));
  const all = [...content.reasons, ...rights].sort((a, b) => RING_RANK[b.ring] - RING_RANK[a.ring]);
  return { ring: strictest(all), reasons: all };
}

/** A declared ring below the effective one is refused, and the message names both. A stricter declared ring is accepted. */
export function checkDeclaredRing(declared: OrganRing, effective: OrganRing): void {
  if (RING_RANK[declared] < RING_RANK[effective]) {
    throw new OrganError(
      "ERR_RING_TOO_LOW",
      `the manifest states ${declared}, but its content and rights need ${effective}`,
    );
  }
}
