# Web pages as text, and search

A run can read a page of the internet as text and ask a search service. No browser starts for it. The tool is off until you switch it on (plan §7.2,
[decision D82](../DECISIONS.md)).

## Use it

<!-- check: help it opens the web for your runs, and asks a model -->
```bash
sisyphus flags set tools.web on
sisyphus run "Read https://example.org/guide and tell me what changed" -m accept-edits
```

The model has one tool then, `web`:

- `read` gives the words of a page and where its links go, 12,000 letters at a time. The part that the page itself calls its main one comes first. Text,
  JSON and XML come as they are. A PDF or a picture is refused with its kind.
- `search` asks your search service for words, and gives the first ten results with their title, address and a few lines. It is there only when you have
  set up a service.

The scripts of a page do not run. A page that is made by its scripts comes back almost empty; the [browser of a run](BROWSER.md) can read it.

With `tools.deferral` on, the tool is one line in the list until the model asks for it. With the switch off, nothing in what a model reads is different.

**You are asked about each host, once in a run.** The question names the host with its port, and then the whole address, or the words of the search. A yes
ends with the run. It counts for the browser too, and the browser's yes counts here, because the question is the same: whether this run may send something
there. When a page has moved to another host, the run does not follow it. It gets the new address, and you are asked about that one. A sign that nobody
sees is written out in the question (`‹U+200B›`), because it is sent like every other one. What looks like a key is not shown there: the question says
`[key removed]`, and a yes would send it.

**Who does not have it:** a plan, an agent that another agent has asked, a member of a team, a trial, and every run at which nobody sits. With
`--local-only` nobody has it either. The run says so in one line.

## Your search service

There is none by itself, and the harness proposes none. Write the address of a SearXNG that you run, or that you trust, into `config/search.json` of the
app folder:

<!-- check: parse -->
```json
{ "searxng": "http://127.0.0.1:8888" }
```

A project cannot write that file. The service may stand on this computer or in your network; that opens no page there. SearXNG answers a program only when
`json` stands under `search.formats` in its settings. The words of a search are sent as a form, so they stand in no address.

For a service that wants a key, look whether it has an MCP server ([MCP.md](MCP.md)): you are asked about each of its tools. One that wants a key in its settings is refused. Where you can sign in instead, use `mcp signin`.

## What a page cannot do

- **It is reached through the door of the browser** (`packages/browser/src/door.ts`): the name is asked for once, every address behind it is judged, and the
  connection goes to exactly that one. Pages on this computer and in your network stay closed until you open them in
  [`config/browser.json`](BROWSER.md#pages-on-this-computer-or-in-your-network). Behind the
  [proxy of a company](PROVIDERS.md#behind-the-proxy-of-a-company) the same address is asked for there, or the name of an
  https page that is unknown here, when you have written that the proxy looks names up.
- **It learns nothing about you.** The request has the address, the name of this program and the kinds of answer that it takes. No cookie, no page
  before, no language.
- **It cannot fill the memory or the time.** 4 MB of a page are read, also when it comes packed and unpacks to more, and 40 seconds are waited for ([source](../../packages/browser/src/reader.ts)). A page
  of more than 500,000 elements is refused ([source](../../packages/browser/src/words.ts)).
- **It gives no orders.** Its words come in the frame of every foreign text. What a page plainly hides from the eye (`hidden`, `aria-hidden`, and in the
  style of the element itself `display:none`, `visibility:hidden`, an `opacity` or a `font-size` of zero) is left out, and so are comments, because
  hidden words are the usual place for an order to a program. A page can still hide words in other ways: with a style that stands elsewhere in it,
  outside of the window, or in the colour of the ground. Then they do reach the model, in that frame.

## What is not there

- `robots.txt` is not asked for: you have said yes to the host.
- Nothing is kept for another run. In one run the last four pages are kept, so that reading on asks for nothing again.
