/**
 * Recipes (plan H8): a piece of work that is done again and again, written as fixed steps in place of decisions of a model. A recipe looks
 * first whether it fits, does a bounded number of steps, checks what came out, and gives the work back as soon as something is not as it
 * expects. It has no rights of its own: what a step may touch is what its caller hands in.
 */
export interface Step<State> {
  readonly name: string;
  /** Text: the work is not as this recipe expects it, and goes back to the model with this reason. */
  readonly take: (state: State, signal: AbortSignal) => Promise<State | string> | State | string;
}

export interface Recipe<Input, State extends object, Output> {
  readonly id: string;
  /** A change of a step is another version, so its counts begin anew. */
  readonly version: number;
  /** Text: why it does not fit. */
  readonly begin: (input: Input) => State | string;
  readonly steps: readonly Step<State>[];
  /** What came out, or why it cannot be right. */
  readonly end: (state: State) => { readonly output: Output } | { readonly why: string };
  readonly mostMs: number;
}

export type Cooked<Output> =
  | { readonly isDone: true; readonly output: Output }
  | { readonly isDone: false; readonly at: string; readonly why: string };

const MOST_STEPS = 20;

export async function cook<Input, State extends object, Output>(
  recipe: Recipe<Input, State, Output>,
  input: Input,
  signal: AbortSignal,
): Promise<Cooked<Output>> {
  const back = (at: string, why: string): Cooked<Output> => ({ isDone: false, at, why });
  if (recipe.steps.length > MOST_STEPS)
    throw new TypeError(`${recipe.id} has more than ${MOST_STEPS} steps`);
  const over = AbortSignal.timeout(recipe.mostMs);
  const either = AbortSignal.any([signal, over]);
  let at = "begin";
  try {
    let state = recipe.begin(input);
    if (typeof state === "string") return back(at, state);
    for (const step of recipe.steps) {
      at = step.name;
      either.throwIfAborted();
      const next: State | string = await step.take(state, either);
      if (typeof next === "string") return back(at, next);
      state = next;
    }
    at = "end";
    either.throwIfAborted();
    const ended = recipe.end(state);
    return "why" in ended ? back(at, ended.why) : { isDone: true, output: ended.output };
  } catch (error) {
    signal.throwIfAborted();
    if (over.aborted) return back(at, `it took longer than ${recipe.mostMs} ms`);
    // A recipe that breaks is no error of the task: the model does the work then, as it would without the recipe.
    return back(at, error instanceof Error ? error.message : String(error));
  }
}

export interface RecipeRecord {
  readonly uses: number;
  /** Times when the work came back, or when what came out was wrong. */
  readonly failures: number;
  readonly savedUsd: number;
  readonly upkeepUsd: number;
}

const LEAST_USES = 20;

/** Why a recipe is taken out of use, or null. */
export function retiresBecause(record: RecipeRecord): string | null {
  const { uses, failures, savedUsd, upkeepUsd } = record;
  if (uses < LEAST_USES) return null;
  if (failures * 2 > uses) return `it failed ${failures} of ${uses} times`;
  if (upkeepUsd > savedUsd)
    return `it costs $${upkeepUsd.toFixed(2)} to keep and has saved $${savedUsd.toFixed(2)}`;
  return null;
}
