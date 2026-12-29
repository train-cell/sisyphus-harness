import { describe, expect, it } from "vitest";
import {
  kindOf,
  languageOf,
  ordersChange,
  riskOf,
  type TASK_CLASSES,
} from "../../src/routes/kind.ts";

const GOALS: readonly (readonly [string, (typeof TASK_CLASSES)[number]])[] = [
  ["Why does the server start twice?", "question"],
  ["Γιατί ξεκινάει δύο φορές ο διακομιστής;", "question"],
  ["explain the cache", "question"],
  ["Τι κάνει το αρχείο app.ts", "question"],
  ["Fix the crash when the list is empty", "bug_fix"],
  ["ΔΙΟΡΘΩΣΕ το σφάλμα στην αναζήτηση", "bug_fix"],
  ["Η αναζήτηση δεν δουλεύει με τόνους", "bug_fix"],
  ["The tests are failing since yesterday, look at them", "bug_fix"],
  ["Add a dark theme", "feature"],
  ["Πρόσθεσε σκούρο θέμα στις ρυθμίσεις", "feature"],
  ["Rename getUser to findUser", "refactor"],
  ["Απλοποίησε τη συνάρτηση parse", "refactor"],
  ["Change the title to Notes", "small_edit"],
  ["Άλλαξε τον τίτλο σε Σημειώσεις", "small_edit"],
  ["Replace the old header in every file", "bulk"],
  ["Άλλαξε την κεφαλίδα σε όλα τα αρχεία", "bulk"],
  ["Review the last commit", "review"],
  ["Έλεγξε την τελευταία αλλαγή", "review"],
  ["Κάνε έλεγχο του κώδικα", "review"],
  ["Γράψε μια αξιολόγηση της αλλαγής", "review"],
  // Whoever adds a check or a log asks for new code, and a fixture is no repair.
  ["Πρόσθεσε έλεγχο για κενό όνομα", "feature"],
  ["Add an audit log", "feature"],
  ["Rename the review page", "refactor"],
  ["Add a fixture for the parser", "feature"],
  ["Fixes needed in the parser", "bug_fix"],
  // Whoever says that nothing may change asks for no repair, whatever is wrong.
  ["Look around and tell me what is wrong here. Do not change anything.", "research"],
  ["Tell me why the login fails, without changing any file", "research"],
  ["Κοίτα το έργο και πες μου τι είναι λάθος. Μην αλλάξεις τίποτα.", "research"],
  ["Βρες το λάθος χωρίς να αλλάξεις κανένα αρχείο", "research"],
  ["Fix the crash. Do not change the tests", "bug_fix"],
  ["Διόρθωσε το σφάλμα και μην αλλάξεις τα τεστ", "bug_fix"],
  // Whoever leaves everything else as it is wants this one change.
  ["Fix the typo in the README, don't change anything else", "bug_fix"],
  ["In the README fix the title and do not touch anything else", "bug_fix"],
  ["Fix the login. Do not change any files outside src", "bug_fix"],
  ["Διόρθωσε το σφάλμα και μην αλλάξεις τίποτα άλλο", "bug_fix"],
  ["Στο a.ts διόρθωσε το λάθος χωρίς να αλλάξεις κανένα αρχείο εκτός από αυτό", "bug_fix"],
  ["Rename getUser to findUser without touching anything else", "refactor"],
  ["Add a dark theme without changing any files in lib", "feature"],
  ["Write down what is wrong here, without changing any file", "research"],
  // Whoever begins with something new says in it what may go wrong. A repair is named as one.
  [
    "Write a small to-do program: wrong use says in one line what is wrong and ends with exit code 2",
    "feature",
  ],
  ["Add a message for when the login fails", "feature"],
  ["Πρόσθεσε μήνυμα όταν ο αριθμός είναι λάθος", "feature"],
  ["Please write what happens when the drive is broken", "feature"],
  ["Γράψε μια αξιολόγηση για ό,τι είναι λάθος", "review"],
  ["Write a fix for the login that fails", "bug_fix"],
  ["Γράψε μια διόρθωση για το λάθος στην αναζήτηση", "bug_fix"],
  ["The program that you should write fails", "bug_fix"],
  ["Compare the two parsers", "research"],
  ["Σύγκρινε τις δύο βιβλιοθήκες", "research"],
  ["Can you fix the crash?", "bug_fix"],
  ["Μπορείς να προσθέσεις σκούρο θέμα;", "feature"],
  ["Θα μπορούσες να μου εξηγήσεις την αναζήτηση;", "question"],
  ["Can I use this offline?", "question"],
  // The page and the terminal write the mark of each picture behind the words.
  ["Και αυτό σωστό είναι; [picture 1: 40 × 30 · 0123456789ab]", "question"],
  ["And this one? [picture 1: 40 × 30] [picture 2: 40 × 30]", "question"],
  ["Set x = 1;", "small_edit"],
  ["notes", "feature"],
  ["", "feature"],
];

describe("the kind of a goal", () => {
  it.each(GOALS)("%s is %s", (goal, kind) => {
    expect(kindOf(goal, true)).toBe(kind);
    // The same letters written in the other way of Unicode are the same words.
    expect(kindOf(goal.normalize("NFD"), true)).toBe(kind);
  });

  it("is no change when nothing may change", () => {
    expect(kindOf("Add a dark theme", false)).toBe("research");
    expect(kindOf("Review the plan", false)).toBe("review");
  });

  it("does not take a part of a word for the word", () => {
    expect(kindOf("Prefix the names", true)).toBe("feature");
    expect(riskOf("Tokenize the text", [])).toBe("low");
    expect(riskOf("Describe the author", [])).toBe("low");
  });
});

describe("an order in a goal that begins as a question", () => {
  it.each([
    "Why does the test fail? Fix it.",
    "Why does the test fail?\nfix it",
    "Γιατί αποτυγχάνει το test; Διόρθωσέ το.",
    "Γιατί αποτυγχάνει το test; Διορθώστε το",
    "Τι φταίει; Βρες το και φτιάξ' το",
    "Explain why it fails and repair it",
    "Εξήγησε γιατί πέφτει και μετά λύσε το",
    "What would it take to add a flag --json? Do it.",
    "Is there a way to speed up the build? If so, apply it",
    "Υπάρχει τρόπος να πάει πιο γρήγορα; Αν ναι, κάν' το",
    "Ψάξε το πρόβλημα και λύσε το",
    "summarize the file and save it in SUMMARY.md",
    "Πρόσθεσε ένα πεδίο;",
    "Why not rename foo to bar?",
    "How about removing the old file?",
    "Γιατί δεν αλλάζουμε το όνομα σε bar;",
    "What is wrong here?\n1. Find it\n2. Correct the parser",
  ])("is heard: %s", (goal) => {
    expect(ordersChange(goal)).toBe(true);
    expect(ordersChange(goal.normalize("NFD"))).toBe(true);
  });

  it.each([
    "What does this do?",
    "Τι κάνει αυτό;",
    "Τι κάνει το a.ts; Ευχαριστώ!",
    "What does create_user do? Is it used?",
    "How do I add a user?",
    "Πώς προσθέτω έναν χρήστη;",
    "Προσθέτει κάτι το κουμπί;",
    "Αλλάζει κάτι αν το τρέξω;",
    "What is the difference between copy and move?",
    "Where is the code that writes and removes files?",
    "Why does it fail? Do not fix it.",
    "Γιατί αποτυγχάνει; Μην το διορθώσεις.",
    "What does make test do? Do the tests pass?",
    "What about the login?",
    "Why is it not fixed yet?",
    "",
  ])("is not made up: %s", (goal) => {
    expect(ordersChange(goal)).toBe(false);
  });

  it("is heard behind a long text too", () => {
    for (const lines of [300, 3_000]) {
      const log = "at run (loop.ts:12)\n".repeat(lines);
      expect(ordersChange(`Why does this fail?\n${log}Fix it.`)).toBe(true);
      expect(ordersChange(`Why does this fail?\n${log}Any idea?`)).toBe(false);
    }
  });

  it("takes no time in a long goal", () => {
    const began = performance.now();
    expect(ordersChange(`what ${"and then ".repeat(100_000)}`)).toBe(false);
    expect(ordersChange(`what${" ".repeat(400_000)}`)).toBe(false);
    expect(performance.now() - began).toBeLessThan(500);
  });
});

describe("the risk of a goal", () => {
  it.each([
    ["Change how passwords are stored", "high"],
    ["Άλλαξε τον τρόπο που φυλάμε τους κωδικούς", "high"],
    ["Move the database: write the migration", "high"],
    ["Διόρθωσε τις πληρωμές", "high"],
    ["Change the colour of the title", "low"],
    ["Άλλαξε το χρώμα του τίτλου", "low"],
  ] as const)("%s is %s", (goal, risk) => expect(riskOf(goal, [])).toBe(risk));

  it("is also in the places that may change", () => {
    expect(riskOf("Simplify this", ["src/auth/session.ts"])).toBe("high");
    expect(riskOf("Simplify this", ["src/authors.ts", "docs"])).toBe("low");
  });
});

describe("the language of a goal", () => {
  it.each([
    ["Add a dark theme", "en"],
    ["Πρόσθεσε σκούρο θέμα", "el"],
    ["Διόρθωσε τη συνάρτηση parseDate() στο src/dates.ts", "el"],
    ["Κάνε rename το User class σε Person και update τα tests", "mixed"],
    ["", "en"],
    ["12 + 3", "en"],
  ] as const)("of %s is %s", (goal, language) => {
    expect(languageOf(goal)).toBe(language);
    expect(languageOf(goal.normalize("NFD"))).toBe(language);
  });

  it("is found at once in a very long goal", () => {
    const start = performance.now();
    for (const goal of ["α".repeat(100_000), "a ".repeat(50_000), "; ".repeat(50_000)]) {
      languageOf(goal);
      kindOf(goal, true);
      riskOf(goal, []);
    }
    expect(performance.now() - start).toBeLessThan(500);
  });
});
