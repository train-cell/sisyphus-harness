/** What the person changes in a draft. Each edit gives a new draft, and one that does not fit changes nothing. */
import { RuntimeError } from "../errors.ts";
import {
  type Draft,
  type Input,
  NUMBER,
  type Question,
  type Step,
  titled,
  withUsedInputs,
} from "./draft.ts";
import { fieldIn, PHRASES } from "./phrases.ts";
import { replaced, sameName } from "./words.ts";

export type Edit =
  | { readonly edit: "reword"; readonly step: string; readonly text: string }
  | { readonly edit: "remove"; readonly step: string }
  /** `to` is the number that the step then has. */
  | { readonly edit: "move"; readonly step: string; readonly to: number }
  /** `after` is a step, or null for the first place. */
  | { readonly edit: "add"; readonly after: string | null; readonly text: string }
  /** What is typed in this step is another text each time. */
  | { readonly edit: "input"; readonly step: string; readonly name: string }
  /** What is typed in this step is always this text. */
  | { readonly edit: "fixed"; readonly step: string; readonly text: string }
  /** This text is another one each time, wherever it stands. */
  | { readonly edit: "value"; readonly text: string; readonly name: string }
  | { readonly edit: "rename"; readonly input: string; readonly name: string }
  | { readonly edit: "describe"; readonly title: string; readonly triggers?: readonly string[] }
  | { readonly edit: "expect"; readonly result: string; readonly check: string }
  /** A skill that was shown before gets a new version. */
  | { readonly edit: "update"; readonly skill: string }
  /** These skills do something like this, and a new one is needed all the same. */
  | { readonly edit: "beside"; readonly skills: readonly string[] }
  /** It is right as it stands. */
  | { readonly edit: "keep"; readonly question: string };

/** The IDs of all skills that were shown begin so. */
export const SHOWN = "skill.shown-";
const LONGEST = 1_000;
const MOST_STEPS = 200;
const INPUT_NAME = /^\p{L}[\p{L}\p{N}_]{0,31}$/u;

export function change(draft: Draft, edit: Edit): Draft {
  return withUsedInputs(changed(draft, edit));
}

function changed(draft: Draft, edit: Edit): Draft {
  const { steps, questions } = draft;
  const t = PHRASES[draft.language];
  switch (edit.edit) {
    case "reword": {
      const text = sentence(edit.text, draft);
      const next = withStep(draft, edit.step, (step) => ({ ...step, text, field: null }));
      return { ...next, questions: without(questions, edit.step) };
    }
    case "remove":
      stepOf(draft, edit.step);
      return {
        ...draft,
        steps: steps.filter((step) => step.id !== edit.step),
        questions: without(questions, edit.step),
      };
    case "move": {
      const step = stepOf(draft, edit.step);
      if (!Number.isInteger(edit.to) || edit.to < 1 || edit.to > steps.length) {
        throw wrong(`there are the places 1 to ${steps.length}`);
      }
      const rest = steps.filter((one) => one !== step);
      return { ...draft, steps: rest.toSpliced(edit.to - 1, 0, step) };
    }
    case "add": {
      if (steps.length >= MOST_STEPS) throw wrong(`a skill has at most ${MOST_STEPS} steps`);
      const at = edit.after === null ? 0 : steps.indexOf(stepOf(draft, edit.after)) + 1;
      const last = Math.max(0, ...steps.map((step) => Number(step.id.slice(1))));
      const step: Step = {
        id: `s${last + 1}`,
        text: sentence(edit.text, draft),
        field: null,
        by_person: false,
      };
      return { ...draft, steps: steps.toSpliced(at, 0, step) };
    }
    case "input": {
      const { field } = stepOf(draft, edit.step);
      if (field === null) throw wrong("nothing is typed in this step that is not known");
      const about = t.input(fieldIn(draft.language, field));
      const input = { name: freshName(edit.name, draft), about };
      const text = t.type(`{${input.name}}`, fieldIn(draft.language, field));
      const next = withStep(draft, edit.step, (step) => ({ ...step, text, field: null }));
      const rest = without(questions, edit.step);
      return { ...next, inputs: [...draft.inputs, input], questions: rest };
    }
    case "fixed": {
      const { field } = stepOf(draft, edit.step);
      if (field === null) throw wrong("nothing is typed in this step that is not known");
      const text = t.typeFixed(t.quote(sentence(edit.text, draft)), fieldIn(draft.language, field));
      const next = withStep(draft, edit.step, (step) => ({ ...step, text, field: null }));
      return { ...next, questions: without(questions, edit.step) };
    }
    case "value": {
      const value = edit.text.normalize("NFC").trim();
      const name = freshName(edit.name, draft);
      if (value === "") throw wrong("the value has no letters");
      const next = everywhere(draft, (text) => replaced(text, value, `{${name}}`));
      if (next === null) throw wrong("the value stands in no step by itself");
      const input: Input = { name, about: t.valueInput };
      return { ...next, inputs: [...draft.inputs, input], questions: stillAsked(next) };
    }
    case "rename": {
      const input = draft.inputs.find((one) => one.name === edit.input);
      if (input === undefined) throw wrong("there is no such input");
      const others = { ...draft, inputs: draft.inputs.filter((one) => one !== input) };
      const name = freshName(edit.name, others);
      const next = everywhere(draft, (text) => text.replaceAll(`{${input.name}}`, `{${name}}`));
      const inputs = draft.inputs.map((one) => (one === input ? { ...input, name } : one));
      return { ...(next ?? draft), inputs };
    }
    case "describe": {
      const purpose = titled(edit.title);
      if (purpose.title === null) throw wrong("a title has letters");
      const triggers = edit.triggers?.flatMap((trigger) => titled(trigger).triggers);
      const rest = questions.filter((question) => question.about !== "purpose");
      return { ...draft, ...purpose, ...(triggers && { triggers }), questions: rest };
    }
    case "expect": {
      const result = sentence(edit.result, draft);
      const check = sentence(edit.check, draft);
      const rest = questions.filter((question) => question.about !== "result");
      return { ...draft, result, check, questions: rest };
    }
    case "update":
      // The text of a skill that somebody has written is not put away for a list of steps.
      if (!edit.skill.startsWith(SHOWN))
        throw wrong("only a skill that was shown can be shown anew");
      return { ...draft, replaces: edit.skill };
    case "beside":
      return { ...draft, beside: [...new Set([...draft.beside, ...edit.skills])] };
    case "keep": {
      const question = questions.find((one) => one.id === edit.question);
      if (question === undefined) throw wrong("there is no such question");
      if (question.about === "purpose" || question.about === "result") {
        throw wrong("this question needs an answer in words");
      }
      return { ...draft, questions: questions.filter((one) => one !== question) };
    }
  }
}

export type Gap = "purpose" | "steps" | "result";

/** What is still missing before the draft can be a skill. An open question is no gap: it goes along. */
export function gapsOf(draft: Draft): Gap[] {
  const gaps: Gap[] = [];
  if (draft.name === null) gaps.push("purpose");
  if (!draft.steps.some((step) => !step.by_person)) gaps.push("steps");
  if (draft.result === null || draft.check === null) gaps.push("result");
  return gaps;
}

function stepOf(draft: Draft, id: string): Step {
  const step = draft.steps.find((one) => one.id === id);
  if (step === undefined) throw wrong("there is no such step");
  return step;
}

function withStep(draft: Draft, id: string, act: (step: Step) => Step): Draft {
  const step = stepOf(draft, id);
  return { ...draft, steps: draft.steps.map((one) => (one === step ? act(one) : one)) };
}

const without = (questions: readonly Question[], step: string): Question[] =>
  questions.filter((question) => question.step !== step);

/** The draft with `put` done to every sentence, or null when that changed nothing. */
function everywhere(draft: Draft, put: (text: string) => string): Draft | null {
  let hasChanged = false;
  const act = (from: string): string => {
    const text = put(from);
    hasChanged ||= text !== from;
    return text;
  };
  const steps = draft.steps.map((step) => ({ ...step, text: act(step.text) }));
  const result = draft.result === null ? null : act(draft.result);
  const check = draft.check === null ? null : act(draft.check);
  return hasChanged ? { ...draft, steps, result, check } : null;
}

/** The questions about numbers name only the numbers that are still there. */
function stillAsked(draft: Draft): Question[] {
  const t = PHRASES[draft.language];
  return draft.questions.flatMap((question) => {
    if (question.about !== "number") return [question];
    const text = draft.steps.find((step) => step.id === question.step)?.text ?? "";
    const numbers = (text.match(NUMBER) ?? []).filter((number) => question.text.includes(number));
    if (numbers.length === 0) return [];
    return [{ ...question, text: t.ask.number(numbers.map(t.quote).join(", ")) }];
  });
}

/** What the person wrote, as one line whose inputs are all known. */
function sentence(text: string, draft: Draft): string {
  const line = text
    .toWellFormed()
    .normalize("NFC")
    .replace(/[\p{C}\p{Z}\s]+/gu, " ")
    .trim();
  if (line === "") throw wrong("it has no words");
  if (line.length > LONGEST) throw wrong(`it has more than ${LONGEST} letters`);
  const rest = line.replace(/\{([^{}]*)\}/g, (whole, name) =>
    draft.inputs.some((input) => input.name === name) ? "" : whole,
  );
  if (/[{}]/.test(rest)) throw wrong("braces are only for the name of an input of this draft");
  return line;
}

function freshName(name: string, draft: Draft): string {
  const next = name.normalize("NFC").trim();
  if (!INPUT_NAME.test(next)) {
    throw wrong("the name of an input is one word of letters, digits and _");
  }
  if (draft.inputs.some((input) => sameName(input.name) === sameName(next))) {
    throw wrong("there is already an input with this name");
  }
  return next;
}

const wrong = (what: string) => new RuntimeError("ERR_RECORD_EDIT", what);
