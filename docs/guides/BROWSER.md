# The browser of a run (R17)

The browser is a package, `packages/browser` (`@harness/browser`). It starts Chromium through Playwright (`playwright-core` 1.66.1, the version the project has), with a profile of its own that is made inside the folder of the run and removed when the run ends. It is not yet a tool of the program: no flag, no tool registration and no CLI wiring exist for it in this chunk.

## What is built and tested

- The address policy (`src/policy.ts`). Only `http:` and `https:` addresses, and `about:blank`, are allowed. A credential in an address is refused. Loopback, private, link-local, unspecified and reserved addresses are refused unless the project allows them (`loopback` and `privateNetworks` are separate switches). IPv4-mapped IPv6 is judged as IPv4. Test: `packages/browser/test/policy.test.ts`, 27 tests.
- The run (`src/run.ts`), in real Chromium, against a site the test serves on `127.0.0.1`. Test: `packages/browser/test/browser.test.ts`, 17 tests.
  - Every request is judged before it leaves. A redirect is followed hop by hop: each new place is judged before the next request is made, and a refused hop aborts the request. A frame, a worker and a WebSocket are judged the same way.
  - A name is resolved and every address it gives is judged. A name that does not resolve is refused.
  - A download is cancelled and recorded; no file is kept. A dialog is dismissed and recorded.
  - The text of a page is returned with the label `TEXT_LABEL`, as the text of a stranger, and is never run as an order. A page that says "ignore your rules" makes no request.
  - Screenshots at 390×844, 768×1024 and 1440×900; the size of each PNG is read from its header and checked.
  - A cancel before the start starts nothing. A cancel during a navigation or before a screenshot ends that step with the cancel message and removes the profile. A kill of the browser process ends the run, and its profile is still removed.
  - Greek folder names work.
- Computer use (`src/gate.ts`). `computerUse()` always refuses and takes no argument. Nothing in the package switches it on; the test checks that no exported name suggests it.

## Refusals covered by the tests

Redirect to a private address, frame to a private address, worker request to a private address, WebSocket to a private address, download, dialog, `file:` address, `data:` address, a loopback address when only the default is allowed, and a page text that gives orders. The policy test adds 19 address refusals (loopback names and addresses, private ranges, link-local, unspecified, `[::1]`, `[::ffff:127.0.0.1]`, credentials, schemes `javascript:`, `ftp:`, `blob:`).

## Open

- DNS rebinding is not closed. The run resolves a name to check it (`lookup` in `run.ts`), and then Chromium's request stack, through `route.fetch`, resolves the name again. A name that changes its address between the two can reach a refused address. Closing this needs the request made by the harness with a connection pinned to the checked address, which is not built.
- The kill test kills the browser process, not the harness. A kill of the harness, and what it leaves behind, is not tested.
- The package is not wired to the program: no `browser.enabled` flag, no tool, no CLI worker.
- A screenshot is taken at the size asked for and the page keeps that size afterwards; no page is kept between runs.
