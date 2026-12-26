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
    card: { title: "New here?", open: "Open the first steps", no: "Not now" },
    doctor: {
      title: "What is missing",
      about:
        "The doctor looks at what this program needs, and says what to do about each part that is missing. It changes nothing.",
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
        "Asks the usual ports of this computer for a model server: Ollama, LM Studio, llama.cpp and others. No key is sent, no model is started, and nothing is chosen.",
      check: "Look for models",
      none: (ports: string) =>
        `No model server answers on port ${ports}. Start one of them, and look again.`,
      some: (count: number) =>
        count === 1 ? "One model server answers." : `${count} model servers answer.`,
      port: (port: number) => `Port ${port}:`,
      needsKey: "it wants a key",
      noModel: "it offers no model now",
      more: (count: number) => `and ${count} more`,
      next: "To use them, run this once in a terminal. It keeps the list, and says how to choose one:",
    },
    pairing: {
      title: "Pair a phone (optional)",
      about:
        "A phone can reach this computer over your home network. It needs HTTPS with a certificate that the phone trusts, for example one made with mkcert. Without it, the phone is blocked from the microphone and from installing the app. This page does not make that certificate, so pairing stays an offer here: nothing is paired from this page.",
    },
  },
  {
    title: "Πρώτα βήματα",
    about:
      "Τρία σύντομα βήματα, περίπου ένα λεπτό. Κάθε ένα μπορεί να παραλειφθεί, και τίποτα δεν αλλάζει εδώ χωρίς το ναι σου.",
    step: (number: number, of: number) => `Βήμα ${number} από ${of}`,
    skip: "Παράλειψη αυτού του βήματος",
    skipped: "Παραλείφθηκε. Μπορείς να έρθεις ξανά σε αυτή τη σελίδα.",
    done: "Πήγαινε στο Studio",
    card: { title: "Πρώτη φορά εδώ;", open: "Άνοιξε τα πρώτα βήματα", no: "Όχι τώρα" },
    doctor: {
      title: "Τι λείπει",
      about:
        "Ο γιατρός κοιτάζει τι χρειάζεται το πρόγραμμα, και λέει τι να κάνεις για κάθε μέρος που λείπει. Δεν αλλάζει τίποτα.",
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
        "Ρωτά τις συνηθισμένες θύρες αυτού του υπολογιστή αν απαντά κάποιο πρόγραμμα μοντέλων: Ollama, LM Studio, llama.cpp και άλλα. Δεν στέλνει κλειδί, δεν ξεκινά μοντέλο και δεν διαλέγει τίποτα.",
      check: "Ψάξε για μοντέλα",
      none: (ports: string) =>
        `Κανένα πρόγραμμα μοντέλων δεν απαντά στις θύρες ${ports}. Άνοιξε ένα και ψάξε ξανά.`,
      some: (count: number) =>
        count === 1 ? "Απαντά ένα πρόγραμμα μοντέλων." : `Απαντούν ${count} προγράμματα μοντέλων.`,
      port: (port: number) => `Θύρα ${port}:`,
      needsKey: "ζητά κλειδί",
      noModel: "δεν προσφέρει κανένα μοντέλο τώρα",
      more: (count: number) => `και άλλα ${count}`,
      next: "Για να τα χρησιμοποιήσεις, τρέξε αυτό μία φορά στο τερματικό. Κρατά τη λίστα και λέει πώς διαλέγεις ένα:",
    },
    pairing: {
      title: "Σύνδεση τηλεφώνου (προαιρετικό)",
      about:
        "Ένα τηλέφωνο μπορεί να φτάσει σε αυτόν τον υπολογιστή μέσω του οικιακού σου δικτύου. Χρειάζεται HTTPS με πιστοποιητικό που εμπιστεύεται το τηλέφωνο, για παράδειγμα ένα φτιαγμένο με το mkcert. Χωρίς αυτό, το τηλέφωνο μπλοκάρεται για το μικρόφωνο και για την εγκατάσταση της εφαρμογής. Αυτή η σελίδα δεν φτιάχνει αυτό το πιστοποιητικό, οπότε η σύνδεση μένει πρόταση εδώ: τίποτα δεν συνδέεται από αυτή τη σελίδα.",
    },
  },
);
