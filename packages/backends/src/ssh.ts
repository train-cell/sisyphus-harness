/**
 * The SSH backend (plan H9): a command of the model runs on another computer, in one folder of it that the owner names. The
 * decision is the organ's (`organ/ssh/entry.mjs`). This file gives it the harness's own key, settings and known hosts, asks the
 * kernel for the run the way `bash` asks, and reads what ssh says when it fails.
 */
import type { Values } from "@harness/runtime";
import {
  type ActionRequest,
  type CommandEnd,
  type KernelAccess,
  type Outcome,
  type Tool,
  ToolError,
} from "@harness/tools";
import { sshDecision } from "./organ.ts";
import { outcomeOf, textOf } from "./outcome.ts";

export interface SshOptions {
  /** The host, by name or address. Its key must already be in the known hosts file: it is never taken on trust. */
  readonly host: string;
  readonly port?: number;
  /** The user on the other side. Never root. */
  readonly user: string;
  /** The key of the harness, which this file never reads from the keys of the person. */
  readonly identity: string;
  /** The known hosts file of the harness. */
  readonly knownHosts: string;
  /** The settings file of the harness. It may be empty: every setting is on the command line. */
  readonly config: string;
  /** The home folder of the person, as its real path: nothing in it is handed to ssh. */
  readonly home: string;
  /** The one folder of the other side that the commands work in. The model names folders inside it, never outside. */
  readonly remoteRoot: string;
  /** What runs as `ssh`. The tests put a stand-in here, and say so beside it. */
  readonly program?: readonly string[];
}

const DEFAULT_MINUTES = 5;
const MOST_MINUTES = 60;
export const SSH_MISSING_TEXT =
  "ssh is not installed here, or the other side is not reachable. Nothing was started there. Check the host and the key yourself, then ask again. " +
  "/ Το ssh δεν είναι εγκατεστημένο εδώ, ή ο άλλος υπολογιστής δεν απαντά. Δεν ξεκίνησε τίποτα εκεί. Ελέγξτε μόνοι σας τον υπολογιστή και το κλειδί και ζητήστε ξανά.";

/** The refusal text that a person reads when ssh refuses the connection, by what ssh said. Never a hint to accept a key. */
function failureOf(stderr: string): { readonly code: string; readonly text: string } | null {
  if (/Host key verification failed|REMOTE HOST IDENTIFICATION HAS CHANGED/u.test(stderr))
    return {
      code: "ERR_HOST_KEY",
      text: "the host key of the other side is not in the known hosts file of the harness, or it changed. Nothing was run. The harness never accepts a key by itself.",
    };
  if (/Permission denied/u.test(stderr))
    return {
      code: "ERR_AUTH_FAILED",
      text: "the other side did not accept the key of the harness. Nothing was run.",
    };
  if (/Connection refused|Could not resolve|Connection timed out|No route to host/u.test(stderr))
    return {
      code: "ERR_CONNECTION",
      text: "the other side is not reachable from here. Nothing was run.",
    };
  return null;
}

export function sshTool(kernel: KernelAccess, options: SshOptions): Tool {
  const program = options.program ?? ["ssh"];
  return {
    name: "remote_run",
    source: "backend:ssh",
    toolClass: "shell",
    changes: true,
    description: `Runs a command on another computer, in its folder ${options.remoteRoot} or a folder inside it. It gets no keys, no agent and no other variables than LANG, LC_ALL and TERM. It ends after ${DEFAULT_MINUTES} minutes unless minutes says more (${MOST_MINUTES} at most).`,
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
      const argv = await argvOf(values, options, program);
      const request: ActionRequest = {
        permission: "process_exec",
        tool_class: "shell",
        command: { argv },
      };
      return [request];
    },
    async prepare(values, _context, asks) {
      const request = asks[0];
      if (request === undefined) {
        throw new ToolError("ERR_TOOL_HOST", "the remote command has no request", "none");
      }
      const minutes = typeof values.minutes === "number" ? values.minutes : DEFAULT_MINUTES;
      return {
        summary: `remote command on ${options.host}: ${String(values.command)}`,
        effects: [],
        wallMs: minutes * 60_000,
        async run({ signal, approvalId }): Promise<Outcome> {
          const end: CommandEnd = await kernel.command(
            {
              request,
              wallMs: minutes * 60_000,
              ...(approvalId === undefined ? {} : { approvalId }),
            },
            signal,
          );
          return outcomeOfRemote(kernel, end);
        },
      };
    },
  };
}

/** The argv of ssh for one call. Refusals of the decision become refusals of the call. */
async function argvOf(
  values: Values,
  options: SshOptions,
  program: readonly string[],
): Promise<string[]> {
  const decision = await sshDecision();
  const minutes = typeof values.minutes === "number" ? values.minutes : DEFAULT_MINUTES;
  let answer: { readonly argv: readonly string[] };
  try {
    answer = await decision.run({
      host: options.host,
      port: options.port ?? 22,
      user: options.user,
      identity: options.identity,
      known_hosts: options.knownHosts,
      config: options.config,
      home: options.home,
      remote_root: options.remoteRoot,
      folder: typeof values.folder === "string" ? values.folder : ".",
      command: values.command,
      minutes,
    });
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    throw new ToolError(
      typeof code === "string" ? code : "ERR_REMOTE",
      `the remote command is refused: ${typeof code === "string" ? code : "no code"}`,
      "none",
    );
  }
  return [...program, ...answer.argv.slice(1)];
}

/** How a remote command ended. A failure of ssh itself (exit 255) says what happened, and a missing program says so too. */
async function outcomeOfRemote(kernel: KernelAccess, end: CommandEnd): Promise<Outcome> {
  const stderr = await textOf(kernel, end.stderr);
  if (end.end === "exited" && end.code === 127) {
    return { ok: false, code: "ERR_BACKEND_MISSING", text: SSH_MISSING_TEXT, effect: "none" };
  }
  if (end.end === "exited" && end.code === 255) {
    const failed = failureOf(stderr);
    if (failed !== null) return { ok: false, code: failed.code, text: failed.text, effect: "none" };
  }
  return outcomeOf(kernel, end, []);
}
