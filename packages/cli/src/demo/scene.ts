/**
 * The world of the demo: a temporary home with projects of the same name, a real kernel that keeps nothing outside of it, and a recording in
 * the place of a model. Nothing of the person is read or changed, and nothing leaves this computer.
 */
import { type ChildProcess, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { BRAND, ensureKernel, KernelClient, KernelError } from "@harness/protocol";
import {
  type Cassette,
  createSyntheticWorld,
  type EgressGuard,
  installEgressGuard,
  type ReplayServer,
  type SyntheticWorld,
  startReplayServer,
} from "@harness/testkit";
import { NotAvailable } from "../errors.ts";
import { actsOf, keepAnswer } from "../work/folders.ts";
import { projectAt } from "../work/project.ts";
import { type Around, cli, type Said } from "./stage.ts";

/** So small that the conversation has to be shortened before the second request of the person. */
const WINDOW = 9_600;
const ANSWER = 1_024;
/** A kernel that this program could not stop ends by itself after this time. */
const IDLE_SECONDS = 60;
const STOP_MS = 10_000;
/** 128 and the number of the signal, as a shell shows it. */
const HANGUP = 129;

export interface Scene {
  /** The surroundings of a program in this world. */
  readonly env: Record<string, string>;
  readonly world: SyntheticWorld;
  readonly server: ReplayServer;
  readonly system: KernelClient;
  readonly guard: EgressGuard;
  /** Lets the tests of a project of this world run, one that was added to it. */
  startsItsTests(folder: string): Promise<void>;
  /** Runs a command as the person of this world. */
  play(words: readonly string[], around?: Around): Promise<Said>;
  close(): Promise<void>;
}

export async function openScene(
  binary: string,
  cassette: Cassette,
  interrupted: AbortSignal,
  window = WINDOW,
): Promise<Scene> {
  const world = await createSyntheticWorld();
  const ends: (() => Promise<void> | void)[] = [() => world.cleanup()];
  const atOnce = endsAtOnce(world.root);
  const close = async () => {
    const errors: unknown[] = [];
    // One that fails keeps none of the others from ending.
    for (const end of ends.splice(0).reverse()) {
      try {
        await end();
      } catch (error) {
        errors.push(error);
      }
    }
    atOnce.over();
    if (errors.length > 0) throw errors[0];
  };
  try {
    const server = await startReplayServer(cassette);
    ends.push(() => server.close());
    // The name is short, because the path of a socket may have about a hundred letters.
    const appHome = join(world.root, "app");
    mkdirSync(join(appHome, "config"), { recursive: true, mode: 0o700 });
    // The programs of this world know the kernel by a name that goes before it does. A task in the background that begins only then would start
    // another one, which keeps its secrets where the person has theirs and lets the folder come back.
    const named = join(world.root, "kernel");
    symlinkSync(binary, named);
    const env = {
      ...world.env,
      APP_HOME: appHome,
      HARNESS_KERNEL_BIN: named,
      // Whoever reads the report sees the words of the program and not its colors.
      NO_COLOR: "1",
      // This home is gone in a few minutes. At its end a program would write about a thousand files of compiled code into it, on a busy disk
      // for longer than the end of the demo waits, and the folder would stay.
      NODE_DISABLE_COMPILE_CACHE: "1",
    };
    const kernel = await startKernel(appHome, binary, env, world.root, atOnce.owns);
    ends.push(kernel.stop, () => rmSync(named));
    const guard = installEgressGuard({
      allowLoopbackPorts: [server.port],
      reportFile: join(world.root, "outgoing.jsonl"),
    });
    ends.push(() => guard.uninstall());
    writeFileSync(join(appHome, "config", "models.json"), modelsFile(server, cassette, window), {
      mode: 0o600,
    });
    const play = (words: readonly string[], around: Around = {}) =>
      cli(words, { env, cwd: world.home, interrupted, ...around });
    for (const words of [
      ["sandbox", "open", dirname(process.execPath), "--yes"],
      ["flags", "set", "context.compaction", "on"],
    ]) {
      const { exit, err } = await play(words);
      if (exit !== 0) throw new Error(`the demo could not be prepared: ${err}`);
    }
    /** This program has made the folder and everything in it, so it says the yes for its tests that a person says once. */
    const startsItsTests = async (folder: string) => {
      const { root } = (await projectAt(folder, env)).ref;
      const acts = await actsOf(root);
      if (acts.length > 0) await keepAnswer(appHome, { root, answer: "yes", acts });
    };
    for (const { root } of Object.values(world.projects)) await startsItsTests(root);
    return { env, startsItsTests, world, server, system: kernel.system, guard, play, close };
  } catch (error) {
    await close();
    if (error instanceof KernelError && error.code === "ERR_SOCKET_PATH")
      throw new NotAvailable(
        `the demo works in the temporary folder, and the name of that is too long here. Give it a short one: TMPDIR=/tmp ${BRAND.command} demo`,
      );
    throw error;
  }
}

/**
 * A second Ctrl-C and a closed window end this program at once, and nothing that waits is done any more. What is left then is done without
 * waiting: the kernel is told to end, and the folder goes.
 */
function endsAtOnce(root: string): { owns(child: ChildProcess): void; over(): void } {
  const children: ChildProcess[] = [];
  const atExit = () => {
    rmSync(join(root, "kernel"), { force: true });
    for (const child of children) child.kill("SIGTERM");
    // As `cleanup` does it: a run that is just ending may still write.
    rmSync(root, { recursive: true, force: true, maxRetries: 12, retryDelay: 100 });
  };
  const atHangup = () => process.exit(HANGUP);
  process.once("exit", atExit);
  process.once("SIGHUP", atHangup);
  return {
    owns: (child) => void children.push(child),
    over: () => {
      process.off("exit", atExit);
      process.off("SIGHUP", atHangup);
    },
  };
}

const modelsFile = ({ url }: ReplayServer, { model }: Cassette, window: number): string =>
  JSON.stringify({
    default: `replay/${model.id}`,
    providers: [
      {
        id: "replay",
        dialect: "openai",
        base_url: `${url}/v1`,
        models: [{ id: model.id, context_window: window, max_output_tokens: ANSWER }],
      },
    ],
  });

/** A kernel whose secrets lie in the folder of the demo. The one of a release would take the keychain of the person. */
async function startKernel(
  appHome: string,
  binary: string,
  env: Record<string, string>,
  root: string,
  owns: (child: ChildProcess) => void,
): Promise<{ system: KernelClient; stop: () => Promise<void> }> {
  const passphrase = join(root, "passphrase");
  writeFileSync(passphrase, randomBytes(32).toString("hex"), { mode: 0o600 });
  const store = ["--secret-store", "vault", "--vault-passphrase-file", passphrase];
  let child: ChildProcess | undefined;
  await ensureKernel({
    appHome,
    binary,
    idleExitSeconds: IDLE_SECONDS,
    spawn: (program, args) => {
      child = spawn(program, [...args, ...store], { stdio: "ignore", detached: true, env });
      owns(child);
      child.on("error", () => undefined); // intentionally ignored: a kernel that did not start gives no answer, and that is the error
      return child;
    },
  });
  const system = await KernelClient.connect({ appHome, as: "system" });
  const stop = async () => {
    // intentionally ignored: a kernel that has gone already cannot be asked, and its end is looked at below
    await system.call("kernel.shutdown", {}).catch(() => undefined);
    system.close();
    if (child === undefined || child.exitCode !== null || child.signalCode !== null) return;
    const late = new AbortController();
    await Promise.race([once(child, "exit"), pause(STOP_MS, null, { signal: late.signal })]);
    late.abort();
  };
  return { system, stop };
}
