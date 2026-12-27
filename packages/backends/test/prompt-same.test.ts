/**
 * The tools for other places add nothing to the base prompt (plan H9, M8.2). The text that a model gets at the beginning and the tools that it
 * gets at once are the same byte for byte: with the flag off, and with it on and a place stored. The model finds them with `tool_search`.
 */
import { afterEach, describe, expect, it } from "vitest";
import { systemPrompt } from "../../tools/src/prompt/system.ts";
import { ALL_OFF } from "../../tools/src/settings.ts";
import {
  closeKernelWorlds,
  type KernelWorld,
  kernelWorld,
} from "../../tools/test/support/kernel-world.ts";
import { type Container, dockerTool, type Remote, sshTool } from "../src/index.ts";
import { IMAGE } from "./support/place-world.ts";

afterEach(closeKernelWorlds);

const CONTAINER: Container = {
  kind: "container",
  name: "tests",
  image: IMAGE,
  access: "read",
  memory_mb: 256,
  cpus: 1,
  pids: 64,
  minutes: 5,
};
const REMOTE: Remote = {
  kind: "remote",
  name: "build-box",
  host: "build.example.com",
  port: 22,
  user: "builder",
  folder: "/srv/app",
  host_key: "ssh-ed25519 AAAA",
  minutes: 5,
  env: [],
};

const worldWith = (isOn: boolean): Promise<KernelWorld> =>
  kernelWorld(
    { "a.txt": "x" },
    {},
    {
      settings: { ...ALL_OFF, codeMode: true, deferral: true },
      fill: async ({ kernel, registry }) => {
        const tools = isOn ? [dockerTool(kernel, [CONTAINER]), sshTool(kernel, [REMOTE])] : [];
        for (const tool of tools) registry.replace(tool.source, [tool]);
        return undefined;
      },
    },
  );

/** What a model gets at the beginning, built by the same function as the command line uses. The folder of the test is not in it. */
const beginning = (at: KernelWorld) => ({
  text: systemPrompt({
    contract: { ...at.contract, project: { ...at.contract.project, root: "/project" } },
    deferred: at.tools.shelf.deferred(),
  }),
  tools: JSON.stringify(
    at.tools.tools.map(({ name, description, parameters }) => ({ name, description, parameters })),
  ),
});

describe("the beginning of a run", () => {
  it("is the same byte for byte with the tools for other places and without them", async () => {
    const [off, on] = [await worldWith(false), await worldWith(true)];
    expect(beginning(on)).toEqual(beginning(off));
    const there = on.tools.shelf.deferred().map(({ name }) => name);
    expect(there).toEqual(expect.arrayContaining(["container_run", "remote_run"]));
  });

  it("does not hide them from the search", async () => {
    const at = await worldWith(true);
    for (const [words, name] of [
      ["docker container", "container_run"],
      ["ssh another computer", "remote_run"],
    ]) {
      expect((await at.call("tool_search", { query: words })).text).toContain(name);
    }
  });
});
