# What may use the network

<!-- Written by docs/guides/check/doc_check/network.py from the table of the network and the English words of the privacy page. Do not edit it by hand: change the table or the words, then run `python -m doc_check.network --write` from docs/guides/check. -->

Each part of the harness that can connect to an address or lets somebody in: what it sends, and how to switch it off. A part that is not in this list does not connect. The harness looks for no updates and sends no report of a mistake.

## Model providers

- **Connects to:** The address of a model provider
- **What it sends:** What a run says: your words, parts of your files and the results of its tools, with the key of the provider.
- **In a new profile:** Off, until you set it up
- **How to switch it off:** Take the provider out of the models file, or use only a model that runs on this computer.
- **Setting:** `config/models.json`
- **Code:** `crates/harness-kernel/src/provider/transport.rs`, `crates/harness-kernel/src/provider/company.rs`, `packages/runtime/src/providers/transport.ts`, `python/harness_evolve/night/hands.py`

## Tool servers at a web address

- **Connects to:** The address of the tool server
- **What it sends:** What a run gives to a tool of that server. The run asks you before the first use.
- **In a new profile:** Off, until you set it up
- **How to switch it off:** Take the server out on the page of the tool servers.
- **Setting:** `config/mcp.json`
- **Code:** `packages/mcp/src/connection.ts`, `packages/cli/src/work/company-fetch.ts`, `crates/harness-kernel/src/provider/transport.rs`

## Sign-in at a tool server

- **Connects to:** The address of the tool server
- **What it sends:** The name of this program and the rights that you want there, after your yes. You sign in on a page of your browser, and its answer comes back to this computer. The kernel renews the token later.
- **In a new profile:** Only while its command runs
- **How to switch it off:** Do not run the command. What it has kept goes with `mcp signout`.
- **Setting:** `mcp signin`
- **Code:** `packages/mcp/src/sign-in.ts`, `packages/cli/src/work/company-fetch.ts`

## Tool servers that are a program

- **Connects to:** Wherever that program wants
- **What it sends:** The harness sends nothing out here. But such a program is made by somebody else and works like any program of yours: the harness does not hold it back.
- **In a new profile:** Off, until you set it up
- **How to switch it off:** Take the server out on the page of the tool servers.
- **Setting:** `config/mcp.json`
- **Code:** `packages/mcp/src/program.ts`

## Plugins from an address

- **Connects to:** Only the address of the repository that you name
- **What it sends:** The address that you name, to its own server, after your yes. Git on this computer asks for it without your settings and passwords. With an address of ssh your agent answers for you. `plugin updates` and `plugin update` ask there again, and only when you call them.
- **In a new profile:** Only while its command runs
- **How to switch it off:** Do not run the command. What has come stays until you take the plugin out.
- **Setting:** `plugin get`
- **Code:** `packages/cli/src/plugins/fetch.ts`

## Steps of a run for your own collector (OTLP)

- **Connects to:** The collector that you have set
- **What it sends:** Only numbers, times and hashes of one run, and only after your yes to that run in the terminal. No text of yours and no name of a file. A key goes along only when you have named one for this collector.
- **In a new profile:** Off, until you set it up
- **How to switch it off:** Take the address out of the telemetry file.
- **Setting:** `config/telemetry.json`
- **Code:** `crates/harness-kernel/src/provider/transport.rs`

## WhatsApp

- **Connects to:** Wherever that program wants
- **What it sends:** The answers and the questions of the harness in your own chat, and what you write or say there. They go through a program that somebody else has made, and through WhatsApp.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off, and stop the lasting program.
- **Setting:** `gateway.whatsapp`
- **Code:** `packages/gateways/src/whatsapp/loader.ts`, `packages/cli/src/gateway/voice.ts`, `packages/cli/src/gateway/screen.ts`

## Radar of releases

- **Connects to:** Public lists of releases
- **What it sends:** A plain request for each public list. No text of yours.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off.
- **Setting:** `evolve.radar`
- **Code:** `python/harness_evolve/radar/http.py`

## Browser of a run

- **Connects to:** Only the hosts that you allow in a run
- **What it sends:** What a page asks for, to the hosts that you have allowed in that run and to nobody else. It has no cookies and no sign-in of yours, but an address that a model writes can have words of the run in it.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off.
- **Setting:** `browser.enabled`
- **Code:** `packages/browser/src/door.ts`, `packages/browser/src/onward.ts`

## Web pages as text, and search

- **Connects to:** Only the hosts that you allow in a run
- **What it sends:** The address of a page, to the hosts that you have allowed in that run and to nobody else. It has no cookies and no sign-in of yours, but an address that a model writes can have words of the run in it. The words of a search go only to the service that you have written down yourself.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off.
- **Setting:** `tools.web`
- **Code:** `packages/browser/src/reader.ts`, `packages/browser/src/onward.ts`, `packages/cli/src/work/web.ts`, `packages/cli/src/work/company.ts`

## Commands on another computer

- **Connects to:** Only the computers that you have stored as a place
- **What it sends:** The words of a command and the settings that you have named for that computer, encrypted. To find it, your computer asks a DNS server for its address, and that server sees its name. You are asked before each command. What the command does there is held back by nothing of ours.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off, or remove the place.
- **Setting:** `backend.ssh`
- **Code:** `crates/harness-trust/src/sandbox/relay.rs`

## Your phone, over the home network

- **Connects to:** Phones in your home network come to it
- **What it sends:** The pages for phones, encrypted, to a phone that you have paired. It can look. Once you allow it to act for you, it can also answer questions, send messages and pictures, speak, and switch away mode.
- **In a new profile:** Only while its command runs
- **How to switch it off:** Start this page without --home-lan.
- **Setting:** `--home-lan`
- **Code:** `packages/bff/src/server.ts`, `apps/web/src/mobile/api.ts`, `apps/web/src/mobile/stream.ts`, `apps/web/src/mobile/sw.js`, `apps/web/src/mobile/trust.ts`

## This page

- **Connects to:** This computer only
- **What it sends:** The page speaks with its server on this computer only, and loads nothing from outside.
- **In a new profile:** Only while its command runs
- **How to switch it off:** Stop the web command.
- **Setting:** none
- **Code:** `packages/bff/src/server.ts`, `packages/bff/src/stream/socket.ts`, `apps/web/src/api/client.ts`, `apps/web/src/run/stream.ts`, `apps/desktop/core/src/session.rs`

## Door for other programs on this computer

- **Connects to:** This computer only
- **What it sends:** The answers of a run, to a program that has a token of yours.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off.
- **Setting:** `gateway.api`
- **Code:** `packages/gateways/src/core/listen.ts`

## Signed messages that come in (webhooks)

- **Connects to:** This computer only
- **What it sends:** Only whether the message was taken. It can start a job that waits for it.
- **In a new profile:** Off
- **How to switch it off:** Turn the switch off.
- **Setting:** `gateway.webhooks`
- **Code:** `packages/gateways/src/core/listen.ts`

## Search for local model servers

- **Connects to:** This computer only
- **What it sends:** A request for the list of models. No text of yours.
- **In a new profile:** Only when you ask
- **How to switch it off:** Empty the list of ports in the models file.
- **Setting:** `ask_ports`
- **Code:** `packages/cli/src/models/ask-port.ts`

## Questions about a local model

- **Connects to:** This computer only
- **What it sends:** The name of the model, to its server on this computer. No text of yours.
- **In a new profile:** Off, until you set it up
- **How to switch it off:** Take the provider out of the models file.
- **Setting:** `config/models.json`
- **Code:** `packages/router/src/profiles/facts.ts`, `packages/cli/src/models/ask-port.ts`

## Search by meaning

- **Connects to:** This computer only
- **What it sends:** The texts of your notes and your question, to a server on this computer. An address of another computer is refused.
- **In a new profile:** Off
- **How to switch it off:** It is off as long as nobody starts the memory with such an address.
- **Setting:** none
- **Code:** `python/harness_memory/search/embedding.py`

## Speech to text

- **Connects to:** This computer only
- **What it sends:** The recording of your voice, to a server on this computer. An address of another computer is refused.
- **In a new profile:** Off
- **How to switch it off:** Take the server out of the voice file.
- **Setting:** `config/voice.json`
- **Code:** `python/harness_voice/hearing.py`

## Door of the sandbox

- **Connects to:** This computer only
- **What it sends:** Nothing today: no command of a run has a way to the network, and nothing opens this door.
- **In a new profile:** Off
- **How to switch it off:** Nothing to switch off: nothing turns it on.
- **Setting:** none
- **Code:** `crates/harness-trust/src/sandbox/bridge.rs`

## Tools for the tests of the harness

- **Connects to:** This computer only
- **What it sends:** Nothing of yours: only the tests use them.
- **In a new profile:** Only in tests
- **How to switch it off:** Nothing to switch off: nothing turns it on.
- **Setting:** none
- **Code:** `packages/gateways/src/core/mock-transport.ts`, `packages/testkit/src/demo/probe.ts`
