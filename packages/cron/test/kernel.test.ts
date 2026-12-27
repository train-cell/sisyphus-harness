import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { KernelClient, KernelError } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import {
  killKernel,
  makeHome,
  type RunningKernel,
  removeHomes,
  startKernel,
} from "../../protocol/test/client/support/real-kernel.ts";
import { submit } from "../../runtime/test/support/kernel-run.ts";
import { type Call, KernelLink, mayPass, reasonsToWait } from "../src/kernel.ts";
import { Lab } from "./support/lab.ts";

describe("the connection of a scheduler", () => {
  let kernel: RunningKernel | undefined;
  let own: KernelLink | undefined;
  afterEach(async () => {
    await own?.close();
    if (kernel !== undefined) await killKernel(kernel);
    [own, kernel] = [undefined, undefined];
    await removeHomes();
  });

  /** Counts the connections, and otherwise is `KernelLink.at`. */
  async function link() {
    const home = await makeHome();
    kernel = await startKernel(home);
    const seen = { opened: 0, closed: 0 };
    const link = new KernelLink(async () => {
      seen.opened += 1;
      const client = await KernelClient.connect({ appHome: home, as: "system" });
      const close = client.close.bind(client);
      // watches: how often the real connection is closed
      client.close = () => {
        seen.closed += 1;
        close();
      };
      return client;
    });
    own = link;
    return { home, own: link, seen, ask: () => link.call("run.list", {}) };
  }

  it("is one for all calls, also after an ordinary refusal", async () => {
    const { own, ask, seen } = await link();
    expect(await ask()).toEqual({ runs: [], next_cursor: null });
    await expect(own.call("run.get", { run_id: "nobody" })).rejects.toMatchObject({
      code: "ERR_NOT_FOUND",
    });
    expect(await ask()).toEqual({ runs: [], next_cursor: null });
    expect(seen).toEqual({ opened: 1, closed: 0 });
  });

  it("is opened anew after a stale lease, because the client then stops for good", async () => {
    const { home, own, ask, seen } = await link();
    const system = await KernelClient.connect({ appHome: home, as: "system" });
    const { grant } = await submit(system, "run-1");
    system.close();
    const { run_id, lease_epoch } = grant.run;
    const old = { run_id, lease_epoch: lease_epoch + 1, text: "α" };
    await ask();
    await expect(own.call("ledger.append_stream_event", old)).rejects.toMatchObject({
      code: "ERR_STALE_LEASE",
    });
    expect((await ask()).runs).toHaveLength(1);
    expect(seen).toEqual({ opened: 2, closed: 1 });
  });

  it("is tried again when there was no kernel", async () => {
    const { home, ask } = await link();
    if (kernel !== undefined) await killKernel(kernel);
    await expect(ask()).rejects.toMatchObject({ code: "ERR_KERNEL_NOT_RUNNING" });
    kernel = await startKernel(home);
    expect(await ask()).toEqual({ runs: [], next_cursor: null });
  });

  it("carries nothing any more once it is closed", async () => {
    const { own, ask, seen } = await link();
    await ask();
    await own.close();
    await expect(ask()).rejects.toThrow("the scheduler has stopped");
    expect(seen).toEqual({ opened: 1, closed: 1 });
  });
});

describe("a refusal of the kernel", () => {
  afterEach(removeHomes);

  it("that says that it cannot now may pass, and one that says that it never will does not", async () => {
    const home = await makeHome();
    const kernel = await startKernel(home);
    const clients: KernelClient[] = [];
    const refusalOf = async (ask: () => Promise<unknown>): Promise<unknown> =>
      ask().then(
        () => null,
        (error: unknown) => error,
      );
    try {
      let full: unknown = null;
      // It has 256 places at most, and hears no more than one of these that is too many.
      for (let count = 0; full === null && count < 300; count += 1)
        full = await refusalOf(async () => {
          clients.push(await KernelClient.connect({ appHome: home, as: "system" }));
        });
      expect(full).toMatchObject({ code: "ERR_TOO_MANY_CLIENTS" });
      expect(mayPass(full)).toBe(true);
      const [first] = clients;
      const unknown = await refusalOf(async () => first?.call("run.get", { run_id: "nobody" }));
      expect(unknown).toMatchObject({ code: "ERR_NOT_FOUND" });
      expect(mayPass(unknown)).toBe(false);
    } finally {
      for (const client of clients) client.close();
      await killKernel(kernel);
    }
  }, 60_000);

  it.each(["ERR_PAUSED", "ERR_COOLDOWN"])(
    "of something that waits may pass, and safe to repeat is not the same: %s",
    (code) => {
      const words = { code, message: "not now", outcome: "answered" } as const;
      expect(mayPass(new KernelError(words))).toBe(true);
      const never = { ...words, code: "ERR_JSON_UNICODE", retry: "safe" } as const;
      expect(mayPass(new KernelError(never))).toBe(false);
    },
  );
});

describe("the reasons to wait", () => {
  let lab: Lab | undefined;
  afterEach(() => lab?.close());

  it("follow the away mode of the person", async () => {
    lab = await Lab.open("2026-12-23T10:00:00Z");
    const owner = await lab.owner();
    const call: Call = owner.call.bind(owner);
    const away = async (may_run: ("cron" | "trials")[]) => {
      const until_utc = new Date(Date.now() + 3_600_000).toISOString();
      await owner.call("kernel.away_mode_set", { until_utc, may_run });
      return reasonsToWait(call);
    };
    const usual = await reasonsToWait(call);
    expect(usual).not.toContain("away");
    expect(await away(["trials"])).toEqual([...usual, "away"]);
    expect(await away(["cron"])).toEqual(usual);
    await owner.call("kernel.away_mode_set", { until_utc: null });
    expect(await reasonsToWait(call)).toEqual(usual);
  });

  it("are those of the machine", async () => {
    // What this computer says is taken from files, as Linux has them: nearly no memory is free.
    const machine = mkdtempSync(join(tmpdir(), "machine-"));
    const write = (name: string, text: string) => {
      mkdirSync(join(machine, name, ".."), { recursive: true });
      writeFileSync(join(machine, name), text);
    };
    write("proc/meminfo", "MemTotal: 16777216 kB\nMemAvailable: 100000 kB\n");
    write("proc/loadavg", "0.05 0.05 0.01 1/500 12345\n");
    write("sys/class/power_supply/BAT0/type", "Battery\n");
    write("sys/class/power_supply/BAT0/status", "Discharging\n");
    write("sys/class/power_supply/BAT0/capacity", "10\n");
    process.env.HARNESS_SENSORS = machine;
    try {
      lab = await Lab.open("2026-12-23T10:00:00Z");
    } finally {
      delete process.env.HARNESS_SENSORS;
    }
    const owner = await lab.owner();
    const call: Call = owner.call.bind(owner);
    expect(await reasonsToWait(call)).toEqual(["memory", "battery"]);
    rmSync(machine, { recursive: true, force: true });
  });
});
