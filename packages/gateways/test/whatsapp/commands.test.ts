/** The commands of H15 are read as written, in Greek and in English; any other text is free text (plan H15, §0 rule 15). */
import { describe, expect, it } from "vitest";
import { commandOf } from "../../src/whatsapp/commands.ts";

describe("commands", () => {
  it("each command of H15 is read in Greek and in English", () => {
    // The syntax of a command is English as H15 writes it; the words around it may be Greek.
    expect(commandOf("diff SIS-42")).toEqual({ kind: "diff", id: "SIS-42" });
    expect(commandOf("approve SIS-42 A9F3-C21B")).toEqual({
      kind: "approve",
      id: "SIS-42",
      code: "A9F3-C21B",
    });
    expect(commandOf("reject SIS-42 δεν μου αρέσει")).toEqual({
      kind: "reject",
      id: "SIS-42",
      reason: "δεν μου αρέσει",
    });
    expect(commandOf("rollback artifact-7")).toEqual({ kind: "rollback", change: "artifact-7" });
    expect(commandOf("/recall σύμβαση")).toEqual({ kind: "recall", query: "σύμβαση" });
    expect(commandOf("/recall contract")).toEqual({ kind: "recall", query: "contract" });
    expect(commandOf("/remember Η ραντεβού είναι Τρίτη")).toEqual({
      kind: "remember",
      text: "Η ραντεβού είναι Τρίτη",
    });
    expect(commandOf("/voice audio")).toEqual({ kind: "voice", mode: "audio" });
    expect(commandOf("/status")).toEqual({ kind: "status" });
    expect(commandOf("/models")).toEqual({ kind: "models" });
    expect(commandOf("/away on")).toEqual({ kind: "away", on: true });
    expect(commandOf("/away off")).toEqual({ kind: "away", on: false });
    expect(commandOf("/screenshot")).toEqual({ kind: "screenshot" });
  });

  it("the verbs and the card number are read in any letter size, and the code too", () => {
    expect(commandOf("Approve sis-42 a9f3-c21b")).toEqual({
      kind: "approve",
      id: "sis-42",
      code: "A9F3-C21B",
    });
    expect(commandOf("  /STATUS  ")).toEqual({ kind: "status" });
  });

  it("a word that is not a command is free text, Greek or English", () => {
    expect(commandOf("Φτιάξε το bug στο compaction και τρέξε tests")).toBeUndefined();
    expect(commandOf("Run the tests please")).toBeUndefined();
    expect(commandOf("diff of the two files")).toBeUndefined();
    expect(commandOf("approve it, please")).toBeUndefined();
    expect(commandOf("")).toBeUndefined();
  });

  it("a slash that is not known is an unknown command, not a task", () => {
    expect(commandOf("/unknown")).toEqual({ kind: "unknown_slash" });
    expect(commandOf("/away maybe")).toEqual({ kind: "unknown_slash" });
    expect(commandOf("/recall")).toEqual({ kind: "unknown_slash" });
  });

  it("an approve or a reject that names a card is a command, even a wrong one: it is refused, never run as a task", () => {
    expect(commandOf("approve SIS-42 WRONG")).toEqual({
      kind: "approve",
      id: "SIS-42",
      code: "WRONG",
    });
    expect(commandOf("approve SIS-42")).toEqual({ kind: "approve", id: "SIS-42", code: "" });
    expect(commandOf("reject SIS-42 later")).toEqual({
      kind: "reject",
      id: "SIS-42",
      reason: "later",
    });
    expect(commandOf("approve ABCD-1234")).toBeUndefined();
    expect(commandOf("ενέκρινε SIS-42 ABCD-1234")).toEqual({
      kind: "approve",
      id: "SIS-42",
      code: "ABCD-1234",
    });
  });
  it("the Greek names of the commands are read with or without accents, and in any letter size", () => {
    expect(commandOf("/κατάσταση")).toEqual({ kind: "status" });
    expect(commandOf("/ΚΑΤΑΣΤΑΣΗ")).toEqual({ kind: "status" });
    expect(commandOf("/κατασταση")).toEqual({ kind: "status" });
    expect(commandOf("/μοντέλα")).toEqual({ kind: "models" });
    expect(commandOf("/ΜΟΝΤΕΛΑ")).toEqual({ kind: "models" });
    expect(commandOf("/λείπω ναι")).toEqual({ kind: "away", on: true });
    expect(commandOf("/ΛΕΙΠΩ ΝΑΙ")).toEqual({ kind: "away", on: true });
    expect(commandOf("/λειπω οχι")).toEqual({ kind: "away", on: false });
    expect(commandOf("/οθόνη")).toEqual({ kind: "screenshot" });
    expect(commandOf("/ΟΘΟΝΗ")).toEqual({ kind: "screenshot" });
    expect(commandOf("/βοήθεια")).toEqual({ kind: "help" });
    expect(commandOf("/ΒΟΗΘΕΙΑ")).toEqual({ kind: "help" });
    expect(commandOf("/help")).toEqual({ kind: "help" });
    expect(commandOf("/εγγραφή 15555550101 2")).toEqual({
      kind: "subscribe",
      destination: "15555550101",
      days: "2",
    });
    expect(commandOf("/ΕΓΓΡΑΦΗ 15555550101 2")).toEqual({
      kind: "subscribe",
      destination: "15555550101",
      days: "2",
    });
    expect(commandOf("/ακύρωση")).toEqual({ kind: "unsubscribe" });
  });

  it("a Greek name with a word too many is an unknown command, as the English one is", () => {
    expect(commandOf("/κατάσταση τώρα")).toEqual({ kind: "unknown_slash" });
    expect(commandOf("/λείπω μάλλον")).toEqual({ kind: "unknown_slash" });
  });

  it("a Greek verb without its accent, as people type it on a phone, is the same verb and never a task", () => {
    for (const verb of ["ενεκρινε", "ΕΝΕΚΡΙΝΕ", "Ενέκρινε"])
      expect(commandOf(`${verb} SIS-42 ABCD-1234`), verb).toMatchObject({ kind: "approve" });
    expect(commandOf("απερριψε SIS-42 όχι τώρα")).toMatchObject({ kind: "reject" });
    expect(commandOf("ΔΕΣ SIS-42")).toMatchObject({ kind: "diff" });
    for (const verb of ["αναίρεσε", "αναιρεσε", "ΑΝΑΙΡΕΣΕ"])
      expect(commandOf(`${verb} SIS-42`), verb).toEqual({ kind: "rollback", change: "SIS-42" });
    // With more words it is a task, and no change is named by a part of a sentence.
    expect(commandOf("αναίρεσε το τελευταίο commit")).toBeUndefined();
  });

  it("what stands behind the code is part of the code, so that a yes with a condition fits no question", () => {
    expect(commandOf("approve SIS-42 A9F3-C21B but only once")).toEqual({
      kind: "approve",
      id: "SIS-42",
      code: "A9F3-C21B BUT ONLY ONCE",
    });
    expect(commandOf("approve SIS-42 A9F3-C21B  \n")).toMatchObject({ code: "A9F3-C21B" });
  });
});
