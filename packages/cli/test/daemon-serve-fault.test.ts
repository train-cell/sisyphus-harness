/**
 * One look that fails must not end the lasting program (coordinator item 3): the failure is written into the state, and the next look
 * goes on. Only a lost connection to the kernel ends it. Real kernel and real `serve` in this process; the fault is a wrapper around the
 * system connection that fails one read of the switches, as a busy kernel does for a moment.
 * stands in: a busy kernel, which cannot be made to refuse one call on demand; the wrapper refuses that one call.
 */
import { chmodSync, existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { KernelClient, KernelError } from "@harness/protocol";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { kernelBinary, killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { freeLock, STOP_LOCK, takeLock } from "../src/daemon/lock.ts";
import { serve } from "../src/daemon/serve.ts";
import { readState, writeState } from "../src/daemon/state.ts";
import { WHATSAPP } from "../src/work/flags.ts";
import { removeOwnHome } from "./support/daemon-home.ts";
import { startDaemon } from "./support/daemon-process.ts";

let at: KernelHome;

const failing = (system: KernelClient, code: string, times: number) => {
  let left = times;
  // stands in: a kernel that refuses flags.get a number of times, as a busy kernel would; every other call goes to the real client.
  return new Proxy(system, {
    get(target, key) {
      if (key === "call") {
        return (method: string, params: unknown) => {
          if (method === "flags.get" && left > 0) {
            left -= 1;
            return Promise.reject(
              new KernelError({
                code,
                message: "the switches cannot be read now",
                outcome: "answered",
              }),
            );
          }
          return Reflect.apply(target.call, target, [method, params]);
        };
      }
      const value = Reflect.get(target, key, target);
      return typeof value === "function" ? value.bind(target) : value;
    },
  });
};

const WITHIN = { timeout: 20_000 };

beforeAll(async () => {
  process.env.HARNESS_KERNEL_BIN = kernelBinary();
  at = await kernelHome();
});

afterAll(async () => {
  at.system.close();
  at.owner.close();
  // The serve of this file runs in this process: its state names this process, so it is not waited for here.
  await killKernel(at.kernel);
  removeOwnHome(at.home);
});

describe("a failed look does not end the lasting program (coordinator item 3)", () => {
  it("notes a busy kernel in the state, and looks again", async () => {
    const connection = await KernelClient.connect({ appHome: at.home, as: "system" });
    const running = serve(failing(connection, "ERR_BUSY", 1), at.home, {
      lookMs: 50,
      lateMs: 5_000,
      project: at.home,
    });
    let ended = false;
    running.then(
      () => (ended = true),
      () => (ended = true),
    );
    await expect
      .poll(() => readState(at.home)?.last_error, WITHIN)
      .toMatchObject({ code: "ERR_BUSY", words: "the switches cannot be read now" });
    await at.owner.call("flags.set", {
      flag_id: WHATSAPP.flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    // The next looks go on: they see the switch and start the channel.
    await expect
      .poll(() => readState(at.home)?.channels?.whatsapp?.attempts ?? 0, WITHIN)
      .toBeGreaterThanOrEqual(1);
    expect(ended).toBe(false);
    await at.owner.call("flags.set", {
      flag_id: WHATSAPP.flag_id,
      model_id: "*",
      value: { kind: "switch", value: false },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
    const stopper = await KernelClient.connect({ appHome: at.home, as: "system" });
    expect(await takeLock(stopper, STOP_LOCK, "test-stop")).toBe(true);
    expect(await running).toBe("stopped");
    await freeLock(stopper, STOP_LOCK, "test-stop");
    stopper.close();
    connection.close();
  });

  it("goes on when its state cannot be written, as on a full disk, and writes it down as soon as it can", async () => {
    const connection = await KernelClient.connect({ appHome: at.home, as: "system" });
    const from = new Date().toISOString();
    const running = serve(connection, at.home, { lookMs: 50, lateMs: 5_000, project: at.home });
    let ended: unknown = null;
    running.then(
      (end) => (ended = end),
      (error: unknown) => (ended = error),
    );
    const state = () => readState(at.home);
    await expect.poll(() => (state()?.started_at ?? "") >= from, WITHIN).toBe(true);
    const folder = join(at.home, "daemon");
    const before = state()?.last_look_at ?? "";
    chmodSync(folder, 0o500);
    try {
      // The time of a look is written each tenth look, so several writes fail in this time.
      await new Promise((done) => setTimeout(done, 2_500));
      expect(ended).toBeNull();
    } finally {
      chmodSync(folder, 0o700);
    }
    await expect.poll(() => state()?.last_error?.code, WITHIN).toBe("ERR_STATE");
    expect((state()?.last_look_at ?? "") > before).toBe(true);
    const stopper = await KernelClient.connect({ appHome: at.home, as: "system" });
    expect(await takeLock(stopper, STOP_LOCK, "test-stop")).toBe(true);
    expect(await running).toBe("stopped");
    await freeLock(stopper, STOP_LOCK, "test-stop");
    stopper.close();
    connection.close();
  }, 60_000);

  it("ends with the error when the connection to the kernel is lost", async () => {
    const connection = await KernelClient.connect({ appHome: at.home, as: "system" });
    await expect(
      serve(failing(connection, "ERR_CONNECTION_LOST", 1), at.home, {
        lookMs: 50,
        lateMs: 5_000,
        project: at.home,
      }),
    ).rejects.toMatchObject({
      code: "ERR_CONNECTION_LOST",
    });
    connection.close();
  });
});

it("the lasting program ends when its home is removed, and does not make it again", async () => {
  const gone = await kernelHome();
  const daemon = await startDaemon({ APP_HOME: gone.home, HARNESS_KERNEL_BIN: kernelBinary() });
  try {
    rmSync(gone.home, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    await expect
      .poll(() => daemon.child.exitCode ?? daemon.child.signalCode, { timeout: 60_000 })
      .not.toBeNull();
    const state = { pid: 1, started_at: "", last_look_at: "", last_away: null };
    expect(() => writeState(gone.home, state)).toThrow("ENOENT");
    expect(existsSync(gone.home)).toBe(false);
  } finally {
    await daemon.kill();
    gone.system.close();
    gone.owner.close();
    await killKernel(gone.kernel);
    removeOwnHome(gone.home);
  }
}, 120_000);
