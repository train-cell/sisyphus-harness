# The desktop app (`apps/desktop`)

A small window for macOS around the Studio of `sisyphus web`, with a sign in the menu bar. It has no
power of its own: it starts the command `web` as its child, shows the page that the child serves, and everything that the menu bar does goes
through the same routes as the page. It never opens the socket of the kernel, never reads the ledger and holds no key. The terminal and the
page in the browser work without it.

## Build and open it

<!-- check: reason it builds an app and a disk image, which takes minutes -->
```bash
apps/desktop/build.sh             # the app and a disk image in .cache/desktop/
apps/desktop/build.sh --measure   # the same, and the numbers in docs/desktop.measured.json
```

### Open it from the terminal

<!-- check: help it opens a window -->
```bash
sisyphus app          # the app, or the front window when it is open already
sisyphus app last     # the same, at the conversation of your last task
```

It looks for the app in `.cache/desktop/` of the checkout, in `/Applications` and in the `Applications` of your home folder, and takes only one that
has the name of this program in its description. macOS opens it (`/usr/bin/open`), and the conversation goes along as the link that is described
[below](#how-it-is-closed). The app is told which home and which program it works with, so from a checkout nothing has to be set up: the small file
that starts the checkout is written to `run/desktop-program` of the app folder. No other variable of your terminal goes to it, and so no key. An app
that is open already keeps its home and its program. Over ssh nothing opens, because the window would be on the other screen.

### Where it finds its program

Nothing is signed or installed. The app holds no Node and no kernel, so it is small, and it needs a harness that is there. It looks for the
program in this order, and a place that names a program that cannot be used is an error, never a reason to take the next one:

1. `HARNESS_PROGRAM` in its environment, for tests and developers,
2. `Contents/Resources/program.json` in the app, `{"program": "/an/absolute/path"}`, for a package that knows its place,
3. `$APP_HOME/program/current/bin/sisyphus`, the place of an installed harness ([how it gets there](INSTALL.md)),
4. `opt/sisyphus/bin/sisyphus` in `/opt/homebrew`, then in `/usr/local`: the formula of Homebrew. Another program of this name in its `bin` is not started.

`sisyphus app` does this for you. By hand, from a checkout, with a small file that starts it:

<!-- check: reason it opens the app in a window on the screen -->
```bash
printf '#!/bin/sh\nexec node "%s/packages/cli/src/bin.ts" "$@"\n' "$PWD" > .cache/desktop/program && chmod +x .cache/desktop/program
HARNESS_PROGRAM="$PWD/.cache/desktop/program" .cache/desktop/Sisyphus.app/Contents/MacOS/desktop
```

## What it does

**The window** signs itself in. The child gives a code, the window opens the page with the code behind a `#`, and the page takes it out of the
address before it asks the server anything. After twelve hours, or when you have signed out, `⌘R` (View, Sign In Again) signs in anew. One
window works for one home: a second start brings the first one to the front and ends.

**The menu bar** says how many questions wait, and has switches for learning (growth, evolution), away mode and notifications. It asks the
server every few seconds and after each change. When nobody knows a state it says "unknown" and never "on". Turning something on asks
first, turning it off goes at once. A question of a run is answered in the window, never here. "Folder for new work…" chooses where the page
begins it.

**Notifications** are off until you turn them on. They come for a new question and for the end of a planned job, and they say only that
something waits: no command, no path, no name of a run. Each kind comes once a minute at the most. What came meanwhile is counted in the next
one, a question that was answered meanwhile is not told, and the new notification takes the place of the one before of its kind. They need
the built app, not the bare program.

**The end.** Closing the window ends the view, and the sign in the menu bar stays, if you have not switched that off. Quit ends the page and
its server, and says how many tasks go on in the background, or that nobody knows it when no answer comes in three seconds. The kernel and
those tasks do go on. Quit does not wait for a harness that is just starting. When the app crashes or is killed, its child sees that and ends
by itself, also when it was killed with `SIGKILL`.

**When something is missing** the window says it in a sentence and offers to try again: no program, no kernel, a kernel of another version, a
home that somebody else can write to. When the server has ended by itself, the page leaves its address at once, because another program could
get the same port, and the window says "The page has ended" with a way to open it anew. The menu bar then knows nothing, and nothing is
started again behind you. When the kernel has ended, the server starts exactly one again, as it does for a page in the browser. When a change
of the menu bar gets no answer, the app says that nobody knows whether it was done.

What you choose is kept in `$APP_HOME/config/desktop.json` (notifications, the menu bar, the folder). A file that cannot be read turns
nothing on, and a folder that has gone is left out.

## The first guide

The start page of the Studio shows "New here?" until you have seen it or put it away, in the browser too. It leads to `/learn/first`: what
the doctor finds missing, which models already answer on this computer, and what a phone needs. Each step can be left out, nothing is asked
before you press, and no setting is changed. The last step leads to the page where phones are connected. The models step asks only the ports that `sisyphus models find` asks. That it was seen stands in
`$APP_HOME/config/first-guide.json`.

## How it is closed

- The window shows one address: `http://127.0.0.1:PORT/` of the child that it has started itself. Another address is refused. A link to an
  outside web page is shown whole in a question, with letters that look alike written out, and only a yes gives it to your browser. There are
  no new windows, no downloads and no files. Other programs of this computer are outside
  too: `localhost` and every other name of this computer are refused, and a download is stopped before anything is asked for.
- One kind of link can be called from outside, by any program and any page: `sisyphus://session/ID`. It shows that conversation in the window and
  does nothing else: it starts no task, answers no question and types nothing. The ID stands in the list of `sisyphus sessions`. A link that was
  cut, or that asks for anything else, opens nothing and says so, and the window stays where it was. The page that is open goes there without being
  loaded again, so a task or a word to a run that you were writing is still there when you go back. In a browser the same place is `/s/ID` of the
  Studio, after the usual sign-in.
- The page can call nothing of the system. The table of native commands (`core/src/bridge.rs`) is empty, no part of the window library is
  opened for the page, and the developer tools are not in the released program.
- The lines of the child are read strictly and with a limit. An answer of another shape ends the start.
- The app asks nobody outside of this computer: no updates, no numbers.

The code is in two parts. `core` holds everything that needs no window, and its tests start the real `web` with a real kernel. `src-tauri`
draws: the window, the menus, the questions of the system.

## Tests

<!-- check: reason it builds the page and the app, and starts a browser -->
```bash
pnpm --filter @harness/web build                                  # the page that the command serves
HARNESS_KERNEL_BIN=/path/to/harness-kernel cargo test --manifest-path apps/desktop/Cargo.toml
pnpm exec playwright test -c apps/web/playwright.config.ts first.spec.ts fragment.spec.ts
```

No test shows a window, sends a notification or puts something into the menu bar. The app has `--check FILE` for that: a window that is
never shown loads the real page and signs in. The page then tries sixteen calls that it must not make, links that lead outside, and twelve
ways to reach another program of this computer, which listens and hears nothing. It draws one preview as the Studio does. At last its server
ends, another program takes the port, and the page must be gone from there. The program writes what it has found and measured into the file
and ends after about a minute at the latest. A window that is open in the same home is left alone, and the check says that it could not run.

## What nobody has seen yet

- The window, the menu bar, the questions and a notification on a real screen: `pending-live`, for you to look at once. The same for `sisyphus app`:
  the tests see what it asks the system to open, and nobody has seen the window come.
- The app on another Mac. It is not signed, so another computer refuses to open it until you allow it there.
- Linux and Windows. The program is built on macOS only.
- The app with a harness that Homebrew has installed. The place is tried with a made-up folder; no formula was ever installed.
- A phone. The first guide says what it needs and shows the way to the settings page that connects it.
