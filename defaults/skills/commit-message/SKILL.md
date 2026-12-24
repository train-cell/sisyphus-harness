---
name: commit-message
description: Writes the message of a commit from what really changed. Use it when a commit message or a text for a pull request is needed.
metadata:
  triggers-en: "commit message; message for this commit; write a commit; describe the commit; pull request description; PR description"
  triggers-el: "μήνυμα commit; μήνυμα για το commit; μήνυμα του commit; γράψε commit; περιγραφή του PR; περιγραφή για το pull request"
  not-for: "revert the commit; last commit broke; which commit; find the commit; ποιο commit"
---

# Write a commit message

1. Read what is staged (`git diff --cached`), not what you remember. When it holds two separate changes, say so and propose two
   commits.
2. Look at the last ten messages (`git log --oneline -10`) and keep the form and the language of the project.
3. First line: what the change does, at most 72 letters, as an order or in the form of the project ("Refuse an empty name").
   No full stop. No "various fixes".
4. After an empty line: why, and what a reader could not see in the diff: the cause of a bug, a choice, a limit. Leave it out when
   there is nothing to say.
5. Numbers and results only when you saw them. Names of issues only when they were given to you.

## Check

- Somebody who reads only the first line knows what changed.
- Every statement can be found in the diff or in the output of a command that you ran.
- There is no secret, no private path and no personal data in the text.

Show the message. Commit only when you were asked to.
