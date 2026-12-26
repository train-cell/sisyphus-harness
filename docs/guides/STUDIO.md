# The page in the browser (`sisyphus web`)

The Studio: the pages on this computer in which you begin a task, follow it, see what it changed and what proves it, and take your decisions.
The view of one run was built in M2.7, the frame around it, the panes, the previews and the comments in M7.2 (plan §14, Appendix C, Appendix D,
H13, H15). The server is `packages/bff`, the page is `apps/web`, and the command is `packages/cli/src/commands/web.ts`.

## Open it

```bash
sisyphus web              # the page at http://127.0.0.1:7420, with the code for signing in
sisyphus web last         # the same, at the newest run
sisyphus web -C DIR       # the page sees only this project
```

The terminal shows a code. Type it into the page. A code is good for one browser and for ten minutes, and Enter in the terminal shows the
next one. A session lasts twelve hours, or until you sign out or stop the command with Ctrl-C. Runs that work in the background go on, and the command names those that have not ended.

Without `-C` the page sees every run of this computer and begins new ones in the project of the folder that you are in. With `-C` it sees
only that project: another run looks the same as one that does not exist.

## Where things stand

The pages stand at the side, in the areas Work, Review, History, Learn and Settings. On a narrow window they are behind the menu. `Alt+1` to
`Alt+5` open an area, and `Ctrl+K` (`⌘K` on a Mac) finds a page, a run or a command of the terminal by its Greek or its English name. A command
that has a page opens it, and the line of any other one is copied, so that you can run it yourself. Each part of the frame can be used with the
keyboard alone.

| Page | What it is for |
|---|---|
| Overview (`/`) | The project and its branch, what a run may do, what works or waits, the proof of the last result, and a new task |
| A run (`/runs/ID`) | Its activity, changes, checks and details, the questions it asks, and a word to it while it works |
| Side by side (`/work/split`) | One to four runs in panes |
| Files (`/work/files`) | The files of the project, or of the folder in which a run works (`/work/files/ID`). Only reading |
| Review (`/review`) | Everything that waits for your decision, the larger consequence first, then what ends first |
| History (`/history`) | Every run, by project, branch, end, time and words |
| The turns of a run (`/history/run/ID`) | What the model had in each turn, what changed from the turn before, what the run used and for what, and what you can do with it |
| The steps in time (`/history/trace/ID`) | The turns, requests and tools of a run as bars in time, with a table of the same numbers |

The rest of the pages come with M7.4 and M7.5.

**Side by side.** Each pane names its project, its branch, its model, how much of the context is used, and who writes. A new run beside one that
writes begins in a copy of its own, unless you choose otherwise. On a narrow window you see one pane at a time and go from one to the other with
buttons. Which runs stand there is kept in this browser and nowhere else.

**Previews.** HTML, SVG, Markdown, Mermaid diagrams and pictures (PNG, JPEG, GIF, WebP) can be seen as what they are. See
[below](#what-a-preview-cannot-do) for what they cannot do.

**Comments.** Press the number of a line, in a change, in a file, in the source of a preview or in an answer of the agent (its plan, for example:
"Comment on its lines"), and write what should happen there. With the keyboard: `Tab` reaches the numbers, the arrows go from line to line, `Enter`
opens the field and `Ctrl+Enter` keeps the comment. While you write, the lines stay as they are, also when the file changes. The comments wait in
this window until you send them. Then they are one instruction with the file, the line, the line itself and your words. Signs that nobody sees are
written out in it (`⟨U+200B⟩`), so a file cannot say anything in your name. A run at work gets it after the step that it does, an ended one goes on with a new run in the same
session, and comments on the files of the project become the goal of a new task.

**What you can do with an old run.** Look at it, and nothing runs. Replay its recording: the page shows again what the run said and did, from the
record, and sends nothing. Fork from a turn: a new conversation gets the words up to there, or the words and the files of that turn in a copy of the
project. The page says before the button what the fork will not have. Run again: a new run with the same goal, after a question that names the mode,
the model, the first run's time and tokens, and what is not taken over.

**What a run used.** The turns of a run come with its receipt: useful work, planning, retries, checks and learning apart from each other, the context
that a server read again, the time to the first word, and which model was chosen and why. What nobody measured is called "not measured".
`sisyphus costs --run ID` has the same numbers.

**This computer** (at the foot of the side) shows how full the memory is, how busy the processors and the graphics are, the heat, the power, and
what background work waits for. It asks only while it is open.

## What it can do

- Begin a run in the four modes, open a run by its ID, and see which runs wait for an answer.
- Follow a run from its first event. The page keeps to the end while you are there, and stays where you read when you go up.
- Stand in many windows at once. Each one follows its run over one WebSocket, up to 16 of one browser, and says so when there are more.
- Keep what you have typed and not sent, also in another tab, another pane or a narrower window. Closing the page forgets it.
- Say what it does not know. When no answer comes within 30 seconds (60 for a new run and for the changes), a yes, a stop or a new run is
  shown as uncertain, never as done or refused, and can be sent again without doing it twice.
- Read the changes since the commit of the run, with the files that the run wrote apart from those of anybody else, the checks with their
  output, and the receipt. All of it is the record of the kernel, the same as in `sisyphus review`.
- Allow or refuse a command. The page shows the whole command, the folder in which it runs, the rights, the end of the question and how
  things stand. Nothing is shown as decided before the kernel has said so. The yes begins to work one second after a question has come, and
  again after every change of the questions, so a press that was meant for the one before never counts. The no works at once.
- Stop a run, after a second question.
- Give back what came too late. Words that a person sent to a run, and that the run had no time to read, stand on its page when it has ended.
  A new run in the same session can begin with them, or they are left. Nothing is lost silently, and nothing begins by itself. Words in which
  a stored secret was hidden begin no run: write them again without it.
- Say of an end only what is so. "Done, and the checks passed" stands there when a program has run every check. A run without one says "Done",
  and names what only you can say.

What it cannot do yet:

- **A question about a file** (mode `ask`, tools `edit` and `write`) is answered only in the terminal where the run was started. Its lines
  are not in the record of the kernel, so the page can say that it waits, and nothing more.
- What the program itself cannot do yet answers `ERR_UNAVAILABLE` with status 501. The list is `packages/bff/src/table.ts`, and
  [API.md](API.md) shows it with the reasons.

## A phone

```bash
sisyphus web --home-lan ADDRESS --cert FILE --key FILE    # also an HTTPS way in for phones, at an address of your home network
sisyphus devices                                          # the paired phones, and whether one may answer for you
sisyphus devices allow ID                                 # or: disallow ID, remove ID
```

You ask for the invitation in a session at this computer: four words, good for one phone and for two minutes. They end when you sign out.
The phone types them at the HTTPS address. The page at `127.0.0.1` does not take them, and without `--home-lan` none are given.

- A phone reads the rows that [API.md](API.md) marks as mobile, and no others. It never gets the switches of this computer, the keys, the
  persona or the list of the devices.
- **It answers no question for you unless you say so**, at the invitation or later with `devices allow`. Until then it does not see the
  questions that are addressed to you. The stream of a run still tells it that a question waits, what the run asks for and the short code. The
  code is for the terminal of this computer: the phone cannot answer with it.
- **A change of the harness** can be such a question too. The page shows a phone no line of a change, so it takes the phone's no, and you say yes
  at this computer. A change that asks for new rights, for example the network or a command, never comes to a phone.
- When you withdraw it, here or in the terminal, its next request is refused, and a stream that is open ends within some seconds.

## Stored secrets

The server takes every stored secret out of what it sends, and `***` stands in its place: in answers, streams, files and messages of
errors. It asks the kernel each time. When the kernel does not answer, no text is shown.

A text with something hidden is not saved over the real one. The page gets `ERR_HAS_SECRET` (409), and the file stays as it is: change it at
your computer, or write that part anew. A secret is found also with escapes, in hexadecimal and in
base64. One that a program has turned around or encrypted is not, and seven letters of a secret or fewer stay as they are. In the changes of a
run each line is looked at alone, so a secret in base64 or hexadecimal that goes on over several lines is hidden there only in its first line.

## How it is closed to others

The page is served on `127.0.0.1` and at no other address. With `--home-lan` there is a second way in, for phones alone. Before anything reads a request, `src/guard.ts` compares the
host, the origin and the port letter by letter. `localhost`, a name that points here, a page of another port and a proxy are refused.
Then comes the session with its token, then the project of the run, and at the end the kernel, which decides.

- The code stands in the terminal only: not in the address, in no log and not in the JSON of the command. Without a terminal it is shown
  only with `--print-code`.
- The key of the session is a cookie that no script can read. Cookies know no ports, so the browser also shows it to another program that
  listens on `127.0.0.1` and that you open there. For that reason every request also needs a token. It is given once, when you sign in, and
  is kept only for this port. The cookie alone can read nothing, change nothing and approve nothing.
- Everything that tools, models and files say is shown as text. Signs that a terminal obeys and signs that nobody sees are taken out, or
  written out (`⟨U+202E⟩`) where you decide by them. There that also means joiners, fillers, variants of a letter and every space but the
  usual one, because a command runs with them; the list is `UNSEEN` in `packages/tools/src/text.ts`, and the questions of the terminal use
  it too. In the lines of a changed file pictures and languages keep the joiners that they need. A web address becomes a link only when it leads to a public name.
- Whoever can start programs under your name on this computer can also ask the kernel directly. The page does not protect against them.

## What a preview cannot do

A preview shows what a model, a tool or a file has written, so it may want anything. It is drawn in a frame that is closed four times:

1. What is shown is a picture of the content and not the content: the program of the frame builds the page anew out of a list of allowed parts
   (`src/preview/frame/clean.ts`). There is no script in it, no form, no frame and no address that loads something. Links are only text.
2. The server gives the frame a document of its own with `sandbox allow-scripts`, so it has no origin: no cookies, no storage, and no way to the
   page around it or to a question that waits.
3. The policy of that document loads nothing from anywhere, and only the program with the word of this one answer runs.
4. `Connection-Allowlist: ()` forbids every connection, also the calls between two browsers that no policy knows. A browser that does not know this
   header yet has no such calls in the document instead.

The address of a preview works once, for fifteen seconds, and only for the session that asked. A text above 200,000 signs and a file that cannot be
drawn stand there as text. The tests send many hostile pages through it (`e2e/support/hostile.ts`), and a server beside them listens for
anything that gets out. Every page is tried twice: without the walls it must get out, or it would prove nothing.

A text can also keep the browser busy for ever, with a page of a few lines. `Document-Isolation-Policy` gives each preview a process of its own in
Chrome, Edge and Brave, so the page around it and the next preview go on. Safari and Firefox do not know this word: there such a text stops its
window until you close it, and the other windows go on. The page says that the preview is being drawn for as long as it is not there, and
"Show as text" always works beside it.

What we have not tried: previews in browsers other than Chromium. What stands here about Safari and Firefox comes from the same Chromium without
the word, where the window stopped.

## Add a page

Each area has a file `src/studio/<area>/pages.ts` that lists its pages. An interface plugin is the same in a folder of its own,
`src/organs/<ID>/pages.ts`, and its pages stand below `/organs/<ID>`. It is code inside of the page, so it is Ring 1: a person reads and merges it.
`e2e/fixtures/organs/weather` is a small whole one, and `e2e/organs.spec.ts` builds the page with it. Use the controls of `src/ui`, the reads of
`src/api` and the words of both languages; a page that fails shows its failure in its own place, and the others go on.

## Work on it

```bash
pnpm --filter @harness/web build                         # the page, into apps/web/dist (not in git)
pnpm exec playwright install --only-shell chromium       # the browser of the tests, once, into .cache/playwright (needs the network)
pnpm exec playwright test -c apps/web/playwright.config.ts
PAGE_PICTURES=/some/folder pnpm exec playwright test -c apps/web/playwright.config.ts looks    # pictures of every view
```

`scripts/env.sh` has to be read first: it keeps the browser inside of the project. The tests build the page, start a kernel in a folder of
their own and answer as a recorded model, so they need no network. `scripts/check.sh --full` runs them as the step `test-browser`.

The messages between both sides are the types in `packages/bff/src/wire.ts`. The page has three places for what it knows: TanStack Query
for what the server says, one reducer (`src/run/timeline.ts`) for the events of a run, and small stores for what only this browser knows: the look (`src/ui/layout.ts`), the panes (`src/studio/work/split-store.ts`), the comments
that are not sent yet (`src/preview/comments.ts`) and the words that stand in a field (`src/ui/draft.ts`).
