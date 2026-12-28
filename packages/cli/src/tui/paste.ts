/**
 * `/paste`: the picture in the clipboard goes with the next message. In a line that the program draws it stands as a mark, and goes when the mark goes.
 * What a run does with it stands in `work/attach.ts`.
 */
import { BRAND } from "@harness/protocol";
import { oneLine } from "@harness/tools";
import { UsageError } from "../errors.ts";
import { type Language, languageOf } from "../history/language.ts";
import { keepPasted, markOf, type Pasted, sentMarkOf } from "../work/pasted.ts";
import { pasteProgram, pictureFrom } from "./clipboard.ts";
import type { Desk } from "./desk.ts";

const WORDS = {
  en: {
    takes: "/paste takes nothing, or the word none, which takes the pictures away again",
    unseen: (model: string) =>
      `${model} gets no pictures. When it can see, say what one costs there at most: ${BRAND.command} models add PROVIDER MODEL --picture TOKENS`,
    far: "you are here over ssh, and the clipboard is the one of the other computer. Copy the file into the project, and @FILE names it",
    noProgram:
      "nothing here can read a picture out of the clipboard: on Linux wl-paste (wl-clipboard) or xclip has to be installed by you. @FILE names a picture of the project",
    none: "there is no picture in the clipboard",
    failed: (why: string) => `the clipboard could not be read: ${why}`,
    waits: (mark: string) => `${mark} goes with your next message. /paste none takes it away`,
    gone: "no picture goes with your next message",
  },
  el: {
    takes: "Το /paste δεν παίρνει τίποτα, ή τη λέξη none, που αφαιρεί ξανά τις εικόνες",
    unseen: (model: string) =>
      `το ${model} δεν παίρνει εικόνες. Αν βλέπει, πες πόσο κοστίζει εκεί το πολύ μία: ${BRAND.command} models add ΠΑΡΟΧΟΣ ΜΟΝΤΕΛΟ --picture TOKENS`,
    far: "είσαι εδώ μέσω ssh, και το πρόχειρο είναι του άλλου υπολογιστή. Αντίγραψε το αρχείο στο έργο, και το @ΑΡΧΕΙΟ το ονομάζει",
    noProgram:
      "τίποτα εδώ δεν μπορεί να διαβάσει εικόνα από το πρόχειρο: σε Linux το wl-paste (wl-clipboard) ή το xclip το εγκαθιστάς εσύ. Το @ΑΡΧΕΙΟ ονομάζει μια εικόνα του έργου",
    none: "δεν υπάρχει εικόνα στο πρόχειρο",
    failed: (why: string) => `το πρόχειρο δεν διαβάστηκε: ${why}`,
    waits: (mark: string) =>
      `${mark} πηγαίνει με το επόμενο μήνυμά σου. Το /paste none την αφαιρεί`,
    gone: "καμία εικόνα δεν πηγαίνει με το επόμενο μήνυμά σου",
  },
} as const satisfies Record<Language, unknown>;

/** The pictures of one screen: what stands in the line for each, and what goes out in its place. */
export class Pictures {
  readonly #sent = new Map<string, string>();
  /** The ones that no line shows, so they go with whatever is said next. */
  #waiting: string[] = [];
  #count = 0;

  add(picture: Pasted, isInLine: boolean): string {
    this.#count += 1;
    const mark = markOf(this.#count, picture);
    this.#sent.set(mark, sentMarkOf(this.#count, picture));
    if (!isInLine) this.#waiting.push(mark);
    return mark;
  }

  drop(): void {
    this.#waiting = [];
  }

  /** The words as they go out. A picture whose mark is not in them stays behind. */
  into(text: string): string {
    const whole = [text, ...this.#waiting.splice(0)].join(" ");
    let words = whole;
    for (const [mark, sent] of this.#sent) words = words.replaceAll(mark, sent);
    return words;
  }
}

export async function paste(desk: Desk, typed: readonly string[]): Promise<void> {
  const { env, front, pictures } = desk;
  const words = WORDS[languageOf(env)];
  if (typed.length === 1 && typed[0] === "none") {
    pictures.drop();
    return desk.say(words.gone);
  }
  if (typed.length > 0) throw new UsageError(words.takes);
  const model = desk.facts?.model?.info;
  if (model !== undefined && model.mostTokensPerPicture === undefined)
    return desk.say(words.unseen(oneLine(model.id, 80)));
  if (env.SSH_CONNECTION || env.SSH_TTY) return desk.say(words.far);
  const program = pasteProgram(env);
  if (program === null) return desk.say(words.noProgram);
  await desk.command(async (stop) => {
    const found = await pictureFrom(program, env);
    if (stop.aborted) return;
    if (found.kind === "none") return desk.say(words.none);
    if (found.kind === "failed") return desk.say(words.failed(found.why));
    const kept = await keepPasted(desk.kernel.appHome, found.bytes, stop);
    const mark = pictures.add(kept, front.takePicture !== undefined);
    if (front.takePicture === undefined) desk.say(words.waits(mark));
    else front.takePicture(mark);
  });
}
