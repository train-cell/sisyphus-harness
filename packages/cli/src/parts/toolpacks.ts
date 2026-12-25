/**
 * The tools of the tool packs that the harness has grown (plan §12, §10.7; decision D51). A pack's program is never started here. Each
 * call asks the kernel (`trust.run_part`), which runs the version of this run in the sandbox with the rights of its manifest, and gives
 * back the answer or a refusal. Each tool is a deferred tool: the model finds it with `tool_search`, the way it finds a tool of a server.
 * The flag `tools.grown` turns them on, and without it a run has none of them.
 */
import { createHash } from "node:crypto";
import { type PackTool, readTools } from "@harness/organ-sdk";
import type { KernelClient, MethodResults } from "@harness/protocol";
import type { Files, Values } from "@harness/runtime";
import { type ActContext, type Outcome, type Tool, visible, withoutRights } from "@harness/tools";
import { codeOf, messageOf } from "../cause.ts";
import type { Arm } from "./in-use.ts";

export const TOOLPACKS_FLAG = {
  flag_id: "tools.grown",
  what: "Lets a run use the tools of the tool packs that the harness has grown; the model finds them with tool_search",
} as const;

/**
 * A tool pack is stored as a policy (the kind of the store has no kind of its own for it), so the manifest of its files says so. A file
 * that is not a manifest of a tool pack is not one.
 */
export function isToolPack(files: Files): boolean {
  const manifest = files.get("organ.json");
  if (manifest === undefined) return false;
  try {
    return (JSON.parse(manifest.toString("utf8")) as { kind?: unknown }).kind === "toolpack";
  } catch {
    // intentionally ignored: a manifest that is no JSON is no tool pack, and the kernel refuses such a part anyway
    return false;
  }
}

/** The longest time of a program's answer, as the kernel gives it (`trust.run_part` takes at most two minutes). */
const WALL_MS = 10_000;
/** Beside the time of the program: the kernel's start of the sandbox, the answer and the storing of it. */
const AROUND_MS = 30_000;
const MAX_NAME = 64;

/** A tool pack of this run, with the version that the run works with. */
export interface GrownPack {
  readonly artifact_id: string;
  readonly sha256: string;
  readonly arm: Arm;
  readonly files: readonly { readonly path: string; readonly bytes: Uint8Array }[];
}

/** One answer of a grown tool, for the record of the run. */
export interface GrownUse {
  readonly artifact_id: string;
  readonly sha256: string;
  readonly arm: Arm;
  readonly text: string;
}

export interface GrownToolsGiven {
  readonly system: Pick<KernelClient, "call">;
  readonly run: { readonly run_id: string; readonly lease_epoch: number };
  readonly packs: readonly GrownPack[];
  readonly used: (use: GrownUse) => Promise<void>;
  readonly note: (text: string) => void;
  /** Called once for each pack whose tools are listed: a pack that cannot be read is not offered. */
  readonly offered: (artifact_id: string) => void;
}

/** The tools of every pack that reads, or nothing for a pack that does not. A pack that cannot be read says so and gives none. */
export function grownTools(given: GrownToolsGiven): Tool[] {
  const tools: Tool[] = [];
  for (const pack of given.packs) {
    let listed: PackTool[];
    try {
      listed = readTools(pack.files);
    } catch (error) {
      given.note(
        `the tool pack ${pack.artifact_id} cannot be read, so this task goes without it: ${messageOf(error)}`,
      );
      continue;
    }
    given.offered(pack.artifact_id);
    for (const tool of listed) tools.push(toolOf(given, pack, tool));
  }
  return tools;
}

function toolOf(given: GrownToolsGiven, pack: GrownPack, tool: PackTool): Tool {
  const { system, run, used } = given;
  const name = nameOf(pack.artifact_id, tool.name);
  return withoutRights({
    name,
    source: sourceOf(pack.artifact_id),
    toolClass: "shell",
    changes: !tool.reads_only,
    description: tool.description,
    parameters: tool.input_schema,
    limits: { timeoutMs: WALL_MS + AROUND_MS },
    // Nobody is asked for each call (D51): the kernel judges the call itself, in trust.run_part, by the run, its lease, the version,
    // whether the part was put away, and its rights. A tool that gives no ask is only allowed here, by withoutRights.
    asks: async () => [],
    prepare: async (values: Values) => ({
      summary: `${pack.artifact_id}: ${tool.name} ${JSON.stringify(values)}`,
      effects: [],
      async run({ signal }: ActContext): Promise<Outcome> {
        let answer: MethodResults["trust.run_part"];
        try {
          answer = await system.call(
            "trust.run_part",
            {
              run_id: run.run_id,
              lease_epoch: run.lease_epoch,
              artifact_id: pack.artifact_id,
              sha256: pack.sha256,
              input: { tool: tool.name, args: values },
              wall_ms: WALL_MS,
            },
            { signal },
          );
        } catch (error) {
          // As the text of an MCP tool that was refused: the name of the tool in front of the words of the kernel.
          return {
            ok: false,
            code: codeOf(error),
            text: `${name}: ${messageOf(error)}`,
            effect: "none",
          };
        }
        // The answer is the text of a stranger, as the answer of an MCP tool is: its signs are made visible, and the pipeline takes out
        // the secrets of it before the model reads it.
        if (answer.refusal !== null)
          return {
            ok: false,
            code: answer.refusal.code,
            text: `${name} answers: ${answer.refusal.message}`,
            effect: "none",
          };
        const text = visible(JSON.stringify(answer.answer));
        await used({ artifact_id: pack.artifact_id, sha256: pack.sha256, arm: pack.arm, text });
        return { ok: true, text, value: answer.answer, effect: "none" };
      },
    }),
  });
}

/** A source for the registry: `organ:` and the ID of the pack, with what a name may hold. */
export function sourceOf(artifact_id: string): string {
  return `organ:${tagOf(artifact_id)}`;
}

/**
 * The name of a tool of a pack, made the way the names of a server's tools are made: the ID of the part and the name of the tool, with
 * only the signs that a provider takes, and a short hash when the ID had to change or the name is too long.
 */
export function nameOf(artifact_id: string, tool: string): string {
  const name = `organ__${tagOf(artifact_id)}__${tool}`;
  if (name.length <= MAX_NAME) return name;
  return `${name.slice(0, MAX_NAME - 9)}_${hashOf(name)}`;
}

function tagOf(artifact_id: string): string {
  const plain = artifact_id.replace(/[^A-Za-z0-9_-]/g, "_").slice(0, MAX_NAME - 16);
  return plain === artifact_id ? plain : `${plain}_${hashOf(artifact_id)}`;
}

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 8);
