# The phone page

The phone page is a small web app for a phone on the home network. It lives under `/m/`. It is a bundle of its own: it loads nothing of the Studio, and the Studio loads nothing of it. The rows of the local API that the phone may call are marked `mobile` in `packages/bff/src/table.ts`; `docs/guides/API.md` lists them.

## Setting it up

1. Make a certificate and its key as PEM files that the phone trusts. The phone reaches this computer over HTTPS only; plain HTTP is never answered on the home-network address. A phone that does not trust the certificate shows a warning before the page opens.
2. Start the server with the home-network address of this computer:

   `sisyphus web --home-lan ADDR --cert FILE --key FILE`

   `ADDR` is one private address of this computer, for example `192.168.1.20`. `--home-port N` picks the port (0 takes a free one). The command prints the address it serves on, `on the home network: https://ADDR:PORT`.
3. On the computer, open the Devices page under Settings and make a code. It is four words. It counts for two minutes, and it is shown once. A code that is not used in two minutes is no longer valid, and the next code makes the one before it worth nothing. After five wrong tries the code ends.
4. On the phone, open `https://ADDR:PORT/m/` and type the four words. The phone then has a session of its own. Its cookie is `HttpOnly`, `Secure` and `SameSite=Strict`, and the device token is never shown in any answer.

## What a phone may do

- **Read.** A phone shows the sessions, the approvals that the computer addresses to it, and the status: health, away mode, the kill switch, hardware, the number of cron jobs and the WhatsApp status.
- **Answer.** A phone answers for the owner only when the owner allows it: switch "Let it answer for me" on in the Devices page, or run `sisyphus devices allow ID`. Until then the phone is read-only.
- **Send a message.** Only a phone that may answer can send a message to a session, because a message starts a run. A read-only phone is refused with 403 `ERR_DENIED`, and nothing is sent.
- **Approve or deny a question.** The phone asks again for the question before it answers. The answer carries the revision and the hash of the question that the phone has read, and it is sent once. A second press of the same button sends nothing.

## What a phone may not do

- It is never offered an external action, such as `git push`, or a question of ring 3 or higher. The kernel gives those to the owner alone, so no phone sees them.
- It does not start a run from a read-only session, and it does not change the switches of this computer (away mode, kill switch, flags, cron).
- The voice section says that voice is not ready. It has no recorder yet; that waits for the speech engines (M6.4).
- The WhatsApp status is shown as unavailable when the server cannot answer it.
- There is no service worker, no install prompt, no QR code, no push message and no offline mode. A phone that loses the line sees that the page is waiting or that the server does not answer. Whether it sends nothing while the line is broken is not tested yet (see `docs/trace/M7.6.md`).

## Withdrawing a phone

Withdraw it on the Devices page, or run `sisyphus devices remove ID`. Its next request is refused, its approval is refused, and its open stream ends. In the browser test a withdrawn phone saw the end of its session after about 3.3 to 3.8 seconds. The server ends the session of a withdrawn phone within a few seconds. A computer that is away for a moment does not withdraw a phone.

## What was tested, and what was not

Tested in Chromium against the real server, the real kernel and a real home-network listener, with a self-signed RSA test certificate. The browser tests are in `apps/web/e2e/mobile.spec.ts`; the server tests are in `packages/bff/test/home-mobile.test.ts`, `phone.test.ts`, `home.test.ts` and `devices.test.ts`.

Not tested: a real phone, Safari, a certificate that a phone trusts, and the on-screen keyboard. The status of each requirement is in `docs/trace/M7.6.md`.
