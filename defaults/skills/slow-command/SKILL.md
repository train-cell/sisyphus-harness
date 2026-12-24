---
name: slow-command
description: Finds what makes a command, a build or a page slow, by measuring, and improves that one thing. Use it when something takes too long.
metadata:
  triggers-en: "takes too long; is slow; very slow; so slow; slow build; slow query; slow command; make it faster; speed up; performance problem; why does it take so long"
  triggers-el: "αργεί; αργεί πολύ; είναι αργό; πολύ αργό; αργό build; καθυστερεί; να γίνει πιο γρήγορο; κάνε το πιο γρήγορο; πρόβλημα απόδοσης; παίρνει πολλή ώρα; επιτάχυνε"
  not-for: "slow down; go slower"
---

# Find what is slow

1. Measure first: the same command three times, cold and warm, and write down the times. Say what "fast enough" is, from the
   request or from the project.
2. Find out where the time goes before you change anything: a profiler, `time` for each part, the log with timestamps, the plan
   of the query. Waiting (disk, network, a lock) and computing need different repairs.
3. Take the largest part. Look for work that is done twice, in a loop, or for nothing: a query for each row, a file that is read
   again and again, a cache that never hits.
4. Change one thing. Measure in the same way. Keep it only when the gain is larger than the difference between two runs of the
   same thing.
5. Stop when it is fast enough. Speed that makes the code hard to read needs a reason with a number.

## Check

- The numbers before and after come from the same command on the same machine, at least three times each.
- The results of the program are the same as before, and its tests pass.

Report where the time went, what you changed, both numbers, and what the next largest part is.
