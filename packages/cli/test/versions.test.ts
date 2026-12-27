/** What another program can rely on, each with a version of its own (plan §16.6): the JSON output and the plugin kit beside the program. */
import { readFileSync } from "node:fs";
import { BRAND, PROTOCOL_VERSION } from "@harness/protocol";
import { describe, expect, it } from "vitest";
import { cli } from "./support/terminal.ts";

const read = (path: string) => readFileSync(new URL(`../../../${path}`, import.meta.url), "utf8");

describe("the versions of what other programs use", () => {
  it("names each one with a number of its own, for a program and for a person", async () => {
    const said = (await cli(["--version", "--json"])).json() as Record<string, unknown>;
    expect(said).toEqual({
      name: BRAND.command,
      version: "0.1.0",
      json_output: "1.0",
      plugin_sdk: (JSON.parse(read("packages/organ-sdk/package.json")) as { version: string })
        .version,
      plugin_protocol: `${PROTOCOL_VERSION.major}.${PROTOCOL_VERSION.minor}`,
      deprecated: [],
    });
    // A person sees one line, as always.
    expect((await cli(["--version"])).out).toBe(`${BRAND.command} 0.1.0\n`);
  });

  it("the guide shows how something old is announced, in the form that a program gets", () => {
    const [, example] = /```json deprecated\n([\s\S]*?)```/.exec(read("docs/guides/CLI.md")) ?? [];
    const announced = JSON.parse(example ?? "null") as Record<string, string>[];
    expect(announced).toHaveLength(1);
    expect(Object.keys(announced[0] ?? {}).sort()).toEqual(["instead", "since", "until", "what"]);
    const minor = (version: string | undefined) => Number(version?.split(".")[1]);
    // It works for two more minor versions, as the rule beside the example says.
    expect(minor(announced[0]?.until) - minor(announced[0]?.since)).toBeGreaterThanOrEqual(2);
  });
});
