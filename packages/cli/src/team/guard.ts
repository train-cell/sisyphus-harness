/**
 * The hooks around an agent that another run has asked for (plan H5: `SubagentStart` and `SubagentStop`). They belong to the run that asks.
 * A hook can refuse the agent or give it less. What it gives never goes beyond what the agent was to get.
 */
import {
  type ConnectedHooks,
  type ConnectOptions,
  connectHooks,
  eventInput,
  type HookInput,
  type RunHooks,
} from "@harness/hooks";
import { type Ended, type Errand, outside, placeIn } from "@harness/orchestrator";
import type { Values } from "@harness/runtime";
import type { ActionRequest, Approver } from "@harness/tools";
import { messageOf } from "../cause.ts";

const NAMES = ["run_id", "role", "title", "goal", "scope", "done"];

const valuesOf = ({ run_id, role, title, goal, scope, done }: Errand): Values => ({
  ...{ run_id, role, title, goal, scope: [...scope], done: [...done] },
});

export type GuardOptions = Omit<ConnectOptions, "misfit" | "requestsOf"> & {
  readonly approver: Pick<Approver, "ask">;
};

/** Without hooks it lets every agent begin. */
export class HelperGuard {
  /** What each agent was to get, by its run. A change is compared with that. */
  readonly #errands = new Map<unknown, Values>();
  readonly #options: GuardOptions;
  #connected: ConnectedHooks | null = null;

  private constructor(options: GuardOptions) {
    this.#options = options;
  }

  static async open(options: GuardOptions): Promise<HelperGuard> {
    const guard = new HelperGuard(options);
    guard.#connected = await connectHooks({
      ...options,
      misfit: ({ arguments: values }) => {
        const changed = values as Values;
        const first = guard.#errands.get(changed.run_id);
        return first === undefined ? "nobody knows this agent" : misfitOfErrand(first, changed);
      },
      requestsOf: async (input) => requestsOfErrand(input),
    });
    return guard;
  }

  get fired(): number {
    return this.#connected?.hooks.fired ?? 0;
  }

  close(): void {
    this.#connected?.close();
  }

  /** The errand with which the agent may begin, or why it may not. */
  async start(errand: Errand, signal: AbortSignal): Promise<Errand | { readonly refusal: string }> {
    if (this.#connected === null) return errand;
    const { hooks } = this.#connected;
    const { run, approver } = this.#options;
    const first = valuesOf(errand);
    this.#errands.set(errand.run_id, first);
    let answer: Awaited<ReturnType<RunHooks["dispatch"]>>;
    try {
      answer = await hooks.dispatch(eventInput("SubagentStart", run.contract, first), signal);
    } catch (error) {
      signal.throwIfAborted();
      // Not knowing is a refusal.
      return { refusal: `the hooks could not be asked: ${messageOf(error)}` };
    }
    const { verdict, reason, values } = answer;
    if (verdict === "deny") return { refusal: reason };
    if (verdict === "ask") {
      const question = {
        ...{ contract: run.contract, reason, request: null, ring: null, inKernel: false },
        ...{ tool: "hook at SubagentStart", summary: `begin an agent: ${errand.title}` },
        answeredBy: "person",
      } as const;
      const said = await approver.ask(question, signal);
      if (!said.yes) return { refusal: said.reason };
    }
    return changedBy(errand, values as Values);
  }

  async stop(errand: Errand, { outcome, why }: Ended, signal: AbortSignal): Promise<void> {
    if (this.#connected === null) return;
    const { run_id, role, title } = errand;
    const facts = { run_id, role, title, outcome, reason: why ?? "" };
    const { contract } = this.#options.run;
    await this.#connected.hooks.tell(eventInput("SubagentStop", contract, facts), signal);
  }
}

/** The errand after the hooks. Their change was compared by the run that it names, so it has to name the one of this agent. */
export function changedBy(errand: Errand, values: Values): Errand | { readonly refusal: string } {
  const { run_id, goal, scope, done } = values as unknown as Errand;
  if (run_id !== errand.run_id) return { refusal: "a hook has named the run of another agent" };
  return { ...errand, goal, scope, done };
}

/** What is wrong with the changed words for an agent, or null. A hook can only make an errand smaller. */
export function misfitOfErrand(first: Values, changed: Values): string | null {
  const odd = Object.keys(changed).find((name) => !NAMES.includes(name));
  if (odd !== undefined) return `an agent has no ${odd}`;
  if (changed.role !== first.role || changed.title !== first.title)
    return "the role and the title of an agent stay as they are";
  if (typeof changed.goal !== "string" || changed.goal.trim() === "")
    return "an agent needs a goal";
  const [scope, done] = [textsIn(changed.scope), textsIn(changed.done)];
  if (scope === null || done === null) return "scope and done are lists of texts";
  const before = textsIn(first.scope) ?? [];
  if (scope.length === 0 && before.length > 0)
    return "an agent without a place could do nothing. Refuse it instead";
  const strange = scope.find((place) => !isPlace(place));
  if (strange !== undefined) return `${JSON.stringify(strange)} is no place in the project`;
  const [more] = outside(scope, before);
  if (more !== undefined) return `the agent was not to change ${more}`;
  const gone = (textsIn(first.done) ?? []).find((check) => !done.includes(check));
  return gone === undefined ? null : `the check ${gone} cannot be taken away`;
}

function isPlace(text: string): boolean {
  try {
    return text === "." || placeIn(text) === text;
  } catch {
    return false; // intentionally ignored: the caller says what is wrong with it
  }
}

/** What the agent would do, for the rules of the kernel. */
export function requestsOfErrand({ arguments: values }: HookInput): readonly ActionRequest[] {
  const scope = textsIn((values as Values).scope) ?? [];
  return scope.length === 0
    ? [{ permission: "fs_read", tool_class: "read", paths: ["."] }]
    : [{ permission: "fs_write", tool_class: "edit", paths: [...scope] }];
}

const textsIn = (value: unknown): readonly string[] | null =>
  Array.isArray(value) && value.every((one) => typeof one === "string") ? value : null;
