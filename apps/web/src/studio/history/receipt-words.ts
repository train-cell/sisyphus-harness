import { wordsOf } from "../../words/index.ts";

export const useReceiptWords = wordsOf(
  {
    title: "What the run used, and for what",
    about:
      "The whole run, and not only this turn, with the runs that worked for it. Each request to a model counts in one row. Repeated context is what the server of the model has read again from its cache, and it is in no other row.",
    team: (runs: number) => `${runs} runs together: this one and those that worked for it.`,
    open: "The run still goes on. These are the numbers so far.",
    cut: "Not everything could be read, so these numbers are the least that it can be.",
    table: "Requests by what they were for",
    column: { duty: "For", requests: "Requests", tokens: "Tokens", time: "Time of the models" },
    duty: {
      work: "Useful work",
      planning: "Planning",
      retries: "Retries",
      checks: "Checks by a model",
      learning: "Learning",
    },
    repeated: "Repeated context",
    repeatedMissing: (requests: number) =>
      `${requests === 1 ? "1 request" : `${requests} requests`} did not say what was repeated. It stands in the other rows.`,
    none: "none",
    notMeasured: "not measured",
    atLeast: (tokens: string) => `${tokens} or more`,
    noChecks: "The harness ran no check itself.",
    checks: (count: number, time: string | null) =>
      `The harness ran ${count === 1 ? "1 check" : `${count} checks`} itself: ${time === null ? "the time was not measured" : time}`,
    firstWord: (time: string) => `Time to the first word: ${time}`,
    noFirstWord: "The time to the first word was not measured.",
    decisions: "Which model was chosen, and why",
    noDecisions: "No decision about a model is kept for this run.",
    openRun: "Open that run",
  },
  {
    title: "Τι χρησιμοποίησε η εκτέλεση, και για ποιον λόγο",
    about:
      "Ολόκληρη η εκτέλεση, και όχι μόνο αυτός ο γύρος, μαζί με όσες δούλεψαν για αυτήν. Κάθε αίτημα σε μοντέλο μετρά σε μία γραμμή. Επαναλαμβανόμενο πλαίσιο είναι όσα ξαναδιάβασε ο διακομιστής του μοντέλου από τη μνήμη του, και δεν μετρούν σε άλλη γραμμή.",
    team: (runs: number) => `${runs} εκτελέσεις μαζί: αυτή και όσες δούλεψαν για αυτήν.`,
    open: "Η εκτέλεση συνεχίζεται. Αυτοί είναι οι αριθμοί μέχρι τώρα.",
    cut: "Δεν μπόρεσαν να διαβαστούν όλα, άρα οι αριθμοί είναι το λιγότερο που μπορεί να είναι.",
    table: "Τα αιτήματα με τον λόγο τους",
    column: { duty: "Για", requests: "Αιτήματα", tokens: "Tokens", time: "Χρόνος των μοντέλων" },
    duty: {
      work: "Χρήσιμη δουλειά",
      planning: "Σχεδιασμός",
      retries: "Επαναλήψεις",
      checks: "Έλεγχοι από μοντέλο",
      learning: "Μάθηση",
    },
    repeated: "Επαναλαμβανόμενο πλαίσιο",
    repeatedMissing: (requests: number) =>
      `${requests === 1 ? "1 αίτημα δεν είπε" : `${requests} αιτήματα δεν είπαν`} τι επαναλήφθηκε. Αυτό μετρά στις άλλες γραμμές.`,
    none: "κανένα",
    notMeasured: "δεν μετρήθηκε",
    atLeast: (tokens: string) => `${tokens} ή περισσότερα`,
    noChecks: "Το πρόγραμμα δεν έτρεξε το ίδιο κανέναν έλεγχο.",
    checks: (count: number, time: string | null) =>
      `Το πρόγραμμα έτρεξε το ίδιο ${count === 1 ? "1 έλεγχο" : `${count} ελέγχους`}: ${time === null ? "ο χρόνος δεν μετρήθηκε" : time}`,
    firstWord: (time: string) => `Χρόνος ως την πρώτη λέξη: ${time}`,
    noFirstWord: "Ο χρόνος ως την πρώτη λέξη δεν μετρήθηκε.",
    decisions: "Ποιο μοντέλο επιλέχθηκε, και γιατί",
    noDecisions: "Δεν κρατείται καμία απόφαση για μοντέλο σε αυτή την εκτέλεση.",
    openRun: "Άνοιξε εκείνη την εκτέλεση",
  },
);
