/** Why a hit ranked, in Greek (R14): each form the program gives, alone or with the search by meaning, has its Greek. Plain values, no page. */
import { expect, test } from "@playwright/test";
import { reasonInGreek } from "../src/studio/memory/reason.ts";

test.describe("the reason of a hit, in Greek", () => {
  test("each form of the words part has its Greek", () => {
    expect(reasonInGreek("it was named")).toBe("ζητήθηκε με το όνομά της");
    expect(reasonInGreek("the words as they were typed")).toBe("οι λέξεις όπως γράφτηκαν");
    expect(reasonInGreek("the words, with other accents or signs between them")).toBe(
      "οι λέξεις, με άλλους τόνους ή σημεία ανάμεσά τους",
    );
    expect(reasonInGreek("other forms of the words: θύρα, θύρες")).toBe(
      "άλλες μορφές των λέξεων: θύρα, θύρες",
    );
    expect(reasonInGreek("2 of the 3 words")).toBe("2 από τις 3 λέξεις");
  });

  test("the search by meaning has its Greek, with the decimal comma", () => {
    expect(reasonInGreek("alike in meaning (0.42)")).toBe("μοιάζει στο νόημα (0,42)");
  });

  test("a reason with both parts is read as each part, joined by και", () => {
    expect(reasonInGreek("the words as they were typed and alike in meaning (0.42)")).toBe(
      "οι λέξεις όπως γράφτηκαν και μοιάζει στο νόημα (0,42)",
    );
    expect(reasonInGreek("other forms of the words: θύρα and alike in meaning (0.07)")).toBe(
      "άλλες μορφές των λέξεων: θύρα και μοιάζει στο νόημα (0,07)",
    );
  });

  test("a reason of another form is shown as it came", () => {
    expect(reasonInGreek("a form that the program may give later")).toBe(
      "a form that the program may give later",
    );
  });
});
