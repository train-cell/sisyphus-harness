/**
 * What went along with the words of the person and why something did not, in the language of the page. The record has only the English sentences of
 * `packages/cli/src/work/attach.ts`, so the page knows them. One that it does not know stays as it is: it is of a tool, a server or a hook.
 */
import type { Language } from "../ui/layout.ts";

type Form = readonly [RegExp, (...parts: readonly string[]) => string];

/** Behind the name of the thing. */
const REASONS: readonly Form[] = [
  [/^a rule closes it$/u, () => "το κλείνει ένας κανόνας"],
  [
    /^the others have taken the room(, and `read` shows it)?$/u,
    (more) => `τα άλλα πήραν τον χώρο${more === undefined ? "" : ", και το δείχνει το `read`"}`,
  ],
  [/^it is not kept any more$/u, () => "δεν φυλάσσεται πια"],
  [
    /^it is longer than one answer of a tool may be$/u,
    () => "είναι μεγαλύτερο από όσο μπορεί να είναι μία απάντηση εργαλείου",
  ],
  [/^it is longer than the room that is left$/u, () => "δεν χωρά στον χώρο που μένει"],
  [
    /^one line of it is longer than the room that is left$/u,
    () => "μία γραμμή του δεν χωρά στον χώρο που μένει",
  ],
  [/^this model gets no pictures$/u, () => "αυτό το μοντέλο δεν παίρνει εικόνες"],
  [
    /^this model gets no pictures\. The person can switch them on .+$/u,
    () =>
      "αυτό το μοντέλο δεν παίρνει εικόνες. Για μοντέλο που βλέπει τις ανοίγεις με `models add … --picture TOKENS`",
  ],
  [/^the path is outside the project$/u, () => "βρίσκεται έξω από το έργο"],
  [/^the path is a link that leads nowhere$/u, () => "είναι σύνδεσμος που δεν οδηγεί πουθενά"],
  [
    /^there is no line (\d+)\. .+ has (\d+)\.$/u,
    (line, all) => `δεν υπάρχει γραμμή ${line}, έχει ${all}`,
  ],
  [/^this file is no text$/u, () => "δεν είναι κείμενο"],
  [/^.+ is a folder\. .+$/u, () => "είναι φάκελος"],
  [/^.+ is no ordinary file$/u, () => "δεν είναι κανονικό αρχείο"],
  [
    /^.+ has (\d+) bytes, more than (\d+)\. .+$/u,
    (has, most) => `έχει ${has} byte, πάνω από ${most}`,
  ],
];

const nameIn = (name: string) => name.replace(/^picture (\d+)$/u, "εικόνα $1");

const SENTENCES: readonly Form[] = [
  [
    /^(.+?) is not attached: (.+)$/su,
    (name = "", why = "") => `${nameIn(name)}: ${said(REASONS, why)}`,
  ],
  [
    /^(.+?) by its name only: (.+)$/su,
    (name = "", why = "") => `${nameIn(name)}, μόνο με το όνομα: ${said(REASONS, why)}`,
  ],
  [
    /^(\S+) is not attached; (\d+) left out, because a rule closes (?:it|them)$/u,
    (name, count) =>
      `${name}: ${count === "1" ? "1 αρχείο έμεινε έξω, επειδή το" : `${count} αρχεία έμειναν έξω, επειδή τα`} κλείνει ένας κανόνας`,
  ],
  [/^(\S+) is empty: nothing is changed$/u, (name) => `${name}: δεν έχει αλλάξει τίποτα`],
  [
    /^(\d+) attachments go along at most, so the rest of the words with @ stay words$/u,
    (most) => `μαζί πηγαίνουν το πολύ ${most}, και οι υπόλοιπες λέξεις με @ μένουν λέξεις`,
  ],
];

function said(forms: readonly Form[], text: string): string {
  for (const [form, inGreek] of forms) {
    const found = form.exec(text);
    if (found !== null) return inGreek(...found.slice(1));
  }
  return text;
}

/** `detail` is what the record has: the names of what went, or one sentence about what did not. */
export function alongIn(language: Language, remark: string, detail: string): string {
  if (language !== "el") return detail;
  if (remark === "attached") return detail.split(", ").map(nameIn).join(", ");
  return remark === "not_attached" ? said(SENTENCES, detail) : detail;
}
