import { wordsOf } from "../../words/index.ts";

/** The first guide in both languages. What this page does not do is said in both, so that the two languages say the same. */
export const useFirstWords = wordsOf(
  {
    title: "First steps",
    about:
      "Three short steps, about one minute. Each one can be skipped, and nothing changes here without your yes.",
    step: (number: number, of: number) => `Step ${number} of ${of}`,
    skip: "Skip this step",
    skipped: "Skipped. You can come back to this page.",
    done: "Go to the Studio",
    doctor: {
      title: "What is missing",
      about:
        "The doctor looks at what Sisyphus needs, and says what to do about each part that is missing. It changes nothing.",
      check: "Look at it",
      ready: "Nothing that is needed is missing.",
      notReady: "Something needed is missing. The list says the next step for each part.",
      states: { ok: "Ready", limited: "Limited", missing: "Missing" } as Readonly<
        Record<string, string>
      >,
    },
    models: {
      title: "Models that answer here",
      about:
        "The models that this site has. A model answers when its provider is set up and can be reached.",
      check: "Show the models",
      none: "No model is set up yet.",
      one: "One model.",
      some: (count: number) => `${count} models.`,
    },
    pairing: {
      title: "Pair a phone (optional)",
      about:
        "A phone can reach this computer over your home network. It needs HTTPS with a certificate that the phone trusts, for example one made with mkcert. Without it, the phone is blocked from the microphone and from installing the app. This page does not make that certificate, so pairing stays an offer here: nothing is paired from this page.",
    },
    problem: "The answer did not come. Try again, or look at the terminal.",
  },
  {
    title: "Πρώτα βήματα",
    about:
      "Τρία σύντομα βήματα, περίπου ένα λεπτό. Κάθε ένα μπορεί να παραλειφθεί, και τίποτα δεν αλλάζει εδώ χωρίς το ναι σου.",
    step: (number: number, of: number) => `Βήμα ${number} από ${of}`,
    skip: "Παράλειψη αυτού του βήματος",
    skipped: "Παραλείφθηκε. Μπορείς να έρθεις ξανά σε αυτή τη σελίδα.",
    done: "Πήγαινε στο Studio",
    doctor: {
      title: "Τι λείπει",
      about:
        "Ο γιατρός κοιτάζει τι χρειάζεται το Sisyphus, και λέει τι να κάνεις για κάθε μέρος που λείπει. Δεν αλλάζει τίποτα.",
      check: "Κοίταξε",
      ready: "Τίποτα από όσα χρειάζονται δεν λείπει.",
      notReady: "Κάτι που χρειάζεται λείπει. Η λίστα λέει το επόμενο βήμα για κάθε μέρος.",
      states: { ok: "Εντάξει", limited: "Περιορισμένο", missing: "Λείπει" } as Readonly<
        Record<string, string>
      >,
    },
    models: {
      title: "Μοντέλα που απαντούν εδώ",
      about:
        "Τα μοντέλα που έχει αυτός ο τόπος. Ένα μοντέλο απαντά όταν ο πάροχός του είναι ρυθμισμένος και είναι προσβάσιμος.",
      check: "Δες τα μοντέλα",
      none: "Δεν έχει ρυθμιστεί ακόμη κανένα μοντέλο.",
      one: "Ένα μοντέλο.",
      some: (count: number) => `${count} μοντέλα.`,
    },
    pairing: {
      title: "Σύνδεση τηλεφώνου (προαιρετικό)",
      about:
        "Ένα τηλέφωνο μπορεί να φτάσει σε αυτόν τον υπολογιστή μέσω του οικιακού σου δικτύου. Χρειάζεται HTTPS με πιστοποιητικό που εμπιστεύεται το τηλέφωνο, για παράδειγμα ένα φτιαγμένο με το mkcert. Χωρίς αυτό, το τηλέφωνο μπλοκάρεται για το μικρόφωνο και για την εγκατάσταση της εφαρμογής. Αυτή η σελίδα δεν φτιάχνει αυτό το πιστοποιητικό, οπότε η σύνδεση μένει πρόταση εδώ: τίποτα δεν συνδέεται από αυτή τη σελίδα.",
    },
    problem: "Η απάντηση δεν ήρθε. Δοκίμασε ξανά, ή κοίταξε το τερματικό.",
  },
);
