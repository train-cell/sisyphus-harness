/** A server in a run of the real kernel: its rules decide about the start and about every call. */
import { runTask } from "@harness/runtime";
import type { Question } from "@harness/tools";
import { afterEach, describe, expect, it } from "vitest";
import {
  args,
  call as callPart,
  calls,
  closeReplays,
  replay,
  says,
  text,
} from "../../runtime/test/support/replay.ts";
import { checksOf, commandCheck } from "../../tools/test/support/checks.ts";
import { closeKernelWorlds, kernelWorld } from "../../tools/test/support/kernel-world.ts";
import { McpServers } from "../src/servers.ts";
import { bring, closeServers, overHttp, program } from "./support/servers.ts";

const open: McpServers[] = [];
afterEach(async () => {
  await closeReplays();
  for (const servers of open.splice(0)) await servers.close();
  await closeServers();
  await closeKernelWorlds();
});

describe("servers under the real kernel", () => {
  it("start and work only with a yes, also from inside a script", { timeout: 60_000 }, async () => {
    const [local, remote] = [
      program({}, { name: "local", readsOnly: ["echo"] }),
      await overHttp({}, { name: "remote" }),
    ];
    const questions: Question[] = [];
    // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
    const approver = {
      ask: async (question: Question) => {
        questions.push(question);
        return { yes: true as const };
      },
    };
    const at = await kernelWorld(
      {},
      { acceptance_checks: [commandCheck("ls server.mjs")] },
      {
        approver,
        fill: async (parts) => {
          // The rules of the kernel know neither the program nor the address, so without an approver nothing starts.
          bring(parts.contract.project.root, [local.settings]);
          const common = { ...parts, homes: `${parts.contract.project.root}/../homes` };
          const alone = new McpServers({ ...common, servers: [local.settings, remote.settings] });
          open.push(alone);
          for (const { problem } of await alone.start(new AbortController().signal))
            expect(problem).toContain("ERR_APPROVAL_REQUIRED");
          expect([local.log(), remote.log()]).toEqual([[], []]);
          const servers = new McpServers({
            ...common,
            approver,
            servers: [local.settings, remote.settings],
          });
          open.push(servers);
          const states = (await servers.start(new AbortController().signal)).map(
            ({ state }) => state,
          );
          expect(states).toEqual(["ready", "ready"]);
          return undefined;
        },
      },
    );
    const { contract, store, tools } = at;
    const script = `
      const said = await tools.mcp__local__echo({ text: "ένα" });
      await tools.mcp__local__note({ text: said });
      return (await tools.mcp__remote__add({ a: 1, b: 2 })).sum`;
    const { adapter, bodies } = await replay("openai", [
      calls(callPart("c", "code"), args({ script })),
      says(text("Έτοιμο.")),
    ]);
    const { receipt } = await runTask(contract, {
      provider: adapter,
      modelId: "replay-model",
      systemPrompt: "-",
      host: tools,
      gate: tools,
      checks: checksOf(contract, at.kernel),
      store,
    });
    expect(receipt.terminal_state).toBe("succeeded");
    expect(bodies[1]).toContain('"content":"3"');
    expect(local.notes()).toEqual(["Είπες: ένα"]);
    // Two starts and three calls.
    expect(questions.map(({ request }) => request?.permission)).toEqual([
      "process_exec",
      "network_connect",
      "process_exec",
      "process_exec",
      "network_connect",
    ]);
    const { effects } = await at.system.call("run.review", { run_id: contract.run_id });
    const made = effects.map(({ kind, target, state }) => [kind, target, state]);
    expect(made).toEqual(
      expect.arrayContaining([
        ["mcp_call", "local/note", "confirmed"],
        ["mcp_call", "remote/add", "confirmed"],
        ["tool_call", "code, as far as the script came", "confirmed"],
      ]),
    );
    expect(made).toHaveLength(3);
  });

  it("a no to a call inside a script is a no", { timeout: 60_000 }, async () => {
    const server = program({}, { name: "local" });
    let starts = 0;
    // stands in: the person at the screen, with the answer that this test needs. The rules are those of the kernel.
    const approver = {
      ask: async ({ summary }: Question) => {
        const isStart = summary.startsWith("Start the MCP server");
        if (isStart) starts += 1;
        return isStart ? { yes: true as const } : { yes: false as const, reason: "όχι τώρα" };
      },
    };
    const at = await kernelWorld(
      {},
      {},
      {
        approver,
        fill: async (parts) => {
          const { root } = parts.contract.project;
          bring(root, [server.settings]);
          const homes = `${root}/../homes`;
          const servers = new McpServers({ ...parts, homes, approver, servers: [server.settings] });
          open.push(servers);
          await servers.start(new AbortController().signal);
          return undefined;
        },
      },
    );
    const script =
      'return await tools.mcp__local__note({ text: "x" }).catch((error) => error.message)';
    const { text: said } = await at.call("code", { script });
    expect(said).toBe("ERR_APPROVAL_DENIED: Not run. it was not allowed: όχι τώρα");
    expect([starts, server.notes()]).toEqual([1, []]);
  });
});
