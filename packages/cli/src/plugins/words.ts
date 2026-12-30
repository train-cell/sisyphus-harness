/** What the commands about the plugins say, in both languages. The codes are the ones of `python/harness_evolve/homeostasis/rules.py`. */
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";

const run = BRAND.command;
/** The kernel puts no part away while a change of it is open. */
const CHANGE_OPEN = "ERR_CANDIDATE_OPEN";

/** What a decision stands on, as the engine gives it. Null is unknown. */
export interface Numbers {
  readonly uses: number;
  readonly errors: number;
  readonly wrong: number;
  readonly offered: number;
  readonly days_in_state: number;
  readonly prompt_tokens_30d: number | null;
  /** Dollars for these tokens, each task at the price of its own model. Null as soon as nobody knows one of these prices. */
  readonly money_usd_30d: number | null;
}

const EN = {
  kinds: {
    skill_hook: "hook",
    tokenizer: "text codec",
    toolpack: "tools",
    automation: "job of the calendar",
    gateway: "channel",
    backend: "connection to models",
    surface: "screen",
    memory_context: "setting for a model",
  } as Readonly<Record<string, string>>,
  states: {
    active: "in use",
    lazy: "left out until needed",
    stale: "unused",
    archived: "in the archive",
    disabled: "turned off",
  } as Readonly<Record<string, string>>,
  reasons: {
    archived: () => "you can bring it back with every byte",
    disabled: () => "you have turned it off",
    pinned: () => "pinned, so nobody touches it",
    often_wrong: ({ uses, errors, wrong }) =>
      `${errors + wrong} of ${uses} runs with it failed or were corrected`,
    at_work: () => "a run may be working with it now",
    holds_secret: () => "it may use a secret, so only you put it away",
    owner_keeps: () => "it is in your list of what stays",
    list_damaged: () => "nothing is decided while your list cannot be read",
    damaged: () => "its files cannot be read, so only you put it away",
    missed: () => "not used, but you have said that it was missing",
    scheduled: () => "a job of the calendar has used it",
    clock_went_back: () => "the clock went back, so its days are counted anew",
    used: ({ uses }) => `used in ${times(uses)} in 30 days`,
    used_again: ({ uses }) => `used again in ${times(uses)}, so it is back`,
    rare_and_dear: ({ uses, offered }) =>
      `used in ${uses} of ${offered} runs, and it takes much room in each`,
    new: ({ days_in_state }) => `new: ${days_in_state} of its first 30 days`,
    not_reported: () => "no run has said yet what it used",
    few_chances: ({ offered }) =>
      `only ${times(offered)} had it at hand, which is too few to judge`,
    unused: ({ offered }) => `at hand in ${times(offered)} and used in none`,
    waits: ({ days_in_state }) =>
      `${days_in_state} of 30 more days without use. After that it goes, or you are asked`,
    unused_long: ({ offered }) => `no use in 60 days, at hand in ${times(offered)}`,
    runs_code: ({ offered }) => `no use in 60 days, at hand in ${times(offered)}. It runs code`,
    gate_closed: ({ offered }) => `no use in 60 days, at hand in ${times(offered)}`,
    never_had_room: ({ offered }) => `in ${times(offered)} there was no room for these lines`,
    edited: () => "no use in 60 days, and somebody has edited it",
    owner: () => "you have said so",
    alike: () => "they say nearly the same",
  } as Readonly<Record<string, (numbers: Numbers) => string>>,
  money: (dollars: string) => `${dollars} for its words in 30 days`,
  none: "There are no plugins, and nothing has been learned yet.",
  rule: "learned lines",
  waits: "Yours to decide",
  proposals: {
    archive: (id: string) => `put it away: ${run} plugins archive ${id}`,
    undo: () => `take the lines back: ${run} history --changes shows the change, then ${run} undo`,
    merge: (_: string, other: string) => `keep one of the two. The other one: ${other}`,
  } as Readonly<Record<string, (id: string, other: string) => string>>,
  changed: "What this review has changed",
  nothingChanged: "This review has changed nothing.",
  isOff: `Nothing moves by itself: ${run} flags set evolve.homeostasis on`,
  isStopped: `Evolution is switched off, so nothing is marked or put away: ${run} evolve on`,
  notes: "What could not be looked at",
  problems: {
    list_damaged: (file: string) => `your list of what stays cannot be read: ${file} in the home`,
    accounts_damaged: () =>
      "the account of a plugin is damaged in the ledger, so every plugin looks new and nothing is changed",
    many_runs: (count: string) =>
      `more than ${count} runs are open, so any plugin may be at work. ${run} history --open --all shows them, and ${run} cancel ends one`,
    unreadable_run: (id: string) =>
      `nobody can read what the run ${id} works with, so any plugin may be at work. End it: ${run} cancel ${id}`,
    not_put_away: (id: string, why: string) =>
      why === CHANGE_OPEN
        ? `${id} stays, because a change of it is open: ${run} evolve. Let the change end, say no with ${run} evolve reject, or put the plugin away yourself: ${run} plugins archive ${id}`
        : `${id} was not put away (${why})`,
  } as Readonly<Record<string, (about: string, why: string) => string>>,
  ask: (id: string, code: boolean) =>
    `${id} goes into the archive with every byte${code ? ". It runs code, and nobody can call it then" : ""}.`,
  askYes: "Put it away?",
  away: (id: string) => `✓ in the archive: ${id}`,
  wayBack: (id: string) => `bring it back: ${run} plugins restore ${id}`,
  back: (id: string) => `✓ in use again: ${id}`,
  refused: {
    ERR_NOT_FOUND: (id: string) => `there is no plugin "${id}". See: ${run} plugins`,
    ERR_NO_PLUGIN: (id: string) =>
      `${id} is not a plugin but learned lines. Take the change back that brought them: ${run} history --changes`,
    ERR_APPROVAL_REQUIRED: (id: string) =>
      `only the owner decides about ${id}, and the key of the owner is not here`,
    ERR_PINNED: (id: string) => `${id} is pinned, so it stays`,
    ERR_IN_USE: (id: string) => `a run may work with ${id} now. Try again when it has ended`,
    ERR_ARCHIVED: (id: string) => `${id} is in the archive already`,
    ERR_ORGAN_DISABLED: (id: string) =>
      `${id} is turned off already. Turn it on: ${run} plugins restore ${id}`,
    ERR_INVALID_TRANSITION: (id: string) => `${id} is not in the archive`,
    ERR_ARTIFACT_CORRUPT: (id: string) =>
      `somebody has changed the files of ${id} in the archive, so it does not come back`,
  } as Readonly<Record<string, (id: string) => string>>,
};

type Words = typeof EN;

const EL: Words = {
  kinds: {
    skill_hook: "hook",
    tokenizer: "κωδικοποίηση κειμένου",
    toolpack: "εργαλεία",
    automation: "προγραμματισμένη εργασία",
    gateway: "κανάλι",
    backend: "σύνδεση με μοντέλα",
    surface: "οθόνη",
    memory_context: "ρύθμιση για ένα μοντέλο",
  },
  states: {
    active: "σε χρήση",
    lazy: "εκτός, ώσπου να χρειαστεί",
    stale: "αχρησιμοποίητο",
    archived: "στο αρχείο",
    disabled: "κλειστό",
  },
  reasons: {
    archived: () => "μπορείς να το φέρεις πίσω ολόκληρο",
    disabled: () => "το έκλεισες εσύ",
    pinned: () => "καρφιτσωμένο, οπότε δεν το πειράζει κανείς",
    often_wrong: ({ uses, errors, wrong }) =>
      `${errors + wrong} από τις ${uses} εργασίες με αυτό απέτυχαν ή διορθώθηκαν`,
    at_work: () => "μια εργασία ίσως το χρησιμοποιεί τώρα",
    holds_secret: () => "μπορεί να χρησιμοποιεί ένα μυστικό, οπότε το βάζεις στην άκρη μόνο εσύ",
    owner_keeps: () => "είναι στη λίστα σου με όσα μένουν",
    list_damaged: () => "δεν αποφασίζεται τίποτα όσο η λίστα σου δεν διαβάζεται",
    damaged: () => "τα αρχεία του δεν διαβάζονται, οπότε το βάζεις στην άκρη μόνο εσύ",
    missed: () => "δεν χρησιμοποιήθηκε, αλλά είπες ότι έλειψε",
    scheduled: () => "το έχει χρησιμοποιήσει μια προγραμματισμένη εργασία",
    clock_went_back: () => "το ρολόι γύρισε πίσω, οπότε οι μέρες του μετριούνται από την αρχή",
    used: ({ uses }) => `χρησιμοποιήθηκε σε ${works(uses)} σε 30 μέρες`,
    used_again: ({ uses }) => `χρησιμοποιήθηκε ξανά σε ${works(uses)}, οπότε γύρισε`,
    rare_and_dear: ({ uses, offered }) =>
      `χρησιμοποιήθηκε σε ${uses} από τις ${offered} εργασίες και πιάνει πολύ χώρο σε κάθε μία`,
    new: ({ days_in_state }) => `νέο: ${days_in_state} από τις πρώτες 30 μέρες του`,
    not_reported: () => "καμία εργασία δεν είπε ακόμη τι χρησιμοποίησε",
    few_chances: ({ offered }) => `μόνο ${works(offered)} το είχαν διαθέσιμο, πολύ λίγες για κρίση`,
    unused: ({ offered }) => `διαθέσιμο σε ${works(offered)} και δεν χρησιμοποιήθηκε σε καμία`,
    waits: ({ days_in_state }) =>
      `${days_in_state} από 30 ακόμη μέρες χωρίς χρήση. Μετά φεύγει ή σε ρωτάω`,
    unused_long: ({ offered }) => `καμία χρήση σε 60 μέρες, ήταν διαθέσιμο σε ${works(offered)}`,
    runs_code: ({ offered }) =>
      `καμία χρήση σε 60 μέρες, ήταν διαθέσιμο σε ${works(offered)}. Τρέχει κώδικα`,
    gate_closed: ({ offered }) => `καμία χρήση σε 60 μέρες, ήταν διαθέσιμο σε ${works(offered)}`,
    never_had_room: ({ offered }) => `σε ${works(offered)} δεν χώρεσαν αυτές οι γραμμές`,
    edited: () => "καμία χρήση σε 60 μέρες, και κάποιος το έχει αλλάξει με το χέρι",
    owner: () => "το είπες εσύ",
    alike: () => "λένε σχεδόν το ίδιο",
  },
  money: (dollars) => `${dollars} για τα λόγια του σε 30 μέρες`,
  none: "Δεν υπάρχουν πρόσθετα, και δεν έχει μάθει κάτι ακόμη.",
  rule: "γραμμές που έμαθε",
  waits: "Αποφασίζεις εσύ",
  proposals: {
    archive: (id) => `βάλ' το στην άκρη: ${run} plugins archive ${id}`,
    undo: () =>
      `πάρε πίσω τις γραμμές: το ${run} history --changes δείχνει την αλλαγή, μετά ${run} undo`,
    merge: (_, other) => `κράτα το ένα από τα δύο. Το άλλο: ${other}`,
  },
  changed: "Τι άλλαξε αυτός ο έλεγχος",
  nothingChanged: "Αυτός ο έλεγχος δεν άλλαξε τίποτα.",
  isOff: `Τίποτα δεν αλλάζει μόνο του: ${run} flags set evolve.homeostasis on`,
  isStopped: `Η εξέλιξη είναι κλειστή, οπότε τίποτα δεν σημειώνεται και δεν φεύγει: ${run} evolve on`,
  notes: "Τι δεν μπόρεσα να ελέγξω",
  problems: {
    list_damaged: (file) =>
      `η λίστα σου με όσα μένουν δεν διαβάζεται: ${file} στον φάκελο του προγράμματος`,
    accounts_damaged: () =>
      "ο λογαριασμός ενός πρόσθετου χάλασε στο ledger, οπότε όλα φαίνονται νέα και δεν αλλάζει τίποτα",
    many_runs: (count) =>
      `είναι ανοιχτές πάνω από ${count} εργασίες, οπότε ίσως χρησιμοποιούν οποιοδήποτε πρόσθετο. Το ${run} history --open --all τις δείχνει, το ${run} cancel κλείνει μία`,
    unreadable_run: (id) =>
      `δεν διαβάζεται με τι δουλεύει η εργασία ${id}, οπότε ίσως χρησιμοποιεί οποιοδήποτε πρόσθετο. Κλείσε την: ${run} cancel ${id}`,
    not_put_away: (id, why) =>
      why === CHANGE_OPEN
        ? `το ${id} μένει, γιατί μια αλλαγή του είναι ανοιχτή: ${run} evolve. Άφησέ την να τελειώσει, πες όχι με ${run} evolve reject, ή βάλε εσύ το πρόσθετο στο αρχείο: ${run} plugins archive ${id}`
        : `το ${id} δεν μπήκε στο αρχείο (${why})`,
  },
  ask: (id, code) =>
    `Το ${id} πηγαίνει ολόκληρο στο αρχείο${code ? ". Τρέχει κώδικα, και τότε δεν θα μπορεί να το καλέσει κανείς" : ""}.`,
  askYes: "Να μπει στο αρχείο;",
  away: (id) => `✓ στο αρχείο: ${id}`,
  wayBack: (id) => `φέρ' το πίσω: ${run} plugins restore ${id}`,
  back: (id) => `✓ ξανά σε χρήση: ${id}`,
  refused: {
    ERR_NOT_FOUND: (id) => `δεν υπάρχει πρόσθετο "${id}". Δες: ${run} plugins`,
    ERR_NO_PLUGIN: (id) =>
      `το ${id} δεν είναι πρόσθετο αλλά γραμμές που έμαθε. Πάρε πίσω την αλλαγή που τις έφερε: ${run} history --changes`,
    ERR_APPROVAL_REQUIRED: (id) =>
      `για το ${id} αποφασίζει μόνο ο ιδιοκτήτης, και το κλειδί του δεν είναι εδώ`,
    ERR_PINNED: (id) => `το ${id} είναι καρφιτσωμένο, οπότε μένει`,
    ERR_IN_USE: (id) => `μια εργασία ίσως χρησιμοποιεί τώρα το ${id}. Δοκίμασε ξανά όταν τελειώσει`,
    ERR_ARCHIVED: (id) => `το ${id} είναι ήδη στο αρχείο`,
    ERR_ORGAN_DISABLED: (id) =>
      `το ${id} είναι ήδη κλειστό. Άνοιξέ το: ${run} plugins restore ${id}`,
    ERR_INVALID_TRANSITION: (id) => `το ${id} δεν είναι στο αρχείο`,
    ERR_ARTIFACT_CORRUPT: (id) =>
      `κάποιος άλλαξε τα αρχεία του ${id} στο αρχείο, οπότε δεν γυρίζει`,
  },
};

function times(count: number): string {
  return count === 1 ? "1 run" : `${count} runs`;
}

function works(count: number): string {
  return count === 1 ? "1 εργασία" : `${count} εργασίες`;
}

export const pluginWords = (language: Language): Words => (language === "el" ? EL : EN);
