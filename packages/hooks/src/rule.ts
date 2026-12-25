/**
 * The rule that lets the kernel start an approved script without a question, in the rule file of the owner
 * (`config/rules.toml`, decision D20). It names every word of the command, the text of the script among them. So the kernel
 * itself holds what the owner has approved: another script is another command, and that one needs a person.
 *
 * Only a script of a hook gets such a rule. Its words end with `--`, so whatever stands behind them is data for the script. A
 * program of the system can read more words as orders, and then the rule would allow more than the hook. For such a program
 * the rules of the product or of the owner have to say it.
 */
import { createHash } from "node:crypto";
import { commandLine } from "@harness/protocol";
import { HookError } from "./errors.ts";

const EMPTY = `# Rules of the owner. The kernel reads this file again when it has changed.
version = 1
policy_version = "1.0.0"
`;

const nameOf = (hookId: string) =>
  `hook-${createHash("sha256").update(hookId).digest("hex").slice(0, 16)}`;
const beginOf = (hookId: string) => `# begin of the approved hook ${hookId}`;
const endOf = (hookId: string) => `# end of the approved hook ${hookId}`;

export function ruleText(hookId: string, words: readonly string[]): string {
  return [
    beginOf(hookId),
    "[[command]]",
    `id = ${text(nameOf(hookId))}`,
    'decision = "allow"',
    `prefix = [${words.map(text).join(", ")}]`,
    "reads_only = true",
    `reason = ${text(`The owner approved the hook ${hookId}.`)}`,
    `match = [${text(commandLine(words))}]`,
    // One word less is never enough, whatever the words are. An example that fits would spoil the whole file.
    `not_match = [${text(commandLine(words.slice(0, -1)))}]`,
    endOf(hookId),
    "",
  ].join("\n");
}

/** A text of TOML. JSON writes it in the same way, but for one sign that TOML does not take as it is. */
const text = (value: string) => JSON.stringify(value).replaceAll("\u007f", "\\u007f");

/** The file with the rule of this hook, or without one. Everything else in it stays letter by letter. */
export function withRule(file: string | null, hookId: string, rule: string | null): string {
  const lines = (file ?? EMPTY).split("\n");
  const begin = lines.indexOf(beginOf(hookId));
  const end = lines.indexOf(endOf(hookId));
  if (begin < 0 !== end < 0 || end < begin) {
    const problem = `the rule of the hook ${hookId} has lost its first or its last line`;
    throw new HookError("ERR_HOOK_RULE", `${problem}; take it out of config/rules.toml by hand`);
  }
  if (begin >= 0) lines.splice(begin, end - begin + 1);
  const rest = lines.join("\n");
  if (rule === null) return rest;
  return `${rest}${rest === "" || rest.endsWith("\n") ? "" : "\n"}${rule}`;
}
