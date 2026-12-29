/**
 * The interface for screen readers and for terminals that can only write lines (plan H13): no art, no boxes, nothing is drawn again. Each
 * thing is said once, when it is finished, and each state is a word. The terminal itself edits the line that is typed.
 */
import type { Readable } from "node:stream";
import type { AskedWords } from "@harness/tools";
import type { Row } from "../art/card.ts";
import type { Language } from "../history/language.ts";
import { choiceOf } from "../show/asked.ts";
import { spoken } from "../show/spoken.ts";
import { blockLines, changesLines, cutText, noteLines, ownLine } from "./blocks.ts";
import type { Front, SeenDesk } from "./desk.ts";
import { answersOf, hasPriceIn, vitalsOf } from "./first.ts";
import { LinesIn } from "./lines-in.ts";
import { recordIn, type Said, type Shown } from "./question.ts";
import { asSigns, onlyColors } from "./signs.ts";
import { budgetLine, headLine } from "./strip.ts";
import { plainOf, type Theme, themeOf } from "./theme.ts";
import { type Block, type View, WAITS_FOR_MODEL } from "./view.ts";

export interface PlainOptions {
  readonly stdin: Readable;
  readonly write: (text: string) => void;
  readonly view: View;
  /** For a screen reader: also words in the place of signs, and a line when the model begins to think or to write and when it has ended. */
  readonly isReader?: boolean;
  readonly onLeave: () => void;
}

/** Things that happen together are said together, so that a call that is over at once is one line. */
const GATHER_MS = 100;
/** A question has to be there so long before a word answers it. */
const SETTLE_MS = 700;
const TWICE_MS = 5_000;
/** The terminal breaks the lines. Whoever listens hears whole sentences. */
const WHOLE = 100_000;

const YES = /^(?:yes|ναι)$/i;
const NO = /^(?:no|όχι|οχι)$/i;
const ALWAYS = /^(?:always|πάντα|παντα)$/iu;
const CLOSER = /^(?:closer|κοντά|κοντα)$/i;
/** No answer to a question of the model. */
const NONE = /^(?:none|καμία|καμια)$/i;

/** How the lines of the interface itself begin. When the model begins one like this, it is said whose words they are. */
const OWN =
  /^\s*(?:you|runs|done|failed|passed|not known|look at this|changed|result|error|note|now|waits|question|command|type yes|the question|it stops|ctrl)\b/i;

/** The words for the signs of the screen. */
const WORDS: Partial<Record<Block["kind"], Readonly<Record<string, string>>>> = {
  person: { "❯": "you: " },
  call: { "…": "runs: ", "✓": "done: ", "✗": "failed: ", "?": "" },
  check: { "✓": "passed: ", "✗": "failed: ", "?": "not known: " },
  receipt: { "✓": "passed: ", "✗": "failed: ", "?": "not known: ", "!": "look at this: " },
  note: { "·": "", "✓": "", "✗": "error: ", "!": "note: " },
  output: { "✓": "done: ", "✗": "failed: " },
  changes: { "±": "changed: ", "▸": "", "▾": "", "·": "" },
};

/** What goes on, for whoever sees no picture of it. */
const STATES = {
  en: {
    thinks: "The model thinks.",
    writes: "The model writes.",
    ended: "It has ended, and it is your turn.",
  },
  el: {
    thinks: "Το μοντέλο σκέφτεται.",
    writes: "Το μοντέλο γράφει.",
    ended: "Τελείωσε, και είναι η σειρά σου.",
  },
} as const satisfies Record<Language, unknown>;

interface Open {
  readonly shown: Shown;
  readonly since: number;
  /** The next line may begin with something from before the question. */
  mayBeHalf: boolean;
  readonly end: (yes: Said) => void;
}

export class Plain implements Front {
  readonly #options: PlainOptions;
  readonly #lines: LinesIn;
  readonly #theme: Theme = themeOf({ width: WHOLE, colors: "none" });
  #desk: SeenDesk | null = null;
  #question: Open | null = null;
  /** The question of the model that was said last, and the last one that was answered here. */
  #asksSaid: AskedWords | null = null;
  #answered: AskedWords | null = null;
  #asked: Promise<unknown> = Promise.resolve();
  /** How much of each block was said: letters of a text, or the change that was said last. */
  readonly #said = new WeakMap<Block, number>();
  /** The changes of this task as they were said last. */
  #changesSaid = "";
  /** The commands of the person whose end was said. */
  readonly #ended = new WeakSet<Block>();
  /** The name before the lines of the helper into which the person looks. Empty for the task itself. */
  #whose = "";
  readonly #waiting = new Set<string>();
  #hasFirst = false;
  /** The turn of which was said that the model thinks. */
  #thoughtAt = 0;
  #wasWorking = false;
  /** The last answer to what works and what waits. */
  #now = "";
  /** What was understood of a recording and waits for the word of the person. */
  #heard: string | null = null;
  #speechSaid: string | null = null;
  #isRunning = false;
  #timer: NodeJS.Timeout | null = null;
  #saidLeave = 0;

  constructor(options: PlainOptions) {
    this.#options = options;
    this.#lines = new LinesIn(
      options.stdin,
      (text) => this.#typed(text),
      () => options.onLeave(),
    );
    options.view.onChange = () => this.changed();
  }

  attach(desk: SeenDesk): void {
    this.#desk = desk;
  }

  start(): void {
    this.#isRunning = true;
    this.#lines.start();
    this.changed();
  }

  stop(): void {
    if (!this.#isRunning) return;
    this.#tell();
    this.#isRunning = false;
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#question?.end(null);
    this.#lines.stop();
  }

  look(): Theme {
    return this.#theme;
  }

  ask = (shown: Shown, signal: AbortSignal): Promise<Said> => {
    const mine = this.#asked.then(() => this.#askNow(shown, signal));
    this.#asked = mine;
    return mine;
  };

  async #askNow(shown: Shown, signal: AbortSignal): Promise<Said> {
    if (signal.aborted || !this.#isRunning) return null;
    const half = await this.#lines.withdraw();
    if (signal.aborted || !this.#isRunning) return null;
    this.#tell();
    if (half) this.#line(`note: not sent, because a question came: ${asSigns(half)}`);
    this.#sayQuestion(shown, false);
    return new Promise((done) => {
      const end = (yes: Said) => {
        this.#question = null;
        signal.removeEventListener("abort", isOver);
        done(yes);
        this.#offerHeard();
      };
      const isOver = () => {
        this.#line("The question is over, it needs no answer any more.");
        end(null);
      };
      signal.addEventListener("abort", isOver, { once: true });
      // A yes on its way may also be the one for the words that were heard.
      const mayBeHalf = half === null || this.#heard !== null;
      this.#question = { shown, since: Date.now(), mayBeHalf, end };
    });
  }

  #sayQuestion({ rows, change, others = [], text, title, always }: Shown, isClose: boolean): void {
    this.#line("");
    this.#line(`Question: ${title ?? "may this happen once?"}`);
    // Letter by letter, also for the ear: it is what a yes allows.
    const now = Date.now();
    const say = (row: Row) => this.#line(`${row.name}: ${row.text.replaceAll("\n", "\n  ")}`);
    rows(now, false).forEach(say);
    const lines =
      change !== null
        ? changesLines([change, ...others], this.#theme, () => true).map((line) =>
            inWords(line, "changes"),
          )
        : (text?.split("\n") ?? []);
    for (const line of lines) this.#line(line);
    // The record is long and written for programs, so what would change is heard before it.
    if (isClose) recordIn(rows, now).forEach(say);
    const answers = always === undefined ? "yes, no or closer" : "yes, no, always or closer";
    this.#line(`Type ${answers}, and Enter. Other words go to the task.`);
  }

  putBack(text: string): void {
    // The terminal edits the line, so nobody can write into it.
    this.#line(`note: not sent: ${text.split("\n").map(asSigns).join("\n  ")}`);
  }

  /**
   * They cannot go into the line, so the person hears them and says whether they are sent. While a question waits they are not offered, because
   * the same word would allow what it asks: it is said again, and the words come after its answer.
   */
  takeWords(text: string): void {
    this.#heard = text;
    const question = this.#question;
    if (question === null) {
      this.#offerHeard();
      return;
    }
    this.#line(
      "note: what you said is understood, and it waits until this question has its answer.",
    );
    question.mayBeHalf = true;
    this.#sayQuestion(question.shown, false);
  }

  #offerHeard(): void {
    if (this.#heard === null) return;
    this.#line(`heard: ${asSigns(this.#heard)}`);
    this.#line("Type yes and Enter to send it. Anything else drops it.");
  }

  toggleChanges(path: string | null): void {
    const files = this.#options.view.files.filter((file) => path === null || file.path === path);
    if (files.length === 0) return;
    for (const line of changesLines(files, this.#theme, () => true))
      this.#line(inWords(line, "changes"));
  }

  leave(): void {
    this.#options.onLeave();
  }

  /** Ctrl-C. The terminal makes a signal of it. */
  interrupt(): void {
    if (this.#desk?.speech?.drop() === true) return;
    const what = this.#desk?.stop() ?? "nothing";
    if (what === "stops") {
      // The task may end before the second one comes, and the word that is given here still counts then.
      this.#saidLeave = Date.now();
      this.#line("It stops. Ctrl-C again leaves.");
      return;
    }
    if (what === "leave" || Date.now() - this.#saidLeave < TWICE_MS) {
      this.#options.onLeave();
      return;
    }
    this.#saidLeave = Date.now();
    this.#question?.end(null);
    this.#line("Ctrl-C again leaves.");
  }

  changed(): void {
    if (!this.#isRunning || this.#timer !== null) return;
    this.#timer = setTimeout(() => {
      this.#timer = null;
      this.#tell();
    }, GATHER_MS);
  }

  #typed(text: string): void {
    const question = this.#question;
    if (question !== null && this.#isAnswer(question, text.trim())) return;
    const desk = this.#desk;
    if (desk === null) return;
    if (this.#isForSpeech(desk, text.trim().normalize("NFC"))) return;
    if (question === null && this.#isOwnAnswer(desk, text)) return;
    if (text.trim() === "") this.#where(desk);
    else void desk.submit(text);
  }

  /** Enter ends a recording and the word no drops it. Only the word yes sends what was understood. */
  #isForSpeech(desk: SeenDesk, said: string): boolean {
    if (desk.speech?.now?.phase === "listens" && (said === "" || NO.test(said))) {
      if (said === "") void desk.speech.press();
      else desk.speech.drop();
      return true;
    }
    const heard = this.#heard;
    if (heard === null || this.#question !== null) return false;
    this.#heard = null;
    if (YES.test(said)) void desk.submit(heard);
    else if (said === "" || NO.test(said)) this.#line("It is dropped.");
    else return false;
    return true;
  }

  #tellSpeech(phase: string | null): void {
    if (phase === this.#speechSaid) return;
    this.#speechSaid = phase;
    if (phase === "listens")
      this.#line("It listens. Enter ends it, and the word no drops it. At most two minutes.");
    if (phase === "understands") this.#line("It understands what you have said.");
  }

  /** The answer to a question of the model: a number of its list, own words, or that there is none. A command stays a command. */
  #isOwnAnswer(desk: SeenDesk, text: string): boolean {
    const { asks } = this.#options.view;
    const said = text.trim().normalize("NFC");
    if (asks === null || asks !== this.#asksSaid || asks === this.#answered) return false;
    if (said === "" || /^[/!]/u.test(said)) return false;
    this.#answered = asks;
    void desk.answerAsked(NONE.test(said) ? null : choiceOf(asks, said)).then((hasArrived) => {
      if (!hasArrived && this.#answered === asks) this.#answered = null;
    });
    return true;
  }

  #sayAsks(asks: AskedWords): void {
    this.#asksSaid = asks;
    const { question, choices } = asks;
    this.#line("");
    this.#line(`Question of the model: ${asSigns(question).replaceAll("\n", "\n  ")}`);
    for (const [at, choice] of choices.entries())
      this.#line(`choice ${at + 1}: ${asSigns(choice)}`);
    const numbers = choices.length === 0 ? "your answer" : "a number or your own words";
    this.#line(`Type ${numbers}, and Enter. The word none gives no answer.`);
  }

  #isAnswer(question: Open, word: string): boolean {
    const { shown, since, mayBeHalf, end } = question;
    question.mayBeHalf = false;
    // Some keyboards send a letter and its accent as two signs.
    const said = word.normalize("NFC");
    const isYes = YES.test(said);
    const isAlways = shown.always !== undefined && ALWAYS.test(said);
    if (CLOSER.test(said)) this.#sayQuestion(shown, true);
    else if (!isYes && !isAlways && !NO.test(said)) return false;
    else if (mayBeHalf || Date.now() - since < SETTLE_MS)
      this.#line(
        "note: that may have been typed before the question. Listen to it, and answer once more.",
      );
    else end(isAlways ? "always" : isYes);
    return true;
  }

  /** Where it stands, for whoever asks with Enter alone. */
  #where(desk: SeenDesk): void {
    const { view } = this.#options;
    if (desk.place !== null) this.#own(headLine(desk.place, this.#theme));
    const { activity, spent, context } = view;
    const isAsked = this.#question !== null || (view.asks !== null && view.asks !== this.#answered);
    const waits = isAsked ? ", and a question waits for you" : "";
    const works = activity || (desk.task?.known === null ? "begins" : "finishes its record");
    this.#line(`now: ${desk.task === null ? "nothing works" : works}${waits}`);
    if (view.runId === null) return;
    const hasPrice = hasPriceIn(desk);
    const elapsedMs = view.elapsedMs(Date.now());
    this.#own(budgetLine({ spent, caps: desk.caps, elapsedMs, hasPrice, context }, this.#theme));
  }

  /** Says what is new. */
  #tell(): void {
    this.#tellFirst();
    const { view } = this.#options;
    for (const block of view.blocks) this.#tellBlock(block, view);
    this.#tellThinking(view);
    this.#tellInside();
    this.#tellEnd(view);
    this.#tellSpeech(this.#desk?.speech?.now?.phase ?? null);
    if (view.asks !== null && view.asks !== this.#asksSaid) this.#sayAsks(view.asks);
    for (const { id, text, kind } of view.waiting) {
      if (this.#waiting.has(id)) continue;
      this.#waiting.add(id);
      const when = kind === "steer" ? "read after this step" : "begun after this task";
      this.#line(`waits, ${when}: ${text.split("\n").map(asSigns).join("\n  ")}`);
    }
  }

  /** That it thinks is said once for each turn, and only when it takes a moment. */
  #tellThinking({ activity, spent }: View): void {
    if (activity !== WAITS_FOR_MODEL || spent.turns === this.#thoughtAt) return;
    this.#thoughtAt = spent.turns;
    this.#state("thinks");
  }

  /** That it is over is said behind the result, which comes a moment after the last event of the run. */
  #tellEnd({ isWorking }: View): void {
    if (isWorking && !this.#wasWorking) {
      this.#wasWorking = true;
      this.#changesSaid = "";
    } else if (!isWorking && this.#wasWorking && this.#desk?.task === null) {
      this.#wasWorking = false;
      // The next task counts its turns from the beginning.
      this.#thoughtAt = 0;
      this.#state("ended");
    }
  }

  #state(state: keyof (typeof STATES)["en"]): void {
    if (this.#options.isReader === true) this.#line(STATES[this.#options.view.language][state]);
  }

  #tellInside(): void {
    const { inside } = this.#options.view;
    if (inside === null) return;
    this.#whose = `${inside.name}: `;
    for (const block of inside.view.blocks) this.#tellBlock(block, inside.view);
    this.#whose = "";
  }

  #tellFirst(): void {
    const desk = this.#desk;
    const facts = desk?.facts ?? null;
    if (desk === null || facts === null || facts.kernel === "asking") return;
    const answers = answersOf(facts, Date.now());
    const now = answers.find(({ name }) => name === "now")?.text ?? "";
    const isNew = now !== this.#now && desk.task === null;
    if (isNew) this.#now = now;
    if (this.#hasFirst) {
      // Something that works or waits elsewhere is another one now.
      if (isNew) this.#own(`now: ${now}`);
      return;
    }
    this.#hasFirst = true;
    if (desk.place !== null) this.#own(headLine(desk.place, this.#theme));
    for (const { name, text } of [...vitalsOf(facts), ...answers])
      this.#own(`${name}: ${text.replace(/^[✓✗] /u, "")}`);
    this.#line("Type what you want, and Enter. /help says more. Ctrl-C twice leaves.");
  }

  #tellBlock(block: Block, view: View): void {
    if (block.kind === "text") {
      this.#tellText(block);
      return;
    }
    if (block.kind === "output") {
      this.#tellOutput(block);
      return;
    }
    // What was changed is said once, when the task is over.
    if (block.kind === "changes" && view.isWorking) return;
    if (this.#said.get(block) === block.rev) return;
    this.#said.set(block, block.rev);
    if (block.kind === "page") {
      this.#line(`${block.title}:\n${plainOf(onlyColors(block.text)).trimEnd()}`);
      return;
    }
    const lines = blockLines(block, this.#theme, () => false);
    // The changes are looked at again when the record of the run is finished, and the same ones are said once.
    if (block.kind === "changes") {
      const whole = lines.join("\n");
      if (this.#changesSaid === whole) return;
      this.#changesSaid = whole;
    }
    for (const [at, line] of lines.entries()) {
      const isResult = block.kind === "receipt" && at === 0;
      const words = isResult ? line.replace(/^[✓✗] /u, "result: ") : inWords(line, block.kind);
      // What the person has typed and what a call does stand there letter by letter.
      if (block.kind === "person") this.#line(words);
      else if (block.kind === "call") this.#line(this.#reads(words, endOfCall));
      else this.#own(block.kind === "changes" ? this.#reads(words, countsInWords) : words);
    }
  }

  /** The lines of a command as they come, and at the end how it ended. */
  #tellOutput(block: Extract<Block, { kind: "output" }>): void {
    const { text, cut, head, tone } = block;
    const said = this.#said.get(block) ?? 0;
    const end = cut + text.length;
    if (cut > said) this.#own(`  ⋯ ${cutText(cut)}`);
    if (end > said) {
      const lines = text
        .slice(Math.max(0, said - cut))
        .replace(/\n$/, "")
        .split("\n");
      for (const line of lines) this.#line(`  ${ownLine(line)}`.trimEnd());
      this.#said.set(block, end);
    }
    if (head === null || this.#ended.has(block)) return;
    this.#ended.add(block);
    for (const line of noteLines(head, tone, this.#theme)) this.#own(inWords(line, "output"));
  }

  /** Whole lines, as they come. */
  #tellText(block: Extract<Block, { kind: "text" }>): void {
    const { text, isOpen } = block;
    if (!this.#said.has(block) && text.trim() !== "") {
      this.#said.set(block, 0);
      this.#state("writes");
    }
    const from = this.#said.get(block) ?? 0;
    const to = isOpen ? text.lastIndexOf("\n") + 1 : text.length;
    if (to <= from) return;
    this.#said.set(block, to);
    const lines = text.slice(from, to).replace(/\n$/, "").split("\n").map(asSigns);
    for (const [at, line] of lines.entries()) {
      const isFirst = from === 0 && at === 0;
      this.#line(isFirst || OWN.test(line) ? `agent: ${line.trimStart()}` : `  ${line}`.trimEnd());
    }
  }

  /** A line of the interface itself, as whoever listens should hear it. */
  #own(line: string): void {
    this.#line(this.#reads(line, spoken));
  }

  #reads(line: string, how: (line: string) => string): string {
    return this.#options.isReader === true ? how(line) : line;
  }

  #line(text: string): void {
    if (this.#isRunning) this.#options.write(`${this.#whose}${text}\n`);
  }
}

function inWords(line: string, kind: Block["kind"]): string {
  const [, before = "", sign = "", rest = ""] = /^(\s*)(\S) (.*)$/su.exec(line) ?? [];
  const word = WORDS[kind]?.[sign];
  return word === undefined ? line : `${before}${word}${rest}`;
}

/** What became of a call stands behind the last point of its line. */
const endOfCall = (line: string): string =>
  line.replace(
    / · (not known how it ended|ERR_\w+|[\d.]+ (?:s|min|h)(?: \d+ (?:s|min))?)$/u,
    ", $1",
  );

/** `+3 −1` as words. */
const countsInWords = (line: string): string =>
  line.replace(/,? \+(\d+)(?= |$)/gu, ", $1 more").replace(/,? −(\d+)(?= |$)/gu, ", $1 fewer");
