---
name: update-dependency
description: Moves a library, tool or runtime to a newer version and finds out what that breaks. Use it for upgrades and for a known hole in a dependency.
metadata:
  triggers-en: "update the dependency; update dependencies; upgrade the library; upgrade to version; bump the version; bump dependency; outdated packages; new version of the library; vulnerable dependency"
  triggers-el: "αναβάθμισε τη βιβλιοθήκη; αναβάθμιση βιβλιοθήκης; αναβάθμισε στην έκδοση; ενημέρωσε τις εξαρτήσεις; ενημέρωσε τη βιβλιοθήκη; ενημέρωσε τα πακέτα; παλιά πακέτα; ευάλωτη εξάρτηση; νέα έκδοση της βιβλιοθήκης"
  not-for: "update the docs; update the readme; release a new version; ενημέρωσε το readme"
---

# Update a dependency

1. Say why: a hole, a bug, a feature, or age. "It is newer" alone is a weak reason.
2. Read the changes between your version and the new one: the changelog and the notes about breaking changes. Look at the source of
   the project, not at memory.
3. Look at what comes with it: license, new sub-packages, scripts that run at installation, the age of the release. A release that
   is only some hours old can wait.
4. Change one dependency in one commit, together with its lock file, with the package manager of the project. Never edit a lock file
   by hand.
5. Search for every use of what changed. Repair the callers instead of silencing the warnings.

## Check

- A clean installation from the lock file works.
- Types, tests and one real run of the program pass. The part that uses the library was really used in that run.
- The lock file changed only for this dependency and what it needs.

Report the old and the new version, why, what broke and how you repaired it, and how to go back.
