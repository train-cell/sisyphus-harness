# Memory: files, index and search

Decision D23, for M3.1 (plan §9.1, Appendix H7).

## Context

The plan makes Markdown files the source of truth and SQLite an index that can be rebuilt. It asks that private,
expired and unconfirmed notes never appear, that a correction takes effect on everything made from the old claim, and
that Greek is found as people type it. It leaves open who decides, what a confirmation covers, and how Greek word
forms are handled.

## Decision

- **The kernel decides what may be seen.** Python reads the files and proposes; the kernel applies project,
  visibility, validity and probation in the query itself. A vector, a cache or a caller cannot show a note that the
  kernel does not return.
- **A confirmation covers a claim, not a file.** Its digest is over project, layer, title, subject, tags, text, start and
  what it replaces. Another text waits again; the same text under another name keeps its decision.
- **Decisions are a table of their own** (`memory_decisions`, append only), not columns of the index. So the index can
  be emptied without losing a yes or a no.
- **Two conversations confirm only what a person said**: separate conversations of a person, in the same project, each with words of
  the person in it, the origin `user`, and no note that still holds with other text about the same subject or named as the one that is
  corrected. Everything else needs the person.
- **A correction works when it is confirmed.** A proposal ends nothing, and neither does a confirmed correction of a proposal end what
  the proposal wanted to correct. The answer to the approval names such a claim (`still_in_force`).
- **Search text is folded in one place, by one version** (`fold` in the ledger). Notes that were folded by older rules are
  asked for again.
- **Word forms are data** (`crates/harness-tokenizer/src/search/rules.json`): families of endings and a list of aliases,
  applied to the question and not to the index. A form counts less than the word itself and the hit says which one matched.
  There is no stemmer: a stem that is wrong hides a note, while a form that is wrong only adds one low in the list.
- **A score comes from the text alone** (`crates/harness-ledger/src/question.rs`): how often the words are said in it, where, and how long it
  is. The `bm25` of SQLite is not used, neither for the score nor for the order, because it counts every row of the index: a score would
  tell how common a word is in other projects and in hidden notes. The price: a rare word of a question weighs as much as a common one.
- **The search by meaning is a guest.** It uses a model that already answers on this machine and starts none. Without
  it the words still work, and the answer says so.
- **Forgetting empties what it can and names the rest.** Deleted pages are overwritten, the write-ahead file is
  emptied, kept answers that name the note are deleted. Backups are named, not deleted. While another program reads the database,
  the write-ahead file keeps the words. Then the answer is `ERR_LOCKED` and not success, and the forget stays open until it is finished.

## Consequences

- Several programs may use one vault: a lock file orders them, and every operation first brings the index in line
  with the files. An editor holds no lock, so a file is compared again before its passage is shown and before the
  harness changes a member of its header. Between that look and the rename are microseconds in which an edit could be lost.
- A search costs a look at the folder. With 5,000 notes that is about 25 ms.
- Greek forms with a changed stem (`παίρνω`, `πήρα`) are not found by words, nor are synonyms. That is the work of the search by meaning.
- The thresholds between the steps are guesses until the experiment E4 has run with a real model.
- The index has more columns than Appendix A lists, and one table more. Appendix A's columns are all there.

## How to undo it

Delete `memory_notes`, `memory_fts` and `cache/memory-vectors.sqlite`, and run `rebuild`. The files and the table of decisions
are enough to make everything else again. To leave the harness, copy the folder: the notes are plain Markdown.
