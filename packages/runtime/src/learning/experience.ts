/**
 * A hard task that worked in the end (plan §9.2): what was done between the last failure and the success made the
 * difference. Only commands become steps. A change in a file repairs this one case, and nobody can say in general which
 * part of it helped, so then there is nothing to keep.
 */
import type { SkillText } from "./draft.ts";
import type { Act, Round } from "./history.ts";
import type { Expectation, Language } from "./lesson.ts";
import type { Claim } from "./rule.ts";
import { isGreek, plain } from "./words.ts";

export interface Experience {
  /** The commands that made the difference, in their order. */
  readonly steps: readonly string[];
  /** The command that failed before and works after them. Null when another command took its place. */
  readonly goal: string | null;
  /** What did not work, each once. */
  readonly failed: readonly string[];
  readonly failures: number;
  readonly language: Language;
}

/** Fewer failures are ordinary work. */
export const HARD = 2;
/** With more steps nobody knows which one it was. */
const MAX_STEPS = 3;
/** A command that brings a program from elsewhere and runs it is no step for a skill, whoever wrote it. */
const RUNS_WHAT_IT_GETS = /[|]\s*(?:sudo\s+)?(?:ba|z|da|fi)?sh\b|\beval\b|\bsudo\b/u;

export function experienceIn(round: Round): Experience | null {
  if (round.ended !== "succeeded" || !round.checked || round.failures < HARD) return null;
  const { acts } = round;
  const isFailure = (act: Act) => !act.ok && (act.kind === "command" || act.kind === "check");
  const failed = [...new Set(acts.filter(isFailure).map((act) => act.target))];
  const last = acts.findLastIndex(isFailure);
  if (acts.filter(isFailure).length < HARD) return null;
  const before = new Set(
    acts
      .slice(0, last)
      .filter((act) => act.ok)
      .map((act) => act.target),
  );
  const after = acts.slice(last + 1).filter((act) => act.ok && act.kind !== "look");
  const again = after.findIndex((act) => failed.includes(act.target));
  const between = (again < 0 ? after : after.slice(0, again)).filter(
    (act) => !before.has(act.target),
  );
  if (between.length === 0 || between.length > MAX_STEPS) return null;
  if (between.some((act) => act.kind !== "command" || RUNS_WHAT_IT_GETS.test(act.target)))
    return null;
  const goal = after[again];
  return {
    steps: between.map((act) => act.target),
    goal: goal?.kind === "command" ? goal.target : null,
    failed: failed.filter((target) =>
      acts.some((act) => act.kind === "command" && act.target === target),
    ),
    failures: acts.filter(isFailure).length,
    language: isGreek(round.said) ? "el" : "en",
  };
}

/** The work has to go through at once, and with the steps that made the difference. */
export function expectationsOf(experience: Experience): Expectation[] {
  const uses = experience.steps.map(
    (term): Expectation => ({ kind: "uses", term, places: ["command"] }),
  );
  return [...uses, { kind: "works_at_once" }];
}

export function claimOfExperience({ steps }: Experience): Claim {
  const uses = steps.map(plain).sort();
  return { uses, avoids: [], leaves: [], only: [], language: null, limits: [], when: null };
}

const listed = (commands: readonly string[], and: string): string =>
  commands.map((command) => `\`${command}\``).join(` ${and} `);

/** The line for a skill that is there already. */
export function lineOf({ steps, goal, language }: Experience): string {
  if (language === "el") {
    const run = `τρέξε ${listed(steps, "και μετά")}`;
    return goal === null
      ? `${run.charAt(0).toUpperCase()}${run.slice(1)}.`
      : `Πριν από το \`${goal}\` ${run}.`;
  }
  const run = `run ${listed(steps, "and then")}`;
  return goal === null ? `R${run.slice(1)}.` : `Before \`${goal}\`, ${run}.`;
}

/** A skill of its own. `request` is the example of the test, so it is clean. */
export function skillOf(experience: Experience, project_id: string, request: string): SkillText {
  const { steps, goal, failed, failures, language } = experience;
  const greek = language === "el";
  const mark = greek ? "Αυτό έκανε τη διαφορά." : "This made the difference.";
  const run = greek ? "Τρέξε" : "Run";
  const lines = [...steps.map((step) => `${run} \`${step}\`. ${mark}`)];
  if (goal !== null) lines.push(`${run} \`${goal}\`.`);
  const numbered = lines.map((line, index) => `${index + 1}. ${line}`).join("\n");
  const end = goal ?? steps.at(-1);
  const one = request.replace(/\s+/gu, " ");
  const tried = failed.map((command) => `\`${command}\``).join(", ");
  if (greek) {
    const without = tried === "" ? "" : `\nΧωρίς αυτά απέτυχε ${failures} φορές: ${tried}.\n`;
    return {
      description: `Για το project ${project_id}, σε ένα αίτημα όπως «${one}».`,
      body: `# Βήματα\n\n${numbered}\n${without}\n## Έλεγχος\n\n- Το \`${end}\` τελειώνει χωρίς σφάλμα.`,
    };
  }
  const without = tried === "" ? "" : `\nWithout this it failed ${failures} times: ${tried}.\n`;
  return {
    description: `For the project ${project_id}, on a request such as “${one}”.`,
    body: `# Steps\n\n${numbered}\n${without}\n## Check\n\n- \`${end}\` ends without an error.`,
  };
}
