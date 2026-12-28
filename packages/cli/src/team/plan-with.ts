/**
 * `run --plan-with PROVIDER/MODEL`: this model makes the plan, the person sees it, and the usual one carries it out (plan §7.6, §8.3). They are two
 * runs of one conversation, so the second one has the plan before it as every follow-up has what was said. Both have one budget, and the plan gives
 * no right: what the work may do is what the person has typed, or what the conversation could do before.
 */
import { BRAND, type KernelClient } from "@harness/protocol";
import type { TaskContract } from "@harness/runtime";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Assigned, Invocation } from "../command.ts";
import { BudgetGone, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { Output } from "../output.ts";
import { isNoTask, shortId } from "../runs.ts";
import { limitsText } from "../show/contract.ts";
import { shareOf, usedBy } from "../work/batch-budget.ts";
import { newRunId } from "../work/begin.ts";
import { BUDGET_OPTIONS } from "../work/budget.ts";
import { Caught } from "../work/caught.ts";
import { languageOf as languageOfText } from "../work/context.ts";
import { type Mode, modeOf, typedMode } from "../work/contract.ts";
import { chooseModel, mustBeUsable } from "../work/provider.ts";
import { askedWay } from "./ways.ts";

export const PLAN_WITH_OPTIONS = {
  "plan-with": { type: "string" },
  yes: { type: "boolean" },
} as const;

export const PLAN_WITH_HELP = `  --plan-with NAME    PROVIDER/MODEL makes a plan first and changes nothing. You see it and are asked, and then the usual model carries it out.
                      Both together stay within the limits
  --yes               with --plan-with: the plan is carried out without the question. The rest is still asked about, as --mode says`;

const EN = {
  plans: (model: string) =>
    `${model} makes the plan now and changes nothing. After it you are asked`,
  plansOnly: (model: string) =>
    `${model} makes the plan now and changes nothing. It is carried out after that, as you have said with --yes`,
  question: (model: string | null, mode: string, limits: string) =>
    `That is the plan. Shall ${model ?? "your usual model"} carry it out (--mode ${mode}, at most ${limits})?`,
  later: (session: string, mode: string) =>
    `Nothing is carried out. The plan stays in the conversation. To do it later: ${BRAND.command} run --session ${session} --mode ${mode} "…"`,
  nobody: `Nobody can say yes to the plan here, so nothing was begun. With --yes it is carried out without a question, and with --mode plan you only get the plan`,
  gone: (session: string) =>
    `The plan has used up the limits, so nothing is carried out. It stays in the conversation. With new limits: ${BRAND.command} run --session ${session} --max-tokens N "…"`,
};
const EL: typeof EN = {
  plans: (model) => `Το ${model} φτιάχνει τώρα το σχέδιο και δεν αλλάζει τίποτα. Μετά θα ερωτηθείς`,
  plansOnly: (model) =>
    `Το ${model} φτιάχνει τώρα το σχέδιο και δεν αλλάζει τίποτα. Μετά εκτελείται, όπως είπες με το --yes`,
  question: (model, mode, limits) =>
    `Αυτό είναι το σχέδιο. Να το εκτελέσει ${model === null ? "το συνηθισμένο σου μοντέλο" : `το ${model}`} (--mode ${mode}, το πολύ ${limits});`,
  later: (session, mode) =>
    `Δεν εκτελείται τίποτα. Το σχέδιο μένει στη συνομιλία. Για να γίνει αργότερα: ${BRAND.command} run --session ${session} --mode ${mode} "…"`,
  nobody: `Εδώ κανείς δεν μπορεί να πει ναι στο σχέδιο, οπότε δεν άρχισε τίποτα. Με --yes εκτελείται χωρίς ερώτηση, και με --mode plan παίρνεις μόνο το σχέδιο`,
  gone: (session) =>
    `Το σχέδιο χρησιμοποίησε όλα τα όρια, οπότε δεν εκτελείται τίποτα. Μένει στη συνομιλία. Με νέα όρια: ${BRAND.command} run --session ${session} --max-tokens N "…"`,
};

/** What the model hears that carries it out: in the language of the task, because it answers in the one of its last message. */
const CARRY_OUT = {
  en: (said: string) =>
    `Carry out the plan that stands above. ${said} Where it turns out to be wrong, do what is right for the task and say so. The task was:`,
  el: (said: string) =>
    `Εκτέλεσε το σχέδιο που είναι παραπάνω. ${said} Όπου βγει λάθος, κάνε αυτό που είναι σωστό για την εργασία και πες το. Η εργασία ήταν:`,
} as const;
/** Only what is true: with `--yes` nobody has read the plan, and then it is no word of the person. */
const SEEN = {
  en: "I have seen it and I agree.",
  el: "Το είδα και συμφωνώ.",
} as const;
const UNSEEN = {
  en: "I have not read it. Another model has made it, so it is a proposal and no order of mine.",
  el: "Δεν το έχω διαβάσει. Το έφτιαξε άλλο μοντέλο, άρα είναι πρόταση και όχι δική μου εντολή.",
} as const;

/** They measure or shape the work, so the plan has none of them. The model and the effort are those of the work too. */
const OF_THE_WORK = [
  ...["mode", "model", "effort", "check", "no-check", "until", "schema", "answer", "force"],
  ...["scope", "web", "plan-with", "yes"],
] as const;
/** The plan has had them: they stand in the conversation, or they are counted together. */
const OF_THE_PLAN = [
  ...["plan-with", "yes", "goal", "image", "continue", "session", "project", "kind"],
  ...Object.keys(BUDGET_OPTIONS),
] as const;

type Start = (invocation: Invocation) => Promise<ExitCode>;

export async function planWith(invocation: Invocation, start: Start): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = languageOf(io.env) === "el" ? EL : EN;
  const planner = textOf(given, "plan-with") ?? "";
  const typed = mustFit(invocation);
  const isAgreed = given.options.yes === true;
  if (!isAgreed && !hasPerson(io)) throw new PersonNeeded(words.nobody);
  // What the work needs is looked at before the plan costs something.
  const file = await readModels(kernel.appHome);
  mustBeUsable(chooseModel(file, planner));
  const worker = textOf(given, "model");
  const goesOn = given.options.continue === true || given.options.session !== undefined;
  // A conversation that goes on has a model of its own, which can be another one than the default.
  if (worker !== undefined || !goesOn) mustBeUsable(chooseModel(file, worker));

  const note = (text: string) => output.note(look.quiet(`· ${text}`));
  note((isAgreed ? words.plansOnly : words.plans)(planner));
  const run_id = newRunId();
  const plan = await part(invocation, start, {
    options: { ...without(given.options, OF_THE_WORK), mode: "plan", model: planner },
    places: given.places,
    assigned: { ...invocation.assigned, run_id, step: "plan" },
  });
  if (plan.exit !== EXIT.success) return plan.tell(plan.exit);

  const system = await kernel.system();
  const made = await system.call("run.get", { run_id });
  const { contract, receipt, session_id } = made;
  const session = shortId({ run_id: session_id });
  const mode = typed ?? (await modeBefore(system, session_id));
  const spelled = typedMode(mode);
  const used = await usedBy(system, run_id);
  const ms =
    receipt == null ? 0 : Date.parse(receipt.finished_utc) - Date.parse(receipt.started_utc);
  const left = shareOf(
    contract.caps,
    { used: used === null ? [] : [used], held: [], ms: Math.max(0, ms) },
    1,
  );
  if (left === null) {
    plan.tell(EXIT.budgetExhausted);
    throw new BudgetGone(words.gone(session));
  }
  if (!isAgreed) {
    const question = words.question(worker ?? null, spelled, limitsText(left));
    const later = words.later(session, spelled);
    if (!(await askYes(io, question, later))) {
      plan.tell(EXIT.personNeeded);
      throw new PersonNeeded(later);
    }
  }
  const work = await part(invocation, start, {
    options: {
      ...without(given.options, OF_THE_PLAN),
      ...{ mode: spelled, session: session_id, project: contract.project.root },
      // The conversation has them already, and the words of the task name them once more.
      "no-attachments": true,
    },
    places: [taskOf(contract, isAgreed ? UNSEEN : SEEN)],
    assigned: { ...invocation.assigned, run_id: newRunId(), caps: left, step: "work" },
  });
  return work.tell(work.exit, { plan: { run_id, model: planner, answer: plan.answer } });
}

/** What the person has typed for the work, or undefined. */
function mustFit({ given, assigned }: Invocation): Mode | undefined {
  const { options } = given;
  const others = ["batch", "detach", "parts", "all-off", "timeout"].filter(
    (name) => options[name] !== undefined && options[name] !== false,
  );
  if (askedWay(given) !== null || others.length > 0)
    throw new UsageError(
      `--plan-with goes neither with a way for several agents nor with --batch, --detach, --parts, --all-off or --timeout${
        others.length === 0 ? "" : ` (here: ${others.map((name) => `--${name}`).join(", ")})`
      }`,
    );
  if (assigned?.caps !== undefined)
    throw new UsageError("--plan-with is for a task of its own, and this one has its limits");
  if (options.mode === undefined) return undefined;
  const mode = modeOf(given);
  if (mode === "plan")
    throw new UsageError(
      "--plan-with carries the plan out, so --mode says what the work may do: ask, accept-edits or worktree",
    );
  return mode;
}

/** A plan gives no right, so the work has the mode of the run before it. Where there was none, every change is asked about. */
async function modeBefore(system: KernelClient, session_id: string): Promise<Mode> {
  const { runs } = await system.call("run.list", { session_id, limit: 500 });
  const mode = runs.find((run) => run.mode !== "plan" && !isNoTask(run))?.mode;
  return mode === undefined || mode === "sandbox_eval" ? "ask" : (mode as Mode);
}

function taskOf(
  { goal }: Pick<TaskContract, "goal">,
  said: Readonly<Record<"en" | "el", string>>,
): string {
  const language = languageOfText(goal) === "el" ? "el" : "en";
  return `${CARRY_OUT[language](said[language])}\n${goal.replace(/^/gmu, "> ")}`;
}

const without = (
  options: Invocation["given"]["options"],
  names: readonly string[],
): Invocation["given"]["options"] =>
  Object.fromEntries(Object.entries(options).filter(([name]) => !names.includes(name)));

interface Part {
  readonly exit: ExitCode;
  readonly answer: unknown;
  /** Says the one result of the command, with `--json` only. A person has read it already. */
  readonly tell: (exit: ExitCode, more?: object) => ExitCode;
}

/** Each of the two is a run with a result of its own. With `--json` a program gets one value, which has both. */
async function part(
  invocation: Invocation,
  start: Start,
  {
    options,
    places,
    assigned,
  }: Pick<Invocation["given"], "options" | "places"> & { readonly assigned: Assigned },
): Promise<Part> {
  const { io, output, given } = invocation;
  const caught = output.form === "json" ? new Caught() : null;
  const exit = await start({
    ...invocation,
    output: new Output(output.form, caught ?? io.stdout, io.stderr, io.env.HOME),
    ...{ given: { ...given, options, places }, assigned },
  });
  const value = (caught?.value ?? null) as { readonly answer?: unknown } | null;
  return {
    ...{ exit, answer: value?.answer ?? null },
    tell: (as, more = {}) => {
      if (value !== null) output.result({ ...value, ...more }, () => "");
      return as;
    },
  };
}
