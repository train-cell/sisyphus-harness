/**
 * `learn show` (plan §9.2, "Show me once"): a person shows a workflow once, sees and changes the list of its steps, and says yes to exactly
 * the text that is kept. The skill then waits on probation as every other one. The events come from the screen, when the person has switched
 * that on, or from a file. They go with the decision, and after 24 hours at the latest (`work/old-recordings.ts`).
 */
import { join, resolve } from "node:path";
import { BRAND, commandLine } from "@harness/protocol";
import {
  type Look as Asked,
  changeDraft,
  FileRecorder,
  KernelProbation,
  MemoryFinder,
  MemoryRules,
  macRecorder,
  type Recorder,
  type RecordingOrder,
  Recordings,
  ShowOnce,
  screenMayBeRecorded,
} from "@harness/runtime";
import { askYes, Person } from "../ask.ts";
import { codeOf, messageOf } from "../cause.ts";
import type { Command, Invocation } from "../command.ts";
import { Interrupted, NotAvailable, PersonNeeded, UsageError } from "../errors.ts";
import { EXIT, type ExitCode } from "../exit.ts";
import { languageOf } from "../history/language.ts";
import { SHOW_EL, SHOW_EN, type ShowWords } from "../history/show-words.ts";
import { hasPerson } from "../io.ts";
import { hung, type Look, wrapped } from "../show/look.ts";
import { everySign, everySignInLines } from "../show/signs.ts";
import { hasPython, PYTHON, ROOT } from "../trials/python.ts";
import { storedFlags } from "../work/flags.ts";
import { partsIn, typedIn } from "../work/shown.ts";

export const learnShow: Command = {
  name: "learn show",
  places: ["TITLE..."],
  options: {
    from: { type: "string" },
    input: { type: "string", multiple: true },
    "go-on": { type: "string" },
  },
  summary: "show a workflow once, and keep its steps as a skill after your yes",
  help: `TITLE is what you are going to show, for example: ${BRAND.command} learn show "Export the weekly report"
It records the names of what you click on this Mac, after ${BRAND.command} flags set record.screen on, until you press Escape. Then you see
the list of the steps, change it, and say yes to the text that is kept. No picture is taken, and what you type is not kept.
  --input NAME    a field whose text is another one each time. Only what goes into such a field is kept. It may stand several times
  --from FILE     the events come from this file, and no screen is looked at
  --go-on ID      goes on with a recording that nobody has decided about. It is there for 24 hours`,
  run: show,
};

async function show(invocation: Invocation): Promise<ExitCode> {
  const { given, io, output, kernel, look } = invocation;
  const words = languageOf(io.env) === "el" ? SHOW_EL : SHOW_EN;
  const { from, input, "go-on": goesOn } = given.options;
  if (from !== undefined && goesOn !== undefined)
    throw new UsageError(
      "--from begins with a file and --go-on with a recording: name one of them",
    );
  const system = await kernel.system();
  // Whoever shows it all and says yes would hear only then that nothing can be kept.
  if (!(await system.call("guards.killswitch_status", {})).growth_enabled)
    throw new UsageError(words.closed);
  if (!hasPython()) throw new NotAvailable("Python is not set up. In a checkout: scripts/setup.sh");
  const python = { command: PYTHON, args: [], cwd: join(ROOT, "python") };
  const recordings = await Recordings.open(kernel.appHome, {
    onProblem: (error) => output.note(look.warn(`! ${words.notRemoved(codeOf(error))}`)),
  });
  const once = new ShowOnce({
    recordings,
    probation: new KernelProbation(system, kernel.appHome),
    rules: new MemoryRules(python),
    finder: new MemoryFinder(python, kernel.appHome),
  });
  try {
    if (typeof goesOn === "string") return await decide(invocation, once, goesOn, words);
    const file = typeof from === "string" ? await fileOf(resolve(io.cwd, from), from) : null;
    const [recorder, order] =
      file === null
        ? await screenOf(invocation, words, (input ?? []) as readonly string[])
        : [file, orderOf(file, given.places.join(" "), (input ?? []) as readonly string[])];
    const recorded = await once.record(order, recorder, io.interrupted);
    if (recorded.ended === "cut") output.note(look.warn(`! ${words.cut}`));
    try {
      return await decide(invocation, once, recorded.recording_id, words);
    } catch (error) {
      if (file === null && codeOf(error) !== "ERR_RECORD_EMPTY")
        output.note(wrapped(words.kept(recorded.recording_id), look.width));
      throw error;
    } finally {
      // The file is still there. Of the screen nobody has another copy, so the person can come back to it for a day.
      if (file !== null) await once.refuse(recorded.recording_id);
    }
  } finally {
    recordings.close();
  }
}

async function fileOf(path: string, typed: string): Promise<FileRecorder> {
  try {
    return await FileRecorder.open(path);
  } catch (error) {
    throw new UsageError(
      `${everySign(typed)} cannot be read as recorded events: ${messageOf(error)}`,
    );
  }
}

/** What the person says here counts before what the file says. */
function orderOf(file: FileRecorder, title: string, inputs: readonly string[]): RecordingOrder {
  const { title: itsTitle, language, inputs: itsInputs } = file.order;
  const fields = inputs.length === 0 ? itsInputs : inputs;
  // The language of a new title is that of its words.
  if (title.trim() !== "") return { title: title.trim(), inputs: fields };
  return { title: itsTitle, inputs: fields, ...(language === undefined ? {} : { language }) };
}

async function screenOf(
  { given, io, output, kernel, look }: Invocation,
  words: ShowWords,
  inputs: readonly string[],
): Promise<readonly [Recorder, RecordingOrder]> {
  const title = given.places.join(" ").trim();
  if (title === "") throw new UsageError(words.needsTitle);
  if (!hasPerson(io)) throw new PersonNeeded(words.nobody);
  const rows = await storedFlags(await kernel.system());
  if (!screenMayBeRecorded(rows)) throw new NotAvailable(words.off);
  output.note(wrapped(words.never, look.width));
  output.note(look.strong(wrapped(words.begins, look.width)));
  return [macRecorder(rows), { title, inputs }];
}

/** From the recorded events to the yes or the no of the person. */
async function decide(
  invocation: Invocation,
  once: ShowOnce,
  recording_id: string,
  words: ShowWords,
): Promise<ExitCode> {
  const { io, output, kernel, look } = invocation;
  let review = await once.review(recording_id).catch((error: unknown) => {
    if (codeOf(error) === "ERR_RECORD_EMPTY") throw new UsageError(words.empty);
    throw error;
  });
  const isAlone = !hasPerson(io);
  if (isAlone && output.form !== "human") {
    output.result({ stored: null, review }, () => "");
    return EXIT.personNeeded;
  }
  if (review.kind === "mixed") {
    const { parts, question } = review;
    const lines = parts.flatMap(({ number, apps, steps }) => [
      look.strong(`${number}  ${everySign(apps.join(", "))}`),
      ...steps.map((step) => wrapped(everySign(step), look.width, "   ")),
    ]);
    output.note([wrapped(question, look.width), ...lines].join("\n"));
    if (isAlone) throw new PersonNeeded(words.nobody);
    review = await once.review(recording_id, await chosenParts(invocation, parts.length, words));
    if (review.kind === "mixed") throw new TypeError("a draft of chosen parts is one draft");
  }
  let shown: Asked = review;
  if (isAlone) {
    output.note(draftText(shown, look, words));
    throw new PersonNeeded(words.nobody);
  }
  for (;;) {
    output.note(draftText(shown, look, words));
    const next = await changed(invocation, once, shown, words);
    if (next === "forget") {
      await once.refuse(recording_id);
      output.result({ stored: null }, () => words.forgotten);
      return EXIT.success;
    }
    if (next !== "keep") {
      shown = next;
      continue;
    }
    const { text, sha256, draft } = shown;
    if (text === null || sha256 === null) continue;
    output.note(`${look.strong(words.text)}\n${everySignInLines(text)}`);
    if (!(await askYes(io, words.askStore, words.kept(recording_id)))) continue;
    const [stored] = await once.accept(recording_id, [{ draft, seen: sha256 }]);
    if (stored === undefined) throw new TypeError("a yes to one draft stores one skill");
    const title = everySign(draft.title ?? stored.artifact_id);
    const { artifact_id, sha256: version } = stored;
    const file = join(
      kernel.appHome,
      "store/artifacts",
      artifact_id,
      "versions",
      version,
      "SKILL.md",
    );
    const own = join(".agents/skills", draft.name ?? artifact_id);
    // `cp` asks before it takes away what the person has written there. The file of the store is one that nobody can write, and this one is theirs.
    const takes = [
      `mkdir -p ${commandLine([own])}`,
      `cp -i ${commandLine([file, own])}`,
      `chmod u+w ${commandLine([join(own, "SKILL.md")])}`,
    ].join(" && ");
    output.result({ stored }, () =>
      [
        look.good(
          wrapped(`✓ ${stored.is_new ? words.stored(title) : words.known(title)}`, look.width),
        ),
        wrapped(words.waits, look.width),
        `  ${everySign(file)}`,
        wrapped(words.own, look.width),
        `  ${everySign(takes)}`,
      ].join("\n"),
    );
    return EXIT.success;
  }
}

async function chosenParts(
  { io, output, look }: Invocation,
  most: number,
  words: ShowWords,
): Promise<readonly number[]> {
  const person = new Person(io);
  try {
    for (;;) {
      const line = await person.line(`${words.mixed} `);
      if (line === null) throw new Interrupted(words.notUnderstood);
      const parts = partsIn(line, most);
      if (parts !== null) return parts;
      output.note(look.warn(`! ${words.notUnderstood}`));
    }
  } finally {
    person.close();
  }
}

/** One change of the person, or their decision. What does not fit is said, and asked again. */
async function changed(
  { io, output, look }: Invocation,
  once: ShowOnce,
  shown: Asked,
  words: ShowWords,
): Promise<Asked | "keep" | "forget"> {
  const person = new Person(io);
  const line = async (question: string): Promise<string> => {
    const typed = await person.line(`${question} `);
    if (typed === null || io.interrupted.aborted) throw new Interrupted(words.nobody);
    return typed;
  };
  try {
    for (;;) {
      const typed = typedIn(await line(words.ask), shown.draft, shown.like ?? []);
      if (typed.is === "no") return "forget";
      if (typed.is === "yes") {
        if (shown.sha256 !== null && shown.faults.length === 0 && shown.private.length === 0)
          return "keep";
        output.note(look.warn(`! ${words.notYet}`));
        continue;
      }
      if (typed.is === "help") {
        output.note(helpText(words));
        continue;
      }
      if (typed.is === "unknown") {
        output.note(look.warn(`! ${words.notUnderstood} ${words.seeHelp}`));
        continue;
      }
      try {
        const edit =
          typed.is === "edit"
            ? typed.edit
            : ({
                edit: "expect",
                result: typed.result,
                check: await line(words.askCheck),
              } as const);
        return await once.look(changeDraft(shown.draft, edit));
      } catch (error) {
        if (codeOf(error) !== "ERR_RECORD_EDIT") throw error;
        output.note(look.warn(`! ${messageOf(error)}`));
      }
    }
  } finally {
    person.close();
  }
}

function helpText({ help }: ShowWords): string {
  const width = Math.max(...help.map(([form]) => form.length)) + 2;
  return help.map(([form, what]) => `  ${form.padEnd(width)}${what}`).join("\n");
}

/** Everything on the screen: the numbers in front are what the person types. Names from another screen can hold any sign. */
export function draftText(shown: Asked, look: Look, words: ShowWords): string {
  const { draft, gaps, faults, like } = shown;
  const place = (id: string | null): number | null => {
    const at = draft.steps.findIndex((step) => step.id === id);
    return at < 0 ? null : at + 1;
  };
  const row = (head: string, text: string) => hung(`${head}  ${everySign(text)}`, look.width);
  const stepLines = draft.steps.map(({ text, by_person }, at) =>
    row(`${at + 1}`, by_person ? `${text} (${words.byPerson})` : text),
  );
  const asked = draft.questions.map(({ step, text }, at) => {
    const number = place(step);
    return row(`?${at + 1}`, number === null ? text : `${words.ofStep(number)}: ${text}`);
  });
  const privateLines = shown.private.map(({ step, kinds }) =>
    look.warn(wrapped(`! ${words.private(place(step), kinds.join(", "))}`, look.width)),
  );
  return [
    "",
    `${look.strong(words.title)}: ${everySign(draft.title ?? words.noTitle)}`,
    look.strong(words.steps),
    ...stepLines,
    ...(draft.inputs.length === 0 ? [] : [look.strong(words.inputs)]),
    ...draft.inputs.map(({ name, about }) => row(`{${everySign(name)}}`, about)),
    ...(draft.result === null ? [] : [row(`${words.result}:`, draft.result)]),
    ...(draft.check === null ? [] : [row(`${words.check}:`, draft.check)]),
    ...(asked.length === 0 ? [] : [look.strong(words.questions), ...asked]),
    ...(like === null ? [look.quiet(wrapped(words.notLooked, look.width))] : []),
    ...(like !== null && gaps.includes("like")
      ? [look.warn(wrapped(`! ${words.like(like.join(", "))}`, look.width))]
      : []),
    ...(gaps.length === 0 ? [] : [look.warn(`${words.missing}:`)]),
    ...gaps.map((gap) => wrapped(`  ${words.gaps[gap]}`, look.width)),
    ...privateLines,
    ...(faults.length === 0 ? [] : [look.warn(words.faulty)]),
    ...faults.map((fault) => wrapped(`  ${fault}`, look.width)),
  ].join("\n");
}
