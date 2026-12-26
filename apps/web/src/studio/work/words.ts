/** The words of the pages about work: several runs side by side. */
import { wordsOf } from "../../words/index.ts";

export const useWorkWords = wordsOf(
  {
    split: {
      title: "Side by side",
      about: "Up to four runs, each with its own project, branch and model. They share one queue.",
      add: "Add a pane",
      full: "Four panes are the most.",
      panes: "Panes",
      pane: (n: number) => `Pane ${n}`,
      empty: "nothing yet",
      close: (name: string) => `Close the pane “${name}”`,
      choose: "What should stand here?",
      runs: "A run that there is",
      noRuns: "There is no other run.",
      begin: "Or a new one",
      model: "Model",
      isLocal: "on this computer",
      context: "Context",
      full_by: (percent: string, window: string) => `${percent} of ${window} tokens`,
      used: (used: string) => `${used} tokens in the last request`,
      most: (text: string) => `at most ${text}`,
      notKnown: "not known yet",
      writer: "Who writes",
      nobodyEnded: "nobody, it has ended",
      nobodyReads: "nobody, it only reads",
      ownCopy: "this run, in a copy of its own",
      thisRun: "this run",
      withOthers: (n: number) =>
        n === 1
          ? "this run, and 1 more in the same folder"
          : `this run, and ${n} more in the same folder`,
    },
  },
  {
    split: {
      title: "Δίπλα δίπλα",
      about:
        "Έως τέσσερις εκτελέσεις, η καθεμία με δικό της έργο, κλάδο και μοντέλο. Μοιράζονται μία σειρά αναμονής.",
      add: "Πρόσθεσε παράθυρο",
      full: "Τα παράθυρα είναι το πολύ τέσσερα.",
      panes: "Παράθυρα",
      pane: (n) => `Παράθυρο ${n}`,
      empty: "τίποτα ακόμη",
      close: (name) => `Κλείσε το παράθυρο «${name}»`,
      choose: "Τι να στέκει εδώ;",
      runs: "Μια εκτέλεση που υπάρχει",
      noRuns: "Δεν υπάρχει άλλη εκτέλεση.",
      begin: "Ή μια καινούργια",
      model: "Μοντέλο",
      isLocal: "σε αυτόν τον υπολογιστή",
      context: "Πλαίσιο",
      full_by: (percent, window) => `${percent} από ${window} tokens`,
      used: (used) => `${used} tokens στην τελευταία ερώτηση`,
      most: (text) => `το πολύ ${text}`,
      notKnown: "άγνωστο ακόμη",
      writer: "Ποιος γράφει",
      nobodyEnded: "κανείς, τελείωσε",
      nobodyReads: "κανείς, μόνο διαβάζει",
      ownCopy: "αυτή η εκτέλεση, σε δικό της αντίγραφο",
      thisRun: "αυτή η εκτέλεση",
      withOthers: (n) =>
        n === 1
          ? "αυτή η εκτέλεση, και άλλη 1 στον ίδιο φάκελο"
          : `αυτή η εκτέλεση, και άλλες ${n} στον ίδιο φάκελο`,
    },
  },
);
