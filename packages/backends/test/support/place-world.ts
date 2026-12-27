/** A run over the real kernel with a place of the owner, and a person who answers each question. */
import { existsSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { makeHome } from "../../../protocol/test/client/support/real-kernel.ts";
import type { Question, Tool } from "../../../tools/src/index.ts";
import { ALL_OFF } from "../../../tools/src/settings.ts";
import {
  type KernelWorld,
  type KernelWorldOptions,
  kernelWorld,
  onClose,
} from "../../../tools/test/support/kernel-world.ts";
import { type Container, DOCKER_FLAG, dockerTool, type Place, SSH_FLAG } from "../../src/index.ts";

export const IMAGE = `registry.example.com/python@sha256:${"0123456789abcdef".repeat(4)}`;

export interface PlaceWorld extends KernelWorld {
  /** What the person was asked, in order. */
  readonly asked: Question[];
  /** The public half of each remote place, whose key the kernel has made. */
  readonly publicKeys: readonly string[];
}

/** `yes: false`: the person says no. `isShown`: the model has the tool without a search, so a test sees what the tool itself says. */
export async function placeWorld(
  places: readonly Place[],
  toolOf: (kernel: Parameters<NonNullable<KernelWorldOptions["fill"]>>[0]["kernel"]) => Tool,
  {
    files = {},
    yes = true,
    isShown = false,
  }: { files?: Record<string, string>; yes?: boolean; isShown?: boolean } = {},
): Promise<PlaceWorld> {
  const asked: Question[] = [];
  const at: { world?: KernelWorld } = {};
  const world = await kernelWorld(
    { "a.txt": "x", ...files },
    {},
    {
      settings: { ...ALL_OFF, codeMode: true, deferral: !isShown },
      fill: async ({ kernel, registry }) => {
        const tool = toolOf(kernel);
        registry.replace(tool.source, [tool]);
        return undefined;
      },
      // stands in: the person at the screen. Their answer is written into the real kernel, as the screen does it.
      approver: {
        ask: async (question) => {
          const { request, contract, wallMs } = question;
          if (at.world === undefined || request === null) throw new Error("not ready");
          const { system, owner, store } = at.world;
          const { approval } = await system.call("trust.approval_create", {
            run_id: contract.run_id,
            lease_epoch: (await store.open()).run.lease_epoch,
            request,
            ...(wallMs === undefined ? {} : { wall_ms: wallMs }),
          });
          // Only now is there a question that a person can see.
          asked.push(question);
          const { approval_id, decision_revision } = approval;
          await owner.call("trust.approval_resolve", {
            approval_id,
            decision: yes ? "approved" : "denied",
            decided_by: { kind: "owner", id: "owner" },
            decided_by_surface: "tui",
            decision_revision,
            decided_utc: "2026-12-26T10:00:00.000Z",
          });
          return yes ? { yes, approvalId: approval_id } : { yes, reason: "the person said no" };
        },
      },
    },
  );
  at.world = world;
  for (const flag_id of [DOCKER_FLAG.flag_id, SSH_FLAG.flag_id]) {
    await world.owner.call("flags.set", {
      flag_id,
      model_id: "*",
      value: { kind: "switch", value: true },
      default_value: { kind: "switch", value: false },
      proven_benefit: false,
    });
  }
  const publicKeys: string[] = [];
  for (const place of places) {
    const { public_key } = await world.owner.call("trust.place_add", { place });
    if (public_key !== null) publicKeys.push(public_key);
  }
  return { ...world, asked, publicKeys };
}

/** One call of a tool that only the search finds: its definition first, then the call. */
export async function callHidden(
  at: KernelWorld,
  name: string,
  values: unknown,
  signal?: AbortSignal,
): ReturnType<KernelWorld["call"]> {
  await at.call("tool_search", { load: [name] });
  return at.call("tool_search", { call: name, arguments: values }, signal);
}

export interface Daemon {
  readonly place: Container;
  say(word: "away" | "hangs"): void;
  hasNoImage(): void;
  /** The place with a program that is there for every question, and gone when the container is to start. */
  leaves(): Container;
  /** The words of each call, in order. */
  calls(): string[][];
}

// stands in: `docker` with its daemon. Its own first lines say what it can show and what it cannot.
const PROGRAM = fileURLToPath(
  new URL("../../../../crates/harness-trust/tests/stand-ins/docker", import.meta.url),
);

/** Its folder goes with the kernel of the test. */
export async function newDaemon(change: Partial<Container> = {}): Promise<Daemon> {
  const folder = await makeHome();
  const socket = join(folder, "docker.sock");
  const server = createServer().listen(socket);
  await new Promise((resolve) => server.once("listening", resolve));
  onClose(async () => void server.close());
  const images = join(folder, "images");
  writeFileSync(images, IMAGE);
  const place: Container = {
    kind: "container",
    name: "tests",
    image: IMAGE,
    access: "read",
    memory_mb: 256,
    cpus: 1,
    pids: 64,
    minutes: 5,
    program: PROGRAM,
    socket,
    ...change,
  };
  return {
    place,
    say: (word) => writeFileSync(join(folder, word), ""),
    hasNoImage: () => writeFileSync(images, ""),
    leaves: () => {
      const program = join(folder, "docker");
      symlinkSync(PROGRAM, program);
      writeFileSync(join(folder, "leaves"), "");
      return { ...place, program };
    },
    calls: () => {
      const file = join(folder, "calls");
      if (!existsSync(file)) return [];
      const lines = readFileSync(file, "utf8").split("\u001e\n").slice(0, -1);
      return lines.map((line) => line.split("\u001f").slice(1));
    },
  };
}

export const dockerWorld = (
  daemon: Daemon,
  options?: Parameters<typeof placeWorld>[2],
): Promise<PlaceWorld> =>
  placeWorld([daemon.place], (kernel) => dockerTool(kernel, [daemon.place]), options);
