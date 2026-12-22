import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ContractError } from "../src/errors.ts";
import { negotiate, PROTOCOL_VERSION } from "../src/version.ts";
import { contractsRoot } from "./support.ts";

describe("protocol version", () => {
  it("equals the x-version of the rpc schema", () => {
    const path = join(contractsRoot(), "rpc.schema.json");
    let text: string;
    try {
      text = readFileSync(path, "utf8");
    } catch {
      throw new Error(`no ${path}: schemas/ is empty or missing; the version cannot be checked`);
    }
    const [major, minor] = (JSON.parse(text) as { "x-version": string })["x-version"]
      .split(".")
      .map(Number);
    expect([PROTOCOL_VERSION.major, PROTOCOL_VERSION.minor]).toEqual([major, minor]);
  });

  it("accepts an older minor and uses the lower one", () => {
    const newer = { major: 1, minor: 3 };
    const older = { major: 1, minor: 0 };
    expect(negotiate(newer, older)).toEqual(older);
    expect(negotiate(older, newer)).toEqual(older);
  });

  it("refuses another major", () => {
    expect(() => negotiate({ major: 2, minor: 0 }, { major: 1, minor: 0 })).toThrow(ContractError);
  });
});
