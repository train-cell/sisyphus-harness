/** Places with plugins of strangers, on the disk of the test: folders of plugins with an index beside them. */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Listed } from "../../src/hub/index-file.ts";
import { loadSource, readFolder, sha256Of, versionDigest } from "../../src/index.ts";
import { newFolder, writeFile } from "./folder.ts";

export const LICENSE_TEXT = [
  "MIT License",
  "",
  "Copyright (c) 2026 The project contributors",
  "",
  "Permission is hereby granted, free of charge, to any person obtaining a copy of this software, to deal in it without restriction,",
  "subject to the following conditions: The above copyright notice and this permission notice shall be included in all copies.",
  "",
].join("\n");

export type Entry = Record<string, unknown>;

/** What an honest index says of the plugin in this folder of the place. */
export function entryOf(place: string, folder: string, more: Entry = {}): Entry {
  const { manifest, pin } = loadSource(join(place, folder));
  const { organ_id: id, version, owner, kind, permissions: rights } = manifest;
  const said: Listed = {
    ...{ folder, id, version, owner, kind, rights, license: "MIT", pin, evidence: null },
  };
  return { ...said, ...more };
}

export function writeIndex(
  place: string,
  plugins: readonly Entry[],
  withdrawn: readonly Entry[] = [],
  texts: { readonly skills?: readonly Entry[]; readonly profiles?: readonly Entry[] } = {},
): string {
  writeFile(
    place,
    "hub.json",
    `${JSON.stringify({ format: "plugin_hub/1", plugins, skills: [], profiles: [], withdrawn, ...texts }, null, 2)}\n`,
  );
  return place;
}

/** A place with one folder for each plugin that `write` puts there, and an honest index. */
export function newPlace(plugins: Readonly<Record<string, (folder: string) => unknown>>): string {
  const place = newFolder();
  for (const [folder, write] of Object.entries(plugins)) write(join(place, folder));
  return writeIndex(
    place,
    Object.keys(plugins).map((folder) => entryOf(place, folder)),
  );
}

/** What an honest index says of a skill that lies in this folder of the place. */
export function skillEntry(place: string, id: string, folder: string, more: Entry = {}): Entry {
  const sha256 = versionDigest(readFolder(join(place, folder), new Set()));
  return { id, folder, license: "MIT", sha256, ...more };
}

/** How to work with one model, as a person writes it down. */
export const PROFILE = {
  profile_id: "my-qwen",
  model_id: "qwen3-coder",
  model_version: "0123abcd",
  status: "unverified",
  settings: {
    edit_format: "anchored",
    direct_tools: [],
    deferred_tools: [],
    code_mode: false,
    effort: {
      ...{ question: "low", small_edit: "low", bug_fix: "medium", feature: "high" },
      ...{ refactor: "medium", review: "high", research: "high", bulk: "low" },
    },
    compaction_point_ratio: 0.7,
    procedural_allowance_tokens: 600,
    output_limits: { max_output_tokens: 4096, max_tool_output_bytes: 65536 },
    parallelism: 2,
    retry: { max_attempts: 2, backoff_base_ms: 500, retry_on: ["rate_limit", "timeout"] },
  },
  updated_at: "2026-12-23T10:00:00Z",
};

export function profileEntry(place: string, id: string, file: string): Entry {
  const bytes = readFileSync(join(place, file));
  const { model_id, model_version } = JSON.parse(bytes.toString("utf8")) as typeof PROFILE;
  return { id, file, model_id, model_version, sha256: sha256Of(bytes) };
}
