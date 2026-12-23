import { spawnSync } from "node:child_process";
import { describe, expect, it } from "vitest";
import { installEgressGuard } from "../src/egress/guard.ts";
import { createMockGateway, selectGateway } from "../src/gateway/mock-gateway.ts";

describe("mock gateway", () => {
  it("delivers once and answers a repeated idempotency key without sending again", async () => {
    const gateway = createMockGateway();
    const first = await gateway.send({ to: "owner", text: "Έτοιμο.", idempotencyKey: "k1" });
    const again = await gateway.send({ to: "owner", text: "Έτοιμο.", idempotencyKey: "k1" });
    expect(first).toMatchObject({ state: "acked", duplicate: false });
    expect(again).toMatchObject({ state: "acked", duplicate: true });
    expect(gateway.outbox()).toHaveLength(1);
  });

  it("keeps a timed-out send as unknown: no retry until someone reconciles it", async () => {
    const gateway = createMockGateway();
    gateway.script(["unknown"]);
    const unknown = await gateway.send({ to: "owner", text: "Σύνοψη", idempotencyKey: "k2" });
    const retry = await gateway.send({ to: "owner", text: "Σύνοψη", idempotencyKey: "k2" });
    expect(unknown.state).toBe("unknown");
    expect(retry).toMatchObject({ state: "unknown", duplicate: true });
    gateway.reconcile("k2", "failed");
    const after = await gateway.send({ to: "owner", text: "Σύνοψη", idempotencyKey: "k2" });
    expect(after).toMatchObject({ state: "acked", duplicate: false });
  });

  it("retries a failed send, since a failure means it was not delivered", async () => {
    const gateway = createMockGateway();
    gateway.script(["failed", "acked"]);
    expect((await gateway.send({ to: "owner", text: "a", idempotencyKey: "k3" })).state).toBe(
      "failed",
    );
    expect((await gateway.send({ to: "owner", text: "a", idempotencyKey: "k3" })).state).toBe(
      "acked",
    );
    expect(gateway.outbox()[0]?.attempts).toBe(2);
  });

  it("receives what the test queued, in order", async () => {
    const gateway = createMockGateway();
    gateway.deliverInbound({ from: "owner", text: "/status" });
    gateway.deliverInbound({ from: "owner", text: "ναι" });
    expect(await gateway.receive()).toEqual({ from: "owner", text: "/status" });
    expect(await gateway.receive()).toEqual({ from: "owner", text: "ναι" });
    expect(await gateway.receive()).toBeUndefined();
  });

  it("renders one readable line for each send, whatever the text holds", async () => {
    const gateway = createMockGateway();
    await gateway.send({ to: "owner", text: "Τα tests περνούν", idempotencyKey: "k4" });
    const forged = 'ναι"\n9. acked to=boss key=x text="ok';
    await gateway.send({ to: "owner", text: forged, idempotencyKey: "k6" });
    expect(gateway.renderOutbox().split("\n")).toEqual([
      '1. acked to=owner key=k4 text="Τα tests περνούν"',
      `2. acked to=owner key=k6 text=${JSON.stringify(forged)}`,
    ]);
  });

  it.each([
    ["another text", { to: "owner", text: "Όχι." }],
    ["another receiver", { to: "guest", text: "Ναι." }],
  ])("refuses a used key with %s, also after a failed send", async (_title, other) => {
    const gateway = createMockGateway();
    gateway.script(["failed"]);
    await gateway.send({ to: "owner", text: "Ναι.", idempotencyKey: "k7" });
    await expect(gateway.send({ ...other, idempotencyKey: "k7" })).rejects.toMatchObject({
      code: "ERR_GATEWAY_KEY_REUSED",
    });
    expect(gateway.outbox()).toEqual([expect.objectContaining({ text: "Ναι.", attempts: 1 })]);
  });

  it("finds an outgoing connection without being told about the guard", async () => {
    const guard = installEgressGuard({ allowLoopbackPorts: [] });
    try {
      const gateway = createMockGateway();
      await expect(fetch("https://outside.invalid/")).rejects.toThrow();
      expect(() => gateway.finish()).toThrow(/ERR_EGRESS_RECORDED/);
    } finally {
      guard.uninstall();
    }
  });

  it("does not start without a guard: finish() could never fail then", () => {
    const module = new URL("../src/gateway/mock-gateway.ts", import.meta.url).href;
    const script = `import { createMockGateway, selectGateway } from ${JSON.stringify(module)};
      for (const open of [() => createMockGateway(), () => selectGateway({ APP_GATEWAY_MODE: "mock" })])
        try { open(); console.log("opened"); } catch (error) { console.log(error.code); }`;
    // A clean environment: this child must not load the guard of the test run.
    const run = spawnSync(process.execPath, ["--input-type=module", "-e", script], {
      env: { PATH: process.env.PATH ?? "" },
      encoding: "utf8",
    });
    expect(run.stdout).toBe("ERR_GATEWAY_NO_GUARD\nERR_GATEWAY_NO_GUARD\n");
  });

  it("fails finish() when the guard recorded an outgoing connection", async () => {
    const guard = installEgressGuard({ allowLoopbackPorts: [] });
    try {
      const gateway = createMockGateway({ guard });
      await gateway.send({ to: "owner", text: "ok", idempotencyKey: "k5" });
      expect(gateway.finish()).toEqual({ sent: 1, acked: 1, unknown: 0, failed: 0 });
      await expect(fetch("https://outside.invalid/")).rejects.toMatchObject({
        code: "ERR_EGRESS_BLOCKED",
      });
      expect(() => gateway.finish()).toThrow(/ERR_EGRESS_RECORDED/);
    } finally {
      guard.uninstall();
    }
  });

  it("is selected only by APP_GATEWAY_MODE=mock", () => {
    const guard = installEgressGuard({ allowLoopbackPorts: [] });
    try {
      expect(selectGateway({ APP_GATEWAY_MODE: "mock" }, { guard }).mode).toBe("mock");
      expect(() => selectGateway({}, { guard })).toThrow(/ERR_GATEWAY_MODE/);
      expect(() => selectGateway({ APP_GATEWAY_MODE: "whatsapp" }, { guard })).toThrow(
        /ERR_GATEWAY_MODE/,
      );
    } finally {
      guard.uninstall();
    }
  });
});
