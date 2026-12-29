/**
 * The page that `/screenshot` shows (plan §13 function 6): what the harness does now, drawn for one picture. Private parts are hidden before the
 * page is made, and not on top of it: the goal of a run, its words, its commands and its files never come here, so no mistake of a style can
 * show them. A bar stands in their place, with the same width for every one.
 */
import type { ContractTypes } from "@harness/protocol";
import type { Language } from "../history/language.ts";

type State = ContractTypes["RunState"];

export interface ShownStep {
  /** Null: a tool of a plugin or of a server, whose name the person has chosen. */
  readonly tool: string | null;
  readonly state: "works" | "done" | "failed";
}

export interface ShownRun {
  readonly state: State;
  /** Null: a project that the phone may not name. */
  readonly project: string | null;
  readonly begun: string;
  readonly steps: readonly ShownStep[];
}

export interface ShownNow {
  readonly at: string;
  /** Questions that wait for the owner. */
  readonly waiting: number;
  readonly memoryFree: number | null;
  readonly load: number | null;
  readonly runs: readonly ShownRun[];
}

const WORDS = {
  en: {
    title: "What the harness does now",
    hidden: "hidden",
    note: "The words, files and commands of your work are hidden in this picture.",
    waiting: (count: number) => (count === 1 ? "1 question waits" : `${count} questions wait`),
    memory: "memory free",
    load: "load per core",
    unknown: "not measured",
    none: "No task yet.",
    otherProject: "another project",
    otherTool: "another tool",
    began: "began",
    states: {
      ...{ accepted: "accepted", queued: "waits for its turn", running: "at work" },
      ...{ verifying: "its checks run", paused: "paused", reconciling: "looks what is done" },
      ...{ waiting_input: "waits for your words", waiting_approval: "waits for your yes" },
      ...{ succeeded: "done", failed: "failed", cancelled: "stopped" },
      budget_exhausted: "its limit was reached",
    } satisfies Record<State, string>,
  },
  el: {
    title: "Τι κάνει τώρα το harness",
    hidden: "κρυμμένο",
    note: "Τα λόγια, τα αρχεία και οι εντολές της δουλειάς σου είναι κρυμμένα σε αυτή την εικόνα.",
    waiting: (count: number) =>
      count === 1 ? "1 ερώτηση περιμένει" : `${count} ερωτήσεις περιμένουν`,
    memory: "ελεύθερη μνήμη",
    load: "φόρτος ανά πυρήνα",
    unknown: "δεν μετρήθηκε",
    none: "Καμία εργασία ακόμα.",
    otherProject: "άλλο έργο",
    otherTool: "άλλο εργαλείο",
    began: "άρχισε",
    states: {
      ...{ accepted: "δεκτή", queued: "περιμένει τη σειρά της", running: "δουλεύει" },
      ...{ verifying: "τρέχουν οι έλεγχοί της", paused: "σε παύση" },
      reconciling: "κοιτά τι έχει γίνει",
      ...{ waiting_input: "περιμένει τα λόγια σου", waiting_approval: "περιμένει το ναι σου" },
      ...{ succeeded: "έγινε", failed: "απέτυχε", cancelled: "σταμάτησε" },
      budget_exhausted: "έφτασε το όριό της",
    } satisfies Record<State, string>,
  },
} as const;

const SIGNS = { works: "…", done: "✓", failed: "✗" } as const;

/** Text of the page and never a part of its form. */
const safe = (text: string): string =>
  text.replace(/[&<>"']/gu, (sign) => `&#${sign.codePointAt(0) ?? 0};`);

const STYLE = `
  body { margin: 0; padding: 20px; font: 16px/1.45 -apple-system, system-ui, sans-serif; background: #10141b; color: #e8ecf2 }
  h1 { font-size: 21px; margin: 0 0 4px } p { margin: 4px 0 } .quiet { color: #a3aebf; font-size: 14px }
  section { background: #1b222d; border-radius: 12px; padding: 12px 14px; margin-top: 12px }
  .state { font-weight: 600 } .bar { display: inline-block; background: #3a4557; border-radius: 6px; width: 190px; height: 18px }
  ul { list-style: none; margin: 8px 0 0; padding: 0; font-size: 14px } li { margin: 2px 0 }
`;

export function pageOfNow(now: ShownNow, language: Language): string {
  const words = WORDS[language];
  const measured = (value: string | null) => value ?? words.unknown;
  const computer = [
    `${words.memory} ${measured(now.memoryFree === null ? null : `${now.memoryFree}%`)}`,
    `${words.load} ${measured(now.load === null ? null : now.load.toFixed(2))}`,
  ].join(" · ");
  const bar = `<span class="bar" role="img" aria-label="${safe(words.hidden)}"></span>`;
  const step = ({ tool, state }: ShownStep) =>
    `<li>${SIGNS[state]} ${safe(tool ?? words.otherTool)} ${bar}</li>`;
  const run = ({ state, project, begun, steps }: ShownRun) => {
    return `<section><p><span class="state">${safe(words.states[state])}</span> · ${safe(project ?? words.otherProject)}</p>
<p>${bar}</p><p class="quiet">${words.began} ${safe(begun)}</p>
${steps.length === 0 ? "" : `<ul>${steps.map(step).join("")}</ul>`}</section>`;
  };
  return `<!doctype html><html lang="${language}"><head><meta charset="utf-8"><title>${safe(words.title)}</title>
<style>${STYLE}</style></head><body><h1>${safe(words.title)}</h1>
<p class="quiet">${safe(now.at)} · ${safe(computer)}</p><p>${safe(words.waiting(now.waiting))}</p>
${now.runs.length === 0 ? `<section><p>${safe(words.none)}</p></section>` : now.runs.map(run).join("\n")}
<p class="quiet">${safe(words.note)}</p></body></html>`;
}
