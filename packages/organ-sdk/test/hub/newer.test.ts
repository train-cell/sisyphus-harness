/** What a version in a place has to do with the one in use, and what needs a new decision. */
import { describe, expect, it } from "vitest";
import type { Withdrawn } from "../../src/hub/index-file.ts";
import { compareVersions, type InUse, newsOf, withdrawalOf } from "../../src/hub/newer.ts";
import type { OrganManifest } from "../../src/index.ts";
import { BASE_MANIFEST } from "../support/folder.ts";

const [PIN, OTHER] = ["a".repeat(64), "b".repeat(64)];
const EXEC: OrganManifest["permissions"][number] = {
  permission: "process_exec",
  scopes: ["entry.mjs"],
};
const version = (more: Partial<OrganManifest> = {}, pin: string | null = PIN): InUse => ({
  manifest: { ...(BASE_MANIFEST as unknown as OrganManifest), permissions: [EXEC], ...more },
  pin,
});
const news = (there: InUse, inUse = version()) => newsOf(inUse, there);

describe("a version that lies in a place, beside the one in use", () => {
  it("is the same only by its pin, and otherwise newer, older, or other files under one number", () => {
    expect(news(version()).step).toBe("same");
    expect(news(version({ version: "0.2.0" }, OTHER)).step).toBe("newer");
    expect(news(version({ version: "0.0.9" }, OTHER)).step).toBe("older");
    expect(news(version({}, OTHER)).step).toBe("other_files");
    // Nobody knows the pin of a part that came in another way, and "the same" would be a guess.
    expect(news(version(), version({}, null)).step).toBe("other_files");
  });

  it("names each right that it asks for more or no longer, with its place, and another owner, kind or ring", () => {
    const wider = version(
      {
        ...{ version: "0.2.0", owner: "somebody", kind: "toolpack", ring: "ring_2b" },
        permissions: [
          { permission: "process_exec", scopes: ["entry.mjs", "more.mjs"] },
          { permission: "fs_write", scopes: ["."] },
        ],
      },
      OTHER,
    );
    expect(news(wider).differs).toEqual({
      more: [
        { permission: "process_exec", scope: "more.mjs" },
        { permission: "fs_write", scope: "." },
      ],
      gone: [],
      others: ["owner", "kind", "ring"],
    });
    expect(news(version({ permissions: [] }, OTHER)).differs).toEqual({
      ...{ more: [], others: [] },
      gone: [{ permission: "process_exec", scope: "entry.mjs" }],
    });
    // Two entries for one right say the same as one with both places.
    const apart = version(
      {
        permissions: [
          { permission: "fs_read", scopes: ["."] },
          { permission: "process_exec", scopes: ["entry.mjs"] },
        ],
      },
      OTHER,
    );
    const turned = version({ permissions: [...apart.manifest.permissions].reverse() });
    expect(news(turned, apart).differs).toEqual({ more: [], gone: [], others: [] });
  });

  it("is withdrawn by its number, by its pin, or with every version of it", () => {
    const note = (more: Partial<Withdrawn>): Withdrawn => ({
      ...{ id: "demo-skill", version: null, pin: null, why: "broken" },
      ...more,
    });
    const is = (more: Partial<Withdrawn>) => withdrawalOf([note(more)], version()) !== null;
    expect(is({})).toBe(true);
    expect(is({ version: "0.1.0" })).toBe(true);
    expect(is({ pin: PIN })).toBe(true);
    // The number was taken again for other files: one of the two is enough.
    expect(is({ version: "9.9.9", pin: PIN })).toBe(true);
    expect(is({ version: "0.1.0", pin: OTHER })).toBe(true);
    expect(is({ version: "0.2.0" })).toBe(false);
    expect(is({ pin: OTHER })).toBe(false);
    expect(is({ id: "demo-skil" })).toBe(false);
    expect(withdrawalOf([], version())).toBe(null);
  });

  it("versions are compared as numbers and words, of any length", () => {
    const rising = [
      ...["0.0.9", "0.9.0", "0.10.0", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-alpha.2"],
      ...["1.0.0-alpha.10", "1.0.0-beta", "1.0.0", "1.0.1", "2.0.0"],
      ...[`${"9".repeat(20)}.0.0`, `1${"0".repeat(20)}.0.0`],
    ];
    rising.forEach((a, i) => {
      rising.forEach((b, j) => {
        expect(Math.sign(compareVersions(a, b)), `${a} ${b}`).toBe(Math.sign(i - j));
      });
    });
  });
});
