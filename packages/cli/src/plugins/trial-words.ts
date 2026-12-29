/**
 * How a plugin comes into use, or why nothing brings it there, before the person says yes and after it. A yes is for the rights. That the plugin helps
 * is shown by a trial (plan §10.3), and nobody should learn afterwards that there is none for it.
 */
import type { OrganManifest } from "@harness/organ-sdk";
import { BRAND } from "@harness/protocol";
import type { Language } from "../history/language.ts";
import type { Asked, TrialLook } from "./trial.ts";

const run = BRAND.command;
type Kind = OrganManifest["kind"];

const EN = {
  head: "How it comes into use:",
  trial: (look: TrialLook, model: string | null) =>
    `1. A trial has to show that it helps: ${model ?? "your model"} does ${look.needed} examples of the plugin with it and without it, and the usual tasks, so that nothing else gets worse. That is at most ${many(look.attempts, "en")} attempts with ${many(look.tokens, "en")} tokens, within ${look.days} days. All of it is set aside with your yes.`,
  trialNewer: (look: TrialLook, model: string | null) =>
    `1. A trial has to show that it puts them right: ${model ?? "your model"} does ${look.needed} of your cases with this version and with the one in use, and the usual tasks, so that nothing else gets worse. That is at most ${many(look.attempts, "en")} attempts with ${many(look.tokens, "en")} tokens, within ${look.days} days. All of it is set aside with your yes.`,
  free: "It works on this computer, so it costs no money.",
  costs: (dollars: string, allowed: string) =>
    `It can cost up to ${dollars} dollars. The night spends at most what you allow it, which is ${allowed} now: ${run} flags set trust.night_dollars DOLLARS.`,
  noPrice: (model: string) =>
    `Nobody has said what ${model} costs, so nothing begins with it: write its price into config/models.json before you say yes, because your yes sets aside what the trial may cost, and that stays as it is. Or choose a model on this computer (${run} models find).`,
  noModel: `No model is set up yet, and without one no trial begins: ${run} models find. One that costs money has to be there first: set it up before you say yes, because your yes sets aside what the trial may cost.`,
  night: `2. The night begins it while the daemon runs (${run} daemon start). You need not wait for it: ${run} evolve prove CHANGE.`,
  approve: `3. When the trial is won, you say yes once more, and then it is in use: ${run} evolve approve CHANGE.`,
  switches: (names: string) =>
    `Your yes also switches on ${names}, for every model. Without that no conversation has the tools of a plugin. ${run} flags set NAME off switches it off again.`,
  tooFew: ({ examples, needed }: TrialLook) =>
    `No trial can show that it helps, so it does NOT come into use: a trial needs ${needed} examples, and its cases.json has ${examples}. An example is an accepted case with its answer, each with another input, and each tool needs two different answers. Ask whoever has written it for more. You can add it all the same and try it.`,
  others: {
    skill_hook: (id: string) =>
      `No trial can show what a hook is worth, so it does NOT come into use this way. A hook of somebody else works like one of your own: read it, copy its folder to ${id} below hooks in the app home, and say yes to exactly its text with ${run} hooks approve ${id}.`,
    automation: `No trial can show what a job is worth, so it does NOT come into use this way. Make a job of your own with the same times: ${run} cron add.`,
  } as Partial<Record<Kind, string | ((id: string) => string)>>,
  other:
    "Nothing begins a trial for this kind, so it does NOT come into use this way. You can add it all the same and look at it.",
  newer:
    "No trial can show that this version is better than the one in use, so it does NOT come into use: name examples that go wrong now and right with it (--fixed FILE).",
  tooFewFixed: ({ examples, needed }: TrialLook) =>
    `No trial can show that this version is better, so it does NOT come into use: a trial needs ${needed} cases that it puts right, and your file has ${examples} that count. Each needs another input, and each tool two different answers.`,
  fixedOnly:
    "--fixed names what a newer version of a tool pack puts right, so it goes only with one whose ID is in use already.",
  fixedWrong:
    'The file of --fixed is a list of cases as in cases.json: [{"input": {"tool": "NAME", "args": {}}, "answer": {}}]. This one is not there, is larger than 1 MiB, or is no such list.',
  stored: (id: string, change: string, days: number, isOn: readonly string[]) =>
    [
      `✓ ${id} is in the store, the kit has checked it, and everything for its trial is set aside. It is NOT in use yet: first it has to win the trial, and then you say yes once more.`,
      ...(isOn.length === 0 ? [] : [`  switched on:  ${isOn.join(", ")}`]),
      `  begin now:    ${run} evolve prove ${change}`,
      `  or wait:      the night begins it while the daemon runs, within ${days} days`,
    ].join("\n"),
  off: `The engine that would try it is switched off: \`${run} evolve on\` switches it on. Nothing is stored.`,
};

const EL: typeof EN = {
  head: "Πώς μπαίνει σε χρήση:",
  trial: (look, model) =>
    `1. Μια δοκιμή πρέπει να δείξει ότι βοηθά: το ${model ?? "μοντέλο σου"} κάνει ${look.needed} παραδείγματα του πρόσθετου με αυτό και χωρίς αυτό, και τις συνηθισμένες εργασίες, για να μη χειροτερέψει κάτι άλλο. Είναι το πολύ ${many(look.attempts, "el")} προσπάθειες με ${many(look.tokens, "el")} tokens, μέσα σε ${look.days} μέρες. Όλα αυτά κρατιούνται με το ναι σου.`,
  trialNewer: (look, model) =>
    `1. Μια δοκιμή πρέπει να δείξει ότι τα διορθώνει: το ${model ?? "μοντέλο σου"} κάνει ${look.needed} από τις περιπτώσεις σου με αυτή την έκδοση και με εκείνη σε χρήση, και τις συνηθισμένες εργασίες, για να μη χειροτερέψει κάτι άλλο. Είναι το πολύ ${many(look.attempts, "el")} προσπάθειες με ${many(look.tokens, "el")} tokens, μέσα σε ${look.days} μέρες. Όλα αυτά κρατιούνται με το ναι σου.`,
  free: "Τρέχει σε αυτόν τον υπολογιστή, οπότε δεν κοστίζει χρήματα.",
  costs: (dollars, allowed) =>
    `Μπορεί να κοστίσει ως ${dollars} δολάρια. Η νύχτα ξοδεύει το πολύ όσα της επιτρέπεις, και τώρα αυτά είναι ${allowed}: ${run} flags set trust.night_dollars ΔΟΛΑΡΙΑ.`,
  noPrice: (model) =>
    `Κανείς δεν έχει πει πόσο κοστίζει το ${model}, οπότε δεν ξεκινά τίποτα με αυτό: γράψε την τιμή του στο config/models.json πριν πεις ναι, γιατί με το ναι σου κρατιέται όσο μπορεί να κοστίσει η δοκιμή, και αυτό δεν αλλάζει μετά. Ή διάλεξε μοντέλο σε αυτόν τον υπολογιστή (${run} models find).`,
  noModel: `Δεν έχει οριστεί ακόμα μοντέλο, και χωρίς μοντέλο δεν ξεκινά καμία δοκιμή: ${run} models find. Αν κοστίζει χρήματα, όρισέ το πριν πεις ναι, γιατί με το ναι σου κρατιέται όσο μπορεί να κοστίσει η δοκιμή.`,
  night: `2. Την ξεκινά η νύχτα, όσο δουλεύει ο daemon (${run} daemon start). Δεν χρειάζεται να την περιμένεις: ${run} evolve prove ΑΛΛΑΓΗ.`,
  approve: `3. Όταν κερδίσει τη δοκιμή, λες ακόμα ένα ναι και τότε είναι σε χρήση: ${run} evolve approve ΑΛΛΑΓΗ.`,
  switches: (names) =>
    `Το ναι σου ανοίγει και τους διακόπτες ${names}, για κάθε μοντέλο. Χωρίς αυτούς καμία συνομιλία δεν έχει τα εργαλεία ενός πρόσθετου. Με ${run} flags set ΟΝΟΜΑ off κλείνουν ξανά.`,
  tooFew: ({ examples, needed }) =>
    `Καμία δοκιμή δεν μπορεί να δείξει ότι βοηθά, οπότε ΔΕΝ μπαίνει σε χρήση: μια δοκιμή χρειάζεται ${needed} παραδείγματα, και το cases.json του έχει ${examples}. Παράδειγμα είναι μια δεκτή περίπτωση με την απάντησή της, η καθεμιά με άλλη είσοδο, και κάθε εργαλείο χρειάζεται δύο διαφορετικές απαντήσεις. Ζήτησε κι άλλα από όποιον το έγραψε. Μπορείς να το βάλεις κι έτσι και να το δοκιμάσεις.`,
  others: {
    skill_hook: (id) =>
      `Καμία δοκιμή δεν μπορεί να δείξει τι αξίζει ένα hook, οπότε ΔΕΝ μπαίνει σε χρήση από εδώ. Ένα ξένο hook δουλεύει όπως ένα δικό σου: διάβασέ το, αντίγραψε τον φάκελό του στο ${id} κάτω από το hooks στον φάκελο της εφαρμογής, και πες ναι ακριβώς σε αυτό το κείμενο με ${run} hooks approve ${id}.`,
    automation: `Καμία δοκιμή δεν μπορεί να δείξει τι αξίζει μια εργασία, οπότε ΔΕΝ μπαίνει σε χρήση από εδώ. Φτιάξε μια δική σου με τις ίδιες ώρες: ${run} cron add.`,
  },
  other:
    "Για αυτό το είδος δεν ξεκινά καμία δοκιμή, οπότε ΔΕΝ μπαίνει σε χρήση από εδώ. Μπορείς να το βάλεις κι έτσι και να το δεις.",
  newer:
    "Καμία δοκιμή δεν μπορεί να δείξει ότι αυτή η έκδοση είναι καλύτερη από εκείνη σε χρήση, οπότε ΔΕΝ μπαίνει σε χρήση: δώσε παραδείγματα που τώρα πάνε λάθος και με αυτήν σωστά (--fixed ΑΡΧΕΙΟ).",
  tooFewFixed: ({ examples, needed }) =>
    `Καμία δοκιμή δεν μπορεί να δείξει ότι αυτή η έκδοση είναι καλύτερη, οπότε ΔΕΝ μπαίνει σε χρήση: μια δοκιμή χρειάζεται ${needed} περιπτώσεις που διορθώνει, και το αρχείο σου έχει ${examples} που μετράνε. Η καθεμιά χρειάζεται άλλη είσοδο, και κάθε εργαλείο δύο διαφορετικές απαντήσεις.`,
  fixedOnly:
    "Το --fixed λέει τι διορθώνει μια νεότερη έκδοση ενός πακέτου εργαλείων, οπότε πάει μόνο με μία που το ID της είναι ήδη σε χρήση.",
  fixedWrong:
    'Το αρχείο του --fixed είναι μια λίστα με περιπτώσεις όπως στο cases.json: [{"input": {"tool": "ΟΝΟΜΑ", "args": {}}, "answer": {}}]. Αυτό δεν υπάρχει, είναι μεγαλύτερο από 1 MiB, ή δεν είναι τέτοια λίστα.',
  stored: (id, change, days, isOn) =>
    [
      `✓ Το ${id} αποθηκεύτηκε, πέρασε τον έλεγχο, και κρατήθηκαν όσα χρειάζεται η δοκιμή του. ΔΕΝ είναι ακόμα σε χρήση: πρώτα πρέπει να κερδίσει τη δοκιμή, και μετά λες ακόμα ένα ναι.`,
      ...(isOn.length === 0 ? [] : [`  άνοιξαν:      ${isOn.join(", ")}`]),
      `  ξεκίνα τώρα:  ${run} evolve prove ${change}`,
      `  ή περίμενε:   την ξεκινά η νύχτα, όσο δουλεύει ο daemon, μέσα σε ${days} μέρες`,
    ].join("\n"),
  off: `Η μηχανή που θα το δοκίμαζε είναι κλειστή. Την ανοίγει το \`${run} evolve on\`. Δεν αποθηκεύτηκε τίποτα.`,
};

const many = (count: number, language: Language): string =>
  count.toLocaleString(language === "el" ? "el-GR" : "en-US");

export type TrialWords = typeof EN;
export const trialWords = (language: Language): TrialWords => (language === "el" ? EL : EN);

/** What stands above the question: the three steps, or why there are none. */
export function wayText(
  words: TrialWords,
  { kind, id, look, asked, off, isNewer }: WayTold,
): readonly string[] {
  if (look === null) {
    if (isNewer) return [words.newer];
    const own = words.others[kind];
    return [own === undefined ? words.other : typeof own === "string" ? own : own(id)];
  }
  if (!look.can_be_tried) return [(isNewer ? words.tooFewFixed : words.tooFew)(look)];
  const cost =
    asked === null
      ? words.noModel
      : asked.usd_per_mtok === null
        ? words.noPrice(asked.name)
        : look.usd > 0
          ? words.costs(look.usd.toFixed(2), asked.night_dollars.toFixed(2))
          : words.free;
  return [
    words.head,
    `${(isNewer ? words.trialNewer : words.trial)(look, asked?.name ?? null)} ${cost}`,
    words.night,
    words.approve,
    ...(off.length === 0 ? [] : [words.switches(off.join(", "))]),
  ];
}

interface WayTold {
  readonly kind: Kind;
  /** The name under which a hook lies in a folder. */
  readonly id: string;
  /** Null: a kind for which nothing begins a trial. */
  readonly look: TrialLook | null;
  readonly asked: Asked | null;
  /** The switches that the yes switches on. */
  readonly off: readonly string[];
  /** It comes in the place of the version that is in use. */
  readonly isNewer: boolean;
}
