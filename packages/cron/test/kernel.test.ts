import { type KernelClient, KernelError } from "@harness/protocol";
import { afterEach, describe, expect, it } from "vitest";
import { type Call, KernelLink, reasonsToWait } from "../src/kernel.ts";
import { Lab } from "./support/lab.ts";

const failure = (code: string) => new KernelError({ code, message: "no", outcome: "answered" });

/** Connections that answer what the test wrote down, one after the other. An error is thrown. */
function link(...answers: (string | Error)[]) {
  const seen = { opened: 0, closed: 0 };
  const own = new KernelLink(async () => {
    seen.opened += 1;
    const id = seen.opened;
    return {
      call: async () => {
        const answer = answers.shift();
        if (answer instanceof Error) throw answer;
        return `${id}: ${answer}`;
      },
      close: () => {
        seen.closed += 1;
      },
    } as unknown as KernelClient;
  });
  return { own, seen, ask: () => own.call("kernel.ping", {}) as unknown as Promise<string> };
}

describe("the connection of a scheduler", () => {
  it("is one for all calls, also after an ordinary refusal", async () => {
    const { ask, seen } = link("a", failure("ERR_COMMAND_CONFLICT"), "b");
    expect(await ask()).toBe("1: a");
    await expect(ask()).rejects.toMatchObject({ code: "ERR_COMMAND_CONFLICT" });
    expect(await ask()).toBe("1: b");
    expect(seen).toEqual({ opened: 1, closed: 0 });
  });

  it("is opened anew after a stale lease, because the client then stops for good", async () => {
    const { ask, seen } = link("a", failure("ERR_STALE_LEASE"), "b");
    await ask();
    await expect(ask()).rejects.toMatchObject({ code: "ERR_STALE_LEASE" });
    expect(await ask()).toBe("2: b");
    expect(seen).toEqual({ opened: 2, closed: 1 });
  });

  it("is tried again when there was no kernel", async () => {
    let tries = 0;
    const own = new KernelLink(async () => {
      tries += 1;
      if (tries === 1) throw failure("ERR_KERNEL_UNREACHABLE");
      return { call: async () => ({ ok: true }), close: () => undefined } as never;
    });
    await expect(own.call("kernel.ping", {})).rejects.toMatchObject({
      code: "ERR_KERNEL_UNREACHABLE",
    });
    expect(await own.call("kernel.ping", {})).toEqual({ ok: true });
  });

  it("carries nothing any more once it is closed", async () => {
    const { own, ask, seen } = link("a", "b");
    await ask();
    await own.close();
    await expect(ask()).rejects.toThrow("the scheduler has stopped");
    expect(seen).toEqual({ opened: 1, closed: 1 });
  });
});

describe("the reasons to wait", () => {
  let lab: Lab | undefined;
  afterEach(() => lab?.close());

  it("follow the away mode of the person", async () => {
    lab = await Lab.open("2026-12-23T10:00:00Z");
    const owner = await lab.owner();
    const call: Call = (method, params, options) => owner.call(method, params, options);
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
    const machine = {
      background_waits_for: ["memory", "battery"],
      away: { is_on: false, may_run: [] },
    };
    expect(await reasonsToWait((async () => ({ machine })) as never)).toEqual([
      "memory",
      "battery",
    ]);
  });
});
