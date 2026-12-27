/**
 * The organ folders of the backends pass the conformance kit as plugins do, and say what they are: a backend in ring 1, with the
 * rights that they use and no other, and a flag that is off until the owner switches it on.
 */
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";
import { loadSource } from "../../organ-sdk/src/index.ts";
import { removeFolders } from "../../organ-sdk/test/support/folder.ts";
import { failing, KIT_WAIT, kit } from "../../organ-sdk/test/support/kit.ts";

const DOCKER = fileURLToPath(new URL("../organ/docker", import.meta.url));
const SSH = fileURLToPath(new URL("../organ/ssh", import.meta.url));

afterAll(() => removeFolders());

describe("the organ folders of the backends", () => {
  it.each([
    ["the Docker organ", DOCKER],
    ["the SSH organ", SSH],
  ])(
    "%s passes every check of the kit, with its fourteen refusals counted",
    async (_, folder) => {
      const plugin = loadSource(folder);
      const conformance = await kit(plugin.folder);
      expect(failing(conformance)).toBe("");
      expect(conformance).toMatchObject({
        passed: true,
        negative_declared: 14,
        negative_total: 14,
        negative_refused: 14,
        positive_accepted: 2,
        // The kit counts the texts of the folder as prompt text, so the declared cost is the one it measured.
        prompt_tokens: plugin.manifest.prompt_cost_tokens,
      });
    },
    KIT_WAIT,
  );

  it("the Docker organ is host code of ring 1 with the rights it uses, behind its own flag", () => {
    const { manifest } = loadSource(DOCKER);
    expect(manifest).toMatchObject({
      kind: "backend",
      ring: "ring_1",
      flags: ["backend.docker"],
      permissions: [
        { permission: "process_exec", scopes: ["entry.mjs"] },
        { permission: "container_run", scopes: ["."] },
      ],
    });
  });

  it("the SSH organ is host code of ring 1 with the rights it uses, behind its own flag", () => {
    const { manifest } = loadSource(SSH);
    expect(manifest).toMatchObject({
      kind: "backend",
      ring: "ring_1",
      flags: ["backend.ssh"],
      permissions: [
        { permission: "process_exec", scopes: ["entry.mjs"] },
        { permission: "remote_shell", scopes: ["."] },
      ],
    });
  });
});
