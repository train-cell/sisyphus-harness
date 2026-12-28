/** `agents`, `agents approve` and `agents withdraw`: the helpers that somebody has described in a file, what is wrong with one, and the person's yes to one of a project (plan §8.3). */
import { BRAND } from "@harness/protocol";
import { textOf } from "../arguments.ts";
import { askYes } from "../ask.ts";
import type { Command, Invocation } from "../command.ts";
import { PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { type Language, languageOf } from "../history/language.ts";
import { hasPerson } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { withoutOrders } from "../plugins/repeat.ts";
import { hung, type Look, wrapped } from "../show/look.ts";
import { everySignInALine, everySignInLines } from "../show/signs.ts";
import { type Described, type DescribedState, describedIn } from "../team/described.ts";
import { sayYes, takeYesBack } from "../team/described-yes.ts";
import { chooseProject } from "../work/choose.ts";
import { TOOL_KINDS } from "../work/contract.ts";

const run = BRAND.command;
const PROJECT = { project: { type: "string", short: "C" } } as const;
const PROJECT_HELP = "  -C, --project DIR   the project (the folder you are in)";

export const agents: Command = {
  name: "agents",
  places: [],
  options: PROJECT,
  summary: "the helpers that you or a project have described in files, and what is wrong with one",
  help: `A helper is a file NAME.md with a head (name, description, tools, model, effort) and its instructions below it. Yours lie in config/agents/ and
work at once. Those of a project lie in .agents/agents/ or .claude/agents/ and work after your yes to exactly their text.
Give one a task:  ${run} run "@NAME words". With the switch tools.helper a model can ask one too.
${PROJECT_HELP}`,
  async run(invocation) {
    const { io, output, look } = invocation;
    const { all } = await helpersHere(invocation);
    const words = WORDS[languageOf(io.env)];
    output.result(withoutOrders({ agents: all.map(plain) }), () =>
      all.length === 0
        ? wrapped(words.none, look.width)
        : all.map((one) => lineOf(one, words, look)).join("\n"),
    );
    return EXIT.success;
  },
};

export const agentsApprove: Command = {
  name: "agents approve",
  places: ["NAME"],
  options: { ...PROJECT, yes: { type: "boolean", short: "y" } },
  summary: "let a helper of a project work, after you have read it",
  help: `Shows its whole text and asks. The yes is for exactly this text in this project: after a change it is asked for again.
  -y, --yes           do not ask again. Needed where there is no terminal
${PROJECT_HELP}`,
  run: approveOne,
};

export const agentsWithdraw: Command = {
  name: "agents withdraw",
  places: ["NAME"],
  options: PROJECT,
  summary: "let a helper of a project work no more",
  help: `Counts from the next run on.
${PROJECT_HELP}`,
  async run(invocation) {
    const { given, io, output, kernel } = invocation;
    const words = WORDS[languageOf(io.env)];
    const [name = ""] = given.places;
    const { project_id } = (await chooseProject(invocation, textOf(given, "project"), "")).ref;
    // Its file can be gone. The yes goes all the same.
    await kernel.owner();
    await takeYesBack(kernel.appHome, project_id, name.normalize("NFC"));
    output.result({ name, state: "off" }, () => words.withdrawn(everySignInALine(name)));
    return EXIT.success;
  },
};

async function helpersHere(
  invocation: Invocation,
): Promise<{ readonly projectId: string; readonly all: readonly Described[] }> {
  const { given, kernel } = invocation;
  const { ref } = await chooseProject(invocation, textOf(given, "project"), "");
  const file = await readModels(kernel.appHome);
  return {
    projectId: ref.project_id,
    all: await describedIn({ appHome: kernel.appHome, project: ref, file }),
  };
}

async function approveOne(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = WORDS[languageOf(io.env)];
  const name = (given.places[0] ?? "").normalize("NFC");
  const { projectId, all } = await helpersHere(invocation);
  const like = all.filter((one) => one.name === name);
  const found = like.find(({ from }) => from === "project") ?? like[0];
  if (found === undefined) {
    const known = all.map((one) => one.name).join(", ");
    throw new UsageError(words.unknown(name, known));
  }
  if (found.state === "broken")
    throw new UsageError(words.broken(name, everySignInALine(found.problem ?? "")));
  if (found.state === "ready") {
    output.result(plain(found), () => words.already(name));
    return EXIT.success;
  }
  output.note(wholeText(found, words, look));
  if (given.options.yes !== true) {
    if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
    if (!(await askYes(io, words.question, words.unchanged)))
      throw new PersonNeeded(words.unchanged);
  }
  await kernel.owner();
  const { sha256 } = found;
  await sayYes(kernel.appHome, {
    ...{ project_id: projectId, name, sha256 },
    approved_at: new Date().toISOString(),
  });
  output.result(plain({ ...found, state: "ready" }), () => look.good(words.approved(name)));
  return EXIT.success;
}

const NAMES_OF_KINDS = Object.entries(TOOL_KINDS);
const toolsOf = ({ kinds }: Pick<Described, "kinds">): string[] | null =>
  kinds === null
    ? null
    : NAMES_OF_KINDS.filter(([, kind]) => kinds.includes(kind)).map(([name]) => name);

const plain = (one: Described) => ({
  ...{ id: one.name, state: one.state, from: one.from, description: one.description },
  ...{ path: one.path, sha256: one.sha256, tools: toolsOf(one), unknown_tools: one.unknownTools },
  ...{ model: one.model, effort: one.effort, problem: one.problem },
});

const SIGN: Readonly<Record<DescribedState, string>> = {
  ready: "✓",
  off: "-",
  changed: "!",
  broken: "✗",
};

interface Words {
  readonly none: string;
  readonly from: Readonly<Record<Described["from"], string>>;
  readonly state: (one: Described) => string | null;
  readonly tools: (names: readonly string[]) => string;
  readonly unknownTools: (names: string) => string;
  readonly model: (name: string) => string;
  readonly effort: (level: string) => string;
  readonly heads: Readonly<
    Record<"file" | "digest" | "for" | "tools" | "model" | "effort" | "text", string>
  >;
  readonly allTools: string;
  readonly sameModel: string;
  readonly away: string;
  readonly question: string;
  readonly unchanged: string;
  readonly nobody: string;
  readonly unknown: (name: string, known: string) => string;
  readonly broken: (name: string, why: string) => string;
  readonly already: (name: string) => string;
  readonly approved: (name: string) => string;
  readonly withdrawn: (name: string) => string;
}

const EN: Words = {
  none: `Nobody has described a helper here. Write one into config/agents/NAME.md of the harness's folder: a head with description, and below it what it should do. ${run} help agents says more.`,
  from: { own: "yours", project: "of this project" },
  state: ({ state, name, problem }) =>
    ({
      ready: null,
      off: `waits for your yes: ${run} agents approve ${name}`,
      changed: `its text has changed since your yes. Read it again: ${run} agents approve ${name}`,
      broken: `cannot be used: ${problem ?? ""}`,
    })[state],
  tools: (names) => (names.length === 0 ? "no tools" : `tools ${names.join(", ")}`),
  unknownTools: (names) => `not here, so it goes without: ${names}`,
  model: (name) => `model ${name}`,
  effort: (level) => `effort ${level}`,
  heads: {
    ...{ file: "file", digest: "digest", for: "for", tools: "tools", model: "model" },
    ...{ effort: "effort", text: "What it is told:" },
  },
  allTools: "what the run has",
  sameModel: "the one of the run",
  away: "on another computer: what it reads in the project goes there",
  question: "Let exactly this text work in this project?",
  unchanged: "nothing was changed",
  nobody: "nobody can be asked here. Look at the text above and add --yes",
  unknown: (name, known) =>
    `there is no helper "${name}" here. ${known === "" ? "Nobody has described one" : `There are: ${known}`}`,
  broken: (name, why) => `${name} cannot be used: ${why}`,
  already: (name) => `✓ ${name} works already`,
  approved: (name) => `✓ ${name} works from the next run on: ${run} run "@${name} WORDS"`,
  withdrawn: (name) => `✓ ${name} does not work in this project`,
};

const EL: Words = {
  none: `Κανείς δεν έχει περιγράψει βοηθό εδώ. Γράψε έναν στο config/agents/NAME.md του φακέλου του προγράμματος: στην αρχή μια περιγραφή, και από κάτω τι να κάνει. Περισσότερα: ${run} help agents.`,
  from: { own: "δικός σου", project: "αυτού του έργου" },
  state: ({ state, name, problem }) =>
    ({
      ready: null,
      off: `περιμένει το ναι σου: ${run} agents approve ${name}`,
      changed: `το κείμενό του άλλαξε μετά το ναι σου. Διάβασέ το ξανά: ${run} agents approve ${name}`,
      broken: `δεν μπορεί να χρησιμοποιηθεί: ${problem ?? ""}`,
    })[state],
  tools: (names) => (names.length === 0 ? "χωρίς εργαλεία" : `εργαλεία ${names.join(", ")}`),
  unknownTools: (names) => `δεν υπάρχουν εδώ, άρα δουλεύει χωρίς αυτά: ${names}`,
  model: (name) => `μοντέλο ${name}`,
  effort: (level) => `προσπάθεια ${level}`,
  heads: {
    ...{ file: "αρχείο", digest: "αποτύπωμα", for: "για", tools: "εργαλεία", model: "μοντέλο" },
    ...{ effort: "προσπάθεια", text: "Τι του λέει το αρχείο:" },
  },
  allTools: "ό,τι έχει η εργασία",
  sameModel: "αυτό της εργασίας",
  away: "σε άλλον υπολογιστή: ό,τι διαβάζει στο έργο πηγαίνει εκεί",
  question: "Να δουλεύει ακριβώς αυτό το κείμενο σε αυτό το έργο;",
  unchanged: "δεν άλλαξε τίποτα",
  nobody: "εδώ δεν μπορεί να ρωτηθεί κανείς. Διάβασε το κείμενο από πάνω και βάλε --yes",
  unknown: (name, known) =>
    `δεν υπάρχει βοηθός «${name}» εδώ. ${known === "" ? "Κανείς δεν έχει περιγράψει έναν" : `Υπάρχουν: ${known}`}`,
  broken: (name, why) => `ο ${name} δεν μπορεί να χρησιμοποιηθεί: ${why}`,
  already: (name) => `✓ ο ${name} δουλεύει ήδη`,
  approved: (name) => `✓ ο ${name} δουλεύει από την επόμενη εργασία: ${run} run "@${name} ΛΟΓΙΑ"`,
  withdrawn: (name) => `✓ ο ${name} δεν δουλεύει σε αυτό το έργο`,
};

const WORDS: Readonly<Record<Language, Words>> = { en: EN, el: EL };

function lineOf(one: Described, words: Words, look: Look): string {
  const tools = toolsOf(one);
  const said = [
    ...(tools === null ? [] : [words.tools(tools)]),
    ...(one.model === null ? [] : [words.model(one.model)]),
    ...(one.effort === null ? [] : [words.effort(one.effort)]),
  ].join(" · ");
  const state = words.state(one);
  const unknown = one.unknownTools.join(", ");
  const under = [
    one.description,
    said,
    ...(unknown === "" ? [] : [words.unknownTools(unknown)]),
    state ?? "",
  ].filter((text) => text !== "");
  const head = `${SIGN[one.state]} @${one.name}  ${words.from[one.from]}`;
  return [
    look.strong(everySignInALine(head)),
    ...under.map((text) => wrapped(everySignInALine(text), look.width, "    ")),
  ].join("\n");
}

/** Everything that the yes is for. Nothing is left out, whatever its length. */
function wholeText(one: Described, words: Words, look: Look): string {
  const { heads } = words;
  const tools = toolsOf(one);
  const facts = [
    [heads.file, one.path],
    [heads.digest, one.sha256],
    [heads.for, one.description],
    [heads.tools, tools === null ? words.allTools : words.tools(tools)],
    [heads.model, one.model === null ? words.sameModel : one.model],
    ...(one.isAway ? [["", words.away]] : []),
    ...(one.effort === null ? [] : [[heads.effort, one.effort]]),
  ];
  return [
    look.strong(`@${one.name}`),
    ...facts.map(([head = "", text = ""]) =>
      hung(`${head}${head === "" ? "" : ": "}${everySignInALine(text)}`, look.width),
    ),
    "",
    look.strong(heads.text),
    everySignInLines(one.instructions),
  ].join("\n");
}
