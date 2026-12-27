/**
 * What the tests have said about a change (plan §10.3, H13 "Review flow"): each check of the gate with its state and its number, and the word
 * of the critic as what somebody else has said. "Not decided" is an answer like the others: it says what is missing and how much of it.
 */
import { codeText } from "@harness/cli/history/reasons";
import type { ContractTypes } from "@harness/protocol";
import { useFormat } from "../../ui/format.ts";
import type { Sign } from "../../ui/icons.tsx";
import { useLayout } from "../../ui/layout.ts";
import { State, type Tone } from "../../ui/parts.tsx";
import { exposed } from "../../ui/text.ts";
import { useChangeWords } from "./change-words.ts";
import { useLearnWords } from "./words.ts";

export type Decision = ContractTypes["GateDecision"];
export type GateCheck = Decision["checks"][number];

const SIGNS: Readonly<Record<GateCheck["state"], readonly [Sign, Tone]>> = {
  passed: ["check", "good"],
  failed: ["cross", "bad"],
  open: ["ask", "warn"],
  not_needed: ["skip", "quiet"],
};

export const checkOf = (decision: Decision | null, name: string): GateCheck | undefined =>
  decision?.checks.find(({ check }) => check === name);

/** Every check in the order in which the gate has asked them, with its state, its number and why it stands there. */
export function Checks({ decision }: { decision: Decision }) {
  const words = useLearnWords().checks;
  const { checks: names } = useChangeWords();
  const numberOf = useNumbers();
  const whyOf = useWhy();
  return (
    <ul aria-label={words.caption} className="space-y-3">
      {decision.checks.map((one) => {
        const [sign, tone] = SIGNS[one.state];
        // The words of the critic are a quotation, and stand in a part of their own.
        const why = one.check === "critic" ? "" : whyOf(one);
        const number = numberOf(one, decision);
        return (
          <li key={one.check}>
            <State sign={sign} tone={tone}>
              <span className="text-primary">{names[one.check] ?? one.check}</span>
              <span>: {words.states[one.state]}</span>
            </State>
            {number !== "" && <p className="ps-6 text-sm">{number}</p>}
            {why !== "" && <p className="ps-6 text-sm text-secondary">{why}</p>}
          </li>
        );
      })}
    </ul>
  );
}

/** Why a check stands as it does. The gate writes English, so a Greek page has the words of its code, and of a pass the name says enough. */
export function useWhy(): (one: GateCheck) => string {
  const isGreek = useLayout((layout) => layout.language === "el");
  return ({ state, code, text }) => {
    if (!isGreek) return exposed(text);
    return state === "passed" || state === "not_needed"
      ? ""
      : exposed(codeText(code, "el") ?? text);
  };
}

/** How a saving was measured: as many times the old value. Of a repair the gate counts the tasks that work. */
const isSaving = ({ checks }: Decision): boolean =>
  checks.some(
    ({ check, code, text }) =>
      check === "benefit" &&
      (code === "DEFER_GAIN_NOT_PROVEN" || text.startsWith("a solved task needs")),
  );

export const TOO_FEW = "DEFER_SAMPLE_TOO_SMALL";

/** The number of a check for somebody who knows no statistics. Empty: the gate has given none. */
export function useNumbers(): (one: GateCheck, decision: Decision) => string {
  const words = useLearnWords().checks;
  const format = useFormat();
  const tasks = (share: number) =>
    words.tasks(format.number(Math.round(Math.abs(share) * 1_000) / 10), Math.sign(share));
  const times = (ratio: number) =>
    words.needs(format.percent(Math.abs(ratio - 1)), Math.sign(ratio - 1));
  const withLimit = (say: (one: number) => string, value: number, needed?: number | null) =>
    needed == null
      ? words.seen(say(value))
      : `${words.seen(say(value))} ${words.limit(say(needed))}`;
  return ({ check, code, text, value, needed }, decision) => {
    if (value == null) return "";
    if (code === TOO_FEW && needed != null)
      return words.notEnough(
        format.number(value),
        format.number(needed),
        words.units[unitOf(text)],
      );
    switch (check) {
      case "cost":
        return withLimit(times, value, needed);
      case "regression":
        return withLimit(tasks, value, needed);
      case "sealed":
        return words.seen(tasks(value));
      case "benefit":
      case "private":
        if (code === "REJECT_NOT_FIXED" || code === "REJECT_NOTHING_TO_FIX")
          return words.seen(words.works(value));
        if (code === "DEFER_UNDECIDED" && text.includes("luck"))
          return words.luck(format.percent(value));
        return words.seen(isSaving(decision) ? times(value) : tasks(value));
      case "authors":
      case "critic":
        return words.level(value, needed ?? null);
      default:
        return needed == null
          ? words.count(format.number(value))
          : words.countOf(format.number(value), format.number(needed));
    }
  };
}

/** What there is too little of, as the gate has written it. */
function unitOf(text: string): "pairs" | "families" | "repetitions" | "examples" {
  if (text.includes("pairs")) return "pairs";
  if (text.includes("families") || text.includes("batch")) return "families";
  return text.includes("too few examples") ? "examples" : "repetitions";
}

/** The word of the critic: another model has said it, so it stands as a quotation and never as a sentence of this page. */
export function Critic({ decision }: { decision: Decision | null }) {
  const words = useLearnWords().checks;
  const critic = checkOf(decision, "critic");
  if (critic === undefined || critic.state === "not_needed")
    return <p className="text-secondary">{words.noCritic}</p>;
  const [sign, tone] = SIGNS[critic.state];
  return (
    <div className="space-y-2">
      <State sign={sign} tone={tone}>
        {words.critic[critic.state]}
      </State>
      <blockquote lang="en" className="border-s-2 border-strong ps-3 whitespace-pre-wrap">
        {exposed(critic.text)}
      </blockquote>
    </div>
  );
}
