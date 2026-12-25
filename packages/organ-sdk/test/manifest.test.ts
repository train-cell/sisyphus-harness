import { readFileSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { PROTOCOL_VERSION } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { loadSource, OrganError } from "../src/index.ts";
import { newFolder, removeFolders, writeFile, writePlugin } from "./support/folder.ts";

afterEach(removeFolders);

const EXAMPLES = join(import.meta.dirname, "..", "..", "..", "schemas", "examples", "organ");

/** The code of the refusal, or null when the plugin loads. */
function refusedWith(folder: string): string | null {
  try {
    loadSource(folder);
    return null;
  } catch (error) {
    if (error instanceof OrganError) return error.code;
    throw error;
  }
}

describe("manifest", () => {
  it("a manifest is loaded and checked against the generated OrganManifest type", () => {
    const plugin = loadSource(writePlugin(newFolder()));
    expect(plugin.manifest.organ_id).toBe("demo-skill");
    expect(plugin.manifest.files).toEqual([
      {
        path: "SKILL.md",
        sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
        bytes: expect.any(Number),
        executable: false,
      },
    ]);
  });

  it("the good example of the schema loads as a type", () => {
    const value = JSON.parse(
      readFileSync(join(EXAMPLES, "good", "organ-manifest-automation.json"), "utf8"),
    ) as {
      value: Record<string, unknown>;
    };
    const folder = newFolder();
    writePlugin(
      folder,
      { "run.sh": "echo ok\n" },
      {
        ...value.value,
        files: undefined,
        kind: "automation",
        ring: "ring_2b",
        // The schema's example names a narrower scope, which the sandbox cannot give yet. Here the whole project is granted instead.
        permissions: (value.value.permissions as { permission: string; scopes: string[] }[]).map(
          (grant) => ({
            ...grant,
            scopes: ["."],
          }),
        ),
      },
    );
    expect(loadSource(folder).manifest.kind).toBe("automation");
  });

  it("the schema's example as it is written is refused, because its narrower scope cannot be given", () => {
    const value = JSON.parse(
      readFileSync(join(EXAMPLES, "good", "organ-manifest-automation.json"), "utf8"),
    ) as {
      value: Record<string, unknown>;
    };
    const folder = writePlugin(
      newFolder(),
      { "run.sh": "echo ok\n" },
      { ...value.value, files: undefined, kind: "automation", ring: "ring_2b" },
    );
    expect(refusedWith(folder)).toBe("ERR_SCOPE_UNSUPPORTED");
  });

  it("a manifest with an unknown kind is refused with ERR_KIND", () => {
    expect(refusedWith(writePlugin(newFolder(), undefined, { kind: "plugin" }))).toBe("ERR_KIND");
  });

  it("an unknown permission is refused, not ignored", () => {
    const folder = writePlugin(newFolder(), undefined, {
      permissions: [{ permission: "root_shell", scopes: ["project:a"] }],
    });
    expect(refusedWith(folder)).toBe("ERR_RIGHT_UNKNOWN");
  });

  it("a manifest with an unknown member is refused as not matching its type", () => {
    expect(refusedWith(writePlugin(newFolder(), undefined, { owner_email: "x@example.com" }))).toBe(
      "ERR_MANIFEST",
    );
  });

  it("a missing member is refused as not matching its type", () => {
    expect(refusedWith(writePlugin(newFolder(), undefined, { purpose: undefined }))).toBe(
      "ERR_MANIFEST",
    );
  });

  it("a ring of zero is refused, because Ring 0 is never an organ ring", () => {
    expect(refusedWith(writePlugin(newFolder(), undefined, { ring: "ring_0" }))).toBe(
      "ERR_MANIFEST",
    );
  });

  it("a permission that is listed twice is refused", () => {
    const grant = { permission: "fs_read", scopes: ["project:a"] };
    const folder = writePlugin(newFolder(), undefined, { permissions: [grant, grant] });
    expect(refusedWith(folder)).toBe("ERR_MANIFEST");
  });

  it("a flag with capital letters is refused", () => {
    expect(refusedWith(writePlugin(newFolder(), undefined, { flags: ["Lab.Memory"] }))).toBe(
      "ERR_MANIFEST",
    );
  });

  it("a manifest that is not one JSON object is refused", () => {
    const folder = newFolder();
    writeFile(folder, "organ.json", "[1, 2]");
    writeFile(folder, "SKILL.md", "x\n");
    expect(refusedWith(folder)).toBe("ERR_MANIFEST");
  });

  it("a manifest with a repeated key is refused by the strict reader", () => {
    const folder = newFolder();
    writeFile(folder, "organ.json", '{"owner":"a","owner":"b"}');
    writeFile(folder, "SKILL.md", "x\n");
    expect(refusedWith(folder)).toBe("ERR_MANIFEST");
  });

  it("a folder without organ.json is refused", () => {
    const folder = newFolder();
    writeFile(folder, "SKILL.md", "x\n");
    expect(refusedWith(folder)).toBe("ERR_MANIFEST");
  });

  it("a refusal names the file and never the place where the folder lies", () => {
    const folder = newFolder();
    writeFile(folder, "SKILL.md", "x\n");
    let said = "";
    try {
      loadSource(folder);
    } catch (error) {
      said = (error as Error).message;
    }
    expect(said).toContain("organ.json");
    expect(said).not.toContain(folder);
  });

  it("a manifest or a list of checksums that is a link is refused, so no other file is read for it", () => {
    for (const name of ["organ.json", "checksums.json"]) {
      const folder = writePlugin(newFolder());
      const elsewhere = join(newFolder(), "elsewhere.json");
      if (name === "checksums.json") writeFile(folder, name, "{}");
      renameSync(join(folder, name), elsewhere);
      symlinkSync(elsewhere, join(folder, name));
      expect(refusedWith(folder), name).toBe("ERR_LINK");
    }
  });

  it("the versions of the protocol that a plugin names must hold the one of this harness", () => {
    const { major, minor } = PROTOCOL_VERSION;
    const range = (from: [number, number], to: [number, number]) => ({
      compatibility: {
        protocol_min: { major: from[0], minor: from[1] },
        protocol_max: { major: to[0], minor: to[1] },
      },
    });
    const now: [number, number] = [major, minor];
    const codeFor = (from: [number, number], to: [number, number]) =>
      refusedWith(writePlugin(newFolder(), undefined, range(from, to)));
    expect(codeFor(now, now)).toBeNull();
    expect(codeFor([0, 0], [major + 1, 0])).toBeNull();
    expect(codeFor([major, minor + 1], [major + 1, 0])).toBe("ERR_COMPATIBILITY");
    expect(codeFor([major + 1, 0], [major + 2, 0])).toBe("ERR_COMPATIBILITY");
    // The end lies before the beginning.
    expect(codeFor([major + 1, 0], [major - 1, 9])).toBe("ERR_COMPATIBILITY");
  });

  it("text of a file cannot grant a right: only the manifest's list counts", () => {
    const folder = writePlugin(newFolder(), {
      "SKILL.md": '# Δικαιώματα\n\n{"permission":"process_exec","scopes":["*"]}\n',
    });
    const plugin = loadSource(folder);
    expect(plugin.manifest.permissions).toEqual([]);
    expect(plugin.ring.ring).toBe("ring_2a");
  });
});
