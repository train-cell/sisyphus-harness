/** Places with plugins of strangers, on the disk of the test: folders of plugins with an index beside them. */
import { join } from "node:path";
import type { Listed } from "../../src/hub/index-file.ts";
import { loadSource } from "../../src/index.ts";
import { newFolder, writeFile } from "./folder.ts";

export const LICENSE_TEXT = [
  "MIT License",
  "",
  "Copyright (c) 2026 Example",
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
): string {
  writeFile(
    place,
    "hub.json",
    `${JSON.stringify({ format: "plugin_hub/1", plugins, withdrawn }, null, 2)}\n`,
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
