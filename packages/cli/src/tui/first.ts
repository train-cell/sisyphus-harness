/** The words of the first screen (plan §14). It says only what a source has said. What nobody knows is not there, or it is called unknown. */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import type { Row } from "../art/card.ts";
import { shortId } from "../runs.ts";
import { count, duration } from "../show/look.ts";
import { type Receipt, UNDONE } from "../show/receipt.ts";
import { isDone, isUndone } from "../undone.ts";
import type { Caps } from "../work/budget.ts";
import type { Mode } from "../work/contract.ts";
import type { SeenDesk } from "./desk.ts";
import type { Facts, KernelFacts } from "./facts.ts";
import { scopeText } from "./question.ts";
import { asSigns } from "./signs.ts";
import { asTyped } from "./slash.ts";
import { MODE_NAMES } from "./strip.ts";

const MODE_WORDS: Readonly<Record<Mode, string>> = {
  ask: "it asks before each change",
  plan: "it reads and changes nothing",
  accept_edits: "it changes files without asking",
  worktree: "it works in a copy of its own",
};

/** Which project, what it may do, what it does or waits for, and what proves the last result. */
export function answersOf(facts: Facts, now: number): Row[] {
  const { project, projectProblem, kernel } = facts;
  const rows: Row[] = [
    project === null
      ? { name: "project", text: asTyped(projectProblem ?? "none"), tone: "warn" }
      : { name: "project", text: placeText(project) },
    mayRow(facts),
    { name: "now", ...nowOf(facts) },
  ];
  if (kernel !== null && kernel !== "asking" && !(kernel instanceof Error))
    rows.push({ name: "last", ...lastOf(kernel, now) });
  return rows.map(seen);
}

/** Names of folders and branches come from elsewhere, and a terminal would obey what stands in them. */
const seen = (row: Row): Row => ({ ...row, text: asSigns(row.text) });

function placeText({ ref, branch, isGit, changed }: NonNullable<Facts["project"]>): string {
  if (!isGit) return `${ref.display_name} · no git, so nothing can be undone by it`;
  const state = changed.length === 0 ? "no open change" : count(changed.length, "changed file");
  return `${ref.display_name} · ${branch === null ? "no branch" : `branch ${branch}`} · ${state}`;
}

function mayRow({ mode, scope, model, modelProblem, caps, isBackground }: Facts): Row {
  if (model === null)
    return {
      name: "may",
      text: `nothing yet: ${asTyped(modelProblem ?? "no model")}`,
      tone: "warn",
    };
  const parts = [
    `${MODE_NAMES[mode]}: ${MODE_WORDS[mode]}`,
    mode === "plan" ? "nothing may change" : placesText(scope),
    `${model.name}, ${model.isLocal ? "only" : "NOT only"} on this computer`,
    capsText(caps, moneyCounts(model)),
    ...(isBackground ? ["it works in the background"] : []),
  ];
  return { name: "may", text: parts.join(" · ") };
}

/** Without a place nobody has said less than the whole project. */
const placesText = (scope: readonly string[]): string =>
  scope.length === 0 || scope.includes(".") ? "the whole project" : `only ${scopeText(scope)}`;

/** A model of this computer costs nothing, as long as nobody has written a price down for it. */
export const moneyCounts = ({ isLocal, info }: NonNullable<Facts["model"]>): boolean =>
  !isLocal || info.price != null;

/** The same for the task on the screen, whose model can be another one than the next task gets. */
export const hasPriceIn = ({ facts, place }: Pick<SeenDesk, "facts" | "place">): boolean => {
  if (place?.isLocal !== true) return true;
  const chosen = facts?.model ?? null;
  return chosen !== null && chosen.name === place.model && moneyCounts(chosen);
};

/** The money counts only where there is a price. */
export function capsText(caps: Caps, hasPrice: boolean): string {
  const parts = [
    ...(caps.max_tokens == null ? [] : [count(caps.max_tokens, "token")]),
    ...(caps.max_turns == null ? [] : [count(caps.max_turns, "turn")]),
    ...(caps.max_wall_ms == null ? [] : [duration(caps.max_wall_ms).replace(/ 0 s$/, "")]),
    ...(caps.max_cost_usd == null || !hasPrice ? [] : [`$${caps.max_cost_usd}`]),
  ];
  return parts.join(", ") || "without a limit of its own";
}

function nowOf({ kernel, model, demo }: Facts): Omit<Row, "name"> {
  if (model === null) {
    const show = demo === null ? "" : `. Without a model: ${demo}`;
    return { text: `it waits for a model: /models find asks this computer for one${show}` };
  }
  if (kernel === null) return { text: "nothing works and nothing waits" };
  if (kernel === "asking") return { text: "asking the kernel …", tone: "quiet" };
  if (kernel instanceof Error)
    return { text: `nobody knows: the kernel does not answer (${kernel.message})`, tone: "bad" };
  const { questions, open } = kernel;
  const parts: string[] = [];
  const [question] = questions;
  if (question !== undefined) {
    const waits = count(questions.length, "question waits", "questions wait");
    parts.push(`${waits} for you: /approve ${question.short_code}`);
  }
  const [run] = open;
  if (run !== undefined) {
    const id = shortId(run);
    const still = count(open.length, "run has", "runs have");
    parts.push(`${still} not ended: ${oneLine(run.goal, 40)} (/watch ${id} or /resume ${id})`);
  }
  if (parts.length === 0) return { text: "nothing works and nothing waits" };
  return { text: parts.join(" · "), tone: "warn" };
}

function lastOf({ last }: KernelFacts, now: number): Omit<Row, "name"> {
  if (last === null) return { text: "no run yet" };
  const { run, receipt } = last;
  const isLeft = isUndone(run);
  const isGood = isDone(run);
  const ago = `${since(now - Date.parse(run.updated_at))} ago`;
  const parts = [
    `${isLeft ? "?" : isGood ? "✓" : "✗"} ${isLeft ? UNDONE : run.state.replaceAll("_", " ")} ${ago}: ${oneLine(run.goal, 40)}`,
    receipt === null ? "no receipt" : checksText(receipt),
    `/review ${shortId(run)}`,
  ];
  return { text: parts.join(" · "), tone: isLeft ? "warn" : isGood ? "good" : "bad" };
}

function checksText({ checks }: Receipt): string {
  const of = (outcome: string) => checks.filter((check) => check.outcome === outcome).length;
  const [passed, failed] = [of("passed"), of("failed")];
  const unknown = checks.length - passed - failed;
  const parts = [
    ...(passed > 0 ? [`${count(passed, "check")} passed`] : []),
    ...(failed > 0 ? [`${count(failed, "check")} failed`] : []),
    // Beside others the word check has been said already.
    ...(unknown > 0
      ? [`${passed + failed > 0 ? unknown : count(unknown, "check")} not known`]
      : []),
  ];
  return parts.join(", ") || "without a check";
}

const HOUR = 3_600_000;

function since(ms: number): string {
  if (ms >= 48 * HOUR) return `${Math.floor(ms / (24 * HOUR))} days`;
  if (ms >= HOUR) return `${Math.floor(ms / HOUR)} h`;
  if (ms >= 60_000) return `${Math.floor(ms / 60_000)} min`;
  return `${Math.max(0, Math.floor(ms / 1000))} s`;
}

/** The signs of life of plan §14 and H15, the ones that something tells. */
export function vitalsOf(facts: Facts): Row[] {
  const { kernel, model, skills, commands, hooks } = facts;
  const parts = [
    count(skills, "skill"),
    count(commands, "command"),
    hooks.all === 0 ? "no hook" : `${hooks.approved} of ${count(hooks.all, "hook")} approved`,
  ];
  const known = kernel === null || kernel === "asking" || kernel instanceof Error ? null : kernel;
  const modelRows =
    model === null
      ? []
      : [
          { name: "model", text: `${model.name}${model.isLocal ? "" : ", NOT on this computer"}` },
          { name: "context", text: contextText(model.info.contextWindow, known) },
        ];
  return [
    kernelRow(kernel),
    ...(known === null ? [] : [ringRow(known)]),
    ...modelRows,
    { name: "parts", text: parts.join(" · ") },
    ...(known === null ? [] : [pluginsRow(known), lastingRow(known)]),
  ].map(seen);
}

function kernelRow(kernel: Facts["kernel"]): Row {
  if (kernel === null) return { name: "kernel", text: "not started: nothing needs it yet" };
  if (kernel === "asking") return { name: "kernel", text: "asking …", tone: "quiet" };
  if (kernel instanceof Error) return { name: "kernel", text: "does not answer", tone: "bad" };
  const waits = kernel.questions.length;
  const questions =
    waits === 0 ? "no question waits" : count(waits, "question waits", "questions wait");
  return { name: "kernel", text: `works, version ${kernel.version} · ${questions}` };
}

function ringRow({ unsealed, isEvolving, isGrowing }: KernelFacts): Row {
  const on = [...(isEvolving ? ["evolution"] : []), ...(isGrowing ? ["growth"] : [])];
  const changes =
    on.length === 0
      ? "it changes nothing of itself"
      : `${on.join(" and ")} ${on.length === 1 ? "is" : "are"} on`;
  return unsealed === null
    ? { name: "ring 0", text: `sealed · ${changes}`, tone: "good" }
    : { name: "ring 0", text: `NOT sealed (${oneLine(unsealed, 80)}) · ${changes}`, tone: "warn" };
}

function pluginsRow({ plugins, lasting: { jobs, on, next } }: KernelFacts): Row {
  const inUse = plugins === 0 ? "none in use" : `${plugins} in use`;
  if (jobs === 0) return { name: "plugins", text: `${inUse} · no job` };
  const off = on === jobs ? "" : `, ${jobs - on} off`;
  const first = next === null ? "" : `, next: ${oneLine(next.name, 40)} at ${next.at}`;
  return { name: "plugins", text: `${inUse} · ${count(jobs, "job")}${off}${first}` };
}

/** The program that stays at work. Without it no job begins and no channel is kept, so a person who has one of them has to see it. */
function lastingRow({ lasting }: KernelFacts): Row {
  const { isRunning, next, channel } = lasting;
  const works = isRunning
    ? "works"
    : next === null
      ? "does not run"
      : `does not run, so no job begins by itself: ${BRAND.command} daemon start`;
  const isGood = (isRunning || next === null) && (!channel.isOn || channelWorks(channel));
  return {
    name: "daemon",
    text: `${works} · ${channelText(channel)}`,
    ...(isGood ? {} : { tone: "warn" as const }),
  };
}

type Channel = KernelFacts["lasting"]["channel"];

const channelWorks = ({ hasPhone, isRunning }: Channel): boolean => hasPhone === true && isRunning;

function channelText(channel: Channel): string {
  if (!channel.isOn) return "WhatsApp is off";
  if (channel.hasPhone === null) return "WhatsApp is on, and its plugin is not here";
  if (!channel.hasPhone) return "WhatsApp is on, and no phone is paired";
  return channel.isRunning ? "WhatsApp works" : "WhatsApp is on, and the daemon does not keep it";
}

function contextText(window: number, kernel: KernelFacts | null): string {
  const reads = `reads ${count(window, "token")} at once`;
  if (kernel === null) return reads;
  const { countingError } = kernel;
  return countingError === null
    ? `${reads} · counts are estimates`
    : `${reads} · counts are ${(100 * countingError).toFixed(1)}% off`;
}
