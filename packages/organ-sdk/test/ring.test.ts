import { afterEach, describe, expect, it } from "vitest";
import {
  checkDeclaredRing,
  contentRing,
  effectiveRing,
  loadSource,
  OrganError,
  type OrganKind,
  type RingFile,
} from "../src/index.ts";
import { newFolder, removeFolders, writePlugin } from "./support/folder.ts";

afterEach(removeFolders);

const enc = (text: string): Uint8Array => new TextEncoder().encode(text);
const file = (path: string, body: string | Uint8Array, executable = false): RingFile => ({
  path,
  bytes: typeof body === "string" ? enc(body) : body,
  executable,
});
const ringOf = (kind: OrganKind, files: RingFile[]) => contentRing(kind, files).ring;
const rulesOf = (kind: OrganKind, files: RingFile[]) =>
  contentRing(kind, files).reasons.map((reason) => reason.rule);

describe("ring", () => {
  it("a script renamed as text keeps its ring: a shebang under a text name is still Ring 2B", () => {
    const renamed = file("notes.txt", "#!/bin/sh\necho hi\n");
    expect(ringOf("skill_hook", [renamed])).toBe("ring_2b");
    expect(rulesOf("skill_hook", [renamed])).toContain("shebang");
  });

  it("the same text without a shebang is text, Ring 2A", () => {
    expect(ringOf("skill_hook", [file("notes.txt", "echo hi\n")])).toBe("ring_2a");
  });

  it("the executable bit makes a script Ring 2B under any name", () => {
    expect(ringOf("skill_hook", [file("pelagos", "echo hi\n", true)])).toBe("ring_2b");
    // A name with no ending is not data either, so it is also Ring 2B by the rule of endings.
    expect(rulesOf("skill_hook", [file("pelagos", "echo hi\n", true)])).toEqual([
      "executable_bit",
      "not_data",
    ]);
  });

  it("a script with a script extension is Ring 2B", () => {
    expect(ringOf("skill_hook", [file("check.py", "print(1)\n")])).toBe("ring_2b");
  });

  it("Markdown is data: a fenced script in a skill is Ring 2A, because the harness never starts a Markdown file", () => {
    const text = "# Οδηγία\n\n```bash\nrm -rf build\n```\n";
    expect(ringOf("skill_hook", [file("SKILL.md", text)])).toBe("ring_2a");
  });

  it("HTML is Ring 2B by its ending, and a script inside a text or Markdown file is data", () => {
    expect(ringOf("skill_hook", [file("page.html", "<html><script>x()</script></html>")])).toBe(
      "ring_2b",
    );
    expect(ringOf("skill_hook", [file("page.txt", "<html><script>x()</script></html>")])).toBe(
      "ring_2a",
    );
    expect(ringOf("skill_hook", [file("link.md", "[a](javascript:alert(1))")])).toBe("ring_2a");
  });

  it("a hook with a command is Ring 2B, and a JSON file without a command is not", () => {
    expect(ringOf("skill_hook", [file("hooks/hook.json", '{"hook_id":"a"}')])).toBe("ring_2b");
    expect(ringOf("skill_hook", [file("set.json", '{"command":["node","x.mjs"]}')])).toBe(
      "ring_2b",
    );
    // A `command` deeper than the first level of JSON is seen as well, so this is a hook too.
    expect(ringOf("skill_hook", [file("set.json", '{"tests":[{"command":["node"]}]}')])).toBe(
      "ring_2b",
    );
    expect(ringOf("skill_hook", [file("set.json", '{"tests":[{"name":"x"}]}')])).toBe("ring_2a");
  });

  it("a template that is evaluated is Ring 2B", () => {
    expect(ringOf("skill_hook", [file("greeting.tmpl", "Γεια {{name}}")])).toBe("ring_2b");
    expect(ringOf("skill_hook", [file("page.ejs", "<% name %>")])).toBe("ring_2b");
    // Inside a data file the template is text: nothing evaluates it.
    expect(ringOf("skill_hook", [file("page.txt", "<% name %>")])).toBe("ring_2a");
  });

  it("an archive is Ring 2B, by its name or by its first bytes", () => {
    expect(ringOf("skill_hook", [file("bundle.zip", enc("PK"))])).toBe("ring_2b");
    expect(ringOf("skill_hook", [file("data.bin", Uint8Array.of(0x50, 0x4b, 0x03, 0x04, 0))])).toBe(
      "ring_2b",
    );
    expect(ringOf("skill_hook", [file("data.bin", Uint8Array.of(0x1f, 0x8b, 0x08))])).toBe(
      "ring_2b",
    );
  });

  it("code inside the host is Ring 1", () => {
    expect(ringOf("skill_hook", [file("src/lib.rs", "fn main() {}")])).toBe("ring_1");
    expect(ringOf("skill_hook", [file("Plugin.swift", "let x = 1")])).toBe("ring_1");
  });

  it("a Greek name keeps its rule: a script with a Greek name is Ring 2B", () => {
    expect(ringOf("skill_hook", [file("έλεγχος.sh", "echo\n")])).toBe("ring_2b");
    expect(ringOf("skill_hook", [file("οδηγίες.md", "# Οδηγίες\n")])).toBe("ring_2a");
  });

  it("the kinds that cannot be less than their floor keep it: a gateway is Ring 1 with text only", () => {
    expect(ringOf("gateway", [file("README.md", "# Γέφυρα\n")])).toBe("ring_1");
    expect(ringOf("automation", [file("README.md", "# Αυτοματισμός\n")])).toBe("ring_2b");
    expect(ringOf("tokenizer", [file("profile.json", '{"factors":{}}')])).toBe("ring_2a");
  });

  it("a right that acts outside raises the ring; reading does not", () => {
    const text = [file("SKILL.md", "# Οδηγία\n")];
    expect(effectiveRing("skill_hook", text, ["fs_read"]).ring).toBe("ring_2a");
    expect(effectiveRing("skill_hook", text, ["process_exec"]).ring).toBe("ring_2b");
    expect(effectiveRing("skill_hook", text, ["model_call"]).ring).toBe("ring_2b");
    expect(effectiveRing("skill_hook", text, ["process_exec"]).reasons.map((r) => r.rule)).toEqual([
      "right",
    ]);
  });

  it("a declared ring below the effective one is refused, and the message names both values", () => {
    let caught: unknown;
    try {
      checkDeclaredRing("ring_2a", "ring_2b");
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(OrganError);
    expect((caught as OrganError).code).toBe("ERR_RING_TOO_LOW");
    expect((caught as OrganError).message).toContain("ring_2a");
    expect((caught as OrganError).message).toContain("ring_2b");
  });

  it("a stricter declared ring is accepted", () => {
    expect(() => checkDeclaredRing("ring_1", "ring_2b")).not.toThrow();
    expect(() => checkDeclaredRing("ring_2b", "ring_2b")).not.toThrow();
  });

  it("a plugin whose renamed script states Ring 2A is refused when it is loaded", () => {
    const folder = writePlugin(
      newFolder(),
      { "notes.txt": "#!/bin/sh\necho\n" },
      { ring: "ring_2a" },
    );
    let caught: unknown;
    try {
      loadSource(folder);
    } catch (error) {
      caught = error;
    }
    expect((caught as OrganError).code).toBe("ERR_RING_TOO_LOW");
    expect((caught as OrganError).message).toContain("ring_2b");
  });

  it("a plugin with a rights list that acts outside states at least Ring 2B", () => {
    const folder = writePlugin(newFolder(), undefined, {
      kind: "toolpack",
      ring: "ring_2a",
      permissions: [{ permission: "fs_write", scopes: ["."] }],
    });
    expect(() => loadSource(folder)).toThrow(/ring_2b/);
  });
});
