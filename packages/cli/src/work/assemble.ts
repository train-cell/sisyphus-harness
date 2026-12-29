/**
 * Everything of one run, joined (plan 5.1, 7.1): the record, the tools with their hooks and permissions, the servers, the prompt with
 * the words of the project, the context, the checks and the model. A surface gives it a contract and a way to ask, and gets the receipt.
 */
import { createHash } from "node:crypto";
import { join } from "node:path";
import {
  buildPrefix,
  ContextFlags,
  type ContextMessage,
  gitIn,
  KernelCounter,
  KernelEvidence,
  Notices,
  readStateMessage,
  SharedLook,
  withEvidence,
  withFilters,
  withFilterWatch,
  withNotices,
  withReadCache,
} from "@harness/context";
import {
  compactionSteps,
  connectHooks,
  HOOKS_FLAG,
  type HookProblem,
  runWithHooks,
  toolHooks,
} from "@harness/hooks";
import { instructionText, type ProjectSetup, Source, serversTogether } from "@harness/importers";
import { McpServers } from "@harness/mcp";
import { REVIEW_FLAG } from "@harness/orchestrator";
import { type JsonValue, KernelClient } from "@harness/protocol";
import {
  EFFORTS,
  hasRecipes,
  kindOf,
  type Preference,
  type ProfileSettings,
} from "@harness/router";
import {
  type Beside,
  type Effort,
  effortFor,
  FlagSet,
  type History,
  KernelRunStore,
  KernelTrace,
  type NewEvent,
  type Observer,
  type ProviderAdapter,
  type RunDeps,
  type RunGrant,
  type RunResult,
  runTask,
  SessionMessages,
  ShortenWishes,
  type Steering,
  settingsOf,
  type TakenEffort,
  type TaskContract,
  type ToolHost,
  type Values,
  withoutKeys,
  withSnapshots,
} from "@harness/runtime";
import {
  type AdviceDesk,
  type Approver,
  byForm,
  CODE_SOURCE,
  CodeIntel,
  corePrompt,
  type HelperDesk,
  KernelTools,
  oncePerHost,
  preparePicture,
  problems,
  RunTools,
  type Schema,
  skillList,
  systemPrompt,
  type Tool,
  ToolRegistry,
  toolSettings,
} from "@harness/tools";
import { NotAvailable } from "../errors.ts";
import { isLoopback } from "../models/settings.ts";
import type { UsedPart } from "../parts/in-use.ts";
import { missingInTask, missingParts } from "../parts/missing.ts";
import { RunParts } from "../parts/run-parts.ts";
import { SKILLS_FLAG } from "../parts/skill.ts";
import { grownTools, TOOLPACKS_FLAG } from "../parts/toolpacks.ts";
import { reviewedBy, reviewIsOn } from "../review/desk.ts";
import { asksForOpinion, type GoalAround, goalFor, isGoal, ROUNDS } from "../review/goal.ts";
import { usesBelow, wishOf } from "../runs.ts";
import type { HelpersRun } from "../team/helpers.ts";
import { turnTold } from "../team/home-line.ts";
import { Rooms } from "../team/room-for.ts";
import { type Added, addedBy, skillLine } from "./adds.ts";
import { type Aim, aimWords, readAim } from "./aim.ts";
import { type AnswerSchema, formOf, schemaWords } from "./answer-schema.ts";
import { mayAllow, RunApprover, type RunApproverOptions } from "./approver.ts";
import { askerOf } from "./asker.ts";
import {
  type Along,
  ATTACHED_SHARE,
  attachedSteering,
  hasAttached,
  lettersMustBeRead,
  namesAnything,
  withSteering,
} from "./attach.ts";
import { askedByPerson, JOB_SURFACE } from "./begin.ts";
import { browserOf } from "./browser.ts";
import { CommandChecks } from "./checks.ts";
import { codeFileProblem, codeFileWords } from "./code-file.ts";
import { GitCommits } from "./commit.ts";
import { companyFetch } from "./company-fetch.ts";
import { keptBefore, runContext } from "./context.ts";
import { documents } from "./documents.ts";
import { outputFilters } from "./filters.ts";
import { EVERY_MODEL, flagsFor, isOn, WHATSAPP } from "./flags.ts";
import type { FolderWord } from "./folder-gate.ts";
import { FolderRules } from "./folder-rules.ts";
import { formattersIn } from "./formatters.ts";
import { RunHosts } from "./hosts.ts";
import { inputCheck } from "./input-check.ts";
import { scheduleDesk } from "./job-wish.ts";
import type { LimitWaits } from "./limit-wait.ts";
import { withLook } from "./look.ts";
import { isCall } from "./named.ts";
import { OwnChange, undoneBy } from "./own-change.ts";
import { rulesMustCount } from "./own-rules.ts";
import { OwnTools } from "./own-tools.ts";
import { readPasted, sweepPasted } from "./pasted.ts";
import type { PersonaFile } from "./persona.ts";
import { addPlaceTools } from "./place-tools.ts";
import { fitted, type RunProfile, runProfile } from "./profile.ts";
import { adapterOf, type KnownModel } from "./provider.ts";
import { scopeOfRead } from "./read-scope.ts";
import { mostRefusedCalls } from "./refused-calls.ts";
import { withoutMark } from "./reply.ts";
import { PROMPT_VERSION } from "./route.ts";
import { ruleWatch } from "./rules.ts";
import { SCRATCH, sweepScratch } from "./scratch.ts";
import type { SetOnce } from "./set-once.ts";
import { programsOfRun, wayOfRun } from "./signed-in.ts";
import { soundsOf } from "./sounds.ts";
import { stepsDesk } from "./steps.ts";
import { AT_HOME, type Setup, setupOfRun } from "./story.ts";
import { mannerOf, type Style } from "./style.ts";
import type { TaskServers } from "./task-servers.ts";
import { Triage } from "./triage.ts";
import { usedIn } from "./used.ts";
import { webOf } from "./web.ts";

export interface WorkOptions {
  readonly appHome: string;
  /** False when the person has switched the snapshots off. */
  readonly snapshots?: boolean;
  /** False when the goal has words of somebody else, so that no `@` in it names a file. */
  readonly attachments?: boolean;
  /** What the editor of the person has sent along with their words. */
  readonly brought?: readonly Along[];
  /** The servers of the whole task: which ones the person has switched off, and a handle to those that work. */
  readonly servers?: TaskServers;
  readonly grant: RunGrant;
  readonly model: KnownModel;
  /** The environment of the program, which can name the voice program that hears a sound file. Absent: no run hears one. */
  readonly env?: Readonly<Record<string, string | undefined>>;
  /** What the project says to an agent. */
  readonly setup: ProjectSetup;
  /** What the person keeps for every project. */
  readonly own: ProjectSetup;
  /** Folders with hooks of the program and of the person. Only approved ones run. */
  readonly hookFolders: readonly string[];
  readonly asking: Pick<
    RunApproverOptions,
    "owner" | "sitting" | "look" | "patienceMs" | "word" | "trial" | "always"
  >;
  /** What the person has said about what the folder starts. Without it the tests of a folder do not run. */
  readonly folder?: FolderWord;
  readonly note: (text: string) => void;
  /** Whether the task may wait for the end of a limit of its provider. Absent: it ends then, and nobody is asked. */
  readonly waits?: LimitWaits;
  readonly signal: AbortSignal;
  readonly observe?: Observer;
  readonly history?: History;
  readonly goalMessage?: string;
  /** Whoever began the run sees no question of its model, so it gets no tool for one. */
  readonly asksNobody?: true;
  readonly preference?: Preference;
  /** How much the model works on each answer. Absent: what its profile says for this kind of task. */
  readonly effort?: Effort;
  /** The run that this one takes over from, for the record. */
  readonly from?: { readonly run_id: string; readonly kind: string; readonly notice: string };
  /** It sees its goal and nothing else: no notes, no skill and no state of git. Whoever sets it leaves the words of the project out too. */
  readonly seesOnlyItsGoal?: true;
  /** Tools beside the usual ones. */
  readonly tools?: readonly Tool[];
  /** Where the runs of one task wait for a model. Absent: this run is alone in it. */
  readonly lineOf?: Rooms["at"];
  /** `provider/model` of whoever answers for the person. Absent when it is the model of the run. */
  readonly reviewer?: string;
  /** What the person has set for this run only (`--set`). */
  readonly setOnce?: SetOnce;
  /** What the last answer fits (`--schema`). Only the run that answers the person has it. */
  readonly answerSchema?: AnswerSchema;
  /** For a run with an end condition. */
  readonly goal?: GoalAround;
  /** For an agent of a task that several do: the goal of the conversation, from the run that leads it. Absent: the run looks for itself. */
  readonly aim?: { readonly aim: Aim | null; readonly answersPerson: boolean };
  /** For a run below another one: the questions of this one, for whoever follows the other. */
  readonly tellAbove?: (event: NewEvent) => Promise<unknown>;
  /** For a measurement: whoever wants to see how fast the model answers stands between it and the run. */
  readonly around?: (provider: ProviderAdapter) => ProviderAdapter;
  /** For a measurement: tries a form of edits that the profile of the model does not have. */
  readonly editFormat?: ProfileSettings["edit_format"];
  /** Whoever answers a question for this run in a run of its own. Absent for a run that does so itself. */
  readonly helpers?: (run: HelpersRun) => RunHelpers;
  /** For a trial: a folder with the parts of the harness, which count in place of the ones of the store. */
  readonly parts?: string;
  /** For a baseline: no switch counts and nothing that was learned, whatever is stored. */
  readonly allOff?: true;
  /** `--web`: the tool web is on in this run, and in no other. */
  readonly webNow?: true;
  /** Nothing of the task leaves this computer (`--local-only`), so no command goes to another one either. */
  readonly staysHome?: true;
  /** Only a helper or the advisor may be asked on another computer, for the record. */
  readonly asksAway?: true;
  /** For a try of a plugin: a run of a test tells the record nothing of what it used. */
  readonly origin?: "test";
  /** The helper of a file that does the task (`@NAME`), for the record. */
  readonly asHelper?: string;
  /** `provider/model` that the run may ask for advice, for the record. */
  readonly advisor?: string;
  /**
   * The persona of the person as this run starts (`persona.ts`). Only a conversation of the person has it: a trial, an exam, a helper
   * and a job never set it, so they get no persona.
   */
  readonly persona?: PersonaFile;
  /** The form of the answers that the person has chosen for this conversation (`style.ts`). Whoever gets no persona gets none either. */
  readonly style?: Style | null;
}

interface RunHelpers extends HelperDesk, Beside {
  /** For a run that may ask a stronger model for advice. */
  readonly advice: AdviceDesk | null;
  /** For whoever goes on with a run: what became of the helpers that worked beside it. */
  takeUp(): Promise<void>;
  /** Stops those that still work beside it. After that all that they have used is in the record. */
  settle(): Promise<void>;
  /** How often a hook has said something about a helper. */
  readonly fired: number;
  close(): Promise<void>;
}

export interface WorkResult extends RunResult {
  /** Questions that nobody has answered, so the result may be another one than with a person. */
  readonly unanswered: number;
  /** Questions to which the automatic review has said no. No person has heard them. */
  readonly denied: number;
  /** Why a hook has refused the goal, or null. */
  readonly refused: string | null;
}

/** Closed in the other order than opened, and each one also when another cannot be closed. */
export class Opened {
  readonly #closers: (() => unknown)[] = [];

  add<T>(thing: T, close: (thing: T) => unknown): T {
    this.#closers.push(() => close(thing));
    return thing;
  }

  async close(): Promise<void> {
    const errors: unknown[] = [];
    for (const close of this.#closers.reverse()) {
      try {
        await close();
      } catch (error) {
        errors.push(error);
      }
    }
    if (errors.length > 0)
      throw new AggregateError(errors, "a part of the run could not be closed");
  }
}

export async function work(options: WorkOptions): Promise<WorkResult> {
  const opened = new Opened();
  let result: WorkResult;
  try {
    result = await joined(options, opened);
  } catch (error) {
    // The first failure says more than what comes of it.
    await opened.close().catch((also: unknown) => options.note(`also: ${String(also)}`));
    throw error;
  }
  await opened.close();
  return result;
}

async function joined(options: WorkOptions, opened: Opened): Promise<WorkResult> {
  const { appHome, grant, model, setup, note, signal } = options;
  const { run } = grant;
  const { contract } = run;
  const { root } = contract.project;
  if (contract.privacy.local_only && !model.isLocal)
    throw new NotAvailable(
      `this run stays on this computer, and ${model.name} sends its words to another one`,
    );
  const plain = adapterOf(model, { appHome, grant });
  const provider = options.around?.(plain) ?? plain;
  const close = (thing: { close(): unknown }) => thing.close();
  const system = opened.add(await KernelClient.connect({ appHome, as: "system" }), close);
  const { language } = options.asking.look;
  await rulesMustCount(system, { appHome, run_id: run.run_id, language });
  // Once for a task: each agent below it has the same file.
  const codeProblem = run.parent_run_id === undefined ? await codeFileProblem(appHome) : null;
  if (codeProblem !== null) note(codeFileWords[language ?? "en"](codeProblem.why));
  const counter = new KernelCounter(system, model.info.id);
  // Read once, when the run starts: every request of the run carries the same persona, and a change counts from the next run.
  const { persona, style = null } = options;
  const spoken = await mannerOf({ persona, style }, (text) => sizeOf(counter, text));
  for (const text of spoken.notes) note(text);
  const parts = opened.add(
    await RunParts.open({
      ...{ system, appHome, folder: options.parts, contract, modelId: model.info.id, note },
      ...{ allOff: options.allOff, flags: await flagsFor(system, options) },
      count: (text) => sizeOf(counter, text),
    }),
    close,
  );
  const hasLearned = options.parts === undefined && options.allOff !== true;
  if (run.parent_run_id === undefined && hasLearned) {
    // intentionally ignored: the task does not wait for this, and `doctor` says what cannot be asked
    const missing = await missingParts(system, appHome).catch(() => []);
    if (missing.length > 0) note(missingInTask(missing, language ?? "en"));
  }
  const rows = parts.flags;
  const contextFlags = new ContextFlags(model.info.id, rows);
  const store = opened.add(await KernelRunStore.connect({ appHome, grant }), close);
  // Where the run comes from, and through which surface, is what the record says (plan §15). Closed before the system connection
  // above, so its last spans still reach the kernel.
  const { surface } = await system.call("ledger.session_get", { session_id: contract.session_id });
  // The grant does not carry the origin, and the list of the session does. This run has not ended, so the ones that have cannot push it
  // out of the list, however many they are.
  const { runs: listed } = await system.call("run.list", {
    ...{ session_id: contract.session_id, open: true },
  });
  const origin_id = listed.find((one) => one.run_id === run.run_id)?.origin_id ?? null;
  const trace = opened.add(
    new KernelTrace({
      client: system,
      runId: run.run_id,
      epoch: run.lease_epoch,
      sessionId: contract.session_id,
      startedMs: Date.parse(run.created_at),
      root: { origin_id, surface, project_id: contract.project.project_id },
    }),
    (one) => one.close(),
  );
  const kernel = opened.add(await KernelTools.connect({ appHome, run }), close);
  let reviews = 0;
  const tell = async (event: NewEvent) => {
    if ((event.payload as { phase?: unknown }).phase === "review") reviews += 1;
    await store.append(event);
    await options.tellAbove?.(event);
  };
  const person = new RunApprover({ ...options.asking, system, run, note, tell });
  const messages = new SessionMessages(system, contract.session_id, byForm);
  const { reviewer } = options;
  const turn = turnTold(store, tell);
  // A measurement asks as often at once as it wants to know about, so it stands in no line.
  const rooms = options.around === undefined ? new Rooms(system) : null;
  const ofTask: Rooms["at"] | undefined =
    options.lineOf ?? (rooms === null ? undefined : (one, onTurn) => rooms.at(one, onTurn));
  const lineOf = ofTask && ((one: KnownModel) => ofTask(one, turn));
  const line = await lineOf?.(model);
  const hosts = new RunHosts();
  const around = { appHome, contract, note, hosts, hasPerson: mayAllow(options.asking.sitting) };
  const isSwitchedOn = (flag: string) => isOn(flag, model.info.id, rows);
  const pictureTokens = model.info.mostTokensPerPicture;
  const sees = pictureTokens !== undefined;
  const browser = await browserOf({ ...around, system, sees }, isSwitchedOn);
  const web = await webOf(around, isSwitchedOn);
  const reviewed = reviewedBy(
    {
      ...{ appHome, system, run, rows, model, tell },
      ...(reviewer === undefined ? {} : { reviewer }),
      ...(lineOf === undefined ? {} : { lineOf }),
    },
    person,
  );
  const approver =
    browser === null && web === null ? reviewed.approver : oncePerHost(reviewed.approver, hosts);

  const registry = new ToolRegistry();
  const code = opened.add(await CodeIntel.connect({ appHome, run, kernel }), close);
  registry.replace(CODE_SOURCE, code.tools);
  const ofModel = { modelId: model.info.id, providerId: model.provider.id };
  const onProblem = ({ hook_id, text }: HookProblem) => note(`the hook ${hook_id}: ${text}`);
  const forHooks = {
    ...{ appHome, folders: [...options.hookFolders], run, flags: rows, ...ofModel },
    // The failure of a hook in a trial is none of the person's, so nobody learns from it as if it were.
    ...(origin_id === null ? {} : { originId: origin_id }),
  };
  // A trial keeps no note, reads nothing of the past and starts no helper, and a hook that only watches does not hear of it (D47).
  const isTrial = options.asking.trial === true;
  const helpers =
    options.helpers === undefined
      ? null
      : opened.add(
          options.helpers({
            ...{ system, tell, grant, providerId: model.provider.id, signal, redact: byForm },
            guard: { ...forHooks, onProblem, approver },
          }),
          close,
        );
  const ownTools = opened.add(
    new OwnTools({
      ...{ appHome, modelId: model.info.id, isLocal: model.isLocal },
      ...{ flags: isTrial ? [] : rows, system, helpers, browser, web },
      steps: options.helpers === undefined ? null : stepsDesk({ system, run_id: run.run_id, tell }),
      advice: isTrial ? null : (helpers?.advice ?? null),
      // A helper answers its run, and only that run speaks with the person. The conversation of a job takes no words, so there nobody can answer.
      asker:
        options.helpers === undefined || options.asksNobody === true || surface === JOB_SURFACE
          ? null
          : askerOf({ ...options.asking, runId: run.run_id, messages, tell }),
      // The contract says whether the run may, and it says so only for a run of a person (`begin`).
      calendar: contract.tool_classes.includes("cron")
        ? scheduleDesk({
            ...{ system, appHome, run, model: model.name, note },
            hasChannel: isOn(WHATSAPP.flag_id, EVERY_MODEL, rows),
          })
        : null,
      watchSearch: () => {
        const end = trace.note("harness.memory.retrieve", trace.now, {});
        return (found) =>
          end(
            {
              mode: found?.mode ?? null,
              hits: found?.hits ?? null,
              top_score: found?.topScore ?? null,
              latency_ms: found?.latencyMs ?? null,
            },
            found === null ? "ERROR" : "OK",
          );
      },
    }),
    close,
  );
  for (const [source, more] of Map.groupBy(
    [...ownTools.tools, ...(options.tools ?? [])],
    (tool) => tool.source,
  ))
    registry.replace(source, more);
  // A container or another computer is for a run that a person leads, and never for a trial (D71).
  if (!isTrial) {
    await addPlaceTools(registry, {
      ...{ system, kernel, modelId: model.info.id, rows, note },
      staysHome: options.staysHome === true,
    });
  }
  // The tools of the tool packs that the harness has grown. Off unless the owner has switched them on.
  const grown = isOn(TOOLPACKS_FLAG.flag_id, model.info.id, rows)
    ? grownTools({
        system,
        run,
        packs: await parts.toolPacks(),
        used: (use) => parts.recordTool(use),
        note,
        offered: (artifact_id) => parts.offer(artifact_id),
      })
    : [];
  for (const [source, more] of Map.groupBy(grown, (tool) => tool.source))
    registry.replace(source, more);
  const { allOff } = options;
  const profiled = await runProfile({ system, appHome, root, facts: model.facts, allOff, note });
  const profile = fitted(parts.settle(profiled), model.info);
  const effort = EFFORTS[options.preference ?? "balanced"];
  const usual = toolSettings(model.info.id, rows, profile.settings);
  const { effort: byKind } = profile.settings;
  const wanted =
    options.effort ?? byKind[kindOf(withoutMark(contract.goal), contract.mode !== "plan")];
  const thinks = effortFor(model.info.efforts, wanted);
  const settings = { ...usual, outputBytes: Math.min(usual.outputBytes, effort.toolOutputBytes) };
  const hooks = await connectHooks({
    ...forHooks,
    guardsOnly: isTrial,
    parentOf: (turn, callId, startedMs) => trace.parentOf(turn, callId, startedMs),
    misfit: ({ tool_name, arguments: values }) => misfitOf(registry.get(tool_name ?? ""), values),
    requestsOf: async ({ tool_name, arguments: values }) => {
      const tool = registry.get(tool_name ?? "");
      if (tool === undefined) return [];
      return tool.asks(values as Values, { contract, reader: "model", signal });
    },
    onProblem,
  });
  if (hooks !== null) opened.add(hooks, close);

  const servers = await startServers(
    options,
    contract,
    { kernel, approver, registry, system },
    opened,
  );
  const filters = outputFilters({
    system,
    runId: run.run_id,
    store,
    flags: contextFlags,
    note,
  });
  const git = gitIn(root);
  const mayRead = async (absolute: string): Promise<boolean> => {
    const look = { permission: "fs_read", tool_class: "read" } as const;
    const { verdict } = await kernel.check({ ...look, paths: [absolute] }, signal);
    return verdict === "allow";
  };
  const folderRules = new FolderRules({
    source: new Source(root, {
      mayRead: ({ absolute }) => mayRead(absolute),
    }),
    ...{ git, known: setup.instructions, note },
  });
  const reader = documents();
  const sounds = options.env === undefined ? null : soundsOf(appHome, options.env, rows);
  if (sounds !== null) opened.add(sounds, close);
  const formatters = await formattersIn(appHome);
  // The words of the run wait in its session, and the lines that a job of the run has with its words come to it from the same place.
  const watches = messages.watchesOf(run.run_id);
  const tools = new RunTools({
    contract,
    kernel,
    registry,
    record: store,
    settings,
    approver,
    jobWatch: watches,
    editFormat: code.format(options.editFormat ?? profile.settings.edit_format),
    watch: code.watch,
    onFiles: (paths) => folderRules.saw(paths),
    ...(formatters === null ? {} : { formatters }),
    ...(reader === undefined ? {} : { documents: reader }),
    ...(sounds === null ? {} : { sounds: sounds.read }),
    ...(sees ? { pictures: preparePicture } : {}),
    // In a trial nobody says yes. In a plan the kernel refuses a commit as every other change.
    ...(isTrial ? {} : { commits: new GitCommits(root) }),
    ...(filters === null ? {} : { shorten: (stored, room) => filters.shorten(stored, room) }),
    ...(hooks === null ? {} : { hooks: toolHooks(hooks.hooks) }),
  });
  opened.add(tools, close);

  // Whoever goes on with a task finds the skill in the conversation. A goal that names a text has its instructions already.
  const isNew = options.from === undefined && (await setupOfRun(system, run.run_id)) === null;
  // The words of a run below another one are not the person's, and whoever goes on with a run has in its conversation what came with them. Only
  // whoever takes a task over after failures begins anew, without that conversation.
  const words =
    run.parent_run_id === undefined
      ? contract.goal
      : options.from?.kind === "escalation"
        ? await wishOf(system, run.run_id)
        : "";
  const brought = words === "" ? [] : (options.brought ?? []);
  const isAsked =
    options.attachments !== false &&
    (brought.length > 0 || namesAnything(words, servers ?? undefined)) &&
    (isNew || !(await hasAttached(system, run)));
  if (isAsked && isNew)
    await lettersMustBeRead(words, {
      root,
      signal,
      shows: (values, stop) => tools.shows(values, stop),
    });
  const isWanted =
    isNew &&
    options.seesOnlyItsGoal !== true &&
    !isCall(contract.goal) &&
    isOn(SKILLS_FLAG.flag_id, model.info.id, rows);
  const skill = isWanted ? await parts.skill() : null;
  const learned = options.seesOnlyItsGoal === true ? [] : await parts.words(profile);
  // The goal is the person's word to whoever does their task, also when several agents do it. A helper that a model has asked has its own order.
  const isAlone = run.parent_run_id === undefined || options.from !== undefined;
  const { aim, answersPerson } = options.aim ?? {
    aim: isAlone ? await readAim(appHome, contract.session_id) : null,
    answersPerson: true,
  };
  const wish = aim === null ? null : aimWords(aim, answersPerson);
  const { answerSchema, setOnce } = options;
  const manner = setOnce?.manner === undefined ? effort.words : EFFORTS[setOnce.manner].words;
  // The skills of the person lie where no run can read. They reach a run by their name, in the words of the person.
  const skills = setup.skills.filter((one) => !one.isOnlyByName).map(skillLine);
  const prefix = buildPrefix({
    version: PROMPT_VERSION,
    system: systemPrompt({
      ...{ contract, skills, manner },
      deferred: tools.shelf.deferred(),
    }),
    tools: tools.tools.map(({ name, description, parameters }) => ({
      name,
      description,
      parameters,
    })),
    ...(spoken.text === null ? {} : { persona: spoken.text }),
    projectFiles: [
      ...wordsFor(options),
      ...(wish === null ? [] : [wish]),
      ...(answerSchema === undefined ? [] : [schemaWords(answerSchema)]),
    ],
    memory: learned,
  });
  const adds = addedBy({
    core: `${corePrompt({ contract })}\n\n${manner}`,
    tools: tools.tools.flatMap(({ name }) => registry.get(name) ?? []),
    deferred: tools.shelf.deferred(),
    skills,
    words: [
      { source: "own words", text: instructionText(options.own.instructions) },
      { source: "project words", text: instructionText(setup.instructions) },
      ...(wish === null ? [] : [{ source: "goal of the conversation", text: wish.text }]),
      ...(answerSchema === undefined
        ? []
        : [{ source: "form of the answer", text: schemaWords(answerSchema).text }]),
      { source: "learned rules", text: learned.map(({ text }) => text).join("\n") },
    ],
  });
  if (options.from !== undefined)
    await store.append({ type: "status", payload: { ...options.from, phase: "takeover" } });
  await store.append({
    type: "status",
    payload: { ...setupOf(options, thinks, tools, profile, adds, parts.used), phase: "setup" },
  });
  const [oldest] = options.history?.messages ?? [];
  if (readStateMessage(oldest as ContextMessage | undefined) !== null)
    contextFlags.fired("kept_summary");
  const notices = new Notices();
  const look = new SharedLook(git);
  const kept = keptBefore(options.history, contract.project.project_id);
  const observe: Observer = (seen) => {
    if (seen.kind === "event") for (const handle of handlesOf(seen.event.payload)) kept.add(handle);
    options.observe?.(seen);
  };
  const evidence = new KernelEvidence(system);
  const maxBytes = settings.outputBytes;
  await sweepScratch(system, appHome);
  await sweepPasted(appHome);
  // The files before and after each change of the tools are kept, so that a rewind can bring them back: unless the person switched that off.
  const changed = new OwnChange(contract, git, { isTakenOver: !isNew });
  const recorded: ToolHost = changed.around(
    options.snapshots === false
      ? tools
      : opened.add(
          withSnapshots({ host: tools, store, scratch: join(appHome, SCRATCH, run.run_id) }),
          close,
        ),
  );
  const cached = withReadCache({
    host: withEvidence({
      host:
        filters === null ? recorded : withFilters({ host: recorded, filters, evidence, maxBytes }),
      evidence,
      flags: contextFlags,
      maxBytes,
    }),
    flags: contextFlags,
    scope: async (call) => ({
      // A file can change without git seeing another state of it, so only a clean tree is known; a read also says how its file is.
      snapshot: await scopeOfRead(git, root, call.tool.name, call.values),
      policy: digest(JSON.stringify([rows, profile.settings])),
      model: model.name,
      toolVersion: "1",
    }),
    now: Date.now,
  });
  const host = withLook(look, filters === null ? cached : withFilterWatch(cached, filters));
  const triage = hasRecipes(model.info.id, rows) ? new Triage(kernel, contract.project.root) : null;
  const checks = new CommandChecks({
    triage,
    contract,
    kernel,
    approver,
    ...(options.folder === undefined ? {} : { folder: options.folder.gate }),
    hasChanged: () => changed.has(),
    goal: await goalFor(store, system, contract, options.goal),
  });
  const context = opened.add(
    runContext({
      system,
      contract,
      model: model.info,
      exact: {
        provider_id: model.provider.id,
        model_id: model.info.id,
        model_version: model.facts.version,
        quantization: model.facts.quantization,
      },
      profile: profile.settings,
      flags: contextFlags,
      prefix,
      look,
      isKept: (handle) => kept.has(handle),
      note,
      firstTurn: options.history?.turn ?? 0,
      hooksIn: (turn) => hooks?.log.executions(turn) ?? [],
      onRoom: (room, policy) => parts.look(room, policy),
      trace,
      skillCatalog: skillList(skills).text,
      // What was read before is no longer in the conversation, and the same call has to bring everything again.
      onShortened: () => {
        cached.clear();
        folderRules.forget();
      },
      onMessages: (messages) => folderRules.sees(messages),
      ...(hooks === null
        ? {}
        : { stepsOf: (turn, stop) => compactionSteps(hooks.hooks, contract, turn, stop) }),
      wishes: new ShortenWishes(system, contract.session_id),
    }),
    close,
  );
  const watch = await ruleWatch({ appHome, root, flags: contextFlags, note });
  const flags = new FlagSet(model.info.id, rows);
  const hasHelpers = ownTools.tools.some(({ toolClass }) => toolClass === "agent");
  if (!isNew) await helpers?.takeUp();
  const asksOthers = reviewIsOn(rows) || asksForOpinion(contract) || hasHelpers;
  const asked = await askedByPerson(system, run);
  const deps: RunDeps = {
    provider,
    modelId: model.info.id,
    systemPrompt: prefix.text,
    host,
    gate: tools,
    store,
    checks: { run: (check, stop) => checks.run(check, stop).finally(() => look.forget()) },
    steering: withNotices(
      notices,
      async () =>
        options.seesOnlyItsGoal === true
          ? { date: today() }
          : { date: today(), git: await look.read() },
      once(
        skill,
        folderRules.steering(
          tools.steering(
            withSteering(
              inputCheck({ flags, goal: contract.goal, root, kernel, signal }),
              attachedSteering(isAsked ? words : null, brought, {
                ...{ root, git, signal, note, inbox: messages.inboxOf(run.run_id, watches) },
                record: async (attached) => {
                  await store.append({
                    type: "status",
                    payload: { ...attached, phase: "attached" },
                  });
                },
                ...(servers === null ? {} : { servers }),
                shows: (values, stop) => tools.shows(values, stop),
                mayShow: (path) => tools.mayShow(path, signal),
                mayRead,
                count: (text) => sizeOf(counter, text),
                asShown: (text) => withoutKeys(store, text),
                mostTokens: Math.floor(model.info.contextWindow * ATTACHED_SHARE),
                mostBytes: settings.outputBytes,
                ...(sees ? { pictureTokens } : {}),
                pasted: (id) => readPasted(appHome, id),
              }),
            ),
          ),
        ),
      ),
    ),
    inbox: messages.inboxOf(run.run_id, watches),
    // An agent of a larger task answers to whoever leads it, and that run says it for all of them.
    ...(isAlone
      ? { undone: undoneBy(contract, () => person.unanswered + reviewed.denied(), changed) }
      : {}),
    context: context.door,
    ...(watch === null ? {} : { watch }),
    signal,
    ...(line === undefined ? {} : { line }),
    flags: isGoal(contract) ? flags.atLeast("check_repair", ROUNDS) : flags,
    // Whoever was at work on the run before may have had helpers that this one has not.
    ...(asksOthers || !isNew
      ? {
          usageBelow: async () => {
            await helpers?.settle();
            return usesBelow(system, run);
          },
        }
      : {}),
    ...(helpers === null || !hasHelpers ? {} : { beside: helpers }),
    settings: {
      ...settingsOf(profile.settings),
      maxToolOutputBytes: settings.outputBytes,
      sharedRetries: effort.sharedRetries,
      // A trial goes on to its end, because the judge knows what each end of one means (`exam.rs` of the kernel).
      ...(mayAllow(options.asking.sitting) || options.asking.patienceMs > 0 || isTrial
        ? {}
        : { maxRefusedCalls: mostRefusedCalls(rows) }),
      ...(setOnce?.parallelism === undefined ? {} : { parallelism: setOnce.parallelism }),
      ...(thinks === undefined ? {} : { effort: thinks }),
    },
    observe,
    trace,
    redact: byForm,
    ...(options.waits === undefined ? {} : { mayWait: waitsIn(options, person) }),
    ...(options.history === undefined ? {} : { history: options.history }),
    ...(answerSchema === undefined ? {} : { answerForm: formOf(answerSchema) }),
    ...(options.goalMessage === undefined ? {} : { goalMessage: options.goalMessage }),
    ...(asked === null ? {} : { goalOfPerson: asked }),
  };
  const fired = () => ({
    ...{ ...flags.uses(), ...contextFlags.uses(), ...triage?.uses(), ...tools.uses() },
    ...ownTools.uses(),
    ...(reviews === 0 ? {} : { [REVIEW_FLAG.flag_id]: reviews }),
    ...(skill === null ? {} : { [SKILLS_FLAG.flag_id]: 1 }),
    ...(hooks === null ? {} : { [HOOKS_FLAG.flag_id]: hooks.hooks.fired + (helpers?.fired ?? 0) }),
  });
  // A run of a test counts nothing as use: the record is not told what it used.
  if (options.origin === undefined)
    store.tellsUse(() =>
      usedIn({
        modelId: model.info.id,
        fired: fired(),
        parts: parts.spent,
        offered: parts.offered,
      }),
    );
  const result =
    hooks === null
      ? { ...(await runTask(contract, deps)), refused: null }
      : await runWithHooks(contract, deps, {
          hooks: hooks.hooks,
          aroundTools: false,
          asker: {
            ask: async ({ event, summary, reason }, stop) =>
              (
                await approver.ask(
                  {
                    contract,
                    tool: `hook at ${event}`,
                    summary,
                    request: null,
                    reason,
                    answeredBy: "person",
                    ring: null,
                    inKernel: false,
                  },
                  stop,
                )
              ).yes,
          },
        });
  const flagsFired = Object.fromEntries(Object.entries(fired()).filter(([, times]) => times > 0));
  const without = { unanswered: person.unanswered, denied: reviewed.denied() };
  return { ...result, flagsFired, ...without };
}

/** The question about a wait goes to the person who sits here, and to no reviewer: it is their time. */
const waitsIn =
  (
    { waits, asking: { sitting, look }, note, grant }: WorkOptions,
    person: RunApprover,
  ): NonNullable<RunDeps["mayWait"]> =>
  async (wait, stop) =>
    (await waits?.may(wait, {
      ...{ note, language: look.language },
      ask: mayAllow(sitting)
        ? async (summary, reason) => {
            const { contract } = grant.run;
            const question = { contract, tool: "this run", summary, reason, request: null };
            const about = { answeredBy: "person", ring: null, inKernel: false } as const;
            return (await person.ask({ ...question, ...about }, stop)).yes;
          }
        : null,
    })) === true;

/** What the run was given, for `explain` and `inspect`. No path of the person is in it. */
function setupOf(
  {
    model,
    own,
    setup,
    reviewer,
    allOff,
    staysHome,
    attachments,
    snapshots,
    servers,
    parts: folder,
    answerSchema,
    setOnce,
    webNow,
    asHelper,
    advisor,
    asksAway,
  }: WorkOptions,
  thinks: TakenEffort | undefined,
  tools: RunTools,
  profile: RunProfile,
  adds: readonly Added[],
  parts: readonly UsedPart[],
): { [name: string]: JsonValue } {
  const given: Setup = {
    model: model.name,
    model_version: model.facts.version,
    model_quantization: model.facts.quantization,
    profile: { id: profile.id, source: profile.source, status: profile.status },
    is_local: model.isLocal,
    has_price: model.info.price !== null,
    context_window: model.info.contextWindow,
    ...(thinks === undefined ? {} : { effort: thinks }),
    ...(reviewer === undefined ? {} : { reviewer }),
    instructions: setup.instructions.map(({ path }) => path),
    own_instructions: own.instructions.length,
    skills: setup.skills.filter(({ isOnlyByName }) => !isOnlyByName).map(({ name }) => name),
    tools: tools.tools.map(({ name }) => name),
    on_the_shelf: tools.shelf.deferred().map(({ name }) => name),
    adds,
    parts,
    ...(allOff === undefined ? {} : { all_off: allOff }),
    ...(staysHome === undefined ? {} : { stays_home: staysHome }),
    ...(webNow === undefined ? {} : { web_now: webNow }),
    ...(asHelper === undefined ? {} : { as_helper: asHelper }),
    ...(advisor === undefined ? {} : { advisor }),
    ...(asksAway === undefined ? {} : { asks_away: asksAway }),
    ...(attachments === false ? { no_attachments: true } : {}),
    ...(snapshots === false ? { no_snapshots: true } : {}),
    ...withoutServers(servers),
    ...(folder === undefined ? {} : { parts_trial: true }),
    ...(answerSchema === undefined ? {} : { answer_schema: answerSchema }),
    ...(setOnce === undefined ? {} : { set_once: setOnce }),
  };
  return { ...given } as unknown as { [name: string]: JsonValue };
}

/** For whoever goes on with the run: what the person has switched off stays off. */
export const withoutServers = (servers?: TaskServers): Pick<Setup, "without_servers"> =>
  servers === undefined || servers.off.length === 0 ? {} : { without_servers: servers.off };

/** Files that speak to agents, first the ones of the person. They belong to the prefix, so they stay the same for the whole run. */
function wordsFor({ own, setup }: WorkOptions): { path: string; text: string }[] {
  return [
    { path: "(of the user, for every project)", text: instructionText(own.instructions) },
    { path: "(of this project)", text: instructionText(setup.instructions) },
  ].filter(({ text }) => text !== "");
}

/** What is wrong with arguments that a hook has changed, by the schema of the tool. */
function misfitOf(tool: Tool | undefined, values: unknown): string | null {
  if (tool === undefined) return "nobody knows this tool";
  const [first] = problems(tool.parameters as Schema, values as Values);
  return first ?? null;
}

/** Starts the servers of the run and returns them, so that the words of the person can name their resources and prompts. Null without MCP tools. */
async function startServers(
  { setup, own, appHome, grant, asking, staysHome, note, signal, servers: ofTask }: WorkOptions,
  contract: TaskContract,
  judges: { kernel: KernelTools; approver: Approver; registry: ToolRegistry; system: KernelClient },
  opened: Opened,
): Promise<McpServers | null> {
  if (!contract.tool_classes.includes("mcp")) return null;
  const found = serversTogether(own, setup);
  // What the model gives to a tool goes to its server. A program on this computer starts with the yes of the person.
  const isAway = ({ settings }: (typeof found)[number]) =>
    staysHome === true && settings.kind === "http" && !isLoopback(new URL(settings.url));
  for (const { settings } of found.filter(isAway))
    note(`the server ${settings.name} is not there, ${AT_HOME}`);
  const servers = found
    .filter((one) => !isAway(one))
    .map((one) => ({ ...one.settings, isOwn: own.servers.includes(one) }));
  // A program outside the sandbox starts only when a person sits here and says yes.
  const hasPerson = mayAllow(asking.sitting);
  const off = ofTask?.off ?? [];
  if (!hasPerson && servers.some(({ kind, name }) => kind === "stdio" && !off.includes(name)))
    note("servers that are programs do not start, because nobody is here to allow it");
  const all = new McpServers({
    contract,
    kernel: judges.kernel,
    approver: judges.approver,
    registry: judges.registry,
    // One that is off starts nothing, and its name says why it is not there.
    servers: servers.filter(
      ({ kind, name }) => kind !== "stdio" || hasPerson || off.includes(name),
    ),
    homes: join(appHome, "run", "servers"),
    wayTo: wayOfRun({ system: judges.system, appHome, grant, note }),
    held: programsOfRun({ system: judges.system, appHome, grant }),
    send: companyFetch(appHome),
    off,
  });
  const isGone = ofTask?.add(all);
  opened.add(all, (one) => {
    isGone?.();
    return one.close();
  });
  for (const { name, state, problem, refused } of await all.start(signal)) {
    // It is there without its tools, so that the person can switch it on while the run works.
    if (state === "off") note(`the server ${name} is off for this run, as you have said`);
    else if (state !== "ready") note(`the server ${name} is not there: ${problem ?? state}`);
    if (refused.length > 0) note(`${refused.length} tools of the server ${name} are left out`);
  }
  return all;
}

/** Words of the harness that go to the model once, in front of everything else that is said beside the goal. */
function once(text: string | null, steering: Steering): Steering {
  let isSaid = text === null;
  return async () => {
    const said = await steering();
    if (isSaid || text === null) return said;
    isSaid = true;
    return [text, ...said];
  };
}

/** Without a count of the kernel the letters are one: more than any tokenizer makes of them. */
async function sizeOf(counter: KernelCounter, text: string): Promise<number> {
  const counted = await counter.count(text);
  return counted.available ? counted.count.upper_bound : Buffer.byteLength(text);
}

/** The names under which the record keeps the message of an event. */
const handlesOf = ({ message }: { readonly [name: string]: unknown }): readonly string[] =>
  Array.isArray(message) ? (message as string[]) : [];

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** The day where the person is. */
const today = (): string => new Intl.DateTimeFormat("sv-SE", { dateStyle: "short" }).format();
