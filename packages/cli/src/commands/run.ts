/** `run GOAL`: a task from its goal to its receipt (plan H12). The same run can be watched, answered and stopped from any other terminal. */
import { existsSync } from "node:fs";
import { realpath, stat } from "node:fs/promises";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { readOwn, readProject } from "@harness/importers";
import { BRAND } from "@harness/protocol";
import { EFFORTS, PREFERENCES, type Preference, TASK_CLASSES } from "@harness/router";
import type { AcceptanceCheck } from "@harness/runtime";
import { OWN_TOOL_FLAGS } from "@harness/tools";
import { type Given, textOf } from "../arguments.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, UsageError } from "../errors.ts";
import type { ExitCode } from "../exit.ts";
import { hasPerson, holdsUnread, lettersIn, readAll, wholeOf } from "../io.ts";
import { readModels } from "../models/settings.ts";
import { idIn } from "../names.ts";
import { needsJudge, withReviewer } from "../review/reviewer.ts";
import { type Held, heldTests, lookAtTests, looksAtTests } from "../review/tests-held.ts";
import {
  bentText,
  goalUntil,
  UNTIL_HELP,
  untilChecks,
  untilIn,
  untilText,
} from "../review/until.ts";
import { shortId } from "../runs.ts";
import { beginText } from "../show/contract.ts";
import { hung } from "../show/look.ts";
import { withAdvisor } from "../team/advisor.ts";
import { castFor } from "../team/cast.ts";
import {
  calledIn,
  type Described,
  describedIn,
  fewerKinds,
  goalOfCalled,
  mustNotLeave,
  withHelpers,
} from "../team/described.ts";
import { withOutside } from "../team/external-ready.ts";
import { PLAN_WITH_HELP, PLAN_WITH_OPTIONS, planWith } from "../team/plan-with.ts";
import { askedWay, needsParts, WAY_HELP, WAY_OPTIONS, wayText } from "../team/ways.ts";
import { endOf } from "../work/again.ts";
import { aimOf, readAim, writeAim } from "../work/aim.ts";
import { readAnswerSchema } from "../work/answer-schema.ts";
import { sittingIn, takenBackIn } from "../work/attend.ts";
import { BATCH_HELP, BATCH_OPTIONS, runBatch } from "../work/batch.ts";
import {
  type AnswerFile,
  begin,
  conversationOf,
  type Earlier,
  earlier,
  type Job,
  newRunId,
} from "../work/begin.ts";
import { fullCopy } from "../work/bring.ts";
import { broughtIn } from "../work/brought.ts";
import { outsideTools } from "../work/browser.ts";
import {
  BUDGET_HELP,
  BUDGET_OPTIONS,
  type Caps,
  capsOf,
  timeoutIn,
  withTimeLimit,
} from "../work/budget.ts";
import { checksFor, forGoal } from "../work/checks.ts";
import { chooseProject } from "../work/choose.ts";
import { goalIn, kindsOf, MODE_HELP, type Mode, modeOf, TOOLS_HELP } from "../work/contract.ts";
import { dropCopy, dropFilled, leftOut, noteReady } from "../work/copy.ts";
import { aroundIn, getReady } from "../work/copy-command.ts";
import { WORKER } from "../work/detach.ts";
import { effortIn, effortNote } from "../work/effort.ts";
import { type AllOff, flagsFor, isOn } from "../work/flags.ts";
import { askFolder, isOff, testsFor, withoutTests } from "../work/folder-gate.ts";
import { folderWordsOf } from "../work/folder-words.ts";
import { type Followed, follow, mustGiveRight } from "../work/follow.ts";
import { goOn, patienceOf, WORKING_HELP, WORKING_NUMBERS, WORKING_OPTIONS } from "../work/go-on.ts";
import { takenBack } from "../work/learn.ts";
import { quietly } from "../work/learn-lines.ts";
import { LimitWaits, limitWaitIn, withLimitWait } from "../work/limit-wait.ts";
import { spelledOut } from "../work/named.ts";
import { attendAlone } from "../work/not-begun.ts";
import { type FoundProject, projectAt } from "../work/project.ts";
import { chooseModel, keysNote, meet, mustBeUsable } from "../work/provider.ts";
import { announced, bytesOf, chooseForRun, routedOf } from "../work/route.ts";
import { sameModel } from "../work/same-model.ts";
import { SET_HELP, setIn } from "../work/set-once.ts";
import { AT_HOME, heldIn, homeEnds, keepsHome, staysHere, storyOf } from "../work/story.ts";
import { keepStyle, readStyle, STYLES_FOLDER } from "../work/style.ts";
import { readSearchFile } from "../work/web.ts";
import { resume } from "./resume.ts";

const GOAL_BYTES = 1 << 20;
const JOB_BYTES = 4 << 20;

export const run: Command = {
  name: "run",
  places: ["GOAL..."],
  options: {
    mode: { type: "string", short: "m" },
    project: { type: "string", short: "C" },
    model: { type: "string" },
    prefer: { type: "string" },
    effort: { type: "string" },
    kind: { type: "string" },
    "local-only": { type: "boolean" },
    check: { type: "string", multiple: true },
    "no-check": { type: "boolean" },
    until: { type: "string", multiple: true },
    goal: { type: "string" },
    style: { type: "string" },
    timeout: { type: "string" },
    scope: { type: "string", multiple: true },
    continue: { type: "boolean", short: "c" },
    session: { type: "string" },
    "no-servers": { type: "boolean" },
    "no-snapshots": { type: "boolean" },
    "no-attachments": { type: "boolean" },
    "without-server": { type: "string", multiple: true },
    parts: { type: "string" },
    "all-off": { type: "boolean" },
    tools: { type: "string" },
    answer: { type: "string" },
    force: { type: "boolean" },
    web: { type: "boolean" },
    schema: { type: "string" },
    set: { type: "string", multiple: true },
    image: { type: "string" },
    ...BATCH_OPTIONS,
    ...WAY_OPTIONS,
    ...PLAN_WITH_OPTIONS,
    ...WORKING_OPTIONS,
    ...BUDGET_OPTIONS,
  },
  numberOr: WORKING_NUMBERS,
  summary: "do a task: say in your own words what you want",
  help: `GOAL is what you want, in your own words. With - it is read from standard input, and with - behind your words what comes through the
pipe goes along with them as a text and no order: git log | ${BRAND.command} run "what changed for the user?" -  A goal that begins with /NAME sends the command or
the skill of the project or of your own with that name, and the words after it.
${MODE_HELP}
  -C, --project DIR   the project (the folder you are in)
  --model NAME        PROVIDER/MODEL, for this run only. No other one is asked then
  --effort LEVEL      low, medium, high, xhigh or max: how much the model works on each answer. Only for a model of which you have written
                      that it takes one. Without it its profile decides by the kind of task
  --prefer WAY        economy (costs least), balanced (soonest done) or thorough (checks more). It changes no permission
  --kind KIND         what sort of task it is, when the words do not say it: ${TASK_CLASSES.join(", ")}
  --local-only        nothing of this conversation leaves this computer
  --check COMMAND     has to pass at the end. Can be given more than once. Without it the tests of the project are used
  --no-check          nothing is measured at the end, not even the tests of the project. You look yourself what came out
  --answer FILE       when the run ends, the last answer of the model is written into this file. A file that is there stays, unless --force.
                      When it cannot be written, the exit code is 6
  --force             lets --answer write over a file that is there
  --schema FILE       the last answer is one JSON value that fits the JSON Schema in this file, for a program that reads it. When it does not fit,
                      the model is asked twice more, and then the exit code is 1. One agent does the task
${SET_HELP}
  --web               the tool web for this run only, when a search service is set up in config/search.json. Its questions about each host stay.
                      One agent does the task, and a plan has no such tool
  --image FILE        a PNG or JPEG that goes along with the goal, as @FILE does. Not with --no-attachments
${UNTIL_HELP}
  --goal WORDS        a goal that stands beside this task and every later one of the conversation, until you end it with goal --done or
                      goal --drop. The model says at the end of each task how far it is
  --style NAME        the form of the answers in this conversation, now and later: short, explaining, teaching, none, or one of your own in
                      ${STYLES_FOLDER}
  --scope PATH        only this file or folder may change. Can be given more than once
${BUDGET_HELP}
  --timeout MINUTES   the run ends when this time is over: its receipt is written, and the exit code is 5. Not with --max-minutes
  -c, --continue      go on with the last conversation of the project, within the same limits
  --session ID        go on with this one, by the beginning of its ID or by its name
${WORKING_HELP}
  --no-servers        without the MCP servers of the project
  --no-snapshots      without the copies of the files before and after each change: rewind cannot bring them back
  --no-attachments    a word with @ in GOAL names no for a text that somebody else has written
  --without-server NAME  a server of the project or of yours that does not start for this run. Can be given more than once
  --parts DIR         for a trial: what the harness has learned is read from this folder and not from its store
  --all-off           for a comparison: every switch is off in this run, and nothing counts that the harness has learned. Your hooks are
                      behind a switch, so they do not run either
${TOOLS_HELP}
${BATCH_HELP}
${PLAN_WITH_HELP}
${WAY_HELP}`,
  run: async (invocation) => {
    const { prefer, width } = setIn(setWordsOf(invocation.given));
    const { look } = invocation;
    const given =
      prefer === null
        ? invocation.given
        : { ...invocation.given, options: { ...invocation.given.options, prefer } };
    if (prefer !== null && invocation.given.options.prefer !== undefined)
      throw new UsageError("--prefer and --set prefer say the same thing. Give one of them");
    const all: Piped = {
      ...(await withPipe({ ...invocation, given })),
      ...(width === null ? {} : { look: { ...look, width } }),
    };
    if (given.options["plan-with"] !== undefined) return planWith(all, start);
    if (given.options.yes === true) throw new UsageError("--yes goes with --plan-with");
    return start(all);
  },
};

const setWordsOf = ({ options }: Given): readonly string[] =>
  (options.set ?? []) as readonly string[];

/** A task with what came through the pipe beside the words of the person. */
type Piped = Invocation & { readonly piped?: string };

/** `run WORDS -`. A pipe that nobody reads is told, because the words alone would then get an answer about nothing. */
async function withPipe(invocation: Invocation): Promise<Piped> {
  const { given, io, output, look } = invocation;
  const isAlong = given.places.length > 1 && given.places.at(-1) === "-";
  if (!isAlong) {
    // A surface of this program has the input for itself, and a file of tasks or a dash reads it.
    const isOurs = "stage" in invocation || invocation.assigned !== undefined;
    const isRead = given.places[0] === "-" || given.options.batch !== undefined;
    if (!isOurs && !isRead && holdsUnread(io))
      output.note(
        look.warn(
          `! nothing of the pipe is read. With a dash behind your words it goes along: … | ${BRAND.command} run "WORDS" -`,
        ),
      );
    return invocation;
  }
  if (given.options["no-attachments"] === true)
    throw new UsageError(
      "a pipe beside the words goes with attachments: leave out --no-attachments",
    );
  const piped = await throughPipe(io);
  if (piped.trim() === "") throw new UsageError("nothing came through the pipe");
  return { ...invocation, given: { ...given, places: given.places.slice(0, -1) }, piped };
}

async function throughPipe(io: Invocation["io"]): Promise<string> {
  if (io.stdin.isTTY === true) {
    throw new UsageError(
      "- reads the goal from a pipe or a file, and here is a keyboard. Write the goal after run",
    );
  }
  const bytes = await readAll(io, GOAL_BYTES);
  if (bytes === null)
    throw new UsageError(
      "the goal is too long. Put the text into a file of the project and name it",
    );
  return lettersIn(bytes, "what came through the pipe");
}

async function start(invocation: Piped): Promise<ExitCode> {
  const { given: asTyped, io, output, kernel, look } = invocation;
  if (Object.keys(BATCH_OPTIONS).some((name) => asTyped.options[name] !== undefined))
    return startBatch(invocation);
  // Only a try of a plugin says so: the option is not in the list of the command, so nobody types it.
  const origin = asTyped.options.origin === "test" ? ("test" as const) : undefined;
  // Only an editor says so, which knows its conversation by this ID before the first run is there.
  const newSessionId = textOf(asTyped, "conversation");
  const typed = await goalOf(invocation);
  const image = await imageOf(asTyped, io.cwd);
  const found = await chooseProject(invocation, textOf(asTyped, "project"), typed);
  const file = await readModels(kernel.appHome);
  // A trial measures the harness and not the helpers of the person, and a goal of somebody else calls none.
  const isPlain = asTyped.options["all-off"] === true || asTyped.options.parts !== undefined;
  const described = isPlain
    ? []
    : await describedIn({ appHome: kernel.appHome, project: found.ref, file });
  const called = asTyped.options["no-attachments"] === true ? null : calledIn(typed, described);
  const step = invocation.assigned?.step;
  if (called !== null && step !== undefined)
    throw new UsageError(
      `@${called.name} does the task alone and with its own words, so nobody plans it: leave out --plan-with`,
    );
  const given = called === null ? asTyped : asCalled(asTyped, called);
  const kinds = called === null ? kindsOf(given) : fewerKinds(called, kindsOf(given));
  const hasServers = given.options["no-servers"] !== true && kinds === undefined;
  const isDetached = given.options.detach === true;
  const patienceMs = patienceOf(given, isDetached);
  const parts = await partsFolder(given, io.cwd);
  const answerTo = await answerFileOf(given, io.cwd);
  await webServiceOf(given, kernel.appHome);
  const { once } = setIn(setWordsOf(given));
  const wantedForm = textOf(given, "schema");
  const form = wantedForm === undefined ? null : await readAnswerSchema(io.cwd, wantedForm);
  if (form !== null && !["single", null].includes(askedWay(given)))
    throw new UsageError(
      "--schema goes with one agent: several have no last answer of one of them",
    );
  if (form !== null && form.unchecked.length > 0)
    output.note(look.warn(`! not checked in --schema: ${form.unchecked.join(", ")}`));
  const allOff = allOffIn(given);
  if (allOff.webNow === true && !["single", null].includes(askedWay(given)))
    throw new UsageError("--web goes with one agent: the agents of a task have no tool web");
  // Everything that can be wrong is looked at before the kernel begins anything.
  const [setup, own] = [await readProject(found.ref.root), await readOwn(kernel.appHome)];
  const withoutServers = (given.options["without-server"] ?? []) as readonly string[];
  const known = new Set([...setup.servers, ...own.servers].map(({ settings }) => settings.name));
  const unknown = withoutServers.find((name) => !known.has(name));
  if (unknown !== undefined)
    throw new UsageError(
      `there is no MCP server named ${unknown} here. See: ${BRAND.command} servers`,
    );
  const said = image === null ? typed : `${typed} ${nameWithAt(image, found.ref.root)}`;
  const { goal: words, from } =
    called !== null
      ? { goal: goalOfCalled(said, called), from: called.path }
      : await spelledOut(
          said,
          { name: "project", root: found.ref.root, setup },
          { name: "own", root: kernel.appHome, setup: own },
          { none: whyNoServers(given, hasServers), off: withoutServers },
        );
  if (from !== null) output.note(look.quiet(`· the text is from ${from}`));
  if (called !== null && existsSync(join(found.ref.root, called.name)))
    output.note(
      look.warn(`! @${called.name} is the helper here. The file of this name is @./${called.name}`),
    );
  const preference = preferenceIn(given, file.routing?.prefer);
  const effort = effortIn(given);
  const wantedSession = textOf(given, "session");
  const session = wantedSession === undefined ? null : await idIn(kernel.appHome, wantedSession);
  const goesOn = session !== null || given.options.continue === true;
  if (goesOn && !kernel.hasHome) throw new UsageError("there is no conversation yet");
  if (!goesOn) mustBeUsable(chooseModel(file, textOf(given, "model")));
  const system = await kernel.system();
  const talk = goesOn ? await conversationOf(system, session, found.ref.project_id) : null;
  // It came from a file, and nobody has worked in it yet: it has words, and no task whose rights and limits could go on.
  const brought = talk === null ? null : await broughtIn(system, talk.session_id);
  if (brought?.root != null && brought.root !== found.ref.root) {
    if (given.options.project !== undefined)
      throw new UsageError(`this conversation belongs to ${brought.root}`);
    const options = { ...asTyped.options, project: brought.root, session: talk?.session_id };
    return start({ ...invocation, given: { ...asTyped, options, places: [typed] } });
  }
  const before =
    talk === null || brought !== null
      ? null
      : await earlier(system, talk.session_id, found.ref.project_id);
  const rows = await flagsFor(system, allOff);
  let wasAsked = false;
  // The words of this step are ours, and the person has said already what it may do.
  if (before !== null && step !== "work") {
    const usual = before.model ?? file.default ?? "";
    const modelId = usual.slice(usual.indexOf("/") + 1);
    const home = before.home ?? before.contract.project.root;
    // A project that the person has named is no question any more.
    const isNamed = given.options.project !== undefined;
    // What the person has typed counts, and not the text of a command that they call.
    const heard = await follow(invocation, { system, words: typed, home, isNamed, modelId, rows });
    wasAsked = heard.wasAsked === true;
    const next = nextOf(asTyped, heard, modeIn(before));
    if (next !== null) return start({ ...invocation, given: { ...next, places: [typed] } });
  }
  const wanted = textOf(given, "model");
  const story = before === null ? null : await storyOf(system, before.contract.run_id);
  const isKeptHere = before !== null && story !== null && staysHere(before.contract, story);
  if (called !== null && asTyped.options.model === undefined)
    await mustNotLeave(called, isKeptHere, { file, signal: io.interrupted });

  const mode = given.options.mode === undefined && before !== null ? modeIn(before) : modeOf(given);
  const scope = wordsOf(given.options.scope);
  const until = untilIn(given, mode);
  const goalTyped = textOf(given, "goal");
  const aim = goalTyped === undefined ? null : aimOf(goalTyped);
  // A goal that cannot be read is said before anything begins. A new one takes its place.
  if (before !== null && aim === null) await readAim(kernel.appHome, before.tree.sessionId);
  const style = textOf(given, "style");
  if (style !== undefined) await readStyle(kernel.appHome, style);
  const isUnchecked = given.options["no-check"] === true;
  if (isUnchecked && (until !== null || given.options.check !== undefined))
    throw new UsageError("--no-check goes neither with --check nor with --until");
  const goal = goalUntil(words, until);
  if (mode === "plan" && scope.length > 0) {
    throw new UsageError(
      "a plan changes nothing, so it cannot keep the places of --scope. Name them for the run that does the work",
    );
  }
  const hasBudget = Object.keys(BUDGET_OPTIONS).some((name) => given.options[name] !== undefined);
  const timeoutMs = timeoutIn(given);
  const waitForLimitMs = limitWaitIn(given);
  const caps =
    invocation.assigned?.caps ??
    capsFor(given, preference, before !== null && !hasBudget ? before.contract.caps : undefined);
  // A conversation that began in a copy goes on there. Where the person stands, the project was read a moment ago.
  const works = before?.contract.project.root ?? found.ref.root;
  const base = works === found.ref.root && !wasAsked ? found : await projectAt(works, io.env);
  const kept: FoundProject = {
    ...base,
    ref: before === null ? base.ref : before.contract.project,
  };
  const named = wordsOf(given.options.check);
  const wider = EFFORTS[preference].widerChecks;
  // The person speaks about the folder that they know, also when the task works in a copy of it.
  const home = before?.home ?? found.ref.root;
  const checksIn = async (root: string): Promise<AcceptanceCheck[]> =>
    forGoal(await checksOf(root), mode, goal);
  const checksOf = async (root: string): Promise<AcceptanceCheck[]> => {
    if (isUnchecked) return checksFor(mode, [], null);
    const tests = await testsFor(kernel.appHome, home, root);
    const isRefused = tests === null && (await isOff(kernel.appHome, home));
    if (until !== null)
      return untilChecks(
        named,
        until,
        tests,
        isRefused ? folderWordsOf(look.language).untilTests : undefined,
      );
    if (before !== null && named.length === 0 && mode === modeIn(before)) {
      const { acceptance_checks: same } = before.contract;
      const left = isRefused ? withoutTests(same) : same;
      if (left.length > 0) return [...left];
    }
    return checksFor(mode, named, tests, wider);
  };
  // Before anybody is paid and before anything of the folder starts.
  const asked = await askFolder({
    ...{ appHome: kernel.appHome, root: home, mode, checks: await checksIn(kept.ref.root) },
    sitting: sittingIn(invocation, { endText: () => undefined }),
    ...{ language: look.language, signal: io.interrupted },
    note: (text) => output.note(look.warn(hung(`! ${text}`, look.width))),
  });
  if (asked === "left") throw new Interrupted(folderWordsOf(look.language).nothingBegun);
  // Whoever this conversation began with can be somebody else now. The person decides about that before anybody chooses.
  const again =
    before === null || before.model === null || wanted !== undefined
      ? null
      : await meet(chooseModel(file, before.model), io.interrupted);
  const isAgreed =
    before !== null && again !== null && (await sameModel(invocation, story?.setup ?? null, again));
  const byName = wanted ?? (isAgreed && before?.model ? before.model : undefined);
  const kind = textOf(given, "kind");
  // What a conversation holds stays on this computer until the person names another place for it. A new version of a model that is on this
  // computer is no other place.
  const staysByModel =
    given.options["local-only"] === true ||
    ((byName === undefined || (isAgreed && again?.isLocal === true)) && isKeptHere);
  const note = (text: string) => output.note(look.quiet(`· ${text}`));
  const one = await chooseForRun({
    system,
    appHome: kernel.appHome,
    file,
    root: kept.ref.root,
    goal,
    changes: mode !== "plan",
    places: scope,
    caps,
    preference,
    ...(kind === undefined ? {} : { kind }),
    ...(byName === undefined ? {} : { named: byName }),
    ...(before === null || story === null
      ? {}
      : {
          before: { model: before.model, tokens: await heldIn(system, before.contract, story) },
        }),
    ...{ ...allOff, localOnly: staysByModel, note, signal: io.interrupted },
    wordBytes: bytesOf([...own.instructions, ...setup.instructions]),
  });
  const { model } = one;
  mustBeUsable(model);
  // The conversation goes on with its own model when a helper has done one task of it with another one, or another one has made the plan.
  const isForOnce = called !== null && called.model !== null && asTyped.options.model === undefined;
  const goesOnWith =
    isForOnce || step === "plan"
      ? { talkModel: before === null ? file.default : before.model }
      : {};
  const effortWord = effort === undefined ? null : effortNote(model, effort);
  if (effortWord !== null) note(effortWord);
  const staysHome =
    given.options["local-only"] === true ||
    (before !== null && story !== null && keepsHome(before.contract, story, model));
  const ends = story === null ? null : homeEnds(story, model);
  if (ends !== null) note(ends);
  // Another model of this computer opens the way to it and to no planner or reviewer elsewhere.
  const localOnly = staysByModel || staysHome;
  const places = scope.length > 0 ? scope : (before?.scope ?? ["."]);
  // Several agents have no last answer of one of them, and none of them has the tool web.
  const isForOne = form !== null || allOff.webNow === true || called !== null;
  const cast = await castFor({
    ...{ file, localOnly, note, goesOn, goal, cwd: io.cwd },
    chosen: one,
    given: isForOne ? { ...given, options: { ...given.options, single: true } } : given,
    isCommitted: kept.base !== null && kept.changed.length === 0,
    ...{ caps, signal: io.interrupted },
    ...{ rows, preference, changes: mode !== "plan" },
    contract: { project: kept.ref, editable_scope: [...places] },
  });
  const foreseen = await checksIn(kept.ref.root);
  const all = await withOutside(cast, {
    ...{ appHome: kernel.appHome, rows, modelId: model.info.id, localOnly, note },
    // In the mode `ask` the tests of the project decide nothing.
    hasCheck: foreseen.some(
      ({ kind, required }) => required && (kind === "command" || kind === "test"),
    ),
  });
  const { way, planner } = all;
  const judged = needsJudge({ mode, acceptance_checks: foreseen }, rows)
    ? await withReviewer({ ...all, file, localOnly, caps, note, signal: io.interrupted })
    : { ...all, reviewer: null };
  const { reviewer } = judged;
  // A question to somebody else opens the way for that question, also in the tasks after it, and for nothing else of the conversation.
  const mayAsk = origin === undefined && !isPlain && mayAskAgents(kinds);
  const about = {
    ...{ file, caps, note, signal: io.interrupted },
    localOnly: staysHome || (staysByModel && story?.setup?.asks_away !== true),
  };
  const hasHelpers = mayAsk && isOn(OWN_TOOL_FLAGS.helper.flag_id, model.info.id, rows);
  const helped = hasHelpers ? await withHelpers(described, { ...judged, ...about }) : judged.chosen;
  // Several agents have no tool for it, and neither has a run that measures the harness.
  const { chosen, advisor } =
    mayAsk && way.plan === null
      ? await withAdvisor({ ...about, chosen: helped })
      : { chosen: helped, advisor: null };
  const asksAway = judged.chosen.privacy.local_only && !chosen.privacy.local_only;
  if (io.interrupted.aborted) throw new Interrupted("nothing was begun");
  // At a terminal the limits stand in the next line, with the rest of what the run may do.
  const atTerminal = io.stderr.isTTY === true;
  output.note(look.quiet(`· ${announced(chosen, atTerminal ? null : caps)}`));
  const noKey = await keysNote(chosen.model, system);
  if (noKey !== null) output.note(look.warn(`· ${noKey}`));
  if (way.plan !== null) note(wayText(way.choice, planner, model.name));
  if (allOff.allOff === true)
    note(
      "every switch is off in this run (--all-off), so your hooks do not run, and nothing counts that was learned",
    );

  // A surface of this program may have named the run, so that a message that comes again finds it (the phone task).
  const run_id = invocation.assigned?.run_id ?? newRunId();
  // Two conversations never share a copy, so a fork gets its own.
  const needsCopy =
    needsParts(way.choice.way) ||
    (mode === "worktree" &&
      before?.hasCopy !== true &&
      (before === null || before.isFork || before.isCopyGone || modeIn(before) !== "worktree"));
  const tree = before?.tree ?? brought?.tree;
  const made = needsCopy
    ? await fullCopy(
        { appHome: kernel.appHome, env: io.env, signal: io.interrupted, tell: note },
        kept,
        shortId({ run_id }),
        home,
      )
    : null;
  const copy = made?.copy ?? null;
  const project = copy?.project ?? kept;
  const left = copy === null ? null : leftOut(kept);
  if (left !== null) output.note(look.warn(left));
  for (const text of made?.notes ?? []) output.note(look.warn(`· ${text}`));
  // Its files are in no commit, so they stay out of the way when the copy has to go again.
  const isReady =
    copy !== null && (await getReady(copy, { home, from: kept.ref.root }, aroundIn(invocation)));
  if (copy !== null) await noteReady(copy.folder);
  const outside = outsideTools((flag) => isOn(flag, model.info.id, rows));
  // Nobody sits at a trial, and what a test does is no work of a person.
  const wantsBrowser = origin === undefined && mode !== "plan" && outside.length > 0;
  if (allOff.webNow === true && mode === "plan")
    output.note(look.warn("! a plan has no tool web, so --web changes nothing here"));
  if (wantsBrowser && staysHome)
    for (const tool of outside) note(`${tool} is not there, ${AT_HOME}`);
  const testsIn = async (at: Parameters<typeof heldTests>[2]): Promise<Held["before"]> => {
    if (before === null) return lookAtTests(at.root, at.base, at);
    const { session_id } = before.contract;
    const { before: held, bent } = await heldTests(system, { session_id }, at);
    const text = bentText(bent, scope);
    if (text !== null) output.note(look.warn(hung(text, look.width)));
    return held;
  };
  // What the person took back since the run before this one is looked at before this run changes a file (plan §9.2).
  const undone =
    before === null || allOff.allOff === true
      ? []
      : await takenBack(
          system,
          {
            appHome: kernel.appHome,
            project: { project_id: kept.ref.project_id, root: kept.ref.root },
            model: { model_id: model.info.id, provider_id: model.provider.id },
            trial: { env: io.env, look, note: quietly(output, look) },
          },
          { runId: before.contract.run_id, goal: words },
        );
  const beginning = async () => {
    const { root } = project.ref;
    const checks = await checksIn(root);
    if (until !== null) output.note(look.quiet(hung(`· ${untilText(checks)}`, look.width)));
    const measures = { acceptance_checks: checks };
    const stood = looksAtTests(measures)
      ? { testsBefore: await testsIn({ root, base: project.base, ...measures }) }
      : {};
    const grant = await begin(system, {
      runId: run_id,
      ...(invocation.assigned?.session_id === undefined
        ? {}
        : { sessionId: invocation.assigned.session_id }),
      project,
      goal,
      mode,
      chosen,
      hasServers,
      hasBrowser: wantsBrowser && !staysHome,
      kinds,
      caps,
      checks,
      scope: before !== null && scope.length === 0 ? before.scope : scope,
      ...(tree === undefined ? {} : { tree }),
      ...(copy === null
        ? {}
        : { copy: { folder: copy.folder, branch: copy.branch, original: home } }),
      ...(origin === undefined ? {} : { origin }),
      ...(newSessionId === undefined ? {} : { newSessionId, surface: "acp" as const }),
      ...goesOnWith,
    });
    return { grant, ...stood };
  };
  const begun = await beginning().catch(async (error: unknown) => {
    if (copy !== null) await (isReady ? dropFilled : dropCopy)(kept.ref.root, copy);
    throw error;
  });
  const { grant } = begun;
  // The conversation can be a new one, so its goal is written when it has its ID, and before anybody works.
  if (aim !== null) await writeAim(kernel.appHome, grant.run.session_id, aim);
  if (style !== undefined) await keepStyle(kernel.appHome, grant.run.session_id, style);
  const job: Job = {
    ...begun,
    model: model.name,
    ...(undone.length === 0 ? {} : { undone }),
    ...(tree === undefined ? { after: null } : endOf(tree, takenBackIn(invocation))),
    hasServers,
    snapshots: given.options["no-snapshots"] !== true,
    attachments: given.options["no-attachments"] !== true,
    ...(withoutServers.length === 0 ? {} : { withoutServers }),
    ...(invocation.piped === undefined ? {} : { piped: invocation.piped }),
    patienceMs,
    preference,
    ...(effort === undefined ? {} : { effort }),
    ...(timeoutMs === undefined ? {} : { timeoutMs }),
    ...(waitForLimitMs === undefined ? {} : { waitForLimitMs }),
    route: { routed: routedOf(one), tried: [one.choice.selected.route.routeId] },
    ...(planner === null ? {} : { planner }),
    ...(reviewer === null ? {} : { reviewer }),
    ...(advisor === null ? {} : { advisor }),
    ...(asksAway ? { asksAway } : {}),
    ...(parts === null ? {} : { parts }),
    ...(answerTo === null ? {} : { answerTo }),
    ...(form === null ? {} : { answerSchema: form.schema }),
    ...(Object.keys(once).length === 0 ? {} : { setOnce: once }),
    ...allOff,
    ...(staysHome ? { staysHome } : {}),
    ...(origin === undefined ? {} : { origin }),
    ...(way.plan === null ? {} : { team: { plan: way.plan, choice: way.choice } }),
    ...(invocation.assigned?.asksNobody === true ? { asksNobody: true } : {}),
    ...(called === null ? {} : { asHelper: called.name }),
    ...goesOnWith,
  };
  if (atTerminal) output.note(beginText(grant.run.contract, project.branch, look));
  if (copy !== null)
    output.note(look.quiet(`· works in ${copy.folder} on the branch ${copy.branch}`));
  return goOn(invocation, job, isDetached);
}

/** The limits of a run: its usual ones or those of the run before it, with the time that the person has named or allowed for a wait. */
function capsFor(given: Given, preference: Preference, before?: Caps): Caps {
  const timeoutMs = timeoutIn(given);
  const usual = capsOf(given, EFFORTS[preference].budget);
  return withLimitWait(withTimeLimit(before ?? usual, timeoutMs), {
    ...{ waitMs: limitWaitIn(given), usual },
    isNamed: timeoutMs !== undefined || given.options["max-minutes"] !== undefined,
  });
}

async function startBatch(invocation: Invocation): Promise<ExitCode> {
  const { given, kernel } = invocation;
  const file = textOf(given, "batch");
  if (file === undefined)
    throw new UsageError(
      "--at-once, --from-start and --stop-at-first are for the tasks of a file: --batch FILE",
    );
  const { routing } = await readModels(kernel.appHome);
  const caps = capsFor(given, preferenceIn(given, routing?.prefer));
  const waits = new LimitWaits(limitWaitIn(given));
  return runBatch(invocation, file, { caps, waits }, { run: start, resume: resume.run });
}

/** A try of a plugin (plan §12, point 6): the run has the parts of `folder` in place of the stored ones, and its origin is a test. */
export function runTested(invocation: Invocation, folder: string, goal: string): Promise<ExitCode> {
  const { given } = invocation;
  return start({
    ...invocation,
    given: {
      ...given,
      places: [goal],
      options: { ...given.options, parts: folder, origin: "test" },
    },
  });
}

export function preferenceIn(given: Given, usual: Preference = "balanced"): Preference {
  const typed = textOf(given, "prefer");
  if (typed === undefined) return usual;
  const known = PREFERENCES.find((name) => name === typed);
  if (known === undefined)
    throw new UsageError(`--prefer is ${PREFERENCES.join(", ")}, not "${typed}"`);
  return known;
}

/** The baseline has no switch and nothing that was learned, so whoever asks for one of them beside it wants two things at once. */
function allOffIn(given: Given): AllOff {
  const webNow = given.options.web === true ? { webNow: true as const } : {};
  if (given.options["all-off"] !== true) return webNow;
  if (given.options.web === true)
    throw new UsageError(
      "--web goes neither with --all-off: with every switch off there is no web tool",
    );
  const way = askedWay(given);
  const asked = [
    ...(given.options.parts === undefined ? [] : ["--parts"]),
    ...(way === null || way === "single" ? [] : [WAY_WORDS[way]]),
  ];
  if (asked.length > 0)
    throw new UsageError(
      `--all-off switches off what ${asked.join(" and ")} asks for. Leave one of them out`,
    );
  return { allOff: true };
}

const WAY_WORDS = {
  planned: "--plan-first",
  parallel: "--part or --split",
  scripted: "--script",
} as const;

async function partsFolder(given: Given, cwd: string): Promise<string | null> {
  const typed = textOf(given, "parts");
  if (typed === undefined) return null;
  const folder = resolve(cwd, typed);
  // intentionally ignored: whatever the reason is, there is no such folder for us, and that is said
  const found = await stat(folder).catch(() => null);
  if (found?.isDirectory() !== true)
    throw new UsageError(`--parts names a folder, and ${typed} is none`);
  return folder;
}

/**
 * `--answer FILE`: where the last answer goes. A file that is there is refused here, before anything begins, unless `--force` says otherwise,
 * and so is a folder that is not there. Null without the option.
 */
async function answerFileOf(given: Given, cwd: string): Promise<AnswerFile | null> {
  const typed = textOf(given, "answer");
  const force = given.options.force === true;
  if (typed === undefined) {
    if (force) throw new UsageError("--force goes with --answer FILE");
    return null;
  }
  const path = resolve(cwd, typed);
  // intentionally ignored: whatever the reason, there is no such folder for the answer, and that is said below
  const folder = await stat(dirname(path)).catch(() => null);
  if (folder?.isDirectory() !== true)
    throw new UsageError(`--answer names a file in a folder, and the folder of ${typed} is none`);
  // intentionally ignored: a file that is not there yet is the usual case
  const isThere = await stat(path).then(
    () => true,
    () => false,
  );
  if (isThere && !force)
    throw new UsageError(
      `${typed} is there already: --answer does not write over it. Give --force to write over it, or another name`,
    );
  return { path, force };
}

/**
 * `--image FILE`: the picture goes along with the goal, as `@FILE` does. Only a PNG or JPEG is named, and a file that is not there is refused
 * before anything begins. The file is looked for from the folder you are in, and here is its whole place. Null without the option.
 */
async function imageOf(given: Given, cwd: string): Promise<string | null> {
  const typed = textOf(given, "image");
  if (typed === undefined) return null;
  if (given.options["no-attachments"] === true)
    throw new UsageError("--image goes with attachments: leave out --no-attachments");
  if (!/\.(png|jpe?g)$/i.test(typed))
    throw new UsageError(`--image takes a PNG or JPEG file, and ${typed} is none`);
  // The words with `@` end at such a sign, so another file would be meant.
  if (/["\n]/.test(typed))
    throw new UsageError("--image takes a name without quotes and line breaks. Rename the file");
  const place = resolve(cwd, typed);
  // intentionally ignored: whatever the reason, there is no such picture, and that is said below
  const found = await stat(place).catch(() => null);
  if (found?.isFile() !== true) throw new UsageError(`--image: there is no file ${typed}`);
  // The project has the name of its folder without links, so the place in it needs the same.
  return join(await realpath(dirname(place)), basename(place));
}

/** What `@` names is looked for where the project begins. A file outside of it has its whole place as a name. */
function nameWithAt(place: string, root: string): string {
  const inside = relative(root, place);
  const name = inside === ".." || inside.startsWith(`..${sep}`) ? place : inside;
  return /^[\p{L}\p{N}._/-]+$/u.test(name) ? `@${name}` : `@"${name}"`;
}

/** A helper of a file has the model and the effort of its file, as long as the person has typed no other ones. One agent does such a task. */
function asCalled(given: Given, { name, model, effort }: Described): Given {
  if (!["single", null].includes(askedWay(given)))
    throw new UsageError(
      `@${name} does the task alone, so leave out the options for several agents`,
    );
  return {
    ...given,
    options: {
      ...given.options,
      ...(model === null || given.options.model !== undefined ? {} : { model }),
      ...(effort === null || given.options.effort !== undefined ? {} : { effort }),
    },
  };
}

/** `--tools` can leave out the kind of tool with which another agent is asked. */
const mayAskAgents = (kinds: ReturnType<typeof kindsOf>): boolean =>
  kinds === undefined || kinds.includes("agent");

/** Why a goal cannot name anything of a server. Null when it can. */
function whyNoServers(given: Given, hasServers: boolean): string | null {
  if (!hasServers) return "this run has no servers";
  return given.options["no-attachments"] === true ? "--no-attachments holds" : null;
}

/** `--web` searches with the service that the person has written into config/search.json. Without one there is nothing to search with, and that is said before anything begins. */
async function webServiceOf(given: Given, appHome: string): Promise<void> {
  if (given.options.web !== true) return;
  if ((await readSearchFile(appHome)) === null)
    throw new UsageError(
      '--web needs a search service: write its address into config/search.json, as {"searxng": "…"}',
    );
}

/** The same command as the words change it: in another project, or without the right to change anything. Null when they change nothing. */
function nextOf(given: Given, said: Followed, mode: Mode): Given | null {
  const typed = given.options.mode;
  const isReading = (typed ?? mode) === "plan";
  const { goesTo, readOnly, wantsChange } = said;
  if (goesTo === null && wantsChange && isReading && typed === undefined) mustGiveRight();
  if (goesTo === null && (!readOnly || isReading)) return null;
  const { continue: _, session: __, project: ___, ...rest } = given.options;
  const kept = goesTo === null ? given.options : { ...rest, project: goesTo };
  return { ...given, options: readOnly ? { ...kept, mode: "plan" } : kept };
}

const modeIn = ({ contract }: Earlier): Mode =>
  contract.mode === "sandbox_eval" ? "ask" : contract.mode;

const wordsOf = (value: string | boolean | readonly string[] | undefined): readonly string[] =>
  Array.isArray(value)
    ? value.map((word: string) => word.trim()).filter((word) => word !== "")
    : [];

async function goalOf({ given, io }: Invocation): Promise<string> {
  if (given.places.length !== 1 || given.places[0] !== "-") return goalIn(given.places.join(" "));
  return goalIn(await throughPipe(io));
}

/** The other side of `--detach`. Only this program starts it. */
export const workOn: Command = {
  name: WORKER,
  places: [],
  options: {},
  isHidden: true,
  summary: "works on a run that another process has begun",
  help: "The run comes through standard input.",
  async run(invocation) {
    const { io } = invocation;
    if (hasPerson(io))
      throw new UsageError(`this is no command for people. Use ${BRAND.command} run --detach`);
    // The run is in the ledger already, so a stop that comes now has to reach it.
    const bytes = await wholeOf(io.stdin, JOB_BYTES);
    if (bytes === null) throw new UsageError("this is no run");
    return attendAlone(invocation, JSON.parse(bytes.toString("utf8")) as Job);
  },
};
