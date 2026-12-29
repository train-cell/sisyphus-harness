/**
 * `rules` and what stands below it (plan §6.2, H12): whether a file of permission rules is right, which rule a command would meet, and a yes for
 * commands of one kind, which is a rule too.
 */
import { readFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools/text";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT } from "../exit.ts";
import { hasPerson } from "../io.ts";
import { hung, type Look, table } from "../show/look.ts";
import { rowsText } from "../show/question.ts";
import {
  draftRule,
  keepDraft,
  type OwnRule,
  type RulePlace,
  rulesIn,
  withdrawRule,
} from "../work/always.ts";
import { alwaysWordsOf } from "../work/always-words.ts";
import { modeOf } from "../work/contract.ts";
import { RULES_FILE as FILE } from "../work/own-rules.ts";
import { projectAt } from "../work/project.ts";
import { type AskedCalls, askedCalls } from "../work/rule-calls.ts";
import { askRules, type Judged, type RulesSaid, type Verdict } from "../work/rule-room.ts";

export const rules: Command = {
  name: "rules",
  places: [],
  options: { project: { type: "string", short: "C" } },
  summary: "your own permission rules, and whether the kernel takes them",
  help: `Your rules stand in ${FILE} of the folder of the program. They come on top of the rules of the program, and the strictest one counts.
As long as the file is wrong every command is refused, so \`rules check FILE\` looks at a draft first.

  -C, --project DIR   the project in which they are asked (the folder you are in)`,
  async run(invocation) {
    const { output, look, kernel } = invocation;
    const file = await ownFile(kernel.appHome);
    const said = await askedOf(invocation, file, []);
    // intentionally ignored: of a file that nobody can read the problem above says enough
    const lines = file === null ? "" : await readFile(file, "utf8").catch(() => "");
    const own = rulesIn(lines);
    output.result(
      { file, is_right: said.problem === null, problem: said.problem, rules: own },
      () => [headOf(file, said, look), ...(own.length === 0 ? [] : [listOf(own, look)])].join("\n"),
    );
    return said.problem === null ? EXIT.success : EXIT.failedCheck;
  },
};

export const rulesCheck: Command = {
  name: "rules check",
  places: ["FILE?"],
  options: {
    command: { type: "string", multiple: true },
    call: { type: "string", multiple: true },
    mode: { type: "string", short: "m" },
    project: { type: "string", short: "C" },
  },
  summary:
    "whether a file of permission rules is right, and which rule a command or a call would meet",
  help: `FILE is a draft. Without it your own ${FILE} is asked, and when there is none the rules of the program alone. The kernel itself judges:
it runs the examples of the file as it does when the file counts. No command is run, no server is asked, and nothing is written.

  --command TEXT      which rule this command would meet, and what it says. Can be given more than once
  --call TEXT         the same for a call of a tool of a server in your config/mcp.json: SERVER/TOOL and its values as JSON
  -m, --mode MODE     in this mode (ask). A plan may only run what reads
  -C, --project DIR   in this project (the folder you are in)

The exit code is 0 when the file is right, whatever it says about a command or a call, and 1 when it is not.`,
  async run(invocation) {
    const { given, io, output, kernel, look } = invocation;
    const [typed] = given.places;
    const file = typed === undefined ? await ownFile(kernel.appHome) : resolve(io.cwd, typed);
    const commands = (given.options.command ?? []) as readonly string[];
    if (commands.some((one) => one.trim() === "")) throw new UsageError("--command is a command");
    const calls = (given.options.call ?? []) as readonly string[];
    const about = await askedCalls(calls, kernel.appHome);
    const said = await askedOf(invocation, file, commands, about);
    const answers = said.verdicts.slice(0, commands.length);
    const about_calls = said.verdicts.slice(commands.length);
    output.result(
      {
        ...{ file, is_right: said.problem === null, problem: said.problem },
        commands: answers.map((one, at) => ({ command: commands[at] ?? "", ...one })),
        ...(calls.length === 0
          ? {}
          : { calls: about_calls.map((one, at) => ({ call: calls[at] ?? "", ...one })) }),
      },
      () =>
        [
          headOf(file, said, look),
          ...said.verdicts.map((one, at) =>
            judgedText([...commands, ...calls][at] ?? "", one, look),
          ),
        ].join("\n"),
    );
    return said.problem === null ? EXIT.success : EXIT.failedCheck;
  },
};

export const rulesAllow: Command = {
  name: "rules allow",
  places: ["COMMAND"],
  options: { project: { type: "string", short: "C" } },
  summary: "allow commands like this one from now on, after you have seen the rule",
  help: `COMMAND is one command in quotes, as "make docs". It shows the rule that it would write into your ${FILE}, and asks. Such a rule counts in every
project, in tasks that may change files, and what it allows still runs in the sandbox. What only you may allow each time, such as a
push, still asks you. The same yes is there while a task asks: the answer a. Only you can say it, so it needs a terminal.

  -C, --project DIR   the project in which the command is judged (the folder you are in)`,
  async run(invocation) {
    const { given, io, output, look } = invocation;
    const words = alwaysWordsOf(look.language);
    const place = placeOf(invocation, textOf(given, "project"));
    const draft = await draftRule(place, (given.places[0] ?? "").trim());
    const { title, rows } = draft.asked(look.language);
    output.note(rowsText(rows, look));
    if (!hasPerson(io)) throw new PersonNeeded(words.needsTerminal);
    if (!(await askYes(io, title, words.unchanged))) throw new PersonNeeded(words.unchanged);
    await keepDraft(place, draft);
    output.result({ id: draft.id, allows: draft.kind }, () => words.kept(draft.kind, draft.id));
    return EXIT.success;
  },
};

export const rulesWithdraw: Command = {
  name: "rules withdraw",
  places: ["ID"],
  options: {},
  summary: "take a yes for commands of one kind back, so that they ask you again",
  help: `ID is the name of the rule, as \`${BRAND.command} rules\` lists it. Only a rule that came from your yes goes away like this. One that you have written
yourself stays yours: edit ${FILE} for it.`,
  async run(invocation) {
    const { given, output, look } = invocation;
    const id = given.places[0] ?? "";
    await withdrawRule(placeOf(invocation, undefined), id);
    output.result({ id, withdrawn: true }, () => alwaysWordsOf(look.language).takenBack(id));
    return EXIT.success;
  },
};

const placeOf = ({ io, kernel, look }: Invocation, project: string | undefined): RulePlace => ({
  ...{ appHome: kernel.appHome, env: io.env, folder: resolve(io.cwd, project ?? ".") },
  ...{ language: look.language, signal: io.interrupted },
});

function judgedText(what: string, { accept_edits: other, ...here }: Judged, look: Look): string {
  const lines = [hung(oneLine(what, 400), look.width), ...verdictText(here, look)];
  if (other !== undefined)
    lines.push(hung("  with --mode accept-edits:", look.width), ...verdictText(other, look));
  return lines.join("\n");
}

const WORDS = { allow: "allowed", ask: "asked about", deny: "refused" } as const;

function verdictText({ verdict, rule_id, reason, ring }: Verdict, look: Look): string[] {
  const paint = { allow: look.good, ask: look.warn, deny: look.bad }[verdict];
  const whose = ring === null ? "" : ` (${ring.replaceAll("_", " ")})`;
  return [
    `  ${paint(WORDS[verdict])}`,
    `  ${hung(`rule ${rule_id}${whose}: ${oneLine(reason, 400)}`, look.width - 2, "  ").replaceAll("\n", "\n  ")}`,
  ];
}

async function askedOf(
  { given, io }: Invocation,
  file: string | null,
  commands: readonly string[],
  calls?: AskedCalls,
): Promise<RulesSaid> {
  const project = await projectAt(resolve(io.cwd, textOf(given, "project") ?? "."), io.env);
  const mode = modeOf(given);
  try {
    const { env, interrupted: signal } = io;
    const about = { file, project, mode, commands, env, signal };
    return await askRules(calls === undefined ? about : { ...about, calls });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT" && file !== null)
      throw new UsageError(`there is no file ${file}`);
    throw error;
  }
}

/** Null when the person has written none. */
async function ownFile(appHome: string): Promise<string | null> {
  const place = join(appHome, FILE);
  return readFile(place).then(
    () => place,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return null;
      // Another reason is one that the kernel says better.
      return place;
    },
  );
}

function headOf(file: string | null, { problem }: RulesSaid, look: Look): string {
  if (file === null)
    return hung(
      `· You have no rules of your own. The ones of the program count. Yours would stand in ${FILE}: ${BRAND.command} rules check FILE looks at a draft`,
      look.width,
    );
  if (problem === null) return hung(`${look.good("✓")} ${file} is right`, look.width);
  return hung(
    `${look.bad("✗")} ${file} is refused: ${problem}. As long as it counts, every command is refused`,
    look.width,
  );
}

const listOf = (own: readonly OwnRule[], look: Look): string =>
  table(
    own.map(({ id, decision, about, reason }) =>
      [decision, about, id, reason].map((one) => oneLine(one, 200)),
    ),
    look.width,
  );
