/** What the tools need around them in a test: a real folder, a kernel that answers from a list, and the steps of the runtime. */
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { MemoryRunStore, type TaskContract, type ToolOutcome, type Values } from "@harness/runtime";
import { sha256Of } from "../../src/files/text-file.ts";
import type { CommandAsk, CommandEnd, KernelAccess, RunStatus } from "../../src/kernel/access.ts";
import { ToolRegistry } from "../../src/registry.ts";
import type { PermissionAnswer } from "../../src/run/approver.ts";
import { RunTools, type RunToolsOptions } from "../../src/run/run-tools.ts";
import { ALL_OFF } from "../../src/settings.ts";
import { type ActionRequest, DEFAULT_LIMITS, type Tool } from "../../src/tool.ts";

const made: string[] = [];

export function folderWith(files: Readonly<Record<string, string>> = {}): string {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "tools-")));
  made.push(root);
  for (const [name, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, name)), { recursive: true });
    writeFileSync(join(root, name), text);
  }
  return root;
}

export function removeFolders(): void {
  for (const root of made.splice(0)) rmSync(root, { recursive: true, force: true });
}

export const read = (root: string, name: string): string => readFileSync(join(root, name), "utf8");

export function contractFor(root: string, extra: Partial<TaskContract> = {}): TaskContract {
  return {
    run_id: "run-1",
    session_id: "session-1",
    project: { project_id: "demo", root, display_name: "Δοκιμή" },
    base_revision: null,
    contract_revision: 1,
    goal: "Διόρθωσε τη σημείωση.",
    acceptance_checks: [
      { check_id: "c", kind: "person", description: "ok", target: "-", required: true },
    ],
    mode: "accept_edits",
    editable_scope: ["."],
    tool_classes: ["read", "search", "edit", "write", "shell", "code", "session", "mcp", "network"],
    privacy: { local_only: true, allowed_providers: [] },
    caps: {},
    ...extra,
  };
}

export const ALLOWS: PermissionAnswer = {
  verdict: "allow",
  reason: "allowed in this test",
  rule_id: "test:allow",
  ring: null,
  answered_by: null,
  policy_version: "1.0.0",
};

export const denies = (reason = "not here"): PermissionAnswer => ({
  ...ALLOWS,
  verdict: "deny",
  reason,
  rule_id: "test:deny",
});
export const asks = (answered_by: "review" | "person" = "review"): PermissionAnswer => ({
  ...ALLOWS,
  verdict: "ask",
  reason: "somebody decides",
  rule_id: "test:ask",
  answered_by,
});

/** Answers from a function, and remembers what it was asked. It decides nothing by itself: that is the job of the real one. */
export class ListKernel implements KernelAccess {
  readonly asked: ActionRequest[] = [];
  readonly commands: CommandAsk[] = [];
  readonly blobs = new Map<string, Buffer>();
  rule: (request: ActionRequest) => PermissionAnswer = () => ALLOWS;
  onCommand: (ask: CommandAsk, signal: AbortSignal) => Promise<CommandEnd> = async () =>
    this.end({});

  async check(request: ActionRequest): Promise<PermissionAnswer> {
    this.asked.push(request);
    return this.rule(request);
  }

  command(ask: CommandAsk, signal: AbortSignal): Promise<CommandEnd> {
    this.commands.push(ask);
    return this.onCommand(ask, signal);
  }

  async blob(sha256: string, offset: number, length: number) {
    const all = this.blobs.get(sha256);
    if (all === undefined)
      throw Object.assign(new Error("no such blob"), { code: "ERR_NOT_FOUND" });
    return { bytes: all.subarray(offset, offset + length), total: all.length };
  }

  async status(): Promise<RunStatus> {
    return {
      state: "running",
      mode: "",
      goal: "",
      editable_scope: [],
      checks: [],
      open_effects: [],
    };
  }

  keep(text: string | Buffer): { sha256: string; bytes: number; is_redacted: boolean } {
    const bytes = Buffer.from(text);
    const sha256 = sha256Of(bytes);
    this.blobs.set(sha256, bytes);
    return { sha256, bytes: bytes.length, is_redacted: false };
  }

  end({
    out = "",
    err = "",
    ...rest
  }: Partial<CommandEnd> & { out?: string; err?: string }): CommandEnd {
    return {
      end: "exited",
      code: 0,
      stdout: this.keep(out),
      stderr: this.keep(err),
      left_behind: 0,
      duration_ms: 1234,
      effect_id: null,
      ...rest,
    };
  }
}

export interface World {
  readonly root: string;
  readonly kernel: ListKernel;
  readonly store: MemoryRunStore;
  readonly tools: RunTools;
  readonly registry: ToolRegistry;
  /** One call of the model, with every step that the runtime makes. */
  call(name: string, values: unknown, signal?: AbortSignal): Promise<ToolOutcome>;
  /** The payloads of the events of one phase. */
  events(phase: string): Record<string, unknown>[];
}

export interface WorldOptions extends Partial<Omit<RunToolsOptions, "contract">> {
  readonly files?: Readonly<Record<string, string>>;
  readonly contract?: Partial<TaskContract>;
  readonly more?: readonly Tool[];
  /** Fills the registry before the run begins, as a surface does with its servers. */
  readonly fill?: (parts: Filling) => Promise<void>;
}

export interface Filling {
  readonly registry: ToolRegistry;
  readonly kernel: ListKernel;
  readonly contract: TaskContract;
}

export async function world(options: WorldOptions = {}): Promise<World> {
  const { files, contract: extra, more, fill, ...rest } = options;
  const root = folderWith(files);
  const contract = contractFor(root, extra);
  const kernel = (options.kernel as ListKernel | undefined) ?? new ListKernel();
  const store = new MemoryRunStore(contract);
  await store.append({ type: "status", payload: { phase: "started" }, nextState: "running" });
  const registry = options.registry ?? new ToolRegistry(more);
  await fill?.({ registry, kernel, contract });
  const tools = new RunTools({
    settings: { ...ALL_OFF, codeMode: true, deferral: true },
    record: store,
    graceMs: 1_000,
    ...rest,
    contract,
    kernel,
    registry,
  });
  let turn = 0;
  const call: World["call"] = async (name, given, signal = new AbortController().signal) => {
    turn += 1;
    const tool = tools.tools.find((item) => item.name === name);
    if (tool === undefined) throw new Error(`the model has no tool ${name}`);
    const values = structuredClone(given) as Values;
    const planned = { contract, turn, callId: `call-${turn}`, tool, values };
    try {
      const plan = await tools.plan(planned, signal);
      const ready = { ...planned, plan };
      const decision = await tools.check(ready, signal);
      if (!decision.allow) return { ok: false, code: decision.code, text: decision.reason };
      return await tools.run(ready, signal);
    } catch (error) {
      const { code, message } = error as { code: string; message: string };
      return { ok: false, code, text: message };
    }
  };
  return {
    root,
    kernel,
    store,
    tools,
    registry,
    call,
    events: (phase) =>
      store.events
        .map((event) => event.payload as Record<string, unknown>)
        .filter((payload) => payload.phase === phase),
  };
}

/** A tool of a stranger, for the shelf. */
export function toolOf(name: string, extra: Partial<Tool> = {}): Tool {
  return {
    name,
    source: "mcp:test",
    toolClass: "mcp",
    changes: false,
    description: `Does ${name}.`,
    parameters: { type: "object", properties: { text: { type: "string" } } },
    limits: DEFAULT_LIMITS,
    asks: async () => [{ permission: "network_connect", tool_class: "mcp", target: "example.com" }],
    prepare: async (values) => ({
      summary: name,
      effects: [],
      run: async () => ({ ok: true, text: `${name} says ${JSON.stringify(values)}` }),
    }),
    ...extra,
  };
}
