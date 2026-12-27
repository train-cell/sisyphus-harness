/** The few words of the frame. It shares nothing with the page around it, so it has them itself. */
export interface FrameWords {
  readonly picture: string;
  readonly done: string;
  readonly notDone: string;
  readonly source: string;
  readonly broken: string;
  readonly empty: string;
  readonly failed: string;
  readonly noPicture: string;
  /** For whoever does not see the picture of a web page. What the page says stands in the words of the same run. */
  readonly ofPage: string;
}

export const WORDS: Readonly<Record<"en" | "el", FrameWords>> = {
  en: {
    picture: "Picture not loaded",
    done: "Done",
    notDone: "Not done",
    source: "The text of this diagram",
    broken: "This diagram cannot be drawn, so its text stands here.",
    empty:
      "Nothing can be seen here without its scripts, and they do not run in a preview. This is its text:",
    failed: "This cannot be shown as a preview. This is its text:",
    noPicture: "This file begins like a picture, but it cannot be drawn.",
    ofPage: "A web page as the browser of the run has seen it",
  },
  el: {
    picture: "Η εικόνα δεν φορτώθηκε",
    done: "Έγινε",
    notDone: "Δεν έγινε",
    source: "Το κείμενο του διαγράμματος",
    broken: "Το διάγραμμα δεν μπορεί να σχεδιαστεί, οπότε εδώ είναι το κείμενό του.",
    empty:
      "Χωρίς τα script του δεν φαίνεται τίποτα εδώ, και στην προεπισκόπηση δεν τρέχουν script. Αυτό είναι το κείμενό του:",
    failed: "Αυτό δεν μπορεί να προβληθεί. Αυτό είναι το κείμενό του:",
    noPicture: "Το αρχείο αρχίζει σαν εικόνα, αλλά δεν μπορεί να σχεδιαστεί.",
    ofPage: "Μια ιστοσελίδα όπως την είδε ο περιηγητής της εκτέλεσης",
  },
};
