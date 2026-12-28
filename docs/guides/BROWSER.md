# The browser of a run

A run can open a web page, read it and take a picture of it. It does that with a Chromium of its own, without a window, and with one way to the
network. The browser is off until you switch it on.

For the words of a page alone there is a smaller tool that starts no browser: [WEB.md](WEB.md).

## Use it

<!-- check: help the second one needs a model, a browser and your yes to the host -->
```bash
sisyphus flags set browser.enabled on
sisyphus run "Read https://example.org/guide and tell me what changed" -m accept-edits
```

The model has one tool then, `browser`, with three things to do:

- `open` loads the page at an address. The page gets nothing from other hosts. When it needs them, the model names them with it (`hosts`), and you
  are asked about each one.
- `text` gives the words of the open page and where its links go, 12,000 letters at a time.
- `screenshot` keeps a picture of the page: phone 390×844, tablet 768×1024 or desktop 1440×900. It goes into the store of the harness and is named
  `evidence://…`. The model has not seen it, and it is told so. In the Studio it stands under the answer of the call, in the page of the run, in a frame
  of its own that has no scripts of the page and no network.

It cannot click, type, sign in, upload or download.

With `tools.deferral` on, the tool is one line in the list until the model asks for it. With the switch off, nothing in what a model reads is
different, byte for byte.

**You are asked about each host, once in a run.** The question names each host with its port, and then the whole address as the browser opens it, so
letters of another alphabet and signs that nobody sees stand there in their written form. Your yes ends with the run. The question also says what a yes
gives: the host reads every address that the run opens there, with the words that the model has written into it. No rule can answer in advance, neither
yes nor no: the kernel asks a person about the network of a browser every time, and its rules name commands and places and no host. A hook of yours can
say no, and it can ask again.

**Who has no browser:** a plan, an agent that another agent has asked, a member of a team, a trial, the try of a plugin, and every run at which nobody
sits (`--detach`, a job of the calendar, the local API, an editor). With `--local-only` nobody has it either, because an address that a page is asked for
leaves this computer. The word holds for the whole conversation, also when a later message does not say it again, until you name a model on another
computer (`--model`); a new conversation is free of it. When only the person is missing, or with `--local-only`, the run says so in one line.

## Pages on this computer or in your network

Nobody gets there, whoever says yes, until you write it into `config/browser.json` of the app folder:

<!-- check: parse -->
```json
{ "loopback": true, "private_networks": false }
```

A project cannot write that file. What is never opened: link-local addresses with the metadata of a cloud, addresses that are nobody's, and addresses
that carry one of these inside (NAT64, 6to4, Teredo, IPv4 in IPv6). A name with dots at its end (`localhost.`, `localhost..`) is the same name, so it counts as `localhost` and stays closed with it.

## No Chromium on this computer

The run gets one sentence with the command that installs it. The harness downloads nothing by itself.

## How it is closed

- **One door.** Chromium gets a small proxy of ours on 127.0.0.1, with a port and a password that are made for this browser
  (`packages/browser/src/door.ts`). It has no exceptions, not even for this computer. The door asks for a name once, judges every address of the
  answer and connects to exactly the address that it has judged. A name that has another address the second time changes nothing.
  Behind the [proxy of a company](PROVIDERS.md#behind-the-proxy-of-a-company) it judges in the same way, and asks the proxy for exactly that address.
  Only when you have written there that the proxy looks names up, an https page whose name is unknown here is asked for by name.
- **No other way.** Chromium itself looks up no name that a page has named. WebRTC may not send anything past the proxy, and QUIC and the prefetch of names
  are off. Workers, sockets and service workers go through the door like their page. Without the door Chromium reaches nothing.
- **Its own sandbox.** Chromium runs in the sandbox that it brings, and gets six variables, all of them its own, and nothing of your environment.
- **Nothing is kept.** The profile is only in memory: no cookie, no cache and no history is on the disk or in the next run.
- **It ends.** With the run, with Ctrl-C, and when the program is killed: Chromium ends when the program at the other end of its pipe has gone. The empty
  folder that it leaves is taken away by the next browser of that run or by the next run. The programs of a page work as long as it is open, so a page that
  the run has asked for nothing for 10 minutes is closed too ([source](../../packages/cli/src/work/browser.ts)), for example while a question waits for you. The next `open` starts a new browser.
- **No page stays against your will.** Every address gets a page of its own, and the one before it goes, also one that never stops asking, counting or
  loading itself again.
- **A page is data.** Its words come in the same frame as every other foreign text, with a sentence that they are no order. Signs that belong to no text
  are taken out, and the others that nobody sees are written out (`‹U+E0101›`).

An answer that the browser did not give to a page (another host, a second window, a dialog, a download) stands in the result as `not_given`.

## Using the computer itself

`computerUse()` of the package says no to everybody. Nothing in a run can switch it on, and there is no flag for it.

## What is not there

- A terminal and an editor name the picture and do not draw it. The Studio does.
- The address that a model opens can have words of the run in it. That is why you see the whole address before you say yes, and why a yes to a host is a
  yes to everything that the run sends there.
- Proven on macOS only. Chromium on Linux needs user namespaces for its sandbox. Where they are closed, it does not start, and the run says so.
