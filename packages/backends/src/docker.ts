/**
 * The Docker backend (plan H9): a command of the model runs in a container that sees the project folder and nothing else. The
 * decision is the organ's (`organ/docker/entry.mjs`). This file gives it the real paths, asks the kernel for the run the way `bash`
 * asks, and removes the container after the run: after its end, after a stop, and after its time.
 */
import { randomBytes } from "node:crypto";
import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { Values } from "@harness/runtime";
import {
  type ActionRequest,
  type CommandEnd,
  type KernelAccess,
  type Outcome,
  type Tool,
  ToolError,
} from "@harness/tools";
import { type ContainerCommand, dockerDecision } from "./organ.ts";
import { outcomeOf as endOutcome, textOf } from "./outcome.ts";

export interface DockerOptions {
  /** The image by its digest (`name@sha256:…`), as the owner pinned it. The model cannot choose another one. */
  readonly image: string;
  /** The project folder, as its real path. */
  readonly projectRoot: string;
  /** The home folder of the person, as its real path. */
  readonly home: string;
  /** Whether the container may change the folder that it mounts. */
  readonly access?: "read" | "write";
  /** What runs as `docker`. The tests put a stand-in here, and say so beside it. */
  readonly program?: readonly string[];
}

const DEFAULT_MINUTES = 5;
const MOST_MINUTES = 60;
/** The removal is asked for after the run has ended, with a time of its own. */
const TEARDOWN_MS = 30_000;
/** What the person reads when Docker is not there. It says what nothing has done, and what to do. */
export const MISSING_TEXT =
  "Docker is not running here, or it is not installed. Nothing was started. Start Docker yourself and ask again. " +
  "/ Η Docker δεν τρέχει εδώ ή δεν είναι εγκατεστημένη. Δεν ξεκίνησε τίποτα. Ξεκινήστε τη Docker μόνοι σας και ζητήστε ξανά.";

interface Plan {
  readonly argv: readonly string[];
  readonly teardown: readonly string[];
  readonly name: string;
  readonly timeoutMs: number;
}

export function dockerTool(kernel: KernelAccess, options: DockerOptions): Tool {
  const program = options.program ?? ["docker"];
  const access = options.access ?? "read";
  return {
    name: "container_run",
    source: "backend:docker",
    toolClass: "shell",
    changes: access === "write",
    description: `Runs a command in a container. It sees the project folder${access === "write" ? ", which it may change" : ", which it only reads"}, and nothing else of this computer. It has no network and no root, and a memory and time limit. It ends after ${DEFAULT_MINUTES} minutes unless minutes says more (${MOST_MINUTES} at most).`,
    parameters: {
      type: "object",
      properties: {
        command: {
          type: "array",
          items: { type: "string", minLength: 1 },
          minItems: 1,
          maxItems: 32,
        },
        folder: { type: "string", minLength: 1 },
        minutes: { type: "integer", minimum: 1, maximum: MOST_MINUTES },
      },
      required: ["command"],
      additionalProperties: false,
    },
    limits: { timeoutMs: (MOST_MINUTES * 60 + 60) * 1_000 },
    async asks(values) {
      const plan = await planOf(values, options, program, access);
      const request: ActionRequest = {
        permission: "process_exec",
        tool_class: "shell",
        command: { argv: [...plan.argv] },
      };
      return [request];
    },
    async prepare(values, _context, asks) {
      const request = asks[0];
      const argv = request?.command?.argv;
      if (request === undefined || argv === undefined) {
        throw new ToolError("ERR_TOOL_HOST", "the container has no command to run", "none");
      }
      const name = argv[argv.indexOf("--name") + 1] ?? "";
      const minutes = typeof values.minutes === "number" ? values.minutes : DEFAULT_MINUTES;
      const teardown: ActionRequest = {
        permission: "process_exec",
        tool_class: "shell",
        command: { argv: [...program, "rm", "-f", name] },
      };
      return {
        summary: `container (${options.image}): ${String(values.command)}`,
        effects: [],
        wallMs: minutes * 60_000,
        async run({ signal, approvalId }): Promise<Outcome> {
          const wallMs = minutes * 60_000;
          let end: CommandEnd;
          let gone: string;
          try {
            end = await kernel.command(
              {
                request,
                wallMs,
                ...(approvalId === undefined ? {} : { approvalId }),
              },
              signal,
            );
          } finally {
            // The removal does not follow the stop of the run: a container is removed also when the run was stopped.
            gone = await removeContainer(kernel, teardown, name);
          }
          return outcomeOf(kernel, end, gone);
        },
      };
    },
  };
}

/** The plan for one call: the argv of the run, its removal, and its name. Refusals of the decision become refusals of the call. */
async function planOf(
  values: Values,
  options: DockerOptions,
  program: readonly string[],
  access: "read" | "write",
): Promise<Plan> {
  const folder = typeof values.folder === "string" ? values.folder : ".";
  const minutes = typeof values.minutes === "number" ? values.minutes : DEFAULT_MINUTES;
  const workspace = join(options.projectRoot, folder);
  let real: string;
  try {
    real = realpathSync(workspace);
  } catch {
    throw new ToolError("ERR_NOT_FOUND", `the folder ${folder} is not there`, "none");
  }
  const name = `harness-${randomBytes(6).toString("hex")}`;
  const decision = await dockerDecision();
  let answer: ContainerCommand;
  try {
    answer = await decision.run({
      name,
      image: options.image,
      command: values.command,
      minutes,
      workspace,
      workspace_real: real,
      project: options.projectRoot,
      home: options.home,
      sockets: [join(options.home, ".docker", "run", "docker.sock")],
      access,
      folder: ".",
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    const text = `the container is refused: ${typeof code === "string" ? code : "no code"}`;
    throw new ToolError(typeof code === "string" ? code : "ERR_CONTAINER", text, "none");
  }
  return {
    argv: [...program, ...answer.argv.slice(1)],
    teardown: [...program, ...answer.teardown.slice(1)],
    name,
    timeoutMs: answer.timeout_ms,
  };
}

/** Removes the container by its name. Its own time and its own signal: a stop of the run must not keep it. */
async function removeContainer(
  kernel: KernelAccess,
  request: ActionRequest,
  name: string,
): Promise<string> {
  try {
    const end = await kernel.command(
      { request, wallMs: TEARDOWN_MS },
      new AbortController().signal,
    );
    return end.end === "exited" && end.code === 0
      ? `[container ${name} removed]`
      : `[container ${name}: the removal ended with ${end.end}${end.code === undefined ? "" : ` ${end.code}`}; with --rm it may be gone already]`;
  } catch (error) {
    const why = error instanceof Error ? error.message : "unknown";
    return `[container ${name} is not confirmed removed: ${why}. Remove it by hand: docker rm -f ${name}]`;
  }
}

async function outcomeOf(kernel: KernelAccess, end: CommandEnd, gone: string): Promise<Outcome> {
  const stderr = await textOf(kernel, end.stderr);
  if (isMissing(end, stderr)) {
    return { ok: false, code: "ERR_BACKEND_MISSING", text: MISSING_TEXT, effect: "none" };
  }
  return endOutcome(kernel, end, [gone]);
}

/** No program named docker, or no daemon that answers (its socket is missing, or the sandbox does not let the client reach it). */
function isMissing(end: CommandEnd, stderr: string): boolean {
  if (end.end !== "exited") return false;
  if (end.code === 127) return true;
  return /Cannot connect to the Docker daemon|failed to connect to the docker API|docker\.sock/u.test(
    stderr,
  );
}
