/** The guide and the program must not drift apart (plan §19.3): every address, field, code, number, switch and command is compared. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { commandIn, readArguments } from "../../cli/src/arguments.ts";
import { COMMANDS } from "../../cli/src/commands.ts";
import { TOOL_KINDS } from "../../cli/src/work/contract.ts";
import { GATEWAY_FLAGS } from "../src/core/switch.ts";
import { FIXED, USED, WISHES } from "../src/openai/fields.ts";
import { MOST_GOAL } from "../src/openai/goal.ts";
import { MOST_AT_ONCE, MOST_BYTES } from "../src/openai/server.ts";
import { MOST_BYTES as HOOK_BYTES, TOLERANCE_SECONDS } from "../src/webhooks/receiver.ts";

const ROOT = join(import.meta.dirname, "../../..");
const guide = readFileSync(join(ROOT, "docs/guides/GATEWAYS.md"), "utf8");
const sources = (folder: string): string =>
  readdirSync(join(ROOT, "packages/gateways/src", folder))
    .map((file) => readFileSync(join(ROOT, "packages/gateways/src", folder, file), "utf8"))
    .join("\n");
const found = (text: string, pattern: RegExp): string[] =>
  [...new Set([...text.matchAll(pattern)].map(([, one = ""]) => one))].sort();
/** The part of the guide under a heading, until the next one of any kind. */
const part = (heading: string): string => {
  const [, rest] = guide.split(`\n${heading}\n`);
  if (rest === undefined) throw new Error(`the guide has no part "${heading}"`);
  return rest.split(/\n#{2,3} /)[0] ?? "";
};

describe("the guide of the gateways", () => {
  it("names every address and every error of the local API, and no other", () => {
    // The refusals of the local API are made in begin.ts, which the ports use.
    const ports = ["api-ports.ts", "begin.ts"]
      .map((file) => readFileSync(join(ROOT, "packages/cli/src/gateway", file), "utf8"))
      .join("\n");
    const api = `${sources("openai")}${ports}`;
    const addresses = found(api, /target === "(\/v1\/[a-z/]+)"/g);
    expect(addresses).toHaveLength(2);
    expect(found(part("## The local API"), /^\| `(\/v1\/[a-z/]+)`/gm)).toEqual(addresses);
    // A code stands behind `code:`, also behind a question, or behind its status.
    const places = found(api, /((?:\bcode: |\[\d{3}, )[^,;\]]*)/g).join("\n");
    const codes = found(places, /"([a-z_]+)"/g).filter(
      // intentionally fixed: nobody is there any more to read this one
      (code) => code !== "caller_gone",
    );
    const rows = part("### Errors").match(/^\| \d.*$/gm) ?? [];
    expect(found(rows.join("\n"), /`([a-z_]+)`/g)).toEqual(codes);
  });

  it("says of every field what happens to it", () => {
    const [used = "", wishes = "", fixed = ""] =
      part("### What a request may have").match(/^\| `.*$/gm) ?? [];
    const names = (row: string) => found(row.split("|")[1] ?? "", /`([a-z_]+)`/g);
    expect(names(used)).toEqual([...USED, "include_usage"].sort());
    expect(names(wishes)).toEqual(Object.keys(WISHES).sort());
    expect(names(fixed)).toEqual(Object.keys(FIXED).sort());
    for (const tool of Object.keys(TOOL_KINDS)) expect(guide).toContain(`\`${tool}\``);
  });

  it("names every error of the webhooks and its status", () => {
    const table = /const STATUS[^{]*\{([^}]*)\}/.exec(sources("webhooks"))?.[1] ?? "";
    const known = [...table.matchAll(/(ERR_[A-Z_]+): (\d+)/g)];
    expect(known.length).toBeGreaterThan(10);
    const rows = part("## Webhooks").match(/^\| \d.*$/gm) ?? [];
    for (const [, code = "", status = ""] of known) {
      const row = rows.find((one) => one.includes(`\`${code}\``));
      expect([code, row?.split("|")[1]]).toEqual([code, expect.stringContaining(status)]);
    }
  });

  it("has the numbers of the program", () => {
    expect(MOST_BYTES).toBe(1 << 20);
    expect(guide).toContain("more than 1 MiB");
    expect(HOOK_BYTES).toBe(256 << 10);
    expect(guide).toContain("more than 256 KiB");
    expect(TOLERANCE_SECONDS).toBe(5 * 60);
    expect(guide).toContain("more than 5 minutes away");
    expect(guide).toContain(`up to ${MOST_GOAL.toLocaleString("en")} characters`);
    expect(MOST_AT_ONCE).toBe(4);
    expect(guide).toContain("four runs work for programs already");
  });

  it("names every switch and every command, and shows only lines that the program takes", () => {
    for (const { flag_id } of Object.values(GATEWAY_FLAGS))
      expect(part("## Switches")).toContain(`| \`${flag_id}\` |`);
    const own = COMMANDS.map(({ name }) => name).filter((name) => name.startsWith("gateway"));
    expect(found(part("## Commands"), /^\| `(gateway(?: [a-z]+)?)/gm)).toEqual(own.sort());
    const lines = [...guide.matchAll(/^```bash\n([\s\S]*?)^```$/gm)].flatMap(([, body = ""]) =>
      body.trim().split("\n"),
    );
    expect(lines.length).toBeGreaterThan(5);
    for (const line of lines) {
      // As a shell does it: what stands between quotes is one word.
      const [, ...words] = [...line.matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)].map(
        ([, double, single, bare]) => double ?? single ?? bare ?? "",
      );
      const known = commandIn(words, COMMANDS);
      if (known === null) throw new Error(`no such command: ${line}`);
      expect(() => readArguments(known.command, known.rest), line).not.toThrow();
    }
  });
});
