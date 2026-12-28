/** `/style`: the form of the answers, for this conversation or as the standard. What it says to the model stands in `work/style.ts`. */
import { UsageError } from "../errors.ts";
import { type Language, languageOf } from "../history/language.ts";
import {
  type ChosenStyle,
  chosenStyle,
  keepStyle,
  NO_STYLE,
  readStyle,
  STYLES_FOLDER,
  stylesOf,
} from "../work/style.ts";
import type { Desk } from "./desk.ts";

const WORDS = {
  en: {
    takes: "/style takes one name, and --standard when it is for every conversation",
    here: (name: string) =>
      name === NO_STYLE
        ? "the answers here have no style from the next task on"
        : `the answers here have the style ${name} from the next task on`,
    standard: (name: string) =>
      name === NO_STYLE
        ? "there is no standard style any more"
        : `the standard style is ${name}, for every conversation without its own`,
    stays: (name: string) => `This conversation keeps its own: ${name}`,
    again: "The server reads the whole conversation again.",
    now: "now",
    built: {
      short: "at most five lines, the result first",
      explaining: "the result, and then why: what was looked at, decided and rejected",
      teaching: "in small steps, with an example out of your project and something to try",
      none: "as the program has it: short and plain",
    },
    choose: `/style NAME chooses one for this conversation, /style NAME --standard for every one. Your own are texts in ${STYLES_FOLDER}, such as letter.md`,
  },
  el: {
    takes: "Το /style παίρνει ένα όνομα, και --standard όταν είναι για κάθε συνομιλία",
    here: (name: string) =>
      name === NO_STYLE
        ? "οι απαντήσεις εδώ δεν έχουν ύφος από την επόμενη εργασία"
        : `οι απαντήσεις εδώ έχουν το ύφος ${name} από την επόμενη εργασία`,
    standard: (name: string) =>
      name === NO_STYLE
        ? "δεν υπάρχει πια βασικό ύφος"
        : `το βασικό ύφος είναι ${name}, για κάθε συνομιλία που δεν έχει δικό της`,
    stays: (name: string) => `Αυτή η συνομιλία κρατά το δικό της: ${name}`,
    again: "Ο server διαβάζει ξανά όλη τη συνομιλία.",
    now: "τώρα",
    built: {
      short: "το πολύ πέντε γραμμές, πρώτα το αποτέλεσμα",
      explaining: "το αποτέλεσμα, και μετά το γιατί: τι κοιτάχτηκε, τι αποφασίστηκε, τι όχι",
      teaching: "με μικρά βήματα, ένα παράδειγμα από το έργο σου και κάτι να δοκιμάσεις",
      none: "όπως το έχει το πρόγραμμα: σύντομα και απλά",
    },
    choose: `Το /style ΟΝΟΜΑ διαλέγει ένα για αυτή τη συνομιλία, το /style ΟΝΟΜΑ --standard για όλες. Τα δικά σου είναι κείμενα στο ${STYLES_FOLDER}, όπως το letter.md`,
  },
} as const satisfies Record<Language, unknown>;

/** The style that counts for the conversation on the screen, also before it has begun. */
export async function styleNow({ choices, kernel, sessionId }: Desk): Promise<ChosenStyle> {
  return choices.style === null
    ? chosenStyle(kernel.appHome, sessionId)
    : { name: choices.style, isOwn: true };
}

export async function style(desk: Desk, typed: readonly string[]): Promise<void> {
  const words = WORDS[languageOf(desk.env)];
  const isStandard = typed.includes("--standard");
  const [name, ...more] = typed.filter((word) => word !== "--standard");
  if (more.length > 0 || name?.startsWith("-") || (isStandard && name === undefined))
    throw new UsageError(words.takes);
  const { appHome } = desk.kernel;
  if (name === undefined) return desk.view.page("style", await listText(desk));
  await readStyle(appHome, name);
  const before = await styleNow(desk);
  if (isStandard) {
    await keepStyle(appHome, null, name);
    desk.view.note(words.standard(name));
    if (before.isOwn) return desk.view.note(words.stays(before.name));
  } else {
    if (desk.sessionId === null) desk.choices.style = name;
    else await keepStyle(appHome, desk.sessionId, name);
    desk.view.note(words.here(name));
  }
  // It stands at the front of each request, so whatever the server has read already it reads again (plan §7.3).
  if (desk.view.runId !== null && before.name !== name) desk.view.note(words.again);
}

async function listText(desk: Desk): Promise<string> {
  const words = WORDS[languageOf(desk.env)];
  const look = desk.front.look();
  const now = (await styleNow(desk)).name;
  const row = (name: string, says: string) =>
    `${look.strong(name)}${name === now ? ` (${words.now})` : ""}  ${says}`;
  const own = await stylesOf(desk.kernel.appHome);
  return [
    ...Object.entries(words.built).map(([name, says]) => row(name, says)),
    ...own.map(({ name, says, isBad }) => (isBad ? `✗ ${name}  ${says}` : row(name, says))),
    "",
    words.choose,
  ].join("\n");
}
