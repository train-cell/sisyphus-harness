---
name: review-diff
description: Reviews a change before it is merged and names only what is really wrong, with the place and a case that shows it. Use it for a diff, a branch or a pull request.
metadata:
  triggers-en: "review my changes; review this diff; review the diff; review this branch; review the pull request; review this PR; code review; check my changes; look over my changes"
  triggers-el: "έλεγξε τις αλλαγές; έλεγχος αλλαγών; δες τις αλλαγές; κοίτα το diff; έλεγξε το diff; κάνε review; έλεγξε το PR; δες το PR; αξιολόγησε τις αλλαγές"
  not-for: "answer the review; review comments; σχόλια του review"
---

# Review a diff

1. Find out what the change is for: the request, the issue or the commit message. Without that you can only judge the form.
2. Read the whole diff once. Then read around it: who calls the changed code, and which tests cover it.
3. Look for what breaks: wrong results at the edges (empty, zero, one, many, Greek text, two at once), errors that disappear,
   rights and secrets, data that is lost, promises to others that changed without a word.
4. For each finding write the file and line, what happens, and the input that makes it happen. Try it when that is cheap.
   What you cannot show is a question, not a finding.
5. Leave out taste. The formatter and the linter speak about form.

## Check

- Every finding names a place and a case. None of them is a guess that you did not mark as one.
- You read every changed file, or you say which ones you did not read.

Report the findings with the worst first, then the questions, then one line about what you checked. "No findings" is a good
answer when it is true. Change nothing unless you were asked to.
