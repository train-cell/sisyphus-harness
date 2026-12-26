# The browser of a run

A run can open a web page, read it and take a picture of it. It does that with a Chromium of its own, without a window, and with one way to the
network. The browser is off until you switch it on (plan H9, §6.2, §7.2).

## Use it

```
sisyphus flags set browser.enabled on
sisyphus run "Read https://example.org/guide and tell me what changed" -m accept-edits
```

The model has one tool then, `browser`, with three things to do:

- `open` loads the page at an address. The page gets nothing from other hosts. When it needs them, the model names them with it (`hosts`), and you
  are asked about each one.
- `text` gives the words of the open page and where its links go, 12,000 letters at a time.
- `screenshot` keeps a picture of the page: phone 390×844, tablet 768×1024 or desktop 1440×900. It goes into the store of the harness and is named
  `evidence://…`. The model has not seen it, and it is told so.

It cannot click, type, sign in, upload or download. The plan asks for none of them.

With `tools.deferral` on, the tool is one line in the list until the model asks for it. With the switch off, nothing in what a model reads is
different, byte for byte.

**You are asked about each host, once in a run.** The question names the host and its port, and your yes ends with the run. No rule can say yes in
advance, because the kernel asks a person about the network of a browser every time. A rule can say no, and a hook can ask again.

**Who has no browser:** a plan, an agent that another agent has asked, a member of a team, a trial, the try of a plugin, and every run at which nobody
sits (`--detach`, a job of the calendar, the local API, an editor). When only
the person is missing, the run says so in one line.

## Pages on this computer or in your network

Nobody gets there, whoever says yes, until you write it into `config/browser.json` of the app folder:

```json
{ "loopback": true, "private_networks": false }
```

A project cannot write that file. What is never opened: link-local addresses with the metadata of a cloud, addresses that are nobody's, and addresses
that carry one of these inside (NAT64, 6to4, Teredo, IPv4 in IPv6).

## No Chromium on this computer

The run gets one sentence with the command that installs it. The harness downloads nothing by itself.

## How it is closed

- **One door.** Chromium gets a small proxy of ours on 127.0.0.1, with a port and a password that are made for this browser
  (`packages/browser/src/door.ts`). It has no exceptions, not even for this computer. The door asks for a name once, judges every address of the
  answer and connects to exactly the address that it has judged. A name that has another address the second time changes nothing.
- **No other way.** Chromium itself looks up no name that a page has named. WebRTC may not send anything past the proxy, and QUIC and the prefetch of names
  are off. Workers, sockets and service workers go through the door like their page. Without the door Chromium reaches nothing.
- **Its own sandbox.** Chromium runs in the sandbox that it brings, and gets six variables, all of them its own, and nothing of your environment.
- **Nothing is kept.** The profile is only in memory: no cookie, no cache and no history is on the disk or in the next run.
- **It ends.** With the run, with Ctrl-C, and when the program is killed: Chromium ends when the program at the other end of its pipe has gone. The empty
  folder that it leaves is taken away by the next browser of that run or by the next run.
- **A page is data.** Its words come in the same frame as every other foreign text, with a sentence that they are no order. Signs that nobody sees
  are written out.

An answer that the browser did not give to a page (another host, a second window, a dialog, a download) stands in the result as `not_given`.

## Using the computer itself

`computerUse()` of the package says no to everybody. Nothing in a run can switch it on, and there is no flag for it.

## What is not there

- No page of the harness shows the picture yet. It is in the store, and the Studio can fetch it by its name.
- The address that a model opens can have words of the run in it. That is why you see the whole address before you say yes, and why a yes to a host is a
  yes to everything that the run sends there.
- Proven on macOS only. Chromium on Linux needs user namespaces for its sandbox. Where they are closed, it does not start, and the run says so.
