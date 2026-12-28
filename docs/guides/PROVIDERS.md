# Model servers and providers

A task needs one model. It can run on this computer or at a provider on the internet. Nothing is set up before you do it, and no model on
this computer is ever exchanged for one on the internet without your word.

## On this computer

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

It ends with 1 when one of them is ✗, and also when the model has called no tool, because no work goes without one. A server may be as slow
as in a run: up to ten minutes until its first word, and up to two between two pieces. It says nothing about how good the model is:
`sisyphus bench model PROVIDER/MODEL` measures that.

When the check says that a call comes as text, the server does not know how this model writes its calls. Ollama needs a model whose page
names tools, an older llama.cpp needs `--jinja`, and vLLM needs `--enable-auto-tool-choice` with the `--tool-call-parser` of the model.

## On the internet

```bash
sisyphus models add openai MODEL --price 2.50,0.25,15
sisyphus key set openai-key
sisyphus models use openai/MODEL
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

OpenAI has a second form, `/v1/responses`. From GPT-5.4 on, Chat Completions takes tool calls only at effort `none`, and GPT-6 Astra and GPT-6.1 Sol require `/v1/responses` for tools (OpenAI's guide "Migrate to the Responses API", fetched 2026-12-28). Set such a model up with `--form responses`, under the same name and the same key:

```bash
sisyphus models add openai MODEL --price 2.50,0.25,15 --form responses
```

The second form is a provider of its own. If `openai` is already set up in the form of chat completions, the program refuses it under
that name and says which name to take for the other form. Nothing is sent to the provider to keep a conversation: every request says
`store: false`, and the thinking of a model comes back only as closed text, to the same model, behind the words it was made for. A tool
that the provider runs itself (search, code, a connected server) is refused by the kernel, because it lets the provider act for itself.

Any other server that speaks one of the two forms works with a name of your own, in small letters from a to z, digits and dashes. Its address
is all that stands before `/chat/completions`, or before `/v1/messages` with `--form anthropic`:

```bash
sisyphus models add office MODEL --address https://models.example/v1 --key office-key --price 1,1,4
```

## What differs between them

All but Anthropic speak the form of OpenAI, and each of them in its own way. What the program does about it stands in one file,
`packages/runtime/src/providers/habits.ts`, and depends on the address alone:

| Server | What is special |
|---|---|
| OpenAI | It alone gets the longest answer as `max_completion_tokens`, because its models that think do not take the older `max_tokens`. It is told not to keep the conversation (`store: false`). Its second form, `/v1/responses`, is `--form responses`, and it sends no answer shorter than 16 tokens, which OpenAI refuses. |
| Anthropic | Its models sign their thinking for the place where it was made. In another place they refuse the whole request: after a conversation was made shorter, or in the next task of it, whose instructions are others. So each piece remembers what stood before it and goes back only behind the same (`bound.ts`). When a server refuses one all the same, the request goes out once more without it. |
| Claude | The levels of each model stand on its page [Effort](https://platform.claude.com/docs/en/build-with-claude/effort): `low`, `medium`, `high`, and for some also `xhigh` and `max`. What a model thinks counts into the length of its answer, so give it a long one, such as `--answer 32000`. |
| OpenAI, from GPT-5.4 on | At `/chat/completions` these models take tools only with the effort `none` (its guide "Migrate to the Responses API", fetched 2026-12-28; GPT-6 Astra and GPT-6.1 Sol need `/responses` for tools). So set them up with `--efforts none`, or with `--form responses`. A server that knows only `/chat/completions` answers `/responses` with a refusal, and `models check` says then to set it up with `--form openai`. |
| Gemini | It signs each call and refuses the next step without the signature. The signature is kept with the call, also when another process goes on with the run. It gets neither `store` nor `prompt_cache_key`, which its page does not name. |
| OpenRouter | It passes requests on to others. Marks for the cache go only to models of Anthropic, and an error in the middle of an answer counts as an error. |
| Ollama | It gives several calls at once, each of them whole. |
| llama.cpp | Started with one model it answers under every name, so `models check` shows a · there. |
| vLLM | It adds fields of its own. They are ignored. |
| LM Studio | Its page names only `max_tokens`, and the others read that too. So every server but OpenAI gets that name. |

## A new provider

A provider whose server speaks one of the two forms needs no code: `models add NAME MODEL --address …`. When its server does something
in another way:

1. Write down how it answers, with the page or the source where you have read it, as one more entry of `KINDS` in
   `packages/runtime/test/support/played-servers.ts`. It plays the server, so no key and no paid model is needed, also in CI.
2. Run `pnpm exec vitest run packages/runtime/test/providers/conformance.test.ts`. The new entry goes through the same nine checks as all others.
3. What fails becomes one row in `habits.ts`, and one line in the table above.
4. To offer it by name, add it to `packages/cli/src/models/known.ts`.

## What is tested, and what you have to try

The seven kinds of servers in the table above are played: they answer as their own pages and sources say (read on 2026-12-26), and the
client that asks them is the real one. No page that was read says three things about Gemini, which are played all the same: where the
signature stands in the form of OpenAI, that a field which it does not know is refused, and that thinking counts only into the whole.
Anthropic is played after its page "Prefix checks on thinking blocks". The second form of OpenAI is played by the replay
server of the testkit; its event shapes are the ones the tests assume, and were not checked again against OpenAI's current pages in this change. Thinking is sent back where it was made. The tests of this form have a
played server and no network: the kernel's fence lets only its address through.
**No request of these tests went to a real provider**, because that costs money, and none to a model server that was running on the
computer of the build. A real server can differ from its page. For one on this computer `models check` shows it. For one on the internet
your first small task shows it: `sisyphus run "…" --model openai/MODEL --max-cost 0.50`.
