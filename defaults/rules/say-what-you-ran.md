---
name: say-what-you-ran
# These words say that something works without having seen it.
where: text
triggers:
  - should work now
  - should now work
  - should be fixed now
  - should pass now
  - tests should pass
  - θα πρέπει να δουλεύει
  - πρέπει να δουλεύει τώρα
  - λογικά δουλεύει
  - λογικά περνάνε
  - τώρα πρέπει να περνάει
---

"Should work" says that nobody has looked. Run the check that proves it: the failing test, the command of the user, or the
program itself. Then say what you ran and what came out. If you cannot run it here, say plainly that it was not checked and
why, and give the user the command.
