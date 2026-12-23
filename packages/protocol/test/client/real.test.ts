import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import type { MethodParams } from "../../src/client/methods.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
  systemCall,
} from "./support/real-kernel.ts";

/** A run of the owner's session and project, with the given run id; the same contract for every test. */
function runContract(runId: string): MethodParams["run.submit"]["contract"] {
  return {
    run_id: runId,
    session_id: "sess-7",
    project: {
      project_id: "proj-alpha",
      root: "/Users/example/projects/alpha",
      root_sha256: "9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08",
      display_name: "Σίσυφος έργο",
    },
    base_revision: "0123456789abcdef0123456789abcdef01234567",
    contract_revision: 1,
    goal: "Σίσυφος: διόρθωσε το τεστ",
    acceptance_checks: [
      {
        check_id: "chk-1",
        kind: "test",
        description: "suite passes",
        target: "test_dates",
        required: true,
      },
    ],
    mode: "worktree",
    editable_scope: [],
    tool_classes: ["read"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    deadline_utc: "2099-01-01T00:00:00Z",
  };
}

const running: RunningKernel[] = [];
const clients: KernelClient[] = [];
afterEach(async () => {
  for (const client of clients.splice(0)) client.close();
  for (const kernel of running.splice(0)) await killKernel(kernel);
  await removeHomes();
});

describe("the real kernel", () => {
  it("reports its version, its protocol and the namespaces it registers at the handshake", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const client = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(client);
    expect(client.serverVersion).toBe("0.1.0");
    expect(client.capabilities).toEqual(expect.arrayContaining(["kernel", "run", "store"]));
    expect(client.instanceId).toMatch(/^kernel-/);
    const health = await client.call("kernel.health", {});
    expect(health.instance_id).toBe(client.instanceId);
  });

  it("reads the events of a run after a sequence number, and answers an empty list for a run without events", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    await systemCall(home, "ledger.session_create", {
      session_id: "sess-7",
      surface: "tui",
      mode: "ask",
      model_profile: "default",
      project_id: "proj-alpha",
    });
    const client = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(client);
    const submitted = await client.call("run.submit", {
      command_id: "cmd-events",
      contract: runContract("run-events"),
    });
    expect(submitted.run_token).toMatch(/^v1\./);
    const events = await client.call("run.events", { run_id: "run-events", after_seq: 0 });
    expect(events.events).toEqual([]);
    expect(events.last_seq).toBe(0);
  });

  it("follows a cancelled run to its terminal event, and the stream ends there", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    await systemCall(home, "ledger.session_create", {
      session_id: "sess-7",
      surface: "tui",
      mode: "ask",
      model_profile: "default",
      project_id: "proj-alpha",
    });
    const client = await KernelClient.connect({ appHome: home, as: "owner" });
    clients.push(client);
    await client.call("run.submit", {
      command_id: "cmd-cancel",
      contract: runContract("run-cancel"),
    });
    await client.call("run.cancel", {
      command_id: "cmd-cancel-run",
      run_id: "run-cancel",
      reason: "stopped by the owner",
    });
    const answer = await client.call("run.events", { run_id: "run-cancel", after_seq: 0 });
    // The note of the cancel is a status event; the end of the run is one error event.
    expect(answer.events.map((event) => event.event_type)).toEqual(["status", "error"]);
    const kinds: string[] = [];
    for await (const event of client.follow("run-cancel", 0, { keepAliveMs: 5000 })) {
      kinds.push(event.event_type);
    }
    expect(kinds.at(-1)).toBe("error");
    expect(kinds.filter((kind) => kind === "error")).toHaveLength(1);
    // A follow that starts at the end of the ended run ends as well: the kernel sends nothing for it.
    const later: string[] = [];
    const options = { keepAliveMs: 1000, reconnectAttempts: 0 };
    for await (const event of client.follow("run-cancel", answer.head_seq, options)) {
      later.push(event.event_type);
    }
    expect(later).toEqual([]);
  });

  it("reads an answer too large for one line back from its blob", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const client = await KernelClient.connect({ appHome: home, as: "system" });
    clients.push(client);
    const texts = ["α".repeat(1_200_000), "β".repeat(1_200_000)];
    for (const [index, text] of texts.entries()) {
      await client.call("ledger.write_span", {
        trace_id: "t-large",
        name: "harness.turn",
        start_ns: index,
        end_ns: index + 1,
        status: "OK",
        attributes: { text },
        events: [],
      });
    }
    await expect(client.call("ledger.query_trace", { trace_id: "t-large" })).rejects.toMatchObject({
      code: "ERR_REPLY_TOO_LARGE",
    });
    const spans = await client.call(
      "ledger.query_trace",
      { trace_id: "t-large" },
      { resolveLargeAnswer: { projectId: "home" } },
    );
    expect(spans.map((span) => (span.attributes as { text: string }).text)).toEqual(texts);
  });
});
