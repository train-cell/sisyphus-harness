# The desktop app (`apps/desktop`)

The desktop app is a small native window around the Studio of `sisyphus web`. The window has no power of its own: it starts the command
`web` as its child and shows the page that the child serves, and everything that its tray does goes through the same routes as the page.
The window never opens the socket of the kernel, never reads the ledger and holds no key. Plan H13 (Mobile and desktop) and §14 (Desktop
and terminal character) say what it must do. This guide says what is built now and what is not.

## What is built (M7.7, steps 1, 2 and 4)

- **The command `web` answers for the desktop.** With `--json --print-code` the first line is `{"url": …, "code": …}`, one code for the
  page. Each line on stdin gives one more line `{"code": …}`, so the tray can have its own code, asked after the page has signed in: a new
  code replaces the earlier one. `--stop-when-stdin-closes` ends `web` when its stdin closes, so a shell that crashes leaves no child behind.
  Without `--print-code` the code stays in the terminal, as before.
- **The page signs in by the address.** The window opens `URL#code=…`. The page takes the code out of the address before it asks the
  server anything (`history.replaceState`), signs in once, and offers the code to no form again. A wrong or old code shows the normal
  field. A sign-out shows an empty field.
- **`apps/desktop/core` (`desktop-core`).** The parts that need no window, each with its tests:
  - `address`: the window shows only `http://127.0.0.1:PORT/` of its own child. A link on that origin stays. A link to an outside web address
    is asked about, and the question shows the whole address with look-alike letters as escapes. Every other address is refused.
  - `bridge`: the table of native commands that the page may call. It is empty, because the page needs none.
  - `child`: the lines of the child are read strictly; an error line says what was refused.
  - `program`: which program starts. `SISYPHUS_PROGRAM` for tests and developers, then `Contents/Resources/program.json`, then
    `$APP_HOME/program/current/bin/sisyphus`. If none of them exists, nothing starts.
  - `lock`: one window per home, a lock on `$APP_HOME/run/desktop.lock`. A second start is refused while the first holds it.
  - `refusal` and `tray`: the words of a person for a refusal, and the tray's words. The tray says "unknown" when nobody knows the state and
    never "on". Turning learning on asks first; turning it off goes at once.
- **The first guide** is a page of the Studio at `/learn/first`, in Greek and English: three steps, each skippable. The first asks the doctor
  what is missing, the second shows the models that the site has, the third says that pairing a phone needs HTTPS with a certificate that
  the phone trusts, and that this page makes none.

## Run the tests

```bash
pnpm --filter @harness/web build                                  # the page that the command serves
HARNESS_KERNEL_BIN=/path/to/harness-kernel \
  cargo test --manifest-path apps/desktop/Cargo.toml               # desktop-core, with the real web and kernel
pnpm exec playwright test -c apps/web/playwright.config.ts apps/web/e2e/first.spec.ts apps/web/e2e/fragment.spec.ts
```

The real-process tests in `apps/desktop/core/tests/real_web.rs` start the real `web` of this checkout with the kernel named by
`HARNESS_KERNEL_BIN`. They open no window and send no notification.

## What is not built

- **The Tauri shell, the tray and the menu bar (step 3).** The packages are not on this computer yet: `tauri`, `tauri-build` and
  `@tauri-apps/cli` are needed in exact versions older than one day, with as few features as possible.
- **Two sessions against the real kernel, the kernel that dies, the quit, the notifier, and the shell that is killed** (trace rows R15 to R19).
  The child-that-dies and the killed-web cases are tested; the shell itself is not yet.
- **Shown once.** The first guide is reachable from the Studio, but it is not shown by itself once. That needs a route for a first-run flag
  under `$APP_HOME/config`, which the server does not have (trace row R21).
- **Models that answer on this computer.** The models step lists the provider models that the site has. It does not scan the local ports
  that `models find` asks; no route does that yet.
- **The refusal of another home.** When a home belongs to somebody else or is writable by others, the kernel does not start and the
  window gets `ERR_KERNEL_START` (exit 6), which it names as "the engine does not start". It cannot yet say that the home is the reason.
- **Another version of the kernel.** The refusal words for `ERR_PROTOCOL_VERSION` are tested, but no test starts a kernel of another version.
- **Measurements.** Size, start time and memory are not measured, so `docs/desktop.measured.json` does not exist yet.
