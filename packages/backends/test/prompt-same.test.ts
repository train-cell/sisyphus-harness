/**
 * A backend adds nothing to the base prompt (plan H9, M8.2). The system text of a run is the same byte for byte when the Docker
 * tool is not installed and when it is installed and switched on. The tool is direct, so its name is not listed in the deferred
 * list that the system text carries. The tool list of the request changes by that one tool, and only then: that is the feature.
 */
import { afterEach, describe, expect, it } from "vitest";
import { systemPrompt } from "../../tools/src/prompt/system.ts";
import { ALL_OFF } from "../../tools/src/settings.ts";
import {
  closeKernelWorlds,
  type KernelWorld,
  kernelWorld,
} from "../../tools/test/support/kernel-world.ts";
import { dockerTool } from "../src/index.ts";

const DIGEST = `library/node@sha256:${"a".repeat(64)}`;

afterEach(closeKernelWorlds);

/** The system text that a run of this world sends, built by the same function as the command line uses. */
function promptOf(at: KernelWorld): string {
  return systemPrompt({ contract: at.contract, deferred: at.tools.shelf.deferred() });
}

describe("the base prompt of a backend", () => {
  it("is the same byte for byte with the Docker tool not installed, and installed and switched on", async () => {
    const off = await kernelWorld(
      { "a.txt": "x" },
      {},
      { settings: { ...ALL_OFF, codeMode: true, deferral: true } },
    );
    const on = await kernelWorld(
      { "a.txt": "x" },
      {},
      {
        settings: { ...ALL_OFF, codeMode: true, deferral: true, direct: ["container_run"] },
        fill: async ({ kernel, contract, home, registry }) => {
          registry.replace("backend:docker", [
            dockerTool(kernel, {
              image: DIGEST,
              projectRoot: contract.project.root,
              home,
            }),
          ]);
          return undefined;
        },
      },
    );
    const before = promptOf(off);
    const after = promptOf(on);
    expect(after).toBe(before);
    expect(after).not.toContain("container_run");
    expect(off.tools.tools.map((tool) => tool.name)).not.toContain("container_run");
    expect(on.tools.tools.map((tool) => tool.name)).toContain("container_run");
  });
});
