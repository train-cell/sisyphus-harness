/**
 * Finds what may be the name of a person in a text. Nobody can know every name, so it goes by the form: a word with a
 * capital letter where a sentence has none, unless it is a well-known name of a program or a language. That is strict. A
 * lesson that is lost can be taught again, and a name that got into a rule goes into every prompt.
 *
 * What it cannot see: a name with small letters that is on no list here, and a name as the first word of a sentence.
 */
import { WordList } from "./lexicon.ts";
import { isGreek, plain } from "./words.ts";

/** Words with one capital letter that are no person. A name with a digit or a second capital letter needs no entry. */
const KNOWN = new WordList(
  `react native vue angular svelte next nuxt node deno bun vite webpack rollup babel express django flask rails spring
   python ruby rust java kotlin swift go golang perl scala haskell elixir clojure lua julia bash zsh fish markdown html
   css sass tailwind bootstrap docker podman kubernetes helm terraform ansible jenkins git github gitlab bitbucket npm yarn
   pnpm maven gradle cargo cmake make linux ubuntu debian fedora arch alpine windows mac android apple google microsoft
   amazon azure chrome firefox safari edge postgres sqlite mysql redis mongo kafka rabbit elastic graph apollo prisma jest
   vitest mocha cypress playwright selenium storybook figma visual studio code vim emacs unix posix unicode ascii latin
   greek english ελληνικ* αγγλικ* french german json yaml toml xml rest http https readme changelog todo i`,
);

/** After one of these stands a thing and no person: `the Login page`. Greek names have an article too. */
const ARTICLES = new WordList("the a an this that these those our your its each every any no");

/** Frequent given names, for texts without capital letters or with nothing else. Names that are also words are left out. */
const GIVEN = new WordList(
  `james john robert michael david william richard joseph thomas charles christopher daniel matthew anthony steven andrew
   kevin brian george edward ronald timothy jason jeffrey jacob nicholas jonathan stephen maria mary patricia jennifer
   elizabeth barbara susan jessica sarah karen margaret sandra emily michelle laura amanda melissa deborah stephanie
   rebecca cynthia angela anna emma nicole samantha katherine catherine christine rachel helen eleni nikos giorgos yannis
   giannis kostas dimitris katerina vasilis panagiotis christos
   μαρια* γιωργο* γιαννησ γιαννη γιαννησ νικοσ νικο νικου νικολα* κωστασ κωστα δημητρησ δημητρη δημητρα* ελενη ελενησ
   κατερινα* αικατερινη* αννα αννασ βασιλησ βασιλη παναγιωτ* χρηστοσ χρηστο ιωαννα* ιωαννησ ιωαννη κωνσταντινο* σπυροσ
   σπυρο αλεξανδρ* θανασησ θαναση μιχαλησ μιχαλη στελιοσ στελιο πετροσ πετρο δεσποινα* αγγελικη* ευαγγελια* αντωνησ
   αντωνη σταυροσ σταυρο μανωλησ μανωλη`,
);
/** How most Greek family names end. */
const FAMILY = /.{3}(?:οπουλοσ|οπουλο|οπουλου|ακησ|ακη|ιδησ|ιαδησ|ιδου|ιαδου|ογλου)$/u;
/** Greek words that end like a family name. */
const NO_FAMILY = new WordList("κοτοπουλο* σκουλακ* ποδηλατ*");

const INTRODUCES = /\bmy name\b|\bi am called\b|(?:^|\s)(?:με λενε|λεγομαι|ονομαζομαι)(?:\s|$)/u;
const TITLE =
  /(?<![\p{L}\p{N}])(?:Mr|Mrs|Ms|Dr|Prof|κ|κα|κος|κύριος|κύριο|κυρία|Κύριος|Κύριο|Κυρία)\.? \p{Lu}/u;
const WORD = /[\p{L}\p{M}]+/gu;
/** One capital letter and then small ones. */
const CAPITALIZED = /^\p{Lu}\p{Ll}+$/u;
/** Between two words: here a sentence or an entry of a list begins, and a capital letter says nothing. */
const BEGINS = /[.!?;…:\n]/u;
/** `Let's`: the first word of a sentence, and no person who owns something. */
const SHORTENED = new WordList("it that what let here there who how where when he she one today");

export function mayNamePerson(given: string): boolean {
  const text = given.normalize("NFC");
  if (INTRODUCES.test(plain(text)) || TITLE.test(text)) return true;
  let before = "";
  let end = 0;
  for (const { 0: word, index } of text.matchAll(WORD)) {
    const [last, gap] = [before, text.slice(end, index)];
    before = plain(word);
    end = index + word.length;
    if (GIVEN.has(before)) return true;
    if (isGreek(word) && FAMILY.test(before) && !NO_FAMILY.has(before)) return true;
    // The second word of a known name is a part of it: `GitHub Actions`.
    if (!CAPITALIZED.test(word) || KNOWN.has(before) || KNOWN.has(last)) continue;
    if (last === "" || BEGINS.test(gap)) {
      // `Anna's report`
      if (!SHORTENED.has(before) && /^['’]s(?!\p{L})/u.test(text.slice(end, end + 3))) return true;
    } else if (isGreek(word) || !ARTICLES.has(last)) return true;
  }
  return false;
}

/** Words before which a name is the name of somebody. */
const TO_SOMEBODY =
  /\b(?:send|mail|email|ask|tell|call|invite|ping|message|write to|cc)\b|(?:^|\s)(?:στειλ\p{L}*|ρωτ\p{L}*|πεσ|καλεσε|ειδοποιησε|γραψε στ\p{L}+)(?=[\s'])/u;

/** `name` is what a lesson would use or avoid, and `said` the message with it. A single word is judged by the message. */
export function isPersonIn(name: string, said: string): boolean {
  if (!/^\p{Lu}\p{Ll}+(?: \p{Lu}\p{Ll}+)?$/u.test(name)) return false;
  // `όχι Μαρία`: a Greek name with a capital letter is no command and no package.
  return isGreek(name) || TO_SOMEBODY.test(plain(said)) || INTRODUCES.test(plain(said));
}
