---
name: fix-failing-test
description: Finds out why a test fails and repairs the cause, never the test alone. Use it when a test or a check in CI is red.
metadata:
  triggers-en: "test fails; failing test; broken test; test is red; red CI; CI fails; CI is red; make the tests pass; tests do not pass; flaky test"
  triggers-el: "τεστ αποτυγχάνει; αποτυχημένο τεστ; τεστ δεν περνάει; δεν περνάνε τα τεστ; τεστ δεν περνούν; σπασμένο τεστ; τεστ έσπασε; κόκκινο τεστ; τεστ είναι κόκκινο; φτιάξε το τεστ; να περάσουν τα τεστ; CI αποτυγχάνει; CI κόκκινο"
  not-for: "write a new test; add a test; add tests; γράψε ένα τεστ; γράψε τεστ; πρόσθεσε τεστ"
---

# Fix a failing test

1. Run exactly the failing test, alone, and keep its output. If it passes alone, run it with its neighbours and in another
   order: then the tests share something (a file, a port, a clock, a global value).
2. Read the assertion and the code that it checks. Say in one sentence what was expected, what came, and why.
3. Decide which of the two is wrong. The test is the promise. Change the test only when the promise itself changed, and say
   where that was decided.
4. Make the smallest change of the cause. Do not raise a timeout, add a retry, catch the error or skip the test to make it
   green.
5. If nothing covered the cause directly, add one small test for it. It has to fail without your change.

## Check

- The test failed before the change and passes after it, several times in a row when it failed only sometimes.
- The whole test file and the tests of the code that you changed pass.
- The number of tests that run did not go down.

Report the cause in one or two sentences, what you changed, and the commands that you ran.
