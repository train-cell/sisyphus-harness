import { type ChildProcess, spawn } from "node:child_process";
import { once } from "node:events";
import { chmodSync, existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ensureKernel } from "../../src/client/ensure.ts";
import { KernelError } from "../../src/client/errors.ts";
import type { FakeKernel } from "./support/fake-kernel.ts";
import { fakeHome } from "./support/fixtures.ts";
import {
  kernelBinary,
  kernelsOf,
  makeHome,
  removeHomes,
  removeHomeWithThisProgram,
  stopKernelAt,
} from "./support/real-kernel.ts";

const servers: FakeKernel[] = [];
const homes: string[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
  for (const home of homes.splice(0)) await stopKernelAt(home);
  await removeHomes();
});

/** A spawn that counts its calls. `real` starts the binary; otherwise it starts a process that does nothing. */
function countingSpawn(real: boolean): {
  readonly calls: number;
  readonly args: readonly string[];
  spawn: (binary: string, args: string[]) => ChildProcess;
} {
  const counter = { calls: 0, args: [] as string[] };
  return {
    get calls() {
      return counter.calls;
    },
    get args() {
      return counter.args;
    },
    spawn: (binary, args) => {
      counter.calls += 1;
      counter.args = args;
      // The pipe ends with this program, and the kernel with the pipe: no test leaves a kernel behind.
      if (real) {
        return spawn(binary, [...args, "--stop-when-stdin-closes"], {
          stdio: ["pipe", "ignore", "ignore"],
        });
      }
      return spawn(process.execPath, ["-e", ""]);
    },
  };
}

describe("ensureKernel", () => {
  it("starts the kernel of HARNESS_KERNEL_BIN when none runs, and finds it when one does", async () => {
    const home = await makeHome();
    homes.push(home);
    const guard = removeHomeWithThisProgram(home);
    const first = await ensureKernel({ appHome: home, binary: kernelBinary(), deadlineMs: 10_000 });
    expect(first.started).toBe(true);
    expect(first.serverVersion).toBe("0.1.0");
    expect(first.protocolMajor).toBe(1);
    const second = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      deadlineMs: 10_000,
    });
    expect(second.started).toBe(false);
    expect(second.instanceId).toBe(first.instanceId);
    await stopKernelAt(home);
    guard.kill();
    expect(kernelsOf(home)).toEqual([]);
  });

  it("leaves no kernel behind when the program that asked for it is killed and its home goes", async () => {
    const home = await makeHome();
    homes.push(home);
    const program = spawn(
      process.execPath,
      [
        "--no-warnings",
        fileURLToPath(new URL("support/ensure-program.ts", import.meta.url)),
        home,
        kernelBinary(),
      ],
      { stdio: ["ignore", "pipe", "inherit"] },
    );
    try {
      await once(program.stdout, "data");
      expect(kernelsOf(home)).toHaveLength(1);
    } finally {
      program.kill("SIGKILL");
    }
    await vi.waitFor(() => expect(kernelsOf(home)).toEqual([]), { timeout: 60_000, interval: 100 });
  });

  it("starts a kernel that stops by itself when nobody uses it, or stays when the caller asks for it", async () => {
    const home = await makeHome();
    homes.push(home);
    const usual = countingSpawn(true);
    await ensureKernel({ appHome: home, binary: kernelBinary(), spawn: usual.spawn });
    expect(usual.args).toEqual(["--app-home", home, "--idle-exit", "1800"]);
    await stopKernelAt(home);
    // One second without a client, and it goes; the next call starts another one.
    const short = countingSpawn(true);
    const first = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      idleExitSeconds: 1,
      spawn: short.spawn,
    });
    await vi.waitFor(() => expect(kernelsOf(home)).toEqual([]), {
      timeout: 60_000,
      interval: 100,
    });
    const stays = countingSpawn(true);
    const second = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      idleExitSeconds: 0,
      spawn: stays.spawn,
    });
    expect(second.started).toBe(true);
    expect(second.instanceId).not.toBe(first.instanceId);
    expect(stays.args.slice(-2)).toEqual(["--idle-exit", "0"]);
  });

  it("starts one kernel when ten callers ask at once", async () => {
    const home = await makeHome();
    homes.push(home);
    const counter = countingSpawn(true);
    const results = await Promise.all(
      Array.from({ length: 10 }, () =>
        ensureKernel({
          appHome: home,
          binary: kernelBinary(),
          deadlineMs: 10_000,
          spawn: counter.spawn,
        }),
      ),
    );
    const instances = new Set(results.map((result) => result.instanceId));
    expect(instances.size).toBe(1);
    expect(results.filter((result) => result.started)).toHaveLength(1);
    expect(counter.calls).toBeLessThanOrEqual(1);
  });

  it("refuses a kernel of another protocol major and starts nothing", async () => {
    const { home, fake } = await fakeHome("plain", (hook) => {
      if (hook.request.method !== "kernel.handshake") return false;
      hook.write(
        `${JSON.stringify({ jsonrpc: "2.0", id: hook.request.id, result: { protocol: { major: 2, minor: 0 }, server_version: "9.0.0", capabilities: [], instance_id: "other" } })}\n`,
      );
      return true;
    });
    servers.push(fake);
    const counter = countingSpawn(false);
    const error = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      spawn: counter.spawn,
    }).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(KernelError);
    expect((error as KernelError).code).toBe("ERR_PROTOCOL_VERSION");
    expect((error as KernelError).details).toEqual({ client_major: 1, server_major: 2 });
    expect(counter.calls).toBe(0);
  });

  it("starts a kernel when the one on the socket is going away and drops its connections", async () => {
    const home = await makeHome();
    homes.push(home);
    await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
    const leaving = createServer((socket) => socket.destroy());
    await new Promise<void>((done) => leaving.listen(join(home, "run", "kernel.sock"), done));
    try {
      const info = await ensureKernel({
        appHome: home,
        binary: kernelBinary(),
        spawn: countingSpawn(true).spawn,
      });
      expect(info.started).toBe(true);
    } finally {
      // Node removes the file at the path when the server closes, and by now that is the socket of the kernel.
      await stopKernelAt(home);
      leaving.close();
    }
  });

  it("never deletes a socket or a lock file, and says when no kernel came up in time", async () => {
    const home = await makeHome();
    homes.push(home);
    await mkdir(join(home, "run"), { recursive: true, mode: 0o700 });
    writeFileSync(join(home, "run", "kernel.sock"), "stale");
    writeFileSync(join(home, "run", "kernel.lock"), "lock");
    const counter = countingSpawn(false);
    const error = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      deadlineMs: 300,
      spawn: counter.spawn,
    }).catch((caught: unknown) => caught);
    expect((error as KernelError).code).toBe("ERR_KERNEL_START");
    expect((error as KernelError).outcome).toBe("not_sent");
    expect(readFileSync(join(home, "run", "kernel.sock"), "utf8")).toBe("stale");
    expect(existsSync(join(home, "run", "kernel.lock"))).toBe(true);
    expect(counter.calls).toBe(1);
  });

  it("tells the last words of a program that has ended, and nothing of one that still runs", async () => {
    const home = await makeHome();
    homes.push(home);
    const says = "echo 'harness-kernel: it works with fewer open files' >&2";
    // stands in: a kernel with two things to say. The real one says only its reason, unless the system gives it few open files.
    const startOf = async (last: string, wait = {}): Promise<KernelError> => {
      const binary = join(home, "says");
      writeFileSync(binary, `#!/bin/sh\n${says}\n${last}\n`, { mode: 0o700 });
      const failed = ensureKernel({ appHome: home, binary, ...wait });
      return failed.then(
        () => Promise.reject(new Error("no kernel can be there")),
        (caught: KernelError) => caught,
      );
    };
    const ended = await startOf("echo 'harness-kernel: the ledger is damaged: x' >&2; exit 3");
    expect(ended.message).toBe("the kernel did not start: the ledger is damaged: x");
    expect(ended.details).toMatchObject({ reason: "the ledger is damaged: x" });
    // The system can look at a new file for longer than this, so only what has not ended has a short time here.
    const slow = await startOf("exec sleep 3", { deadlineMs: 1_500 });
    expect(slow.message).toMatch(/^no kernel answered on its socket within \d+ ms$/);
    expect(slow.details).not.toHaveProperty("reason");
  });

  it("says at once why a kernel refuses to start, and waits for one that is slow", async () => {
    const home = await makeHome();
    homes.push(home);
    // The home belongs to somebody else in the eyes of the kernel, so it ends with 3.
    chmodSync(home, 0o777);
    // Three commands one after the other, as a person tries them: nobody waits for a kernel that has said no.
    for (let time = 0; time < 3; time += 1) {
      const error = await ensureKernel({ appHome: home, binary: kernelBinary() }).catch(
        (caught: unknown) => caught,
      );
      expect((error as KernelError).code).toBe("ERR_KERNEL_START");
      expect((error as KernelError).message).toContain("is writable by others");
      expect((error as KernelError).details?.["waited_ms"]).toBeLessThan(8_000);
    }
    chmodSync(home, 0o700);
    // As when the system looks at a new program first: nothing happens for longer than ten seconds.
    const info = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      spawn: (binary, args) =>
        spawn(
          "/bin/sh",
          ["-c", 'sleep 12; exec "$0" "$@"', binary, ...args, "--stop-when-stdin-closes"],
          {
            stdio: ["pipe", "ignore", "ignore"],
          },
        ),
    });
    expect(info.started).toBe(true);
  });

  it("says at once that the program cannot be run, or that it was killed", async () => {
    const home = await makeHome();
    homes.push(home);
    const binary = join(home, "kernel");
    const refused = async () =>
      (await ensureKernel({ appHome: home, binary }).catch(
        (caught: unknown) => caught,
      )) as KernelError;
    writeFileSync(binary, "#!/bin/sh\nexit 0\n", { mode: 0o600 });
    const closed = await refused();
    expect(closed.message).toMatch(/^the kernel did not start: .*EACCES/);
    expect(closed.details?.["waited_ms"]).toBeLessThan(8_000);
    // macOS does this to a program whose signature does not fit, for example after a copy over the old one.
    chmodSync(binary, 0o700);
    writeFileSync(binary, `#!/bin/sh\ntouch '${home}/ended'\nkill -9 $$\n`);
    const killed = await refused();
    expect(killed.message).toBe(
      "the kernel did not start: the system or somebody has ended it (SIGKILL)",
    );
    // The system looks at a new file before its first start, so the time counts from the end of the program.
    expect(Date.now() - statSync(join(home, "ended")).mtimeMs).toBeLessThan(8_000);
  });

  it("waits for another kernel that has the lock and is not ready yet, though its own start has ended", async () => {
    const home = await makeHome();
    homes.push(home);
    // stands in: the kernel that lost the race for the lock. The real one says this after five seconds.
    const says = "harness-kernel: another instance holds the lock but does not answer: x";
    const binary = join(home, "second");
    const ended = join(home, "ended");
    writeFileSync(binary, `#!/bin/sh\necho '${says}' >&2\ntouch '${ended}'\nexit 3\n`, {
      mode: 0o700,
    });
    const mine = ensureKernel({ appHome: home, binary });
    // The system looks at a new file first, however long that takes. Then a refusal would come at once.
    while (!existsSync(ended)) await new Promise((done) => setTimeout(done, 50));
    await new Promise((done) => setTimeout(done, 1_000));
    const other = spawn(kernelBinary(), ["--app-home", home, "--stop-when-stdin-closes"], {
      stdio: ["pipe", "ignore", "ignore"],
    });
    try {
      expect((await mine).serverVersion).toBe("0.1.0");
    } finally {
      other.stdin.end();
    }
    // These are the words of the real one: when they change, this waits no more, and nobody would notice.
    const source = readFileSync(
      fileURLToPath(new URL("../../../../crates/harness-kernel/src/cli.rs", import.meta.url)),
      "utf8",
    );
    expect(source).toContain("harness-kernel: another instance holds the lock but does not answer");
  });

  it("names the binary variable when no binary is given and the variable is not set", async () => {
    const home = await makeHome();
    homes.push(home);
    const saved = process.env.HARNESS_KERNEL_BIN;
    delete process.env.HARNESS_KERNEL_BIN;
    try {
      const error = await ensureKernel({ appHome: home }).catch((caught: unknown) => caught);
      expect((error as KernelError).code).toBe("ERR_KERNEL_BINARY");
      expect((error as KernelError).message).toContain("HARNESS_KERNEL_BIN");
    } finally {
      if (saved !== undefined) process.env.HARNESS_KERNEL_BIN = saved;
    }
  });

  it("refuses a socket path that is too long before it starts anything", async () => {
    const home = await makeHome(true);
    homes.push(home);
    const counter = countingSpawn(false);
    const error = await ensureKernel({
      appHome: home,
      binary: kernelBinary(),
      spawn: counter.spawn,
    }).catch((caught: unknown) => caught);
    expect((error as KernelError).code).toBe("ERR_SOCKET_PATH");
    expect(counter.calls).toBe(0);
  });
});
