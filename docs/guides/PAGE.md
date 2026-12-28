# The local web page: for web developers

This guide is for a person who works on the page or on its API. Who uses the harness from a browser reads
[STUDIO.md](STUDIO.md). The app itself is in `apps/web/`, and its build and tests are described there too.

## How the page starts

`sisyphus web` opens the page, and `sisyphus web RUN` opens it at that run. It listens on this computer only, on the
address 127.0.0.1 and port 7420 (`packages/bff/src/server.ts`). Port 0 takes a free port that the system chooses.

<!-- check: help each of these serves a page until you stop it -->
```bash
sisyphus web
sisyphus web last
sisyphus web -C my-project
sisyphus web --port 0
```

- `last` opens the page at the newest run.
- `-C DIR` lets the page see only that project. Without it the page sees all runs, and it starts new ones in the folder you are in (`packages/cli/src/commands/web.ts`).
- `--print-code` shows the code for signing in, where there is no terminal. For example in a script.

The page loads only from its own server: its security policy allows no other source (`packages/bff/src/page.ts`).

## Phones on the home network

A phone comes in only over HTTPS, on one private address of this computer, and only after it has been paired
(`packages/bff/src/server.ts`, `packages/bff/src/table.ts`). A phone is not served on the local address (`packages/bff/src/table.ts`, checked by `packages/bff/test/table.test.ts`).

<!-- check: help it needs an address, a certificate and a phone of yours -->
```bash
sisyphus web --home-lan 192.168.1.20 --cert FILE --key FILE
sisyphus devices
sisyphus devices allow ID
```

The server refuses an address that belongs to a VPN or a tunnel, because such a tunnel leads outside the house
(`packages/bff/src/home-address.ts`). It also refuses any request that came through a proxy or a tunnel, since then the
real address and scheme are not the ones the server sees (`packages/bff/src/guard.ts`). No tunnel is used by the harness. Access from outside the home
network is not part of this page: [WhatsApp](WHATSAPP.md) is the only way from outside, and it is off until you switch it on.

**The phone has a page of its own.** The address of the home network serves the phone page under `/m/` and the routes that [API.md](API.md) marks as
mobile (`packages/bff/src/server.ts`). It is not the Studio: the Studio files are not served there. See [MOBILE.md](MOBILE.md).

## The API

The routes live under `/api/v1`. The table of the routes is `packages/bff/src/table.ts`. For each route it says:

- the method and the path;
- who may call it: `public` needs no session, `session` needs a browser that has signed in, and `local` needs a session that was started at this computer (a paired device never gets one);
- its scope: `open` names no project and no data of the person, `project` checks each project it gives or changes, and `person` is the whole person's data;
- whether the home-network listener serves it too;
- the kernel methods that answer it.

The kernel still decides every right. A route that is not available answers 501 with the reason in its message
(`packages/bff/src/table.ts`).

[API.md](API.md) is written from that table, and a test fails when the two differ. Do not edit `API.md` by hand. Change the
table, then write the page again.

## What the page keeps

The runs, the sessions and the approvals are answered by the kernel. The page server has no store of its own: it asks
the kernel. A change names a `command_id`. When the same change comes again with the same name, it gets its first answer and is not
done twice. The same name with other content is refused with `ERR_COMMAND_CONFLICT` (`crates/harness-ledger/src/commands.rs`).
