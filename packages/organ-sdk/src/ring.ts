/**
 * The ring of a plugin is what its content and rights can do (plan §6.1, H3). A script keeps its ring under any name: its first
 * bytes, its executable bit, a fenced script in Markdown, a script tag in HTML, a hook with a command, an evaluated template and an
 * archive all count. Code inside the host is Ring 1. Each rule says what it found, so a refusal can name the file and the rule.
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

/** One file of a plugin as its bytes are. The path is relative, with `/` as the separator. */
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
  | "fenced_script"
  | "html_script"
  | "hook_command"
  | "template_eval"
  | "archive"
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
/** Extensions of scripts. The kernel keeps the same list. */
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
/** Extensions of templates that an engine evaluates. */
const TEMPLATE_EXTENSIONS: readonly string[] = [
  "tmpl",
  "tpl",
  "j2",
  "jinja",
  "jinja2",
  "ejs",
  "hbs",
  "handlebars",
  "mustache",
  "erb",
  "liquid",
  "njk",
];
const ARCHIVE_EXTENSIONS: readonly string[] = [
  "zip",
  "tar",
  "gz",
  "tgz",
  "xz",
  "bz2",
  "7z",
  "rar",
  "jar",
  "whl",
];
/** Info strings of Markdown fences that name a program. A block with one of them is code that is run. */
const SCRIPT_FENCES: ReadonlySet<string> = new Set([
  "sh",
  "bash",
  "zsh",
  "shell",
  "console",
  "python",
  "py",
  "node",
  "js",
  "javascript",
  "ts",
  "typescript",
  "ps1",
  "powershell",
  "ruby",
  "rb",
  "perl",
  "pl",
]);
const MAGIC: readonly Uint8Array[] = [
  Uint8Array.of(0x50, 0x4b, 0x03, 0x04), // zip
  Uint8Array.of(0x1f, 0x8b), // gzip
  Uint8Array.of(0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c), // 7z
  Uint8Array.of(0x52, 0x61, 0x72, 0x21, 0x1a, 0x07), // rar
  Uint8Array.of(0xfd, 0x37, 0x7a, 0x58, 0x5a, 0x00), // xz
];
const TAR_MAGIC = Uint8Array.of(0x75, 0x73, 0x74, 0x61, 0x72); // "ustar", at byte 257
const NO_RAISE: OrganRing = "ring_2a";

const extensionOf = (path: string): string | null => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? null : name.slice(dot + 1).toLowerCase();
};

const startsWith = (bytes: Uint8Array, head: Uint8Array, at = 0): boolean =>
  bytes.length >= at + head.length && head.every((byte, index) => bytes[at + index] === byte);

/** A file is text when its first bytes have no NUL. Binary files are not searched for code. */
export function isText(bytes: Uint8Array): boolean {
  return !bytes.subarray(0, 8000).includes(0);
}

/** Lines of a Markdown fence whose info string names a script, or whose first line is a shebang. */
export function hasFencedScript(text: string): boolean {
  let open: { char: string; size: number; script: boolean; first: boolean } | null = null;
  for (const line of text.split("\n")) {
    const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line);
    if (open === null) {
      if (fence === null) continue;
      const info = (fence[2] ?? "").trim().split(/\s+/)[0]?.toLowerCase() ?? "";
      if (fence[1]?.startsWith("`") === true && (fence[2] ?? "").includes("`")) continue;
      open = {
        char: fence[1]?.[0] ?? "`",
        size: fence[1]?.length ?? 3,
        script: SCRIPT_FENCES.has(info),
        first: true,
      };
      if (open.script) return true;
      continue;
    }
    if (open.first) {
      open.first = false;
      if (line.startsWith("#!")) return true;
    }
    const close = new RegExp(`^ {0,3}${open.char === "`" ? "`" : "~"}{${open.size},}\\s*$`).test(
      line,
    );
    if (close) open = null;
  }
  return false;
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
  if ((extension !== null && ARCHIVE_EXTENSIONS.includes(extension)) || isArchive(file.bytes)) {
    add("archive", "ring_2b");
  }
  if (!isText(file.bytes)) return found;
  const text = new TextDecoder("utf-8").decode(file.bytes);
  if (hasFencedScript(text)) add("fenced_script", "ring_2b");
  if (/<script[\s>]/i.test(text) || /javascript:/i.test(text)) add("html_script", "ring_2b");
  if ((extension !== null && TEMPLATE_EXTENSIONS.includes(extension)) || text.includes("<%")) {
    add("template_eval", "ring_2b");
  }
  if (isHookWithCommand(file.path, text)) add("hook_command", "ring_2b");
  return found;
}

function isArchive(bytes: Uint8Array): boolean {
  return MAGIC.some((head) => startsWith(bytes, head)) || startsWith(bytes, TAR_MAGIC, 257);
}

/** A hook is a JSON file named `hook.json`, or any JSON object with a top-level `command`. Its command is a program. */
function isHookWithCommand(path: string, text: string): boolean {
  const name = path.slice(path.lastIndexOf("/") + 1);
  if (name === "hook.json") return true;
  if (extensionOf(path) !== "json") return false;
  try {
    const value: unknown = JSON.parse(text);
    return (
      typeof value === "object" && value !== null && !Array.isArray(value) && "command" in value
    );
  } catch {
    // intentionally ignored: a JSON file that does not parse has no command that can run
    return false;
  }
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
