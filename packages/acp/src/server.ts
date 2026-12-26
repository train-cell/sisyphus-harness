/**
 * The ACP server for editors (plan H9). A session is a session of the kernel (`ledger.session_*`, surface `acp`), and a prompt is a run
 * of it. A cancel asks the kernel to end the run (`run.cancel`). The server does not run the model: the caller gives `start`, which
 * makes the run and gives its grant, and `work`, which does the model's turns with the approver of the prompt. The server keeps the
 * refusals, the streams, and the cancel.
 */
import { randomUUID } from "node:crypto";
import {
  type AgentApp,
  agent,
  type ContentBlock,
  methods,
  PROTOCOL_VERSION,
  RequestError,
  type SessionUpdate,
  type StopReason,
} from "@agentclientprotocol/sdk";
import type { RunGrant } from "@harness/runtime";
import type { Approver } from "@harness/tools";
import { AcpApprover, type Kernel } from "./approver.ts";
import { type ActiveTurn, INVALID_PARAMS, NOT_FOUND, Sessions } from "./sessions.ts";

/** The most text that one prompt may carry, in bytes. A larger prompt is refused, not cut. */
export const MAX_PROMPT_BYTES = 64 * 1024;

/** The run of one prompt is started: the session it is in, its folder, and the text. The signal ends the start. */
export interface StartPrompt {
  readonly sessionId: string;
  readonly cwd: string;
  readonly text: string;
  readonly signal: AbortSignal;
}

/** What the work of one prompt has: the run, the text, the signal of the prompt, the approver, and the way to say a part of the answer. */
export interface Turn {
  readonly grant: RunGrant;
  readonly text: string;
  readonly signal: AbortSignal;
  readonly approver: Approver;
  readonly say: (update: SessionUpdate) => Promise<void>;
}

export interface AcpOptions {
  /** The connection of the system to the kernel, which makes sessions, approvals and runs. */
  readonly system: Kernel;
  /** The connection of the person, which records their decisions. */
  readonly owner: Kernel;
  /** The projects that the sessions may work in. */
  readonly roots: readonly string[];
  /** The kernel's profile of the model that a session names. */
  readonly profile: string;
  /** Makes the run of a prompt. It must end when the signal does. */
  readonly start: (prompt: StartPrompt) => Promise<RunGrant>;
  /** Does the work of the run. It ends when the signal does, and then says how it ended. */
  readonly work: (turn: Turn) => Promise<StopReason>;
}

const text = (blocks: readonly ContentBlock[]): string => {
  const parts: string[] = [];
  for (const block of blocks) {
    if (block.type !== "text") {
      throw new RequestError(
        INVALID_PARAMS,
        `this server takes text in a prompt, not ${block.type}`,
      );
    }
    parts.push(block.text);
  }
  const joined = parts.join("\n");
  if (joined.trim() === "") throw new RequestError(INVALID_PARAMS, "a prompt needs some text");
  if (Buffer.byteLength(joined) > MAX_PROMPT_BYTES) {
    throw new RequestError(INVALID_PARAMS, "the prompt is too large for one turn");
  }
  return joined;
};

/** The record of a session of the kernel, or a refusal when the kernel does not have it. */
async function recordOf(system: Kernel, sessionId: string) {
  try {
    return await system.call("ledger.session_get", { session_id: sessionId });
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ERR_NOT_FOUND") {
      throw new RequestError(NOT_FOUND, "the kernel has no such session");
    }
    throw error;
  }
}

/** Ends a run in the kernel, for a prompt that was cancelled. */
const cancelRun = async (system: Kernel, runId: string): Promise<void> => {
  await system.call("run.cancel", {
    command_id: `cancel-${randomUUID().replaceAll("-", "").slice(0, 24)}`,
    run_id: runId,
    reason: "the editor cancelled the prompt",
  });
};

/** A server for one editor connection, as an SDK agent. */
export function acpAgent(options: AcpOptions): AgentApp {
  const { system, owner, start, work } = options;
  const sessions = new Sessions(options.roots);
  const app = agent({ name: "sisyphus-acp" });

  app.onRequest(methods.agent.initialize, () => ({
    protocolVersion: PROTOCOL_VERSION,
    agentCapabilities: {
      loadSession: true,
      promptCapabilities: { image: false, audio: false, embeddedContext: false },
    },
    authMethods: [],
  }));

  app.onRequest(methods.agent.session.new, async ({ params }) => {
    if (params.mcpServers.length > 0) {
      throw new RequestError(INVALID_PARAMS, "this server does not take servers of the editor");
    }
    const folder = sessions.folderOf(params.cwd);
    const record = await system.call("ledger.session_create", {
      surface: "acp",
      mode: "ask",
      model_profile: options.profile,
      repo_root: folder,
    });
    sessions.open(record.session_id, folder);
    return { sessionId: record.session_id };
  });

  app.onRequest(methods.agent.session.load, async ({ params }) => {
    if (params.mcpServers.length > 0) {
      throw new RequestError(INVALID_PARAMS, "this server does not take servers of the editor");
    }
    const folder = sessions.folderOf(params.cwd);
    const record = await recordOf(system, params.sessionId);
    if (record.surface !== "acp" || record.repo_root !== folder) {
      throw new RequestError(
        INVALID_PARAMS,
        "that session was made in another folder or by another surface",
      );
    }
    sessions.open(params.sessionId, folder);
    return {};
  });

  app.onRequest(methods.agent.session.prompt, async ({ params, client }) => {
    const session = sessions.get(params.sessionId);
    if (session.active !== null) {
      throw new RequestError(INVALID_PARAMS, "a prompt of this session is still running");
    }
    const prompt = text(params.prompt);
    const turn: ActiveTurn = { controller: new AbortController(), runId: null, cancelled: null };
    session.active = turn;
    const { signal } = turn.controller;
    try {
      let grant: RunGrant;
      try {
        grant = await start({
          sessionId: params.sessionId,
          cwd: session.folder,
          text: prompt,
          signal,
        });
      } catch (error) {
        if (signal.aborted) return { stopReason: "cancelled" };
        throw error;
      }
      turn.runId = grant.run.run_id;
      if (signal.aborted) {
        await cancelRun(system, grant.run.run_id);
        return { stopReason: "cancelled" };
      }
      const approver = new AcpApprover({
        system,
        owner,
        grant,
        sessionId: params.sessionId,
        // A cancel rejects the question at once, so that an editor which does not answer the cancel holds no prompt.
        decide: (request, requestSignal) =>
          client.request(methods.client.session.requestPermission, request, {
            cancellationSignal: requestSignal,
            stopWaitingOnCancel: true,
          }),
      });
      const say = (update: SessionUpdate) =>
        client.notify(methods.client.session.update, { sessionId: params.sessionId, update });
      let stop: StopReason;
      try {
        stop = await work({ grant, text: prompt, signal, approver, say });
      } catch (error) {
        if (!signal.aborted) throw error;
        stop = "cancelled";
      }
      if (turn.cancelled !== null) await turn.cancelled;
      return { stopReason: signal.aborted ? "cancelled" : stop };
    } finally {
      session.active = null;
    }
  });

  app.onNotification(methods.agent.session.cancel, async ({ params }) => {
    const turn = sessions.find(params.sessionId)?.active ?? null;
    if (turn === null || turn.controller.signal.aborted) return;
    turn.controller.abort();
    // A run that has not begun is ended by the prompt when its start answers. A run that has begun is ended here, at once.
    if (turn.runId !== null) turn.cancelled = cancelRun(system, turn.runId);
    await turn.cancelled;
  });

  return app;
}
