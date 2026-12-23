import { afterEach, describe, expect, it } from "vitest";

import { KernelClient } from "../../src/client/client.ts";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
  systemCall,
} from "./support/real-kernel.ts";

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
      contract: {
        run_id: "run-events",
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
      },
    });
    expect(submitted.run_token).toMatch(/^v1\./);
    const events = await client.call("run.events", { run_id: "run-events", after_seq: 0 });
    expect(events.events).toEqual([]);
    expect(events.last_seq).toBe(0);
  });
});
