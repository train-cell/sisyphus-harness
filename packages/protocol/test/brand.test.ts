import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { BRAND } from "../src/index.ts";

const source = readFileSync(new URL("../../../brand.toml", import.meta.url), "utf8");

function brandValue(key: string): string | undefined {
  return new RegExp(`^${key} = "(.*)"$`, "m").exec(source)?.[1];
}

describe("brand", () => {
  it("matches brand.toml", () => {
    expect(BRAND.name).toBe(brandValue("name"));
    expect(BRAND.command).toBe(brandValue("command"));
    expect(BRAND.homeDir).toBe(brandValue("home_dir"));
    expect(BRAND.bundleId).toBe(brandValue("bundle_id"));
    expect(BRAND.referencePrefix).toBe(brandValue("reference_prefix"));
  });

  it("knows no other key", () => {
    expect(brandValue("colour")).toBeUndefined();
    expect(Object.keys(BRAND)).toHaveLength(6);
  });
});
