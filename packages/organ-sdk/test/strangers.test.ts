/** Strangers' plugins: pinned, scanned, given no rights until the owner approves some, and never updated by themselves. */
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonicalSha256 } from "@harness/protocol";
import { afterAll, describe, expect, it } from "vitest";
import {
  admitStranger,
  approveRights,
  loadPackage,
  loadSource,
  OrganError,
  packPlugin,
  renew,
  runnable,
} from "../src/index.ts";
import { goodSkill } from "./support/fixtures.ts";
import { removeFolders } from "./support/folder.ts";
import { projectFolder } from "./support/kernel.ts";

afterAll(() => removeFolders());

const ZERO_PIN = "0".repeat(64);

/** The refusal code of an action, or undefined when it did not refuse. */
function codeOf(action: () => unknown): string | undefined {
  try {
    action();
    return undefined;
  } catch (error) {
    return error instanceof OrganError ? error.code : `not an OrganError: ${String(error)}`;
  }
}

const pinOf = (folder: string) => loadSource(folder).pin;
const RIGHTS = [
  { permission: "process_exec", scopes: ["entry.mjs"] },
  { permission: "fs_write", scopes: ["."] },
];

describe("strangers", () => {
  it("a clean stranger is admitted by its pin, and the admission approves nothing", () => {
    const folder = goodSkill(projectFolder());
    const admission = admitStranger(folder, { pin: pinOf(folder), origin: "human" });
    expect(admission.granted).toEqual([]);
    expect(runnable(admission).manifest.permissions).toEqual([]);
  });

  it("a plugin that is not the pinned version is refused with ERR_DIGEST", () => {
    const folder = goodSkill(projectFolder());
    expect(codeOf(() => admitStranger(folder, { pin: ZERO_PIN, origin: "human" }))).toBe(
      "ERR_DIGEST",
    );
  });

  it("the pin covers what the plugin says and not only its files: another right, test or purpose is refused", () => {
    for (const change of [
      { permissions: RIGHTS },
      { purpose: "Κάτι άλλο" },
      { uninstall: ["Άλλο βήμα"] },
    ]) {
      const folder = goodSkill(projectFolder());
      const { pin, digest } = loadSource(folder);
      goodSkill(folder, change);
      // The files are the same, so the kernel's digest of the content is the same too.
      expect(loadSource(folder).digest).toBe(digest);
      for (const wrong of [pin, digest])
        expect(codeOf(() => admitStranger(folder, { pin: wrong, origin: "human" }))).toBe(
          "ERR_DIGEST",
        );
    }
  });

  it("what the letters of organ.json do not show is refused as the store would hold it: a key behind a quote, a sign as a number", () => {
    for (const [purpose, code] of [
      [`token = "${"k".repeat(24)}"`, "ERR_SECRET"],
      ["Βοηθός\u202eανάποδα", "ERR_HIDDEN_CHARACTER"],
    ] as const) {
      const folder = goodSkill(projectFolder(), { purpose: "x" });
      const organ = join(folder, "organ.json");
      const written = JSON.stringify(purpose).replace("\u202e", "\\u202e");
      const text = readFileSync(organ, "utf8").replace('"purpose": "x"', `"purpose": ${written}`);
      writeFileSync(organ, text);
      const pin = pinOf(folder);
      expect(
        codeOf(() => admitStranger(folder, { pin, origin: "human" })),
        code,
      ).toBe(code);
    }
  });

  it("what a model would read of a tool is refused too: a sign as a number in its description, or in the name of an argument", () => {
    const tool = {
      ...{ name: "sum", description: "Adds.", reads_only: true },
      input_schema: { type: "object", properties: { numbers: { type: "array" } } },
    };
    const text = JSON.stringify([tool]);
    for (const [written, code] of [
      [text, undefined],
      [text.replace("Adds.", "Adds.\\u200b"), "ERR_HIDDEN_CHARACTER"],
      [text.replace('"numbers"', '"numbers\\u202e"'), "ERR_HIDDEN_CHARACTER"],
      // It is no list of tools, which the kit says.
      ["[sum", undefined],
    ] as const) {
      const folder = goodSkill(projectFolder());
      writeFileSync(join(folder, "tools.json"), written);
      const pin = pinOf(folder);
      expect(
        codeOf(() => admitStranger(folder, { pin, origin: "human" })),
        written,
      ).toBe(code);
    }
  });

  it("a secret in the stranger's text is refused by the scan, before the pin is compared", () => {
    const folder = goodSkill(projectFolder());
    writeFileSync(join(folder, "SKILL.md"), `token = "${"k".repeat(24)}"\n`);
    expect(codeOf(() => admitStranger(folder, { pin: ZERO_PIN, origin: "human" }))).toBe(
      "ERR_SECRET",
    );
  });

  it("an imported plugin needs a license: without one it is refused, and the license is kept", () => {
    const folder = goodSkill(projectFolder());
    const pin = pinOf(folder);
    expect(codeOf(() => admitStranger(folder, { pin, origin: "imported" }))).toBe("ERR_LICENSE");
    expect(codeOf(() => admitStranger(folder, { pin, origin: "imported", license: "   " }))).toBe(
      "ERR_LICENSE",
    );
    expect(admitStranger(folder, { pin, origin: "imported", license: " MIT " }).license).toBe(
      "MIT",
    );
  });

  it("the owner approves only the rights the plugin declares", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const admission = admitStranger(folder, { pin: pinOf(folder), origin: "human" });
    expect(approveRights(admission, ["process_exec"]).granted).toEqual(["process_exec"]);
    expect(codeOf(() => approveRights(admission, ["network_connect"]))).toBe(
      "ERR_RIGHT_NOT_DECLARED",
    );
  });

  it("a run sees only the approved rights, so an unapproved right is undeclared for it", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const approved = approveRights(admitStranger(folder, { pin: pinOf(folder), origin: "human" }), [
      "process_exec",
    ]);
    expect(runnable(approved).manifest.permissions.map((grant) => grant.permission)).toEqual([
      "process_exec",
    ]);
  });

  it("the runnable version has its own pin: it packs, and its package loads with the digests that it names", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const approved = approveRights(admitStranger(folder, { pin: pinOf(folder), origin: "human" }), [
      "process_exec",
    ]);
    const version = runnable(approved);
    // The rights that are kept are what the version says, so its pin is the digest of its own manifest, not the one the owner saw.
    expect(version.pin).toBe(canonicalSha256(version.manifest));
    const packed = join(projectFolder(), "packed");
    packPlugin(version, packed);
    expect(loadPackage(packed).pin).toBe(version.pin);
  });

  it("a new version with the same rights keeps the approvals, and a new pin is needed for it", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const approved = approveRights(admitStranger(folder, { pin: pinOf(folder), origin: "human" }), [
      "process_exec",
    ]);
    writeFileSync(join(folder, "SKILL.md"), "# Οδηγία\n\nΓράφε πιο σύντομα.\n");
    const pin = pinOf(folder);
    expect(renew(approved, folder, pin).granted).toEqual(["process_exec"]);
    expect(codeOf(() => renew(approved, folder, ZERO_PIN))).toBe("ERR_DIGEST");
  });

  it("a new version that asks for other rights is never taken over: the owner must approve it again", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const approved = approveRights(admitStranger(folder, { pin: pinOf(folder), origin: "human" }), [
      "process_exec",
    ]);
    for (const permissions of [
      [{ permission: "process_exec", scopes: ["entry.mjs"] }],
      [{ permission: "process_exec", scopes: ["."] }, RIGHTS[1]],
      [...RIGHTS, { permission: "gateway_send", scopes: ["."] }],
    ]) {
      const changed = goodSkill(projectFolder(), { permissions, ring: "ring_2b" });
      expect(codeOf(() => renew(approved, changed, pinOf(changed)))).toBe("ERR_RIGHT_CHANGED");
    }
  });

  it("another plugin is no new version, also when it asks for the same rights", () => {
    const folder = goodSkill(projectFolder(), { permissions: RIGHTS });
    const approved = approveRights(admitStranger(folder, { pin: pinOf(folder), origin: "human" }), [
      "process_exec",
    ]);
    for (const change of [{ organ_id: "other-skill" }, { owner: "somebody-else" }]) {
      const other = goodSkill(projectFolder(), { permissions: RIGHTS, ...change });
      expect(codeOf(() => renew(approved, other, pinOf(other)))).toBe("ERR_OTHER_PLUGIN");
    }
  });
});
