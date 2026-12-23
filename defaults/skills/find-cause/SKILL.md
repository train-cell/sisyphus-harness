---
name: find-cause
description: Finds the cause of an error that nobody understands yet, before anything is changed. Use it for a crash, a wrong result or something that happens only sometimes.
metadata:
  triggers-en: "find the cause; find out why; root cause; it crashes; crashes sometimes; app crashes; stopped working; does not work anymore; wrong result; debug this; strange error; happens only sometimes"
  triggers-el: "βρες την αιτία; βρες γιατί; δεν δουλεύει; δεν λειτουργεί; σταμάτησε να δουλεύει; κρασάρει; κολλάει; λάθος αποτέλεσμα; περίεργο σφάλμα; βγάζει σφάλμα; συμβαίνει μόνο μερικές φορές"
---

# Find the cause

1. Write down exactly what happens, what should happen, and since when. Keep the full error text.
2. Make it happen again with the smallest input that still shows it. If you cannot, collect what differs between the good and the
   bad cases: data, version, time, machine, order.
3. Write down two or three possible causes. For each: what would you see if it were true, and what would show that it is not?
4. Test the one that is cheapest to rule out. Change one thing at a time, and take each change back. `git bisect` finds the commit
   when it once worked.
5. Follow the wrong value back to the place where it is first wrong. The place where the error shows is often not the place where it
   begins.

Change nothing for good before you can say: "It happens because X, and here is the proof."

## Check

- You can switch the error on and off with the cause alone.
- The cause explains everything that was seen, also the cases in which it worked.

Report the cause, the proof, what you ruled out, and the smallest repair. When you did not find it, say what you know now and which
observation is missing.
