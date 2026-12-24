# The page in the browser (`sisyphus web`)

One page on this computer that follows a run, shows what it changed and what proves it, and takes your yes or no. Built in M2.7 (plan
Appendix C, Appendix D, H13, H14 P1). The server is `packages/bff`, the page is `apps/web`, and the command is
`packages/cli/src/commands/web.ts`.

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

## What it can do

- Begin a run in the four modes, open a run by its ID, and see which runs wait for an answer.
- Follow a run from its first event. The page keeps to the end while you are there, and stays where you read when you go up.
- Stand in many windows at once. Each one follows its run over one WebSocket, up to 16 of one browser, and says so when there are more.
- Say what it does not know. When no answer comes within 30 seconds (60 for a new run and for the changes), a yes, a stop or a new run is
  shown as uncertain, never as done or refused, and can be sent again without doing it twice.
- Read the changes since the commit of the run, with the files that the run wrote apart from those of anybody else, the checks with their
  output, and the receipt. All of it is the record of the kernel, the same as in `sisyphus review`.
- Allow or refuse a command. The page shows the whole command, the folder in which it runs, the rights, the end of the question and how
  things stand. Nothing is shown as decided before the kernel has said so. The yes begins to work one second after a question has come, and
  again after every change of the questions, so a press that was meant for the one before never counts. The no works at once.
- Stop a run, after a second question.

What it cannot do yet:

- **A question about a file** (mode `ask`, tools `edit` and `write`) is answered only in the terminal where the run was started. Its lines
  are not in the record of the kernel, so the page can say that it waits, and nothing more.
- Everything else of Appendix C answers `ERR_UNAVAILABLE` with status 501. The list is `packages/bff/src/routes/catalog.ts`; it gets
  shorter with M7.1.

## How it is closed to others

The server listens on `127.0.0.1` and has no setting for another address. Before anything reads a request, `src/guard.ts` compares the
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
for what the server says, one reducer (`src/run/timeline.ts`) for the events of a run, and a small store for theme, language and tab.
