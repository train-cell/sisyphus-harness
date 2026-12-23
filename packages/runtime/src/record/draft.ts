/**
 * The draft of a skill, as the person sees and edits it (plan §9.2). Everything in it comes from the events or from the
 * person. What the events do not say is a question and never a guess.
 */
import { RuntimeError } from "../errors.ts";
import type { Language, Recording } from "./events.ts";
import { fieldIn, PHRASES, type Phrases } from "./phrases.ts";
import { fieldName } from "./protect.ts";
import { type Action, type Did, oneRound, type Rounds, whatWasDone } from "./steps.ts";
import { label, plain } from "./words.ts";

export interface Step {
  readonly id: string;
  /** One sentence. `{name}` stands for an input. */
  readonly text: string;
  /** The field into which something is typed, as long as nobody has said what. */
  readonly field: string | null;
  /** Only the person can do it. */
  readonly by_person: boolean;
}

export interface Input {
  readonly name: string;
  readonly about: string;
}

export type Doubt =
  | "typed"
  | "withheld"
  | "unnamed"
  | "times"
  | "undone"
  | "rounds"
  | "varies"
  | "number"
  | "cut"
  | "result"
  | "purpose";

export interface Question {
  readonly id: string;
  readonly about: Doubt;
  /** The step that it is about, or null when it is about the whole. */
  readonly step: string | null;
  readonly text: string;
}

export interface Draft {
  readonly recording_id: string;
  readonly language: Language;
  /** What it is for, in the words of the person. */
  readonly title: string | null;
  readonly name: string | null;
  /** Phrases of a request that call for it. */
  readonly triggers: readonly string[];
  readonly apps: readonly string[];
  readonly steps: readonly Step[];
  readonly inputs: readonly Input[];
  readonly result: string | null;
  readonly check: string | null;
  readonly questions: readonly Question[];
  /** The skill that was shown before and gets a new version, or null for one of its own. */
  readonly replaces: string | null;
  /** Skills for something like this of which the person has said that a new one is needed all the same. */
  readonly beside: readonly string[];
}

/** Steps that something connects: a file or a value that goes from one application to the other. */
export interface Part {
  readonly number: number;
  readonly apps: readonly string[];
  readonly actions: number;
}

/** What the events of a recording say. */
export interface Studied {
  readonly recording: Recording;
  readonly isEmpty: boolean;
  readonly parts: readonly Part[];
  readonly actions: readonly { readonly action: Action; readonly part: number }[];
  readonly inputs: readonly { readonly name: string; readonly field: string }[];
  readonly after: { readonly app: string; readonly appId: string; readonly window: string } | null;
  readonly hasStrayUndo: boolean;
}

export function studied(recording: Recording): Studied {
  const { actions, after, hasStrayUndo } = whatWasDone(recording.events);
  const { inputs, named } = inputsOf(recording);
  const all = actions.map((action) => withInputs(action, named));
  const { parts, partOf } = partsOf(all);
  return {
    recording,
    isEmpty: all.every(({ did }) => did.type === "withheld"),
    parts,
    actions: all.map((action, index) => ({ action, part: partOf[index] ?? 1 })),
    inputs,
    after: after === null ? null : { ...after, window: named(after.window) },
    hasStrayUndo,
  };
}

/** The draft of the chosen parts. Two or more of them together are one workflow, because the person says so. */
export function draftOf(from: Studied, chosen: readonly number[] | "all"): Draft {
  const { parts } = from;
  if (from.isEmpty) {
    throw new RuntimeError("ERR_RECORD_EMPTY", "nothing was shown, so there is nothing to learn");
  }
  const wanted = new Set(chosen === "all" ? parts.map((part) => part.number) : chosen);
  const isKnown = [...wanted].every((number) => parts.some((part) => part.number === number));
  if (wanted.size === 0 || !isKnown || (chosen !== "all" && chosen.length !== wanted.size)) {
    throw new RuntimeError("ERR_RECORD_PART", `the recording has the parts 1 to ${parts.length}`);
  }
  const mine = from.actions.filter(({ part }) => wanted.has(part)).map(({ action }) => action);
  const { actions, rounds } = oneRound(mine);
  const { title } = from.recording.header;
  // The title was said for the whole recording. Which one of several workflows it means is not known.
  return new Writer(from, actions, rounds).draft(wanted.size === parts.length ? title : null);
}

/** Writes the sentences and asks what is unclear. */
class Writer {
  readonly #from: Studied;
  readonly #t: Phrases;
  readonly #language: Language;
  readonly #actions: readonly Action[];
  readonly #rounds: readonly Rounds[];
  readonly #steps: Step[] = [];
  readonly #questions: Question[] = [];
  /** Numbers that were asked about already. */
  readonly #numbers = new Set<string>();

  constructor(from: Studied, actions: readonly Action[], rounds: readonly Rounds[]) {
    this.#from = from;
    this.#language = from.recording.header.language;
    this.#t = PHRASES[this.#language];
    this.#actions = actions;
    this.#rounds = rounds;
  }

  draft(title: string | null): Draft {
    const { recording, inputs, hasStrayUndo } = this.#from;
    const t = this.#t;
    const numberOf = this.#writeSteps();
    for (const { first, length, count } of this.#rounds) {
      const from = numberOf[first] ?? 1;
      const last = numberOf[first + length - 1] ?? from;
      this.#ask("rounds", `s${from}`, t.ask.rounds(from, last, count));
    }
    if (hasStrayUndo) this.#ask("undone", null, t.ask.strayUndo);
    if (!recording.isWhole) this.#ask("cut", null, t.ask.cut);
    const result = this.#result();
    if (result === null) this.#ask("result", null, t.ask.result);
    const purpose = titled(title);
    if (purpose.name === null) this.#ask("purpose", null, t.ask.purpose);
    const apps = this.#actions.map((action) => action.app).filter((app) => app !== "");
    return withUsedInputs({
      recording_id: recording.header.recording_id,
      language: this.#language,
      ...purpose,
      apps: [...new Set(apps)],
      steps: this.#steps,
      inputs: inputs.map(({ name, field }) => ({
        name,
        about: t.input(fieldIn(this.#language, field)),
      })),
      result,
      check: result === null ? null : t.look(result),
      questions: this.#inOrder(),
      replaces: null,
      beside: [],
    });
  }

  /** Gives the number of the step of each action. */
  #writeSteps(): number[] {
    let app: string | null = null;
    let window = "";
    return this.#actions.map((action) => {
      const { did } = action;
      if (did.type !== "withheld" || did.isHere) {
        const quoted = action.window === "" ? null : this.#t.quote(action.window);
        if (action.appId !== app) {
          this.#step(this.#t.goTo(this.#t.quote(action.app), quoted));
          this.#askNumbers([action.window]);
        } else if (action.window !== window && quoted !== null) {
          this.#step(this.#t.goOn(quoted));
          this.#askNumbers([action.window]);
        }
        app = action.appId;
        window = action.window;
      }
      this.#write(action);
      return this.#steps.length;
    });
  }

  #write({ did, times, isUndone, varies }: Action): void {
    const t = this.#t;
    if (did.type === "withheld") {
      this.#step(t.byPerson, { by_person: true });
      this.#askHere("withheld", t.ask.withheld);
      return;
    }
    if (did.type === "text") {
      const field = fieldIn(this.#language, did.field);
      const input = this.#from.inputs.find((one) => one.field === did.field);
      if (input !== undefined) {
        this.#step(t.type(`{${input.name}}`, field));
      } else {
        this.#step(t.typeUnknown(field), { field: did.field });
        this.#askHere("typed", t.ask.typed(field));
      }
      return;
    }
    if (did.type === "file") {
      this.#step(t.files[did.action](`\`${did.path}\``, `\`${did.to ?? did.path}\``));
      if (varies) this.#askHere("varies", t.ask.varies);
      this.#askNumbers([did.path, did.to ?? ""]);
      return;
    }
    const isNamed = did.name !== "";
    const name = t.quote(did.name);
    const step = isNamed
      ? t.click(t.roles[did.role] ?? null, name)
      : t.clickUnnamed(t.unnamedRoles[did.role] ?? null);
    this.#step(times > 1 ? t.times(step, times) : step);
    if (!isNamed) this.#askHere("unnamed", t.ask.unnamed);
    else if (times > 1) this.#askHere("times", t.ask.times(name, times));
    if (isUndone) this.#askHere("undone", t.ask.undone);
    this.#askNumbers([did.name]);
  }

  /** What was there at the end. A recording that was cut off has no end. */
  #result(): string | null {
    const last = this.#actions.at(-1);
    const { recording, after } = this.#from;
    if (!recording.isWhole || last === undefined) return null;
    const t = this.#t;
    if (after !== null && after.appId === last.appId) {
      return t.windowShows(t.quote(after.app), t.quote(after.window));
    }
    if (last.did.type !== "file") return null;
    const { action, path, to } = last.did;
    // To open a file changes nothing that one could see later.
    if (action === "open") return null;
    if (action === "delete") return t.fileIsGone(`\`${path}\``);
    return t.fileIsThere(`\`${to ?? path}\``);
  }

  #step(text: string, more: Partial<Step> = {}): void {
    const id = `s${this.#steps.length + 1}`;
    this.#steps.push({ id, text, field: null, by_person: false, ...more });
  }

  #askHere(about: Doubt, text: string): void {
    this.#ask(about, `s${this.#steps.length}`, text);
  }

  #ask(about: Doubt, step: string | null, text: string): void {
    this.#questions.push({ id: "", about, step, text });
  }

  #askNumbers(names: readonly string[]): void {
    const found = names.flatMap((name) => name.match(NUMBER) ?? []);
    const news = [...new Set(found)].filter((number) => !this.#numbers.has(number));
    if (news.length === 0) return;
    for (const number of news) this.#numbers.add(number);
    const quoted = news.map((number) => this.#t.quote(number)).join(", ");
    this.#askHere("number", this.#t.ask.number(quoted));
  }

  /** In the order of the steps, and what is about the whole at the end. */
  #inOrder(): Question[] {
    const place = (step: string | null) =>
      step === null ? this.#steps.length : this.#steps.findIndex((one) => one.id === step);
    return this.#questions
      .toSorted((one, two) => place(one.step) - place(two.step))
      .map((question, index) => ({ ...question, id: `q${index + 1}` }));
  }
}

/** The names that come from what the person says that it is for. A title without a letter says nothing. */
export function titled(title: string | null): Pick<Draft, "title" | "name" | "triggers"> {
  const line = label(title ?? "");
  const name = slug(line);
  if (name === "") return { title: null, name: null, triggers: [] };
  return { title: line, name, triggers: [line.replace(/;/g, ",")] };
}

/** An input that no sentence names any more is none. */
export function withUsedInputs(draft: Draft): Draft {
  const text = [...draft.steps.map((step) => step.text), draft.result, draft.check].join("\n");
  const inputs = draft.inputs.filter(({ name }) => text.includes(`{${name}}`));
  return { ...draft, inputs };
}

/** A date, or a number that is long enough to be the number of something. */
export const NUMBER =
  /(?<![\p{L}\p{N}])(?:\d{4}-\d\d-\d\d|\d{1,2}[./]\d{1,2}[./]\d{2,4}|\d{3,})(?![\p{L}\p{N}])/gu;

/** A name in small letters with `join` between its words. */
export function slug(text: string, join = "-", longest = 60): string {
  const parts =
    text
      .normalize("NFC")
      .toLowerCase()
      .match(/[\p{L}\p{N}]+/gu) ?? [];
  const kept: string[] = [];
  for (const part of parts) {
    if ([...kept, part].join(join).length > longest) break;
    kept.push(part);
  }
  return kept.join(join);
}

/** The marked fields into which something was typed, and a way to put their names in the place of what was typed. */
function inputsOf({ header, events }: Recording) {
  const marked = new Set(header.inputs.map(fieldName));
  const inputs: { name: string; field: string }[] = [];
  const values: { value: string; name: string }[] = [];
  for (const event of events) {
    if (event.type !== "text" || !marked.has(fieldName(event.field))) continue;
    let input = inputs.find((one) => one.field === event.field);
    if (input === undefined) {
      input = { name: freeName(event.field, inputs), field: event.field };
      inputs.push(input);
    }
    if (event.value !== null && [...event.value].length > 1) {
      values.push({ value: event.value, name: input.name });
    }
  }
  // The longest one first, so that a value inside of another one takes nothing away from it.
  values.sort((one, two) => two.value.length - one.value.length);
  const patterns = values.map(({ value, name }) => ({ pattern: wholeWords(value), name }));
  const named = (text: string) =>
    patterns.reduce((now, { pattern, name }) => now.replace(pattern, () => `{${name}}`), text);
  return { inputs, named };
}

function freeName(field: string, taken: readonly { readonly name: string }[]): string {
  const base = slug(field.replace(/^[^\p{L}]+/u, ""), "_", 32) || "input";
  let name = base;
  for (let next = 2; taken.some((one) => one.name === name); next++) name = `${base}_${next}`;
  return name;
}

/** The text where it stands by itself and in no name of an input. */
export const wholeWords = (text: string): RegExp =>
  new RegExp(
    `(?<![\\p{L}\\p{N}]|\\{[^{}]*)${text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}]|[^{}]*\\})`,
    "gu",
  );

function withInputs(action: Action, named: (text: string) => string): Action {
  const { did } = action;
  const window = named(action.window);
  if (did.type === "click") return { ...action, window, did: { ...did, name: named(did.name) } };
  if (did.type !== "file") return { ...action, window };
  const to = did.to === undefined ? {} : { to: named(did.to) };
  return { ...action, window, did: { ...did, path: named(did.path), ...to } };
}

/** Which applications work on the same thing. Something withheld belongs to its window, or to what came before it. */
function partsOf(actions: readonly Action[]): { parts: Part[]; partOf: number[] } {
  const ids = [...new Set(actions.filter(isTold).map((action) => action.appId))];
  const texts = new Map(ids.map((id) => [id, textsOf(actions.filter((one) => one.appId === id))]));
  const group = new Map(ids.map((id) => [id, id]));
  for (const one of ids) {
    for (const two of ids) {
      if (group.get(one) === group.get(two) || !isConnected(texts.get(one), texts.get(two)))
        continue;
      const [stays, goes] = [group.get(one) ?? one, group.get(two) ?? two];
      for (const [id, now] of group) if (now === goes) group.set(id, stays);
    }
  }
  const order = [...new Set(ids.map((id) => group.get(id)))];
  const numberOf = (action: Action) => order.indexOf(group.get(action.appId)) + 1;
  let last = Math.max(1, ...actions.filter(isTold).slice(0, 1).map(numberOf));
  const partOf = actions.map((action) => {
    const isPlaced = action.did.type !== "withheld" || action.did.isHere;
    // Without a number when everything else in its application was taken back.
    if (isPlaced) last = numberOf(action) || last;
    return last;
  });
  const parts = order.map((_, index) => {
    const mine = actions.filter((action) => isTold(action) && numberOf(action) === index + 1);
    const apps = [...new Set(mine.map((action) => action.app))];
    return { number: index + 1, apps, actions: mine.length };
  });
  return { parts, partOf };
}

const isTold = ({ did }: Action): boolean => did.type !== "withheld";

interface Texts {
  readonly all: string;
  /** The names of files and of inputs. */
  readonly clues: readonly string[];
}

function textsOf(actions: readonly Action[]): Texts {
  const paths = actions.flatMap(({ did }) =>
    did.type === "file" ? [did.path, did.to ?? did.path] : [],
  );
  const names = actions.flatMap(({ did, window }) => [window, ...namesIn(did)]);
  const all = plain([...names, ...paths].join("\n"));
  const inputs = all.match(/\{[^{}]+\}/g) ?? [];
  const files = paths.map((path) => plain(path.split("/").at(-1) ?? "")).filter((name) => name);
  return { all, clues: [...inputs, ...files] };
}

const namesIn = (did: Did): string[] => (did.type === "click" ? [did.name] : []);

function isConnected(one: Texts | undefined, two: Texts | undefined): boolean {
  if (one === undefined || two === undefined) return false;
  const goesInto = (from: Texts, into: Texts) => from.clues.some((clue) => into.all.includes(clue));
  return goesInto(one, two) || goesInto(two, one);
}
