/**
 * Starts the real kernel binary in a temporary app home. Tests use it for the wire behavior that only the real
 * kernel can show. Setup calls (sessions) go through a plain socket, not through the client under test.
 */
import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, mkdtemp, readFile, rm, symlink } from "node:fs/promises";
import { connect, type Socket } from "node:net";
import { tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

/** The words of all processes of a busy computer are more than the usual megabyte, and a part of them would hide one. */
const ALL_PROCESSES = 64 * 1024 * 1024;

const HERE = dirname(fileURLToPath(import.meta.url));
/** The repository of this worktree: support → client → test → protocol → packages → root. */
const ROOT = resolve(HERE, "../../../../..");

/** The binary that `scripts/check.sh` builds into this worktree's own target folder. */
export function kernelBinary(): string {
  const path = process.env.HARNESS_KERNEL_BIN ?? join(ROOT, ".cache/target/debug/harness-kernel");
  if (!existsSync(path)) {
    throw new Error(
      `the kernel binary is missing; build it with scripts/check.sh --only build-rust`,
    );
  }
  return path;
}

/**
 * A folder with links to the kernel and to the programs that it looks for beside itself, and the way to the kernel in it. A test can take
 * one of them away there. A link is no new program, so the system does not check it again.
 */
export async function linkedKernel(folder: string): Promise<string> {
  await mkdir(folder);
  const own = dirname(kernelBinary());
  for (const name of ["harness-kernel", "harness-code"]) {
    await symlink(join(own, name), join(folder, name));
  }
  return join(folder, "harness-kernel");
}

const made: string[] = [];

/** A fresh app home. A short name keeps the socket path below the 103 bytes that the system allows. */
export async function makeHome(long = false): Promise<string> {
  const base = await mkdtemp(join(tmpdir(), "hk-"));
  made.push(base);
  const home = long ? join(base, "x".repeat(110)) : join(base, "home");
  await mkdir(home, { recursive: true, mode: 0o700 });
  return home;
}

/**
 * Removes a home when this program dies, however it dies. The default start of `ensureKernel` makes a kernel that
 * outlives its caller, so a test that uses it needs this: a kernel whose socket is gone stops by itself. The guard is a
 * small process that waits for the end of its standard input, a pipe that only this program holds.
 */
export function removeHomeWithThisProgram(home: string): ChildProcess {
  const waits =
    "process.stdin.on('end', () => require('node:fs').rmSync(process.argv[1], { recursive: true, force: true })).resume()";
  const guard = spawn(process.execPath, ["-e", waits, home], {
    stdio: ["pipe", "ignore", "ignore"],
    detached: true,
  });
  guard.unref();
  return guard;
}

/** The process IDs of the kernels that serve a home. */
export function kernelsOf(home: string): number[] {
  const listing = spawnSync("ps", ["-Ao", "pid=,args="], {
    encoding: "utf8",
    maxBuffer: ALL_PROCESSES,
  }).stdout;
  return listing
    .split("\n")
    .filter((line) => line.includes(`--app-home ${home}`) && line.includes("harness-kernel"))
    .map((line) => Number.parseInt(line, 10));
}

/**
 * This computer while nothing else works on it, in the files that Linux has, beside a home. It stands in for the load of the moment, which
 * is outside of us: with other checks beside this one the kernel rightly lets background work wait, and no test could ask for any. The
 * kernel reads it with its own code. A test of the load itself names another folder in `HARNESS_SENSORS`.
 */
function quietComputer(appHome: string): string {
  const folder = `${appHome}-machine`;
  mkdirSync(join(folder, "proc"), { recursive: true });
  mkdirSync(join(folder, "sys/class/power_supply"), { recursive: true });
  const [all, free] = [totalmem() / 1024, Math.floor(totalmem() / 2048)];
  writeFileSync(join(folder, "proc/meminfo"), `MemTotal: ${all} kB\nMemAvailable: ${free} kB\n`);
  writeFileSync(join(folder, "proc/loadavg"), "0.00 0.05 0.01 1/500 12345\n");
  return folder;
}

const passphraseOf = (appHome: string): string => join(`${appHome}-machine`, "passphrase");

/**
 * From its next start on the kernel of this home has a vault on the disk, as a release build. Without it a debug build keeps its keys in its
 * memory, and no test can write a word of the gate with the mark of that kernel (`word-probe`, which also makes the vault).
 */
export function keepSecrets(appHome: string): void {
  mkdirSync(`${appHome}-machine`, { recursive: true });
  writeFileSync(passphraseOf(appHome), "μόνο για δοκιμή, 24 letters", { mode: 0o600 });
  probeWord(appHome, "");
}

/** Writes down a word of the gate, as the kernel of this home does it. */
export function probeWord(appHome: string, input: string): void {
  const probe = join(dirname(kernelBinary()), "word-probe");
  const done = spawnSync(probe, [appHome, passphraseOf(appHome)], { input, encoding: "utf8" });
  if (done.status !== 0) throw new Error(done.stderr);
}

/** A program of the test may write its last file, such as the code that Node keeps, in the moment in which its home goes. */
const REMOVE = { recursive: true, force: true, maxRetries: 5, retryDelay: 100 } as const;

/** Removes a home that this process made. Its kernel has ended: a living one still writes into it. */
export async function removeHome(home: string): Promise<void> {
  const base = made.find((one) => home.startsWith(`${one}/`));
  if (base === undefined) return;
  made.splice(made.indexOf(base), 1);
  await rm(base, REMOVE);
}

/**
 * Removes every home that this process made. A kernel that still lives writes into its home, and then the removal fails now and then. So it is
 * an error every time.
 */
export async function removeHomes(): Promise<void> {
  const alive = made.filter((base) => kernelsOf(base).length > 0);
  if (alive.length > 0) throw new Error(`a kernel still writes into ${alive.join(" and ")}`);
  for (const base of made.splice(0)) await rm(base, REMOVE);
}

export interface RunningKernel {
  readonly child: ChildProcess;
  readonly exited: Promise<number | null>;
}

/**
 * A freshly built kernel needs long for its first start: macOS looks at a new program first, and many test files start
 * it in the same second. One that ends is noticed at once, so only a kernel that hangs costs this time.
 */
const KERNEL_WAIT_MS = 60_000;

/**
 * Starts the kernel and waits until its socket accepts connections. `fault` is a HARNESS_FAULT value.
 *
 * The kernel is started with `--stop-when-stdin-closes` and its standard input is a pipe that this program holds. The
 * kernel stops when the pipe closes, which happens when this program exits, however it dies (a killed process runs no
 * exit handler, but the system closes its pipes). So no kernel outlives the test program that started it.
 *
 * What the kernel says goes into a file beside its home, so a start that fails tells why.
 */
export async function startKernel(
  appHome: string,
  fault?: string,
  program = kernelBinary(),
): Promise<RunningKernel> {
  const env: NodeJS.ProcessEnv = { HARNESS_SENSORS: quietComputer(appHome), ...process.env };
  delete env.HARNESS_FAULT;
  if (fault !== undefined) env.HARNESS_FAULT = fault;
  const passphrase = passphraseOf(appHome);
  const vault = existsSync(passphrase)
    ? ["--secret-store", "vault", "--vault-passphrase-file", passphrase]
    : [];
  const words = ["--app-home", appHome, "--stop-when-stdin-closes", ...vault];
  const said = `${appHome}-said`;
  const mouth = openSync(said, "w", 0o600);
  const child = spawn(program, words, { env, stdio: ["pipe", "ignore", mouth] });
  closeSync(mouth);
  const exited = new Promise<number | null>((resolveExit) => {
    child.once("exit", (code) => {
      resolveExit(code);
    });
  });
  const socket = join(appHome, "run", "kernel.sock");
  const deadline = Date.now() + KERNEL_WAIT_MS;
  for (;;) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(
        `the kernel stopped at start with code ${child.exitCode ?? child.signalCode}: ${readFileSync(said, "utf8").slice(-1_000)}`,
      );
    }
    if (existsSync(socket) && (await accepts(socket))) break;
    if (Date.now() > deadline) {
      child.kill("SIGKILL");
      throw new Error("the kernel did not open its socket within a minute");
    }
    await new Promise((done) => setTimeout(done, 25));
  }
  return { child, exited };
}

/** Kills the kernel with SIGKILL, as a crash would, and waits until it is gone. */
export async function killKernel(kernel: RunningKernel): Promise<void> {
  if (kernel.child.exitCode === null && kernel.child.signalCode === null) {
    kernel.child.kill("SIGKILL");
  }
  await kernel.exited;
}

/**
 * Asks the kernel of a home to shut down, then waits until it has exited. A home is only removed after this, so
 * that the kernel does not write into it while it is being removed.
 */
export async function stopKernelAt(appHome: string): Promise<void> {
  // intentionally ignored: a home with no running kernel has no socket to ask, so there is nothing to stop
  await systemCall(appHome, "kernel.shutdown", {}).catch(() => undefined);
  const socketPath = join(appHome, "run", "kernel.sock");
  const until = Date.now() + KERNEL_WAIT_MS;
  // The socket closes first; the process ends when its ledger is closed.
  while ((await accepts(socketPath)) || kernelsOf(appHome).length > 0) {
    if (Date.now() > until) throw new Error("the kernel did not stop within a minute");
    await new Promise((done) => setTimeout(done, 25));
  }
}

/** True when the socket accepts a connection. It sends nothing, so the kernel's reply counter does not move. */
async function accepts(socketPath: string): Promise<boolean> {
  return new Promise<boolean>((resolveAccept) => {
    const socket = connect(socketPath);
    socket.once("connect", () => {
      socket.destroy();
      resolveAccept(true);
    });
    socket.once("error", () => resolveAccept(false));
  });
}

/** One call with the system token, outside the client under test. For setup only. */
export async function systemCall(
  appHome: string,
  method: string,
  params: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  const token = (await readFile(join(appHome, "run", "system.token"), "utf8")).trim();
  const socket: Socket = connect(join(appHome, "run", "kernel.sock"));
  const lines: string[] = [];
  let buffered = "";
  socket.on("data", (chunk: Buffer) => {
    buffered += chunk.toString("utf8");
    let at = buffered.indexOf("\n");
    while (at >= 0) {
      lines.push(buffered.slice(0, at));
      buffered = buffered.slice(at + 1);
      at = buffered.indexOf("\n");
    }
  });
  const waitForLines = async (count: number): Promise<void> => {
    const until = Date.now() + 5000;
    while (lines.length < count) {
      if (Date.now() > until) throw new Error("no answer from the kernel");
      await new Promise((done) => setTimeout(done, 5));
    }
  };
  await new Promise<void>((done, fail) => {
    socket.once("error", fail);
    socket.once("connect", () => done());
  });
  socket.write(
    `${JSON.stringify({
      jsonrpc: "2.0",
      id: "setup-hs",
      method: "kernel.handshake",
      params: {
        protocol: { major: 1, minor: 0 },
        client_name: "test-setup",
        client_version: "0.1.0",
        capabilities: ["kernel", "ledger"],
        session_token: token,
      },
    })}\n`,
  );
  await waitForLines(1);
  socket.write(`${JSON.stringify({ jsonrpc: "2.0", id: "setup-1", method, params })}\n`);
  await waitForLines(2);
  socket.destroy();
  return JSON.parse(lines[1] ?? "null") as Record<string, unknown>;
}
