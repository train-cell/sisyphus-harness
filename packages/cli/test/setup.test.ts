/** `doctor`, `models` and `key`: what is there, what is missing, and what comes next (plan §7.7, §8.1, H12). */
import { chmodSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { folderWith, removeFolders } from "../../importers/test/support/folder.ts";
import {
  kernelBinary,
  killKernel,
  removeHomes,
} from "../../protocol/test/client/support/real-kernel.ts";
import { type KernelHome, kernelHome } from "../../runtime/test/support/kernel-run.ts";
import { type Around, cli } from "./support/terminal.ts";

const servers: Server[] = [];
afterEach(async () => {
  removeFolders();
  for (const server of servers.splice(0)) await new Promise((done) => server.close(done));
});

async function modelServer(
  ids: readonly string[],
): Promise<{ port: number; stop(): Promise<void> }> {
  const server = createServer((_request, response) =>
    response.end(JSON.stringify({ data: ids.map((id) => ({ id })) })),
  );
  servers.push(server);
  await new Promise<void>((done, fail) => {
    server.once("error", fail);
    server.listen(0, "127.0.0.1", done);
  });
  const stop = () =>
    new Promise<void>(
      (done) => void servers.splice(servers.indexOf(server), 1)[0]?.close(() => done()),
    );
  return { port: (server.address() as AddressInfo).port, stop };
}

const { PATH = "" } = process.env;
const emptyHome = (more: Around = {}): Around & { appHome: string } => {
  const appHome = folderWith({});
  return { ...more, appHome, env: { PATH, APP_HOME: appHome, HARNESS_KERNEL_BIN: kernelBinary() } };
};
interface Report {
  readonly is_ready: boolean;
  readonly checks: readonly {
    id: string;
    state: string;
    says: string;
    key: string;
    next?: string;
    next_key?: string;
  }[];
}
const doctor = async (around: Around) => {
  const said = await cli(["doctor", "--no-servers", "--json"], around);
  const report = said.json() as Report;
  const of = (id: string) => report.checks.find((one) => one.id === id);
  return { exit: said.exit, report, of };
};

describe("doctor", () => {
  it("is ready without a model, and begins no home", async () => {
    const at = emptyHome();
    const { exit, of } = await doctor(at);
    expect(exit).toBe(0);
    expect(of("models")).toMatchObject({
      state: "limited",
      next: expect.stringContaining("demo --offline"),
    });
    expect(of("sandbox")?.state).toBe("ok");
    expect(() => statSync(join(at.appHome, "state"))).toThrow("ENOENT");
  });

  it("names what is missing, each with its next step, and exits with 6", async () => {
    const at = emptyHome();
    const env = { ...at.env, HARNESS_KERNEL_BIN: "/nowhere/harness-kernel", PATH: "/nowhere" };
    const { exit, report, of } = await doctor({ env });
    expect([exit, report.is_ready]).toEqual([6, false]);
    for (const id of ["git", "kernel"])
      expect(of(id)).toMatchObject({ state: "missing", next: expect.any(String) });
    const { out } = await cli(["doctor", "--no-servers"], { env, columns: 40 });
    expect(out).toContain("✗ Kernel");
    expect(out).toContain("Not ready");
  });

  it("gives each sentence a key of its own under its check, the same on every run, and a next step the key with .next", async () => {
    const at = emptyHome();
    const first = await doctor(at);
    const again = await doctor(at);
    const keys = first.report.checks.map(({ key }) => key);
    expect(new Set(keys).size).toBe(keys.length);
    for (const check of first.report.checks) {
      expect(check.key.startsWith(`${check.id}.`)).toBe(true);
      if (check.next !== undefined) expect(check.next_key).toBe(`${check.key}.next`);
      else expect(check.next_key).toBeUndefined();
    }
    expect(again.report.checks.map(({ key }) => key)).toEqual(keys);
    expect(first.of("node")?.key).toBe("node.ok");
  });

  it("says of a program that gives no answer in time that it is late, and not that it is missing or broken", async () => {
    const at = emptyHome();
    // stands in: a Git and a kernel on a computer that has too much to do, which no test can ask for.
    const slow = folderWith({ git: "#!/bin/sh\nexec /bin/sleep 60\n" });
    chmodSync(join(slow, "git"), 0o755);
    const env = { ...at.env, PATH: `${slow}:${PATH}`, HARNESS_KERNEL_BIN: join(slow, "git") };
    const { exit, of } = await doctor({ ...at, env });
    expect(exit).toBe(0);
    for (const id of ["git", "kernel"])
      expect(of(id)).toMatchObject({
        state: "limited",
        key: `${id}.late`,
        says: "it gave no answer in 10 seconds",
        next: "look again when this computer has less to do",
      });
  }, 60_000);

  it("says that learning is off in a new home, and calls a file broken only when there is one", async () => {
    const { kernel, home } = await kernelHome();
    const at = { appHome: home, env: { PATH, APP_HOME: home, HARNESS_KERNEL_BIN: kernelBinary() } };
    const file = join(home, "config", "killswitch.json");
    try {
      expect(existsSync(file)).toBe(false);
      const { of } = await doctor(at);
      expect(of("switches")).toMatchObject({ state: "ok", key: "switches.off_first" });
      expect(of("switches")?.next).toBeUndefined();
      mkdirSync(join(home, "config"), { recursive: true });
      writeFileSync(file, "{", { mode: 0o600 });
      expect((await doctor(at)).of("switches")).toMatchObject({
        state: "limited",
        key: "switches.fault",
        next: "repair or remove config/killswitch.json",
      });
    } finally {
      await killKernel(kernel);
    }
  });

  it("tells about a broken file and an open folder, and goes on", async () => {
    const at = emptyHome();
    mkdirSync(join(at.appHome, "config"));
    writeFileSync(join(at.appHome, "config/models.json"), "{");
    const { of, report } = await doctor(at);
    expect(of("models")).toMatchObject({ state: "missing", says: "it broke: ERR_USAGE" });
    expect((await cli(["doctor", "--no-servers"], at)).out).toContain("models.json");
    expect(report.checks.at(-1)?.id).toBe("keys");
  });
});

describe("models", () => {
  it("finds a server, chooses nothing, and keeps what the person has written", async () => {
    const at = emptyHome();
    const { port, stop } = await modelServer(["qwen", "μικρό"]);
    const found = await cli(["models", "find", String(port)], at);
    expect([found.exit, found.err]).toEqual([0, ""]);
    expect(found.out).toContain(`local-${port}/μικρό`);
    expect(found.out).toContain("Choose one");
    const file = join(at.appHome, "config/models.json");
    expect(statSync(file).mode & 0o777).toBe(0o600);

    expect((await cli(["models", "use", `local-${port}/qwen`], at)).exit).toBe(0);
    const written = JSON.parse(readFileSync(file, "utf8"));
    written.providers[0].models[0].context_window = 40_000;
    writeFileSync(file, JSON.stringify(written));
    await stop();
    // The server comes back without the chosen model: it stays chosen, with what was written about it.
    const other = await modelServer(["νέο"]);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll(String(port), String(other.port)));
    const { settings } = (
      await cli(["models", "find", String(other.port), "--json"], at)
    ).json() as {
      settings: {
        default: string;
        providers: { models: { id: string; context_window: number }[] }[];
      };
    };
    expect(settings.default).toBe(`local-${other.port}/qwen`);
    expect(settings.providers).toHaveLength(1);
    expect(settings.providers[0]?.models).toMatchObject([
      { id: "νέο" },
      { id: "qwen", context_window: 40_000 },
    ]);
  });

  it("keeps a model with what the person has written about it, also while its server does not offer it", async () => {
    const at = emptyHome();
    const { port, stop } = await modelServer(["a", "b", "c"]);
    await cli(["models", "find", String(port)], at);
    const file = join(at.appHome, "config/models.json");
    const written = JSON.parse(readFileSync(file, "utf8"));
    written.providers[0].models[1].max_output_tokens = 9_000;
    writeFileSync(file, JSON.stringify(written));
    await stop();
    const other = await modelServer(["a"]);
    writeFileSync(file, readFileSync(file, "utf8").replaceAll(String(port), String(other.port)));
    await cli(["models", "find", String(other.port)], at);
    expect(JSON.parse(readFileSync(file, "utf8")).providers[0].models).toMatchObject([
      { id: "a" },
      { id: "b", max_output_tokens: 9_000 },
    ]);
  });

  it("refuses a model that is not set up, with the near ones", async () => {
    const at = emptyHome();
    const { port } = await modelServer(["qwen-large"]);
    await cli(["models", "find", String(port)], at);
    const { exit, err } = await cli(["models", "use", "qwen"], at);
    expect([exit, err]).toEqual([2, expect.stringContaining(`local-${port}/qwen-large`)]);
    expect((await cli(["models", "find", "99999"], at)).exit).toBe(2);
  });

  it("says when nobody answers", async () => {
    const { port, stop } = await modelServer([]);
    await stop();
    expect((await cli(["models", "find", String(port)], emptyHome())).exit).toBe(6);
    expect((await cli(["models"], emptyHome())).out).toContain("models find");
  });
});

describe("a key", () => {
  let at: KernelHome;
  let env: Record<string, string>;
  beforeAll(async () => {
    at = await kernelHome();
    env = { PATH, APP_HOME: at.home, HARNESS_KERNEL_BIN: kernelBinary() };
  });
  afterAll(async () => {
    at.system.close();
    at.owner.close();
    await killKernel(at.kernel);
    await removeHomes();
  });
  const secret = ["sk", "test", "Ω9x8c7v6b5n4m3q2w1"].join("-");

  it("goes in through a pipe or unseen from the terminal, and never comes out", async () => {
    const piped = await cli(["key", "set", "cloud"], { env, input: `${secret}\n` });
    const typed = await cli(["key", "set", "other"], {
      env,
      input: `${secret}\n`,
      isTerminal: true,
    });
    for (const { exit, out, err } of [piped, typed]) {
      expect(exit).toBe(0);
      expect(out + err).not.toContain(secret);
    }
    expect((await cli(["key", "status", "cloud", "--json"], { env })).json()).toEqual({
      name: "cloud",
      is_set: true,
    });
    expect((await cli(["key", "delete", "cloud"], { env })).exit).toBe(0);
    expect((await cli(["key", "status", "cloud"], { env })).out).toContain("not stored");
  });

  it("is not taken from the words of the command, and an empty one changes nothing", async () => {
    const wrong = await cli(["key", "set", secret], { env });
    expect(wrong.exit).toBe(2);
    expect(wrong.err).not.toContain(secret);
    expect((await cli(["key", "set", "cloud", secret], { env })).exit).toBe(2);
    for (const input of ["", "\n"])
      expect((await cli(["key", "set", "empty"], { env, input })).exit).toBe(3);
    expect((await cli(["key", "set", "two"], { env, input: "a\nb\n" })).exit).toBe(2);
    expect((await cli(["key", "status", "empty"], { env })).out).toContain("not stored");
  });

  it("is missing for a provider until it is stored, and the doctor says so", async () => {
    mkdirSync(join(at.home, "config"), { recursive: true });
    const provider = {
      id: "cloud",
      dialect: "openai",
      base_url: "https://models.example/v1",
      secret: "cloud",
      models: [{ id: "m" }],
    };
    writeFileSync(
      join(at.home, "config/models.json"),
      JSON.stringify({ default: "cloud/m", providers: [provider] }),
    );
    // The person here reads which one. What goes into a report says only how many.
    expect((await cli(["doctor", "--no-servers"], { env })).out).toMatch(/Keys.*missing: cloud/);
    expect((await doctor({ env })).of("keys")).toMatchObject({
      ...{ state: "limited", says: "missing: 1 key" },
    });
    await cli(["key", "set", "cloud"], { env, input: secret });
    const { of, exit } = await doctor({ env });
    expect([exit, of("keys")?.state, of("kernel")?.state]).toEqual([0, "ok", "ok"]);
    expect(of("switches")?.says).toContain("off");
  });
});
