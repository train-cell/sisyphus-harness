---
name: refactor-safely
description: Changes the form of code without changing what it does, in small steps that are each checked. Use it to split, move, rename or simplify working code.
metadata:
  triggers-en: "refactor; split this file; split this function; extract a function; clean up this code; simplify this code; rename this function; move this code; remove duplication; remove dead code"
  triggers-el: "αναδιοργάνωσε τον κώδικα; αναδιάρθρωση κώδικα; καθάρισε τον κώδικα; απλοποίησε τον κώδικα; σπάσε το αρχείο; χώρισε το αρχείο; χώρισε τη συνάρτηση; μετονόμασε τη συνάρτηση; κάνε refactor; αφαίρεσε τον νεκρό κώδικα"
  not-for: "rename the project; change the behavior"
---

# Change the form, keep the behavior

1. Run the tests of the code first. When they do not cover what you are going to move, write tests for what it does today, also for
   what looks odd.
2. Name the goal in one sentence: which reader or which next change becomes easier? Without an answer, leave the code alone.
3. One kind of change at a time: move, or rename, or split. Never together with a repair or a new feature.
4. After each step: types, tests, then the next step. A step that you cannot check in a minute is too large.
5. Search for users that no compiler sees: names in texts, settings, SQL, documents and other languages.
6. An error that you find on the way is written down and not repaired here.

## Check

- The same tests pass before and after, without a change to what they expect.
- Public names, output, error codes and files are the same, or the change was asked for.
- The diff has nothing that does not serve the goal.

Report what is easier now, what you moved where, and the errors that you saw and left.
