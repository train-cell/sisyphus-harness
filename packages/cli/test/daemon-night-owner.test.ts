/**
 * The owner goes first at night, like every person: whoever takes back a yes in the middle of a proof does not wait until an attempt of it has
 * ended, which can be three quarters of an hour (plan §10.6, the kill switch; D77). And what the night was stopped at leaves no program behind.
 * Real kernel in temporary homes. stands in: the engine, by a step that ends only when it is told to, because a real proof takes hours.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { killKernel } from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { type NightOptions, nightPass, type Start } from "../src/daemon/night.ts";
import { handsOf } from "../src/daemon/night-hands.ts";
import { NIGHT_DOLLARS } from "../src/daemon/night-settings.ts";
import { type FlagValue, PROPOSE, storedFlags, WHATSAPP } from "../src/work/flags.ts";
import { removeOwnHome } from "./support/daemon-home.ts";
import { Workshop } from "./support/workshop.ts";

const night = (day: number, hour = 3) => new Date(2026, 11, day, hour);
const NOTHING = { code: 0, out: '{"code":"no_case"}', err: "" };

describe("a yes that is taken back in the middle of a proof", () => {
  let home: KernelHome;
  beforeEach(async () => {
    home = await kernelHome();
    await set(PROPOSE, { kind: "switch", value: true });
    await switches(true);
  });
  afterEach(async () => {
    home.system.close();
    home.owner.close();
    await killKernel(home.kernel);
    removeOwnHome(home.home);
  });

  const set = async (flag_id: string, value: FlagValue) => {
    const before = (await storedFlags(home.system)).find((row) => row.flag_id === flag_id);
    await home.owner.call("flags.set", {
      ...{ flag_id, model_id: "*", proven_benefit: false, value },
      default_value:
        value.kind === "number" ? { kind: "number", value: 0 } : { kind: "switch", value: false },
      ...(before === undefined ? {} : { expected: before.updated_at }),
    });
  };
  const switches = (isOn: boolean) =>
    home.owner.call("guards.set_killswitch", { evolution_enabled: isOn, growth_enabled: isOn });
  const pass = (start: Start, more: Partial<NightOptions> = {}) =>
    nightPass(home.home, {
      ...{ signal: new AbortController().signal, now: () => night(27), say: () => undefined },
      ...{ start, watchMs: 20, nightMs: 20_000, ...more },
    });
  /** A proof that goes on until it is told to end. `said`: what the owner does in the middle of it. */
  const proves =
    (ended: string[], said: () => Promise<unknown>): Start =>
    async (words, signal) => {
      if (words[0] !== "night") return NOTHING;
      if (words.includes("--look")) return { code: 0, out: '{"code":"ready"}', err: "" };
      await said();
      if (!signal.aborted)
        await new Promise((done) => signal.addEventListener("abort", done, { once: true }));
      ended.push("stopped");
      return { code: 130, out: "", err: "stopped\n" };
    };
  const improve = async (): Promise<string> => {
    const rows = await storedFlags(home.system);
    const value = rows.find(({ flag_id }) => flag_id === "daemon.night.improve")?.value;
    return value?.kind === "text" ? value.value : "";
  };

  it.each<[string, () => Promise<unknown>]>([
    ["the big switch", () => switches(false)],
    ["the switch for proposals", () => set(PROPOSE, { kind: "switch", value: false })],
    ["fewer dollars than before", () => set(NIGHT_DOLLARS.flag_id, { kind: "number", value: 5 })],
  ])("ends it at once, and that is no try: %s", async (_, said) => {
    await set(NIGHT_DOLLARS.flag_id, { kind: "number", value: 20 });
    const ended: string[] = [];
    const from = performance.now();
    expect(await pass(proves(ended, said))).toBe("waiting");
    expect(performance.now() - from).toBeLessThan(10_000);
    expect(ended).toEqual(["stopped"]);
    expect(await improve()).toBe("");
  });

  it("goes on when the owner allows more than before", async () => {
    await set(NIGHT_DOLLARS.flag_id, { kind: "number", value: 5 });
    const ended: string[] = [];
    const more = () => set(NIGHT_DOLLARS.flag_id, { kind: "number", value: 20 });
    // Then its time is what ends it.
    expect(await pass(proves(ended, more), { nightMs: 1_500 })).toBe("done");
    expect(ended).toEqual(["stopped"]);
  });

  it("tells the person in the morning what was tried, also when the last look of the night found something missing", async () => {
    await set(WHATSAPP.flag_id, { kind: "switch", value: true });
    // stands in: the engine, by the record that it writes (`python/harness_evolve/night/book.py`).
    const wrote =
      (attempts: number): Start =>
      async (words) => {
        const day = words[words.indexOf("--night") + 1];
        const said = { en: `After ${attempts}.`, el: `Μετά από ${attempts}.` };
        const step = { what: "prove", about: "cand-1", result: "stopped", attempts };
        const record = {
          ...{ format: "night/1", night: day, began_utc: "", ended_utc: "", code: "no_answer" },
          ...{ said, steps: [step] },
        };
        mkdirSync(join(home.home, "evals", "nights"), { recursive: true });
        writeFileSync(join(home.home, "evals", "nights", `${day}.json`), JSON.stringify(record));
        return NOTHING;
      };
    const told = () => {
      const ledger = new DatabaseSync(join(home.home, "state", "ledger.sqlite"), {
        readOnly: true,
      });
      try {
        const rows = ledger
          .prepare("SELECT payload_json FROM durable_outbox WHERE idempotency_key LIKE 'night_%'")
          .all();
        return rows.map((row) => (JSON.parse(String(row.payload_json)) as { text: string }).text);
      } finally {
        ledger.close();
      }
    };
    // An attempt that never began is no news.
    expect(await pass(wrote(0), { now: () => night(26) })).toBe("done");
    expect(told()).toEqual([]);
    expect(await pass(wrote(40))).toBe("done");
    expect(told()).toEqual([expect.stringMatching(/40\.$/)]);
  });
});

describe("a stop while the night looks whether the arm can work", () => {
  let shop: Workshop;
  beforeEach(async () => {
    shop = await Workshop.open();
  });
  afterEach(() => shop.close());

  /** Every program below this one that has `word` in its command, and all below them. */
  const below = (word: string): number[] => {
    const list = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
    const rows = list.split("\n").map((line) => {
      const [, pid = "0", ppid = "0", command = ""] = /^\s*(\d+)\s+(\d+)\s+(.*)$/.exec(line) ?? [];
      return { pid: Number(pid), ppid: Number(ppid), command };
    });
    const found = rows.filter(
      ({ ppid, command }) => ppid === process.pid && command.includes(word),
    );
    for (const { pid } of found) found.push(...rows.filter(({ ppid }) => ppid === pid));
    return found.map(({ pid }) => pid);
  };
  const isThere = (pid: number) => {
    try {
      return process.kill(pid, 0);
    } catch {
      // intentionally ignored: that there is no such program is the answer.
      return false;
    }
  };

  it("ends the program and its kernel before it says that it has ended", async () => {
    const digest = "c".repeat(64);
    const details = { quantization_level: "Q4_K_M" };
    // stands in: the server of the models, as Ollama is one. It is asked for no answer.
    const server = createServer((request, response) => {
      const known: Readonly<Record<string, unknown>> = {
        "/v1/models": { data: [{ id: "judge" }] },
        "/api/tags": { models: [{ name: "judge", model: "judge", digest, details }] },
        "/api/show": { model_info: {} },
      };
      request.resume();
      response.writeHead(200, { "content-type": "application/json" });
      response.end(JSON.stringify(known[request.url ?? ""] ?? {}));
    });
    await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
    try {
      const python = join(import.meta.dirname, "../../../python");
      execFileSync(
        join(python, "../.venv/bin/python"),
        [
          ...["-m", "tests.harness_evolve.night.home", shop.at.home],
          ...["measured", "here", "judge", digest, "Q4_K_M"],
        ],
        { cwd: python, stdio: ["ignore", "ignore", "inherit"] },
      );
      const base_url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
      const provider = {
        ...{ id: "here", dialect: "openai", base_url },
        models: [{ id: "judge", context_window: 128_000 }],
      };
      shop.models({ default: "here/judge", providers: [provider] });
      const stopping = new AbortController();
      const hands = handsOf({
        ...{ appHome: shop.at.home, system: shop.at.system },
        signal: stopping.signal,
      }).then(
        () => "made",
        () => "stopped",
      );
      let working: number[] = [];
      // The arm, and the kernel that it has started.
      await expect
        .poll(
          () => {
            working = below("ours.ts");
            return working.length;
          },
          { interval: 20, timeout: 60_000 },
        )
        .toBeGreaterThan(1);
      stopping.abort();
      expect(await hands).toBe("stopped");
      expect(working.filter(isThere)).toEqual([]);
    } finally {
      server.closeAllConnections();
      server.close();
    }
  });
});
