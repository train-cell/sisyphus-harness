/** Plugin folders on the disk of the test, removed when the test ends. Nothing here is a stand-in for our own code. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

const made: string[] = [];

/** A new empty folder for one test. */
export function newFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "organ-sdk-")));
  made.push(folder);
  return folder;
}

/** A short scratch folder for the kit: the kernel's socket lives inside it, and the system limits that path. */
export function shortScratch(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "s-")));
  made.push(folder);
  return folder;
}

export function removeFolders(): void {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
}

/** A valid manifest for a skill with one hook text. Tests change one member at a time. */
export const BASE_MANIFEST = {
  organ_id: "demo-skill",
  owner: "owner",
  purpose: "Δείχνει πώς γράφεται μια οδηγία για τον βοηθό",
  kind: "skill_hook",
  ring: "ring_2a",
  version: "0.1.0",
  permissions: [],
  prompt_cost_tokens: 40,
  flags: [],
  compatibility: { protocol_min: { major: 1, minor: 0 }, protocol_max: { major: 1, minor: 3 } },
  inputs: [],
  outputs: [],
  tests: [{ test_id: "t-1", description: "Ελέγχει το κείμενο", command: ["node", "check.mjs"] }],
  uninstall: ["Διαγραφή του φακέλου της οδηγίας"],
  files: [],
} as const;

export type Manifest = Record<string, unknown>;

/** Writes a plugin folder: `organ.json` from the base with `overrides`, and each file. `undefined` takes a member out. */
export function writePlugin(
  folder: string,
  files: Record<string, string | Uint8Array> = { "SKILL.md": "# Οδηγία\n\nΓράφε σύντομα.\n" },
  overrides: Record<string, unknown> = {},
): string {
  const manifest: Manifest = { ...BASE_MANIFEST, ...overrides };
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete manifest[key];
  }
  writeFile(folder, "organ.json", `${JSON.stringify(manifest, null, 2)}\n`);
  for (const [path, body] of Object.entries(files)) {
    writeFile(folder, path, body, path.endsWith(".sh") || path === "run");
  }
  return folder;
}

/** Writes one file below `folder`, creating its folders. */
export function writeFile(
  folder: string,
  path: string,
  body: string | Uint8Array,
  executable = false,
): void {
  const place = join(folder, path);
  mkdirSync(dirname(place), { recursive: true });
  writeFileSync(place, body, { mode: executable ? 0o755 : 0o644 });
}
