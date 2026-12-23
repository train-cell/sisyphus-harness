/**
 * The direct tool `code` (plan §7.4): a short script that calls the other tools. It runs in a virtual machine that has
 * nothing but those calls: no file, no network, no process, no module, no environment. The model reads what it returns.
 */
import { setTimeout as pause } from "node:timers/promises";
import {
  type CodemodeError,
  type CodemodeResult,
  CodemodeSandbox,
  type CodemodeTool,
  toCodemodeIdentifier,
} from "@earendil-works/pi-codemode";
import { codeOf, messageOf } from "../errors.ts";
import { didYouMean } from "../names.ts";
import { withoutRights } from "../run/pipeline.ts";
import type { Shelf } from "../run/shelf.ts";
import { firstSentence } from "../text.ts";
import type { ActContext, Outcome, Tool } from "../tool.ts";
import { CODE, CORE } from "./names.ts";

export interface ScriptLimits {
  /** With the time of the tools that it calls. */
  readonly timeoutMs: number;
  readonly memoryBytes: number;
}

export const SCRIPT_LIMITS: ScriptLimits = { timeoutMs: 120_000, memoryBytes: 64 << 20 };

/** For the record, and for the model when the worker was lost: a script that stopped in the middle has done a part. */
export const SCRIPT_EFFECT = { kind: "tool_call", target: "code, as far as the script came" };

const MAX_SCRIPT_BYTES = 256 << 10;
/** For the end of the script and of the calls that it had begun. */
const AROUND_MS = 15_000;
const WORKER_END_MS = 5_000;
const MAX_LINE = 120;

export function codeTool(shelf: Shelf, changes: boolean, limits = SCRIPT_LIMITS): Tool {
  return withoutRights({
    name: CODE,
    source: CORE,
    toolClass: "code",
    changes,
    description:
      "Runs the body of an async JavaScript function that calls tools, so that many steps need one turn: `const r = await tools.bash({command}); return r.stdout`. You read only what it returns, so filter there. read gives {text, from, to, total, digest}; edit and write give {digest}; bash gives {end, code, stdout, stderr, ms}; others give text or data. A refused or failed call throws. No files, network, modules or timers of its own. ALL_TOOLS lists name and description of every tool.",
    parameters: {
      type: "object",
      properties: { script: { type: "string", minLength: 1 } },
      required: ["script"],
      additionalProperties: false,
    },
    limits: { timeoutMs: limits.timeoutMs + AROUND_MS, maxArgumentBytes: MAX_SCRIPT_BYTES },
    // It has no rights to ask for. Every call that it makes is asked about by itself.
    asks: async () => [],
    async prepare(values) {
      const script = String(values.script);
      return {
        summary: `code: ${script}`,
        effects: changes ? [SCRIPT_EFFECT] : [],
        run: (context) => runScript(script, shelf, limits, context),
      };
    },
  });
}

async function runScript(
  script: string,
  shelf: Shelf,
  limits: ScriptLimits,
  context: ActContext,
): Promise<Outcome> {
  const names = shelf.available().map((tool) => tool.name);
  const tools = shelf.available().map(
    (tool): CodemodeTool => ({
      name: tool.name,
      description: tool.line ?? firstSentence(tool.description, MAX_LINE),
      execute: async (values, { signal }) => {
        const outcome = await context
          .inside(tool.name, values ?? {}, { reader: "script", signal })
          .catch((error: unknown) => {
            // A script gets only the text of an error, so the code goes into it.
            throw new Error(`${codeOf(error, "ERR_TOOL_FAILED")}: ${messageOf(error)}`);
          });
        // A command that failed is an answer that the script can look at.
        if (outcome.value !== undefined) return outcome.value;
        if (outcome.ok) return outcome.text;
        throw new Error(`${outcome.code ?? "ERR_TOOL_FAILED"}: ${outcome.text}`);
      },
    }),
  );
  const ends: Promise<void>[] = [];
  const sandbox = new CodemodeSandbox({
    tools,
    timeoutMs: limits.timeoutMs,
    memoryLimitBytes: limits.memoryBytes,
    onWorkerStarted: (exited) => ends.push(exited),
  });
  let result: CodemodeResult;
  try {
    result = await sandbox.execute(script, { signal: context.signal });
  } catch (error) {
    return { ok: false, code: "ERR_SCRIPT_SANDBOX", text: messageOf(error), effect: "done" };
  } finally {
    await sandbox.close();
    // The machine is told to stop. The answer waits until it has.
    await Promise.race([Promise.all(ends), pause(WORKER_END_MS, undefined, { ref: false })]);
  }
  // The changes of the calls inside are in the record one by one. The script itself changes nothing and has ended.
  return { ...answerOf(result, names), effect: "done" };
}

function answerOf(result: CodemodeResult, names: readonly string[]): Outcome {
  const left = result.calls.filter((call) => call.status === "cancelled").length;
  const notes = left === 0 ? "" : `\n[${left} calls were not awaited and were stopped]`;
  if (!result.ok) return failure(result.error, names, notes);
  if (result.value === undefined) {
    const printed = result.output.length > 0 ? " What it printed is not shown." : "";
    return {
      ok: true,
      text: `The script returned nothing.${printed} Return what you need.${notes}`,
    };
  }
  const text = typeof result.value === "string" ? result.value : JSON.stringify(result.value);
  return { ok: true, text: `${text}${notes}` };
}

function failure(error: CodemodeError, names: readonly string[], notes: string): Outcome {
  const { kind, message, stack } = error;
  const wrong = /^tools\.(\S+) does not exist\./.exec(message)?.[1];
  if (kind === "script" && wrong !== undefined) {
    const known = names.map(toCodemodeIdentifier);
    const text = `there is no tool ${JSON.stringify(wrong)}.${didYouMean(wrong, known)} ALL_TOOLS lists every tool.${notes}`;
    return { ok: false, code: "ERR_TOOL_UNKNOWN", text };
  }
  return { ok: false, code: codeOfScript(kind, message), text: `${stack ?? message}${notes}` };
}

function codeOfScript(kind: CodemodeError["kind"], message: string): string {
  if (kind === "timeout") return "ERR_TOOL_TIMEOUT";
  if (kind === "aborted") return "ERR_TOOL_STOPPED";
  if (kind === "sandbox") return "ERR_SCRIPT_SANDBOX";
  if (/^out of memory/.test(message)) return "ERR_SCRIPT_MEMORY";
  // A failed call that the script did not catch keeps its own code.
  return /^(ERR_[A-Z0-9_]+): /.exec(message)?.[1] ?? "ERR_SCRIPT";
}
