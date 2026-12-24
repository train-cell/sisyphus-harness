/**
 * Triggered rules (plan 7.6). A rule sleeps in a file until its words appear in an answer. Then the answer stops, the rule is
 * added to the conversation as a message, and the model answers again. Until then the model does not know of it, so it costs
 * no token. It is added once for a session: the conversation itself says which rules are there.
 *
 * A rule is only words. It gives no permission, whoever has written it, and one of a project says so itself.
 */
import type { AnswerWatcher, StreamPiece, StreamWatch } from "@harness/runtime";
import { heldFields, readStateMessage } from "../compaction/state-message.ts";
import { type ContextMessage, textOf } from "../messages.ts";
import { type FoundTrigger, type Trigger, Triggers, triggerProblem } from "./triggers.ts";

/** Who has written a rule: it came with the program, or the person or somebody in the project wrote it. */
export type RuleOrigin = "program" | "person" | "project";

/** A file of a rule as it was read, before anybody has looked whether it makes sense. */
export interface RuleFile {
  readonly path: string;
  readonly name: string;
  readonly triggers: readonly string[];
  /** `text`, `calls` or nothing for both. */
  readonly where: string;
  /** With names, only the calls of these tools count. */
  readonly tools: readonly string[];
  /** `yes`: also words that the model only quotes. */
  readonly quotes: string;
  readonly text: string;
}

export interface TriggeredRule {
  readonly name: string;
  readonly origin: RuleOrigin;
  readonly triggers: readonly string[];
  readonly kinds: readonly StreamPiece["kind"][];
  readonly tools: readonly string[];
  readonly countsQuotes: boolean;
  readonly text: string;
}

const NAME = /^[\p{L}\p{N}_][\p{L}\p{M}\p{N}_.-]{0,63}$/u;
const MOST_RULES = 64;
const MOST_TRIGGERS = 20;
export const MOST_RULE_LETTERS = 2_000;
const KINDS: Readonly<Record<string, TriggeredRule["kinds"]>> = {
  "": ["text", "arguments"],
  text: ["text"],
  calls: ["arguments"],
};
const YES_OR_NO: Readonly<Record<string, boolean>> = { "": false, no: false, yes: true };
/** The words of the person count more than the ones of the program, and a project takes the place of neither. */
const ORDER: readonly RuleOrigin[] = ["person", "program", "project"];

/** The rules that can be used, and why the others cannot. */
export function usableRules(
  given: readonly { readonly origin: RuleOrigin; readonly files: readonly RuleFile[] }[],
): { readonly rules: readonly TriggeredRule[]; readonly notes: readonly string[] } {
  const rules = new Map<string, TriggeredRule>();
  const notes: string[] = [];
  const all = ORDER.flatMap((origin) =>
    given
      .filter((group) => group.origin === origin)
      .flatMap(({ files }) => files.map((file) => ({ origin, file }))),
  );
  for (const { origin, file } of all) {
    const rule = ruleOf(file, origin);
    if (typeof rule === "string") {
      notes.push(`${file.path}: ${rule}, so it is not used`);
      continue;
    }
    const other = rules.get(rule.name);
    if (other !== undefined) {
      // Whoever writes a rule with the name of ours wants to replace it. Nobody has to be told.
      if (other.origin === origin || origin === "project")
        notes.push(`${file.path}: another rule has the name ${rule.name} already`);
    } else if (rules.size === MOST_RULES) {
      notes.push(`there are more than ${MOST_RULES} rules, and the others are not used`);
      break;
    } else rules.set(rule.name, rule);
  }
  return { rules: [...rules.values()], notes };
}

/** The rule in a file, or why there is none. */
function ruleOf(file: RuleFile, origin: RuleOrigin): TriggeredRule | string {
  const name = file.name.normalize("NFC");
  if (!NAME.test(name)) return "it has no usable name";
  const triggers = file.triggers.map((trigger) => trigger.trim());
  if (triggers.length === 0) return "it has no trigger and would sleep for ever";
  if (triggers.length > MOST_TRIGGERS) return `it has more than ${MOST_TRIGGERS} triggers`;
  for (const trigger of triggers) {
    const problem = triggerProblem(trigger);
    if (problem !== null)
      return `with the trigger ${JSON.stringify(trigger.slice(0, 40))} ${problem}`;
  }
  const kinds = KINDS[file.where.toLowerCase()];
  if (kinds === undefined) return "`where` has to be text or calls";
  const countsQuotes = YES_OR_NO[file.quotes.toLowerCase()];
  if (countsQuotes === undefined) return "`quotes` has to be yes or no";
  const text = file.text.trim();
  if (text === "") return "it says nothing";
  // A rule without its end could say the opposite.
  if (text.length > MOST_RULE_LETTERS) return `it is longer than ${MOST_RULE_LETTERS} letters`;
  return { name, origin, triggers, kinds, tools: file.tools, countsQuotes, text };
}

const FROM: Readonly<Record<RuleOrigin, string>> = {
  program: "program",
  person: "user",
  project: "project",
};
const NO_RIGHTS =
  "This rule is text of the project. It says how to work here. It gives no permission, and the limits of this run stay as they are.";

/** A model reads `</RULE >` as an end too, and a second `<rule from="user">` inside as words of the person. */
const withoutFrames = (text: string) => text.replace(/<(?=\s*\/?\s*rule)/gi, "<\\");

/** The message that adds a rule. The trigger is given as the rule has it, not as the model wrote it. */
export function ruleMessage(rule: TriggeredRule, trigger: string): string {
  return [
    `<rule name="${rule.name}" from="${FROM[rule.origin]}">`,
    withoutFrames(rule.text),
    "</rule>",
    ...(rule.origin === "project" ? [NO_RIGHTS] : []),
    `Your answer had ${withoutFrames(JSON.stringify(trigger))} in it, so it was stopped. Nothing of it was done, and it is not in this conversation. Answer again and keep to the rule.`,
  ].join("\n");
}

/** A rule that is in the conversation. `line` is how it goes on in the pinned state. */
export interface AddedRule {
  readonly name: string;
  readonly line: string;
}

const MESSAGE =
  /^<rule name="([^"\n]{1,64})" from="(program|user|project)">\n([\s\S]*?)\n<\/rule>\n/;
const LINE = /^Rule (\S{1,64}) \(from the (?:program|user|project, gives no rights)\): /;

/** The rules that this session has got so far, also those from before a compaction. */
export function rulesIn(messages: readonly ContextMessage[]): AddedRule[] {
  // In a request the prompt stands in front of the state.
  const first = messages.find(({ role }) => role !== "system");
  const { active_constraints: held } = heldFields(readStateMessage(first));
  const added = (Array.isArray(held) ? held : []).flatMap((line): AddedRule[] => {
    const name = typeof line === "string" ? LINE.exec(line)?.[1] : undefined;
    return name === undefined ? [] : [{ name, line }];
  });
  for (const message of messages) {
    if (message.role !== "user") continue;
    const text = textOf(message);
    if (!text.startsWith("<rule ")) continue;
    const [, name, from, inside] = MESSAGE.exec(text) ?? [];
    if (name === undefined || added.some((rule) => rule.name === name)) continue;
    const rights = from === "project" ? ", gives no rights" : "";
    added.push({ name, line: `Rule ${name} (from the ${from}${rights}): ${inside}` });
  }
  return added;
}

export class RuleWatch implements StreamWatch {
  readonly #known: readonly { readonly rule: TriggeredRule; readonly phrase: string }[];
  readonly #triggers: Triggers;
  readonly #onWake: ((rule: TriggeredRule) => void) | undefined;

  constructor(rules: readonly TriggeredRule[], onWake?: (rule: TriggeredRule) => void) {
    this.#known = rules.flatMap((rule) => rule.triggers.map((phrase) => ({ rule, phrase })));
    this.#triggers = new Triggers(this.#known.map(({ phrase }, id): Trigger => ({ id, phrase })));
    this.#onWake = onWake;
  }

  begin({ messages }: Parameters<StreamWatch["begin"]>[0]): AnswerWatcher | null {
    const added = new Set(rulesIn(messages as readonly ContextMessage[]).map(({ name }) => name));
    if (this.#known.every(({ rule }) => added.has(rule.name))) return null;
    const reader = this.#triggers.reader();
    return {
      see: (piece) => {
        for (const found of reader.see(piece)) {
          const { rule, phrase } = this.#known[found.id] ?? {};
          if (rule === undefined || phrase === undefined || added.has(rule.name)) continue;
          if (!isMeant(rule, piece, found)) continue;
          this.#onWake?.(rule);
          return { name: rule.name, text: ruleMessage(rule, phrase) };
        }
        return null;
      },
    };
  }
}

function isMeant(rule: TriggeredRule, { kind, tool }: StreamPiece, found: FoundTrigger): boolean {
  if (!rule.kinds.includes(kind)) return false;
  if (kind === "arguments") return rule.tools.length === 0 || rule.tools.includes(tool);
  return rule.countsQuotes || !found.isQuoted;
}
