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
 * A tool pack is stored as a policy (the kind of the store has no kind of its own for it), so the manifest of its files says so. A job
 * that is offered (`cron_offer/1`) brings one question about itself, and is asked it in the same way. Nothing else has tools.
 */
export function isToolPack(files: Files): boolean {
  const manifest = files.get("organ.json");
  if (manifest === undefined) return false;
  try {
    const { kind } = JSON.parse(manifest.toString("utf8")) as { kind?: unknown };
    return kind === "toolpack" || (kind === "automation" && files.has("tools.json"));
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

/**
 * The tools of every pack that reads. A pack that cannot be read, or whose tool has the name of a tool of another pack, is said and gives none:
 * the registry refuses such a name, and then no run at all would begin.
 */
export function grownTools(given: GrownToolsGiven): Tool[] {
  const tools = new Map<string, Tool>();
  for (const pack of given.packs) {
    let listed: Tool[];
    try {
      listed = readTools(pack.files).map((tool) => toolOf(given, pack, tool));
    } catch (error) {
      given.note(
        `the tool pack ${pack.artifact_id} cannot be read, so this task goes without it: ${messageOf(error)}`,
      );
      continue;
    }
    const twice = listed.find(({ name }) => tools.has(name));
    if (twice !== undefined) {
      given.note(
        `the tool pack ${pack.artifact_id} has a tool with the name of a tool of another pack (${twice.name}), so this task goes without it`,
      );
      continue;
    }
    given.offered(pack.artifact_id);
    for (const tool of listed) tools.set(tool.name, tool);
  }
  return [...tools.values()];
}

function toolOf(given: GrownToolsGiven, pack: GrownPack, tool: PackTool): Tool {
  const { system, run, used } = given;
  const name = nameOf(pack.artifact_id, tool.name);
  return withoutRights({
    name,
    source: sourceOf(pack.artifact_id),
    toolClass: "shell",
    changes: !tool.reads_only,
    // The words of a stranger, as those of a server: no sign that a person who reads the plugin would not see.
    description: visible(tool.description),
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
        // the secrets of it before the model reads it. The program has ended, so nothing of the call is uncertain, also after a refusal.
        if (answer.refusal !== null)
          return {
            ok: false,
            code: codeIn(answer.refusal.code),
            text: `${name} answers: ${visible(answer.refusal.message)}`,
            effect: "done",
          };
        const text = visible(JSON.stringify(answer.answer));
        await used({ artifact_id: pack.artifact_id, sha256: pack.sha256, arm: pack.arm, text });
        return { ok: true, text, value: answer.answer, effect: "done" };
      },
    }),
  });
}

/** The program of a pack writes its code itself, and a code goes into the trace, where no word of the person may stand (plan §15). */
const codeIn = (said: string): string =>
  /^ERR_[A-Z0-9_]{1,60}$/.test(said) ? said : "ERR_TOOL_FAILED";

/** A source for the registry: `organ:` and the ID of the pack, with what a name may hold. */
export function sourceOf(artifact_id: string): string {
  return `organ:${tagOf(artifact_id)}`;
}

/**
 * The name of a tool of a pack, made the way the names of a server's tools are made: the ID of the part and the name of the tool, with
 * only the signs that a provider takes. A short hash stands in it when the ID had to change or the name is too long.
 */
export function nameOf(artifact_id: string, tool: string): string {
  const name = `organ__${tagOf(artifact_id)}__${tool}`;
  if (name.length <= MAX_NAME) return name;
  return `${name.slice(0, MAX_NAME - 9)}_${hashOf(name)}`;
}

/**
 * The ID in a name. The first `__` behind `organ__` is always the end of it, so an ID with a `__`, or with a `_` at its end, gets a hash:
 * else `a__b` with the tool `c` and `a` with the tool `b__c` were one name. An ID that ends as if it had a hash gets a real one.
 */
function tagOf(artifact_id: string): string {
  if (PLAIN.test(artifact_id) && !HASHED.test(artifact_id)) return artifact_id;
  const kept = artifact_id.replace(/[^A-Za-z0-9-]+/g, "_").slice(0, MAX_NAME - 16);
  return `${kept.replace(/^_|_$/g, "")}_${hashOf(artifact_id)}`;
}

const PLAIN = /^(?=.{1,48}$)[A-Za-z0-9-]+(_[A-Za-z0-9-]+)*$/;
const HASHED = /_[0-9a-f]{8}$/;

const hashOf = (text: string): string =>
  createHash("sha256").update(text).digest("hex").slice(0, 8);
