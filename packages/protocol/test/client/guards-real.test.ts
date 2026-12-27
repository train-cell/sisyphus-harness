/**
 * The typed `trust.*`, `guards.*` and away mode calls against the real kernel. The client checks each answer against
 * the table, so an answer with another shape is ERR_ANSWER_INVALID here and not a surprise in an application.
 */
import { createHmac, randomBytes } from "node:crypto";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import { KernelClient, type Principal } from "../../src/client/client.ts";
import type { ActionRequest } from "../../src/client/table/trust.ts";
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

async function connect(home: string, as: Principal): Promise<KernelClient> {
  const client = await KernelClient.connect({ appHome: home, as });
  clients.push(client);
  return client;
}

const shell = (text: string): ActionRequest => ({
  permission: "process_exec",
  tool_class: "shell",
  command: { shell: text },
});

/** The code of a refused call. */
async function refusal(call: Promise<unknown>): Promise<string> {
  try {
    await call;
    return "accepted";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

/** A run of a person in a real folder. */
async function runIn(home: string, system: KernelClient): Promise<{ root: string; lease: number }> {
  const folder = join(home, "..", "έργο");
  await mkdir(folder);
  await writeFile(join(folder, "notes.md"), "πρώτη γραμμή\n");
  const root = await realpath(folder);
  await systemCall(home, "ledger.session_create", {
    session_id: "sess-1",
    surface: "tui",
    mode: "ask",
    model_profile: "default",
    project_id: "proj-alpha",
  });
  const submitted = await system.call("run.submit", {
    contract: {
      run_id: "run-1",
      session_id: "sess-1",
      project: { project_id: "proj-alpha", root, display_name: "Alpha" },
      base_revision: null,
      contract_revision: 1,
      goal: "Διόρθωσε το τεστ",
      acceptance_checks: [
        {
          check_id: "chk-1",
          kind: "test",
          description: "suite passes",
          target: "test_dates",
          required: true,
        },
      ],
      mode: "ask",
      editable_scope: ["."],
      tool_classes: ["read", "write", "edit", "shell"],
      privacy: { local_only: true, allowed_providers: [] },
      caps: { max_tokens: 1000 },
    },
  });
  return { root, lease: submitted.run.lease_epoch };
}

describe("trust and guards through the typed client", () => {
  it("asks a person about a command, shows the question, and takes the answer once", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await connect(home, "system");
    const owner = await connect(home, "owner");
    const { lease } = await runIn(home, system);

    const asked = await system.call("trust.check_permission", {
      run_id: "run-1",
      request: shell("git push origin main"),
    });
    expect([asked.verdict, asked.answered_by]).toEqual(["ask", "person"]);
    const denied = await system.call("trust.check_permission", {
      run_id: "run-1",
      request: shell("rm -rf /"),
    });
    expect(denied.verdict).toBe("deny");

    const question = await system.call("trust.approval_create", {
      run_id: "run-1",
      lease_epoch: lease,
      request: shell("git push origin main"),
    });
    const review = await owner.call("run.review", { run_id: "run-1" });
    expect(review.approvals).toEqual({
      questions: [question],
      answers: [],
      tampered: [],
      fault: null,
    });

    const { approval } = question;
    const decision = {
      approval_id: approval.approval_id,
      decision: "approved" as const,
      decided_by: { kind: "owner" as const, id: "owner" },
      decided_by_surface: "tui" as const,
      decision_revision: approval.decision_revision,
      decided_utc: "2026-12-23T10:00:00.000Z",
    };
    // The system that asked does not answer.
    expect(await refusal(system.call("trust.approval_resolve", decision))).toBe("ERR_DENIED");
    const answer = await owner.call("trust.approval_resolve", decision);
    expect(answer.status).toBe("approved");
    const second = { ...decision, decision: "denied" as const };
    expect(await refusal(owner.call("trust.approval_resolve", second))).toBe(
      "ERR_COMMAND_CONFLICT",
    );
    // The review of the run says who answered.
    const { approvals } = await system.call("run.review", { run_id: "run-1" });
    expect(approvals.answers).toHaveLength(1);
    expect(approvals.answers[0]).toMatchObject({
      approval_id: approval.approval_id,
      status: "approved",
      answered_by: answer.answered_by,
      surface: "tui",
      used_at: null,
    });
  });

  it("lets the owner name a device that acts for the owner, and take that back", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const [owner, system] = [await connect(home, "owner"), await connect(home, "system")];
    const { lease } = await runIn(home, system);
    const { invitation } = await owner.call("trust.device_pair", { acts_for_owner: true });
    if (invitation === null) throw new Error("the first call gives an invitation");
    const { device } = await system.call("trust.device_pair", {
      invitation: invitation.code,
      name: "Το κινητό της Μαρίας",
    });
    if (device === null) throw new Error("the second call gives a device");
    expect(device.acts_for_owner).toBe(true);
    const ask = (command_text: string) =>
      system.call("trust.approval_create", {
        run_id: "run-1",
        lease_epoch: lease,
        request: shell(command_text),
      });
    expect((await ask("cp a b")).owner_devices).toEqual([device.device_id]);
    const mark = { device_id: device.device_id, acts_for_owner: false };
    expect(await refusal(system.call("trust.device_pair", mark))).toBe("ERR_DENIED");
    const { device: unmarked } = await owner.call("trust.device_pair", mark);
    expect(unmarked).toEqual({ ...device, acts_for_owner: false });
    expect((await ask("cp a c")).owner_devices).toEqual([]);
  });

  it("says of a webhook whether it is signed, and lists the paired devices", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const [owner, system] = [await connect(home, "owner"), await connect(home, "system")];
    const key = randomBytes(32);
    const value = `whsec_${key.toString("base64")}`;
    await owner.call("trust.secret_set", { name: "webhook.ci", value });
    const body = Buffer.from('{"θέμα": "έτοιμο, done 🎉"}');
    const sign = (id: string) =>
      createHmac("sha256", key).update(`${id}.1700000000.`).update(body).digest("base64");
    const ask = (id: string) =>
      system.call("trust.webhook_verify", {
        name: "webhook.ci",
        id,
        timestamp: "1700000000",
        body_base64: body.toString("base64"),
        signatures: `v1,${sign("msg-1")}`,
      });
    expect([await ask("msg-1"), await ask("msg-2")]).toEqual([
      { is_valid: true },
      { is_valid: false },
    ]);
    expect(await refusal(owner.call("trust.webhook_verify", {} as never))).not.toBe("accepted");

    const { invitation } = await owner.call("trust.device_pair", {});
    if (invitation === null) throw new Error("the first call gives an invitation");
    const { device } = await owner.call("trust.device_pair", {
      invitation: invitation.code,
      name: "Το κινητό",
    });
    expect(await owner.call("trust.device_list", {})).toEqual({ devices: [device] });
  });

  it("answers the switches, the locks, the machine and away mode in the types of the table", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const system = await connect(home, "system");
    const { lease } = await runIn(home, system);

    const off = await system.call("guards.set_killswitch", { evolution_enabled: false });
    expect([off.evolution_enabled, off.autopromote.may_promote]).toEqual([false, false]);
    expect(await system.call("guards.killswitch_status", {})).toEqual(off);

    const locks = [{ kind: "project" as const, name: "proj-alpha" }];
    const held = await system.call("guards.acquire_lock", { locks, owner: "run-1" });
    expect(held).toEqual({ locks, is_new: true, trial: null });
    const again = system.call("guards.acquire_lock", { locks, owner: "run-2" });
    expect(await refusal(again)).toBe("ERR_LOCKED");
    const [name] = locks;
    if (name === undefined) throw new Error("one lock");
    expect(await system.call("guards.lock_holder", name)).toEqual({
      holder: { owner: "run-1", since_utc: expect.stringMatching(/^\d{4}-.*Z$/) },
    });
    expect(await system.call("guards.release_lock", { locks, owner: "run-1" })).toEqual({
      released: true,
    });
    expect(await system.call("guards.lock_holder", name)).toEqual({ holder: null });

    const call = {
      run_id: "run-1",
      lease_epoch: lease,
      attempt: 1,
      provider_id: "local",
      tokens_high: 100,
      cost_usd_high: 0,
    };
    expect((await system.call("guards.check_budget", call)).fits).toBe(true);
    const entry = await system.call("guards.reserve", call);
    const settled = await system.call("guards.settle", {
      run_id: "run-1",
      lease_epoch: lease,
      entry_id: entry.entry_id,
      outcome: "used",
      tokens: 40,
      cost_usd: 0,
    });
    expect(settled.entry_id).not.toBe("");

    const { machine } = await system.call("kernel.resource_status", {});
    expect(machine.foreground_runs).toBe(1);
    expect(machine.background_waits_for).toContain("foreground");
    const away = await system.call("kernel.away_mode_status", {});
    expect(away).toEqual(machine.away);
    expect((await system.call("kernel.away_mode_set", { until_utc: null })).is_on).toBe(false);
  });

  it("pairs a device and takes it away again, and keeps the value of a secret to itself", async () => {
    const home = await makeHome();
    running.push(await startKernel(home));
    const owner = await connect(home, "owner");
    const { invitation } = await owner.call("trust.device_pair", {});
    if (invitation === null) throw new Error("the first call gives an invitation");
    const paired = await owner.call("trust.device_pair", {
      invitation: invitation.code,
      name: "Το κινητό",
    });
    const token = paired.device_token ?? "";
    const device = await owner.call("trust.device_verify", { device_token: token });
    expect(device).toEqual(paired.device);
    const dropped = await owner.call("trust.device_revoke", { device_id: device.device_id });
    expect(dropped).toEqual({ device_id: device.device_id, ended_approvals: 0 });
    expect(await refusal(owner.call("trust.device_verify", { device_token: token }))).not.toBe(
      "accepted",
    );

    const value = ["not", "a", "real", "value"].join("-");
    const set = await owner.call("trust.secret_set", { name: "example.key", value });
    expect(set).toEqual({ name: "example.key", is_set: true });
    expect(await owner.call("trust.secret_status", { name: "example.key" })).toEqual(set);
    expect(await owner.call("trust.secret_delete", { name: "example.key" })).toEqual({
      name: "example.key",
      deleted: true,
    });
  });
});
