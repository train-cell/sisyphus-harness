# Model servers and providers

A task needs one model. It can run on this computer or at a provider on the internet. Nothing is set up before you do it, and no model on
this computer is ever exchanged for one on the internet without your word.

## On this computer

<!-- check: help it needs a model server -->
```bash
sisyphus models find                          # asks the usual ports
sisyphus models check ollama/NAME             # does this server do all that a run needs?
sisyphus models use ollama/NAME
sisyphus run --mode ask "What is in this folder?"
```

`models check` sends about ten small requests to the model and says for each of them ✓, · or ✗:

| Check | What is asked | When it goes wrong |
|---|---|---|
| `list` | whether the server has the model, by its list or by an answer under that name | nothing more is asked |
| `pieces` | whether an answer comes in pieces, with words and with an end | a run would take half an answer for a whole one |
| `counts` | whether it says how many tokens were read and written, and not far too few | without counts they are estimated; with false ones no limit holds |
| `limit` | whether it keeps the limit of an answer, and says that it has cut it | one answer could use up the budget of a task |
| `letters` | whether Greek letters come whole | broken words in files and answers |
| `call` | whether a call of a tool comes whole, with its own ID | the model could do no work at all |
| `result` | whether it takes the result of that call and goes on | a task would end after the first step |
| `stop` | whether an answer can be stopped, and the next one still comes | `Ctrl+C` would leave a server that is busy |
| `stranger` | whether it refuses a name that no model has | nobody would notice a wrong name |

It ends with 1 ([`exit.ts`](../../packages/cli/src/exit.ts)) when one of them is ✗, and also when the model has called no tool, because no work goes without one. A server may be as slow
as in a run: up to ten minutes until its first word, and up to two between two pieces. It says nothing about how good the model is:
`sisyphus bench model PROVIDER/MODEL` measures that.

A server on this computer that has a price written down is not asked, and no budget is proposed for it: a price says that its server may pass the words on to somebody who takes money. The check names the file where the price is; take it out there if this server passes nothing on.

When the check says that a call comes as text, the server does not know how this model writes its calls. Ollama needs a model whose page
names tools, an older llama.cpp needs `--jinja`, and vLLM needs `--enable-auto-tool-choice` with the `--tool-call-parser` of the model.

In `base_url` write `127.0.0.1` for this computer. Another spelling of it, such as `localhost.` with a dot, `my.localhost` or `0.0.0.0`, is refused with
these words, also with `https`: one reader would take it for this computer and the next one for a server of somebody else
([source](../../packages/runtime/src/providers/this-computer.ts)). The same holds for a server of tools.

## A server on this computer that wants a key

Some servers on your own computer ask for a key too. oMLX does, and it listens at `http://127.0.0.1:8000/v1` when you change nothing. `models find` sees
that such a server is there, and prints the next three commands. It asks without a key, so it cannot name the models: put the name that your
server shows in the place of `MODEL`.

<!-- check: help it needs a model server, and the third line keeps a key in the keychain of this computer -->
```bash
sisyphus models find 8000
sisyphus models add local-8000 MODEL --key local-8000-key
sisyphus key set local-8000-key               # asks for the key, or takes it from a file: < key.txt
sisyphus models use local-8000/MODEL
sisyphus models check                         # does this server do all that a run needs?
sisyphus run --mode ask "What is in this folder?"
```

- **The key stands in no command.** `--key` takes only the name under which you keep it. Type the key itself when `key set` asks, or give it
  from a file with nothing else in it, so that it does not stay in the history of your terminal: `sisyphus key set local-8000-key < key.txt`. Nobody else may
  read that file (`chmod 600 key.txt`). Delete it afterwards.
- **A password manager can keep it instead.** Name its program, and the kernel runs it when a request needs the key:
  `sisyphus key command local-8000-key -- /opt/homebrew/bin/op read op://Private/local/key`. The program is named with its whole path, and no shell reads
  the words behind it. It is a file that only you or the system can change, in
  folders into which not everybody can write, and in no project, because a model can write there. It gets `HOME`, `USER`, `LOGNAME` and a plain `PATH`, has 30 seconds
  ([source](../../crates/harness-trust/src/secrets/command.rs)) and prints one line. The key stands in no file: it stays in the memory of the kernel for an hour, and then the program is asked again. A job at a set time never
  starts it, because nobody is there whom it could ask: such a run uses what was printed before, or ends with the reason. `key status` says where a key
  is from, `key set` puts a typed one in its place, and `key delete` forgets both.
- **`models check` asks through the kernel**, because only the kernel has the key. It does that in a small run of its own, which has no tools. The nine checks are the
  same as above. The last one stays a ·: the kernel sends only the names that you have set up, so nobody sees what the server does with a wrong one.
  Of [several keys](CLI.md#several-keys-for-one-provider) each stored one is tried.
- **How much the model reads at once.** When nobody has said it, a run gives it 32,768 tokens ([source](../../packages/cli/src/work/provider.ts)). When the server says
  more in its list, or less than you have written, `models check` prints the command that writes it down: `models add local-8000 MODEL --window N`.
- A model with a price is not checked, also not on this computer, and neither is a server on the internet. Each request there costs money.

**What a real one did.** On 2026-12-27 a model of middle size in oMLX worked on one computer. A small project had tests that did not pass, and nobody sat
at the terminal. This was the task:

> `sisyphus run --mode accept-edits --check "python3 -m unittest -q" "Τα τεστ δεν περνάνε. Βρες το λάθος στο dates.py και διόρθωσέ το. Μην αλλάξεις τα τεστ."`

It looked into the folder, read `dates.py` and its tests, changed one line and said:

> Το λάθος ήταν στο `dates.py`: η συνάρτηση `greek` τύπωνε τη μορφή `{month}/{day}/{year}` (μήνα πρώτα) αντί για την ελληνική μορφή `{day}/{month}/{year}`.

Then the check of the task ran the tests, and they passed. All of it took 10 seconds, with 14,040 tokens read and 483 written, and no price. On the way the model wanted to run the tests
with a command that asks a person first. Nobody was there, so that was refused, and the work went on.

What would have helped stands at the end of such a run: [the command line](CLI.md#a-task) says more.

A few small tasks went that way on that day, and they ended well. That shows that the way is open, and it is no measurement: how good a model is here is what
`sisyphus bench model local-8000/MODEL` measures.

## On the internet

<!-- check: run -->
```bash
sisyphus models add openai MODEL --price 2.50,0.25,15
sisyphus models use openai/MODEL
```

<!-- check: shows -->
```text
✓ openai/MODEL is set up: …
  It is not on this computer: what a run with it reads is sent to api.openai.com
  Its key is not stored yet: sisyphus key set openai-key
  It cannot work yet (today: no money is left). Write how much money you allow into config/limits.json
✓ openai/MODEL works from the next run on
```

<!-- check: help the first keeps a key in the keychain of this computer, and the second asks a provider and costs money -->
```bash
sisyphus key set openai-key
sisyphus run --mode ask --max-cost 0.50 "What is in this folder?"
```

1. **The price is needed.** It is what a million tokens cost in dollars: read, read from the cache, and written. No price stands in the
   program, because an old one would break your limit of money without a word. The refusal names the page of the provider. The day on
   which you have written it is kept.
2. **The key** goes into the kernel and nowhere else. Neither the model nor a tool nor this file sees it. The kernel sends the request
   itself, to the address of this provider and to no other. A release build (`cargo build --locked --release --workspace`) keeps the key in
   the store of the system. A debug build forgets it when it ends.
3. **Money** has to be allowed: without `config/limits.json` nothing may cost any. [What a task costs](CLI.md#what-a-task-costs) shows the file.
4. What a run reads is sent to that provider. A run says so before it begins.

After each `models add` the program says what is still missing: the key, the money and the choice. A key belongs in no command, because other
programs and the history of the shell see it there. `--key` takes only the name under which you store it.

| Name | Address | Form | Page of its prices |
|---|---|---|---|
| `openai` | `https://api.openai.com/v1` | `openai` | <https://platform.openai.com/docs/pricing> |
| `anthropic` | `https://api.anthropic.com` | `anthropic` | <https://platform.claude.com/docs/en/about-claude/pricing> |
| `gemini` | `https://generativelanguage.googleapis.com/v1beta/openai` | `openai` | <https://ai.google.dev/gemini-api/docs/pricing> |
| `openrouter` | `https://openrouter.ai/api/v1` | `openai` | <https://openrouter.ai/models> |

OpenAI has a second form, `/v1/responses`. From GPT-5.4 on, Chat Completions takes tool calls only at effort `none`, and GPT-6 Astra and GPT-6.1 Sol require `/v1/responses` for tools (OpenAI's guide "Migrate to the Responses API", fetched 2026-12-28). Set such a model up with `--form responses`. It takes the address and the key of `openai`:

<!-- check: help it changes the models of the reader -->
```bash
sisyphus models add openai MODEL --price 2.50,0.25,15 --form responses
```

The second form is a provider of its own. If `openai` is already set up in the form of chat completions, the program refuses it under
that name and says which name to take for the other form, such as `openai-responses`. The key stays the same one. Nothing is sent to the provider to keep a conversation: every request says
`store: false`, and the thinking of a model comes back only as closed text, to the same model, behind the words it was made for. A tool
that the provider runs itself (search, code, a connected server) is refused by the kernel, because it lets the provider act for itself.

Any other server that speaks one of the two forms works with a name of your own, in small letters from a to z, digits and dashes. Its address
is all that stands before `/chat/completions`, or before `/v1/messages` with `--form anthropic`:

<!-- check: run -->
```bash
sisyphus models add office MODEL --address https://models.example/v1 --key office-key --price 1,1,4
```

## Behind the proxy of a company

Some networks let nothing out but through a proxy, and sign what comes back with a certificate of their own. Write both, or one of them, into
`config/network.json` of the app folder:

<!-- check: parse -->
```json
{ "proxy": "http://proxy.company.example:3128", "certificates": "company.pem" }
```

`certificates` is a file with certificates (PEM): a whole path, or a name in `config/`. They count beside those of the system. Only you may be able to
change the two files.

When the proxy wants a password, store it in the kernel under a name of your choice, and write the name into the file, never the password itself:

<!-- check: help it asks for a password -->
```bash
sisyphus key set corp-proxy
```

<!-- check: parse -->
```json
{ "proxy": "http://proxy.company.example:3128", "user": "maria", "password_key": "corp-proxy" }
```

The kernel sends it to the proxy with each request (`Basic`), in the clear, as every such proxy wants it: whoever can listen between you and the proxy
can read it, so take no password that opens anything else. Requests to providers, the export of a trace and the messages to a tool server at which you
have signed in work with it. Pages, searches, the radar, other tool servers and the steps of a sign-in do not: they come from programs that never get a
key, so they ask nothing of such a proxy and say why. A password that a program prints (`key command`) does not count here, and other ways to sign in
at a proxy (NTLM, Kerberos) are not there.

- **What goes through it:** every request to a provider on another computer, an [export of a trace](TRACES.md), the pages and searches of the tool
  [`web`](WEB.md), the pages of the [browser](BROWSER.md), the messages to [tool servers](MCP.md) with an address and the steps of a sign-in there, and the release pages of the [radar](EVOLVE.md#ideas-from-outside). A way is asked for with `CONNECT`, so the proxy hears where a request goes and, with
  https, nothing of what is said. Chromium asks the system which certificates count, and not this file.
- **What never does:** an address on this computer. A command of the model does not hear of the proxy either.
- **Nobody goes around it.** When the proxy says no, is not there, or when the file does not count, the request fails and says so.
- **What it cannot reach:** a server of tools that is a program on this computer goes its own way, and so does the page on which you sign in, because
  your own browser opens it.
- **The rules for pages stay.** The name of a page is looked up here, every address behind it is judged as always, and the proxy is asked for exactly that
  address. Providers and the radar need no such look, because their addresses are ones that you have written yourself or that stand in a list of the
  program, and the proxy gets them by name.
- **When your network cannot look up names of the outside**, no page opens until you add `"names": "proxy"` to the file. Then the proxy looks up the
  name of an https page that is unknown here, and nobody here can judge where it leads. What stays: your yes for that host, no name that belongs to an
  inside (`wiki`, `db.internal`, `x.corp`), and the certificate that a site needs for its name, so a server inside is not taken for it. A name that is
  known here is judged as always.

`HTTPS_PROXY` and its relatives in your environment are not used. `sisyphus doctor` says when one of them is set, or what your file does.

## What differs between them

All but Anthropic speak the form of OpenAI, and each of them in its own way. What the program does about it stands in one file,
`packages/runtime/src/providers/habits.ts`, and depends on the address alone:

| Server | What is special |
|---|---|
| OpenAI | It alone gets the longest answer as `max_completion_tokens`, because its models that think do not take the older `max_tokens`. It is told not to keep the conversation (`store: false`). Its second form, `/v1/responses`, is `--form responses`, and it sends no answer shorter than 16 tokens, which OpenAI refuses. |
| Anthropic | Its models sign their thinking for the place where it was made. In another place they refuse the whole request: after a conversation was made shorter, or in the next task of it, when that one has other instructions. So each piece remembers what stood before it and goes back only behind the same (`bound.ts`). When a server refuses one all the same, the request goes out once more without it. |
| Claude | The levels of each model stand on its page [Effort](https://platform.claude.com/docs/en/build-with-claude/effort): `low`, `medium`, `high`, and for some also `xhigh` and `max`. What a model thinks counts into the length of its answer, so give it a long one, such as `--answer 32000`. |
| OpenAI, from GPT-5.4 on | At `/chat/completions` these models take tools only with the effort `none` (its guide "Migrate to the Responses API", fetched 2026-12-28; GPT-6 Astra and GPT-6.1 Sol need `/responses` for tools). So set them up with `--efforts none`, or with `--form responses`. A server that knows only `/chat/completions` answers `/responses` with a refusal, and `models check` says then to set it up with `--form openai`. |
| Gemini | It signs each call and refuses the next step without the signature. The signature is kept with the call, also when another process goes on with the run. It gets neither `store` nor `prompt_cache_key`, which its page does not name. |
| OpenRouter | It passes requests on to others. Marks for the cache go only to models of Anthropic, and an error in the middle of an answer counts as an error. |
| Ollama | It gives several calls at once, each of them whole. |
| llama.cpp | Started with one model it answers under every name, so `models check` shows a · there. |
| vLLM | It adds fields of its own. They are ignored. |
| LM Studio | Its page names only `max_tokens`, and the others read that too. So every server but OpenAI gets that name. |

## When a provider refuses

What a refusal means stands in one file, `packages/runtime/src/retry/policy.ts`, after the pages of
[OpenAI](https://developers.openai.com/api/docs/guides/error-codes) and [Anthropic](https://platform.claude.com/docs/en/api/errors) (read on 2026-12-28):

| The provider says | What a run does |
|---|---|
| too many requests, overloaded, an error of its own | It waits as long as the provider asks, and asks again, as often as the profile says |
| `x-should-retry: false` | It does not ask again, whatever stands beside it |
| nothing more until a time that it names, and that is more than two minutes away | It ends and says until when, or goes on with another model where the rules allow one. At a terminal it asks you whether it waits. With [`--wait-for-limit`](CLI.md#a-task) it waits by itself |
| no money is left, or a limit of money is reached (`provider_quota`) | It does not ask again: that passes only when somebody pays, raises the limit, or its month ends. It goes on with another model where [the rules](CLI.md#which-model-does-a-task) allow one |
| the request is longer than the model takes | It sends the request once more with the older results cut. A second refusal ends the run |
| thinking that it does not take back | It sends the request once more without that thinking |

## A new provider

A provider whose server speaks one of the two forms needs no code: `models add NAME MODEL --address …`. When its server does something
in another way:

1. Write down how it answers, with the page or the source where you have read it, as one more entry of `KINDS` in
   `packages/runtime/test/support/played-servers.ts`. It plays the server, so no key and no paid model is needed, also in CI.
2. Run `pnpm exec vitest run packages/runtime/test/providers/conformance.test.ts`. The new entry goes through the same nine checks as all others.
3. What fails becomes one row in `habits.ts`, and one line in the table above.
4. To offer it by name, add it to `packages/cli/src/models/known.ts`.

### An adapter of your own

A provider that needs code of its own gets an adapter: a file with `form` and `adapterTo`, as in [the example](../../templates/provider/adapter.ts). What it has to do
is this list. Each line is a test with the same name, and each one is held against an adapter that does exactly this wrong:

| What it has to do | Why |
| --- | --- |
| **an answer comes in pieces, while it is written** | A person sees at once that something happens, and can stop it. Greek letters arrive whole |
| **a stop ends the answer at once** | `Ctrl+C` and `sisyphus cancel` end the request, and with it the bill |
| **it reports the tokens as the server counts them, and says nothing when the server does** | The limits of money live from these counts. A zero that nobody said would make an answer free |
| **an error is told with its number, and asked for only once** | The run decides whether to ask again, and waits as long as the provider asks. An adapter that repeats by itself spends money that nobody counted |
| **an answer that breaks off is no answer, and its call is not whole** | Half of a command must never run |
| **a call of a tool comes as the model wrote it** | The program checks the arguments strictly. Whoever tidies them hides a mistake |
| **a feature that the provider does not have is an error with its words** | No tools, no list of models: the person reads why. Nothing is left out in silence |
| **nothing is sent before the limits have said yes** | Without a reservation no request leaves the computer |

This command says yes or no. The server is played, so it needs no key, no account and no network, on your computer and in the public check alike:

<!-- check: reason it runs the tests of a checkout, and the step test-typescript of the check does the same -->
```sh
source scripts/env.sh
ADAPTER=templates/provider/adapter.ts pnpm exec vitest run packages/runtime/test/providers/new-provider.test.ts
```

Copy the example, change it, and put the path of your file in its place. The played server speaks the forms that this program speaks: both of OpenAI, and the one of
Anthropic. For another form somebody has to write a played server first.

## What is tested, and what you have to try

The seven kinds of servers in the table above are played: they answer as their own pages and sources say (read on 2026-12-26), and the
client that asks them is the real one. No page that was read says three things about Gemini, which are played all the same: where the
signature stands in the form of OpenAI, that a field which it does not know is refused, and that thinking counts only into the whole.
Anthropic is played after its page [Prefix checks on thinking blocks](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking/prefix-checks),
and the second form of OpenAI after [its events](https://developers.openai.com/api/reference/resources/responses/streaming-events) and its guide on
[reasoning](https://developers.openai.com/api/docs/guides/reasoning) (both read on 2026-12-28). Two things are played that no page says: OpenAI refuses thinking with nothing behind it, and
an item without the thinking that led to it. Its guide says of thinking that does not fit that newer models take it out without an error. The
played server refuses it, which is harder.
**No request of these tests went to a real provider**, because that costs money, and none to a model server that was running on the
computer of the build. One such server was asked by hand, once ([above](#a-server-on-this-computer-that-wants-a-key)). A real server can differ from its page. For one on this computer `models check` shows it. For one on the internet
your first small task shows it: `sisyphus run "…" --model openai/MODEL --max-cost 0.50`.
