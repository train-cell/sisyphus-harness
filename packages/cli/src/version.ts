/** What another program can rely on, each with a version of its own (plan §16.6). The rule and an example stand in docs/guides/CLI.md. */
import { readFileSync } from "node:fs";
import { BRAND, PROTOCOL_VERSION } from "@harness/protocol";

export const VERSION = "0.1.0";

/**
 * Everything that a command writes with `--json` or `--jsonl`. A new member raises the second number. A member that goes, or that says something
 * else, raises the first one, and was in `DEPRECATED` before.
 */
export const JSON_OUTPUT = "1.0";

export interface Deprecated {
  /** An option, a command, or a member of an answer. */
  readonly what: string;
  /** The version of the program that has announced it. */
  readonly since: string;
  /** The first version that may be without it. */
  readonly until: string;
  readonly instead: string;
}

/** What still works and goes away. Nothing does today. */
export const DEPRECATED: readonly Deprecated[] = [];

/** The answer to `--version --json`. */
export function versions() {
  const kit = readFileSync(new URL("../../organ-sdk/package.json", import.meta.url), "utf8");
  return {
    name: BRAND.command,
    version: VERSION,
    json_output: JSON_OUTPUT,
    plugin_sdk: (JSON.parse(kit) as { readonly version: string }).version,
    // What a plugin names in `compatibility` of its organ.json.
    plugin_protocol: `${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor}`,
    deprecated: DEPRECATED,
  };
}
