/** The file `SKILL.md` of a draft, in the open format (docs/guides/SKILLS.md). */
import { RuntimeError } from "../errors.ts";
import type { Draft, Question } from "./draft.ts";
import { gapsOf } from "./edit.ts";
import { PHRASES } from "./phrases.ts";

export function skillText(draft: Draft): string {
  const { language, title, name, steps, inputs, questions, result, check } = draft;
  const gaps = gapsOf(draft);
  if (gaps.length > 0 || title === null) {
    throw new RuntimeError("ERR_RECORD_UNFINISHED", `the draft has no ${gaps.join(", no ")} yet`);
  }
  const t = PHRASES[language];
  const place = (question: Question) => {
    const index = steps.findIndex((step) => step.id === question.step);
    return index < 0 ? "" : `${t.skill.step(index + 1)}: `;
  };
  const list = inputs.map((input) => `- \`{${input.name}}\`: ${input.about}`);
  // What the person does unrecorded is asked for the list. The step itself says to wait for them.
  const open = questions
    .filter((question) => question.about !== "withheld")
    .map((question) => `- ${place(question)}${question.text}`);
  const parts = [
    `# ${title}`,
    t.skill.names,
    t.skill.inputs,
    ...(list.length === 0 ? [t.skill.noInputs] : [list.join("\n"), t.skill.askFor]),
    t.skill.steps,
    steps
      .map(
        ({ text, by_person }, index) =>
          `${index + 1}. ${text}${by_person ? ` ${t.skill.byPerson}` : ""}`,
      )
      .join("\n"),
    t.skill.result,
    result,
    t.skill.check,
    check,
    ...(open.length === 0 ? [] : [t.skill.open, t.skill.openNote, open.join("\n")]),
  ];
  // JSON is YAML too, so no sign in a name can end the line or begin another member.
  const header = [
    `name: ${JSON.stringify(name)}`,
    `description: ${JSON.stringify(t.shown(title, draft.apps.map(t.quote).join(", ")))}`,
    "metadata:",
    `  triggers-${language}: ${JSON.stringify(draft.triggers.join("; "))}`,
  ];
  return `---\n${header.join("\n")}\n---\n${parts.join("\n\n")}\n`;
}
