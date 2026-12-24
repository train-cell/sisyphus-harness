---
name: history-of-others
where: calls
tools: [bash]
triggers:
  - git push --force
  - git push -f
  - git push origin --force
  - git push origin -f
  - git push origin +
  - main --force
  - master --force
  - --force-with-lease
  - git reset --hard origin
  - git clean -fd
  - git clean -fdx
  - git clean -xfd
  - git checkout -- .
  - git stash drop
  - git stash clear
---

This command throws away work that may exist nowhere else: commits of others, or changes that were never committed. Look first
what would be lost (`git status`, `git log`, `git stash list`). Do it only when the user has asked for exactly this. Otherwise
say what you want to do and what it would delete, and wait for an answer.
