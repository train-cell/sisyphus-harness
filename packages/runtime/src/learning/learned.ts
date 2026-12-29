/** What came of a message, a `/learn` or a hard task: a stable code, a sentence for the person, and the note in the record. */
import { createHash } from "node:crypto";
import { canonicalSha256, type KernelClient } from "@harness/protocol";
import type { Refusal } from "./guard.ts";
import type { Language } from "./lesson.ts";
import type { PlaceReason } from "./place.ts";
import type { LessonTest } from "./trial.ts";

export type LearnedCode =
  /** Not looked at, and not noted either. */
  | "learning_is_off"
  | "not_of_a_person"
  /** The kernel lists 500 runs of a conversation, so nobody can tell whether the older ones are all of the person. */
  | "conversation_too_long"
  | "no_correction"
  /** Noted, and nothing is written. */
  | "unclear_correction"
  | "nothing_to_learn"
  /** The person has said the lesson itself, and nothing that was done went against it: no try could show that it helps. */
  | "nothing_against_it"
  | `not_reusable_${Refusal}`
  | "no_clean_example"
  | "already_known"
  | "already_waiting"
  | "your_file_says_it"
  | "your_file_says_the_opposite"
  | "switched_off"
  /** It would change a part that is in use, and the owner has not opened that. */
  | "changes_are_off"
  /** It would be a skill, and no run of this model reads one. */
  | "skills_are_off"
  | "works_without_it"
  | "does_not_help"
  | "learning_failed"
  /** The trial has no copy of the project to run in: no git, or no commit. */
  | "no_room"
  /** Git could have copied the project, and could not write the copy. */
  | "no_copy"
  /** The model that went wrong is not set up any more, and what another one does says nothing about it. */
  | "model_is_gone"
  /** The computer is busy, so the trial did not run. */
  | "computer_busy"
  /** The budget of the day or of the month is used up, so the trial did not run. */
  | "budget_is_out"
  /** A candidate waits for the gate. */
  | "proposed";

export type Way = "correction" | "learn" | "experience";

export interface Proposal {
  readonly artifact_id: string;
  readonly version: string;
  readonly sha256: string;
  readonly kind: "prompt_module" | "skill";
  readonly is_new: boolean;
  /** Why this text and no other was changed, or why a new one was made. */
  readonly reason: PlaceReason;
  /** The line that is new, and the ones that went away for it. */
  readonly line: string;
  readonly instead_of: readonly string[];
  readonly test: LessonTest;
  /** The commands of the try with the lesson that nobody could allow. They were chosen, and they did not run (D47). */
  readonly not_run: readonly string[];
  /** A line of the person that speaks of the same thing. It is not changed, and they hear where it is. */
  readonly beside: string | null;
}

export interface Learned {
  readonly code: LearnedCode;
  readonly way: Way;
  /** The language of the person in this message. Everything that is said about the lesson is in it. */
  readonly language: Language;
  /** The sentence for the person, in the language of the person. */
  readonly explanation: string;
  /** Why the message was taken as it was: the reason of the recognition. */
  readonly reason: string | null;
  /** The turn that taught it. */
  readonly source: string | null;
  /** The artifact or the file with its line that already has the word. */
  readonly where: string | null;
  /** Of the version that waits already, so that the person can say yes to exactly that one. */
  readonly digest: string | null;
  readonly proposal: Proposal | null;
  /** The code of the error when learning failed, or when the record did not take the note about a proposal that stands. */
  readonly error: string | null;
}

export interface NoteAbout {
  readonly session_id: string;
  readonly project_id: string;
  readonly model_id: string;
  readonly provider_id: string;
}

/**
 * Notes it in the telemetry: codes only, and no word of the conversation. The same thing twice has the same command, so it
 * counts once.
 */
export async function note(
  system: KernelClient,
  learned: Learned,
  about: NoteAbout,
): Promise<void> {
  const { proposal, code, way } = learned;
  const params = {
    origin_id: "user",
    session_hash: createHash("sha256").update(about.session_id).digest("hex"),
    project_id: about.project_id,
    model_id: about.model_id,
    provider_id: about.provider_id,
    // A task that needed several tries is no correction of the person.
    kind: way === "experience" ? ("retry" as const) : ("user_correction" as const),
    failure_class: code,
    artifact_versions: proposal === null ? {} : { [proposal.artifact_id]: proposal.version },
    metadata: {
      way,
      reason: learned.reason,
      source: learned.source,
      where: proposal === null ? null : proposal.reason,
      test_id: proposal?.test.test_id ?? null,
      error: learned.error,
    },
  };
  const command_id = `learned-${canonicalSha256(params).slice(0, 32)}`;
  await system.call("ledger.record_telemetry", { ...params, command_id });
}

const SENTENCES: { readonly [code in LearnedCode]: readonly [en: string, el: string] } = {
  learning_is_off: ["Learning is off.", "Η μάθηση είναι κλειστή."],
  not_of_a_person: [
    "This run is not the work of a person, so nothing is learned from it.",
    "Αυτή η εκτέλεση δεν είναι δουλειά ανθρώπου, οπότε δεν μαθαίνω τίποτα από αυτήν.",
  ],
  conversation_too_long: [
    "This conversation has 500 tasks or more, and I cannot see any more whether all of them are yours, so I learn nothing from it. In a new conversation I learn again.",
    "Αυτή η συζήτηση έχει 500 εργασίες ή περισσότερες, και δεν βλέπω πια αν είναι όλες δικές σου, οπότε δεν μαθαίνω από αυτήν. Σε νέα συζήτηση μαθαίνω ξανά.",
  ],
  no_correction: ["There was no correction.", "Δεν υπήρχε διόρθωση."],
  unclear_correction: [
    "I am not sure that this was a correction, so I wrote nothing.",
    "Δεν είναι σαφές ότι ήταν διόρθωση, οπότε δεν έγραψα τίποτα.",
  ],
  nothing_to_learn: [
    "I found nothing that could be used again, so I wrote nothing.",
    "Δεν βρήκα κάτι που να ξαναχρησιμεύει, οπότε δεν έγραψα τίποτα.",
  ],
  nothing_against_it: [
    "Nothing that I did in this conversation went against this, so no try can show that a rule helps, and I wrote none. You can write it yourself: a line in AGENTS.md of the project counts from the next task on.",
    "Τίποτα από όσα έκανα σε αυτή τη συζήτηση δεν πήγε κόντρα σε αυτό, οπότε καμία δοκιμή δεν μπορεί να δείξει ότι ένας κανόνας βοηθά, και δεν έγραψα κανέναν. Μπορείς να το γράψεις εσύ: μια γραμμή στο AGENTS.md του έργου ισχύει από την επόμενη εργασία.",
  ],
  not_reusable_one_time: [
    "This counts for one time only, so I wrote nothing.",
    "Αυτό ισχύει για μία φορά μόνο, οπότε δεν έγραψα τίποτα.",
  ],
  not_reusable_personal: [
    "This names a person or an address, so I wrote nothing.",
    "Αυτό έχει προσωπικά στοιχεία, οπότε δεν έγραψα τίποτα.",
  ],
  not_reusable_secret: [
    "This looks like a secret, so I wrote nothing.",
    "Αυτό μοιάζει με μυστικό, οπότε δεν έγραψα τίποτα.",
  ],
  not_reusable_private: [
    "This is marked as private, so I wrote nothing.",
    "Αυτό είναι ιδιωτικό, οπότε δεν έγραψα τίποτα.",
  ],
  not_reusable_too_vague: [
    "This names nothing that I could check, so I wrote nothing.",
    "Αυτό δεν ονομάζει κάτι που να μπορώ να ελέγξω, οπότε δεν έγραψα τίποτα.",
  ],
  no_clean_example: [
    "The request may have private things in it, such as a name, so it cannot be a test, and I wrote nothing.",
    "Το αίτημα ίσως έχει ιδιωτικά στοιχεία, όπως ένα όνομα, και δεν γίνεται τεστ, οπότε δεν έγραψα τίποτα.",
  ],
  already_known: [
    "This rule is there already. I did not keep to it, and a second one would not help.",
    "Αυτός ο κανόνας υπάρχει ήδη. Δεν τον τήρησα, και ένας δεύτερος δεν θα βοηθούσε.",
  ],
  already_waiting: ["The same proposal waits already.", "Η ίδια πρόταση περιμένει ήδη."],
  your_file_says_it: [
    "A file of yours says this already. I did not keep to it.",
    "Ένα δικό σου αρχείο το λέει ήδη. Δεν το τήρησα.",
  ],
  your_file_says_the_opposite: [
    "A file of yours says the opposite. I do not change your files, so please change that line.",
    "Ένα δικό σου αρχείο λέει το αντίθετο. Δεν αλλάζω τα αρχεία σου, άλλαξε εσύ εκείνη τη γραμμή.",
  ],
  switched_off: [
    "You have not allowed me to write rules or skills myself, so I wrote nothing.",
    "Δεν μου έχεις επιτρέψει να γράφω κανόνες ή skills, οπότε δεν έγραψα τίποτα.",
  ],
  changes_are_off: [
    "This would change a rule or a skill that is in use, and you have not allowed that, so I wrote nothing.",
    "Αυτό θα άλλαζε κανόνα ή skill που ισχύει ήδη, και δεν το έχεις επιτρέψει, οπότε δεν έγραψα τίποτα.",
  ],
  skills_are_off: [
    "This would be a skill, and skills are not read now, so I wrote nothing.",
    "Αυτό θα ήταν skill, και τα skills δεν διαβάζονται τώρα, οπότε δεν έγραψα τίποτα.",
  ],
  works_without_it: [
    "In one try it worked without the lesson too, so I wrote nothing. One try can be chance.",
    "Σε μία δοκιμή πέτυχε και χωρίς το μάθημα, οπότε δεν έγραψα τίποτα. Μία δοκιμή μπορεί να είναι τύχη.",
  ],
  does_not_help: [
    "In one try with the lesson it went wrong again, so I wrote nothing. One try can be chance.",
    "Σε μία δοκιμή με το μάθημα πήγε πάλι λάθος, οπότε δεν έγραψα τίποτα. Μία δοκιμή μπορεί να είναι τύχη.",
  ],
  learning_failed: [
    "Learning broke off. No rule and no skill in use has changed.",
    "Η μάθηση διακόπηκε. Κανένας κανόνας και κανένα skill σε χρήση δεν άλλαξε.",
  ],
  no_room: [
    "The lesson is tried in a copy of the project, and this project has no commit in git to copy, so nothing was tried.",
    "Το μάθημα δοκιμάζεται σε αντίγραφο του έργου, και αυτό το έργο δεν έχει commit στο git για να αντιγραφεί, οπότε δεν δοκιμάστηκε τίποτα.",
  ],
  no_copy: [
    "The lesson is tried in a copy of the project, and the copy could not be made, so nothing was tried.",
    "Το μάθημα δοκιμάζεται σε αντίγραφο του έργου, και το αντίγραφο δεν έγινε, οπότε δεν δοκιμάστηκε τίποτα.",
  ],
  model_is_gone: [
    "The model that did it wrong is not set up any more, so the lesson was not tried.",
    "Το μοντέλο που έκανε το λάθος δεν είναι πια ρυθμισμένο, οπότε το μάθημα δεν δοκιμάστηκε.",
  ],
  computer_busy: [
    "The trial is paused, because the computer has no room for it now: nothing was tried and nothing is proposed.",
    "Η δοκιμή είναι σε παύση, γιατί ο υπολογιστής δεν έχει χώρο γι' αυτήν τώρα: δεν δοκιμάστηκε τίποτα και δεν προτείνεται τίποτα.",
  ],
  budget_is_out: [
    "The budget of the day or of the month is used up, so the trial did not run and nothing was proposed.",
    "Ο προϋπολογισμός της ημέρας ή του μήνα έχει εξαντληθεί, οπότε η δοκιμή δεν έτρεξε και δεν προτάθηκε τίποτα.",
  ],
  proposed: [
    "It is a proposal, and nothing counts before your yes. One try without it went wrong and one with it went right: a hint, and no proof.",
    "Είναι πρόταση, και τίποτα δεν ισχύει πριν από το ναι σου. Μία δοκιμή χωρίς αυτήν πήγε λάθος και μία με αυτήν σωστά: ένδειξη, όχι απόδειξη.",
  ],
};
const PLACES: { readonly [reason in PlaceReason]: readonly [en: string, el: string] } = {
  says_the_opposite: [
    "It replaces a line that said the opposite.",
    "Αντικαθιστά μια γραμμή που έλεγε το αντίθετο.",
  ],
  same_subject: [
    "It changes the rule on the same subject.",
    "Αλλάζει τον κανόνα για το ίδιο θέμα.",
  ],
  same_kind_of_work: [
    "It goes into the skill for this kind of work.",
    "Μπαίνει στο skill για αυτό το είδος δουλειάς.",
  ],
  nothing_fits: [
    "It is new, because no rule and no skill fits.",
    "Είναι νέα, γιατί κανένας κανόνας και κανένα skill δεν ταιριάζει.",
  ],
};

export function explain(code: LearnedCode, language: Language, reason: PlaceReason | null): string {
  const side = language === "el" ? 1 : 0;
  const place = reason === null ? "" : ` ${PLACES[reason][side]}`;
  return `${SENTENCES[code][side]}${place}`;
}
