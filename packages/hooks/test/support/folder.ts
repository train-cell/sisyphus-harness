/** Hooks on the disk and a home of the harness, in a folder that the test removes. */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { approveHook } from "../../src/approvals.ts";
import { readHook } from "../../src/source.ts";

const made: string[] = [];

export function newFolder(): string {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), "hooks-")));
  made.push(folder);
  return folder;
}

export function removeFolders(): void {
  for (const folder of made.splice(0)) rmSync(folder, { recursive: true, force: true });
}

export const SCRIPT = `process.stdout.write('{"action":"allow","reason":"εντάξει"}');\n`;

/** Writes a hook with a script. `extra` replaces members of its manifest; undefined takes one out. */
export function writeHook(
  folder: string,
  hook_id: string,
  extra: { readonly [name: string]: unknown } = {},
  script: string | null = SCRIPT,
): string {
  const place = join(folder, hook_id);
  mkdirSync(place, { recursive: true });
  const manifest = {
    hook_id,
    event: "PreToolUse",
    priority: 100,
    security: true,
    command: ["node", "guard.mjs"],
    ...extra,
  };
  writeFileSync(join(place, "hook.json"), JSON.stringify(manifest));
  if (script !== null) writeFileSync(join(place, "guard.mjs"), script);
  return place;
}

export const AT = "2026-03-02T10:00:00.000Z";

export async function approve(home: string, place: string): Promise<void> {
  await approveHook(home, await readHook(place), AT);
}
