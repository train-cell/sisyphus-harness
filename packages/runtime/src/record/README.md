# Show me once

A person shows a workflow once. The harness writes the list of its steps, the person changes and accepts it, and the result is a
skill on probation (plan §9.2). Until the promotion gate has decided, no AI sees this skill. The command is `learn show`
(`packages/cli/src/commands/learn-show.ts`). Nothing brings such a skill before the gate yet.

## The way

1. `ShowOnce.record(order, recorder, signal)` keeps the events in `$APP_HOME/recordings`, without anything that may not be kept.
2. `ShowOnce.review(id)` gives the draft: steps, inputs, expected result, check and open questions. When the recording has several
   workflows in it, it gives the groups of steps, and `review(id, [1])` makes the draft of one of them.
3. `changeDraft(draft, edit)` changes one thing, and `ShowOnce.look(draft)` shows the text, what is missing and what is wrong.
4. `ShowOnce.accept(id, [{ draft, seen }])` puts it on probation. `seen` is the `sha256` of the look that the person said yes to.
   `ShowOnce.refuse(id)` forgets it. Both remove the events. When corrections have taught the skill something since it was shown,
   their lines are in the text of the look and stay in the new version.

See it with a recorded file and the real kernel, without any screen (build the kernel first with
`bash scripts/check.sh --only build-rust`):

<!-- check: run at=checkout timeout=300 -->
```bash
node packages/runtime/test/record/show-record.ts
```

## What is never kept

- fields for passwords, codes and payments, and everything while macOS protects the keyboard
- password managers, banks, private windows, and a browser that does not say whether its window is private (Safari says nothing,
  so it is never recorded)
- typed text, unless the person has named its field as an input before the recording
- the words of a row, a cell, a picture or any other text that was clicked: somebody has written them. The draft asks what it was.
- in mail, chats and notifications, also in a browser, everything but the words that the program brings along, such as `Send` or
  `Inbox` (`messages.ts` has the lists). A program for messages that is not on the list is treated like every other program, so
  the person should add it to the block list.
- keys, card numbers and bank accounts in any title, name or path

The titles of all other windows and the names of buttons, menus and links are kept. They can have names of people in them, so the
rules for private data look at the text of the skill once more, and the person sees every line before it is stored. The events are
removed after the decision, and after 24 hours at the latest: by a program that has `Recordings` open, by the lasting program
(`daemon`), or with the next command of the person, whatever it is. After that time nobody can read them before that either.

## The real recorder

`macRecorder(flags)` works only when all of this is true:

- the switch `record.screen` is on (it is off by default)
- the owner has allowed it in System Settings, Privacy & Security, Accessibility. The recorder does not ask for it, it only says that
  it is missing.
- its red sign is visible. Without the sign it ends. The sign is on the main screen and not on a second one.

The Escape key stops it. While the cursor is in a field for a password, macOS hides every key from it, also Escape. Leave the field
first. Nothing is recorded in the meantime. It also stops when the harness ends, and after 30 minutes.

`mac/recorder.swift` was type-checked and has never been started. Try it by hand before anybody relies on it, with these first:
a click from a normal window into a private one of the same browser, a password on a web page, a row in a mail program, and the end
of the title of a private window in the language of the computer.

## What it cannot tell

- two workflows in the same application: they stay one list, and the person takes steps out
- files that are moved or deleted in the Finder: only the clicks are seen
