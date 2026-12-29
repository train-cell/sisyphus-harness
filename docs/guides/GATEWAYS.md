# Gateways: the local API, webhooks and channels

Other programs can give work to this computer in two ways: over an API in the form of the OpenAI API, and with signed webhooks. A third way, messages from a chat, has its core here and one channel, [WhatsApp](WHATSAPP.md), which has not been tried with a real phone yet. A program of your own that shows its questions to a person has a guide of its own, [PROGRAMS.md](PROGRAMS.md). Everything here is off until you switch it on, and everything listens on this computer only.

**Με λίγα λόγια.** Άλλα προγράμματα του υπολογιστή σου μπορούν να δώσουν εργασίες από ένα API στη μορφή του OpenAI και με υπογεγραμμένα webhooks. Όλα είναι κλειστά μέχρι να τα ανοίξεις εσύ με `sisyphus flags set gateway.api on` ή `sisyphus flags set gateway.webhooks on`, και μετά τα ξεκινάς με `sisyphus gateway`. Κάθε πρόγραμμα χρειάζεται δικό του κλειδί (`sisyphus gateway token ΟΝΟΜΑ`). Από το API δεν εγκρίνεται τίποτα: όταν μια εργασία χρειάζεται το «ναι» σου, το λέει στην απάντησή της στα ελληνικά, και το δίνεις εσύ με `sisyphus approve`.

## Start

<!-- check: run -->
```bash
sisyphus flags set gateway.api on
sisyphus gateway token editor
```

<!-- check: help it works until you stop it -->
```bash
sisyphus gateway -C my-project
```

The token is shown once. Then any program that speaks the OpenAI API can use `http://127.0.0.1:7421/v1` with this token as its key:

<!-- check: reason it calls a running gateway with its token; it needs the gateway started first -->
```sh
curl http://127.0.0.1:7421/v1/chat/completions \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"model": "auto", "messages": [{"role": "user", "content": "Τι κάνει αυτό το project;"}]}'
```

Use `127.0.0.1` and not `localhost`. Another name is refused, because a page on the internet could have a name of its own lead here.

## Switches

| Flag | What it opens | When it is off |
|---|---|---|
| `gateway.api` | the local API | nothing listens. A server that runs already answers `403 api_off` from the next request on |
| `gateway.webhooks` | the webhooks | nothing listens. A receiver that runs already answers `503 ERR_WEBHOOK_OFF` |

Both are off in a fresh profile, only the owner can turn them, and the kernel is asked at every request. `sisyphus gateway` serves what is on, until Ctrl-C. It can run for days: when the kernel under it has ended, it starts it again.

## Commands

| Command | What it does |
|---|---|
| `gateway` | serves what is on. `--port` (7421) and `--hooks-port` (7422) choose the ports, `-C` the project, `--mode`, `--local-only` and the limits (`--max-turns` and so on) count for every run of the API |
| `gateway token NAME` | makes a token for one program and shows it once |
| `gateway tokens` | which programs have one |
| `gateway revoke NAME` | takes it back. It opens nothing from the next request on |
| `gateway hook NAME --event EVENT` | sets up a sender of webhooks |
| `gateway hooks` | the senders, how many of their messages wait, and which jobs they start |
| `gateway unhook NAME` | takes no messages of a sender any more and forgets its secret |
| `gateway questions` | messages to you of which nobody knows whether they arrived |
| `gateway answer ID ANSWER` | `arrived`, `again` or `drop` |
| `gateway whatsapp allow-approvals` | lets the WhatsApp account of the owner answer approvals, say yes or no to a change of the harness and take one back. Until then a card says to answer at the computer. `docs/guides/WHATSAPP.md` says what a stolen phone could do |
| `gateway whatsapp deny-approvals` | takes that back at once |

## The local API

| Address | Method | What it gives |
|---|---|---|
| `/v1/models` | GET | `auto`, and the models that you have set up as `PROVIDER/MODEL` |
| `/v1/chat/completions` | POST | an answer, whole or as a stream |

**A request is a run**, like one that you start with `sisyphus run`: with the same mode, limits, rules, sandbox and record. You find it in `sisyphus history`. Its ID is in the `id` of the answer (`chatcmpl-run-…`). The last message of the user is the goal, and the conversation before it goes along as text. A word with `@` in it names no file here, because not everything in it is yours. The last text that the run says after its work is the end of the answer; what it says between its tools is there too.

**The API says yes to nothing.** When a command of a run needs your yes, the request ends with an answer that names the question and its code, in Greek or in English like the request. You answer on your own computer with `sisyphus approve CODE`, and the run goes on by itself. In the mode `ask` a change of a file cannot be asked about from here, so it is not made and the answer says so. Choose `--mode accept-edits` if programs may change files. A run that waits for your yes ends its answer with `finish_reason: "stop"`, like one that is done: only the text says that it waits. A program that has to know it can ask `sisyphus history --json`.

**A program that goes away ends its run.** So does the end of the server with Ctrl-C. Only when the server itself is killed do its runs go on to their end: `sisyphus history` shows them, and `sisyphus cancel RUN` stops one.

**A task that writes: use `stream: true` or `maxRetries: 0`** (`max_retries=0` in Python). Without a stream the official client waits only some time for an answer, then hangs up and sends the same request again by itself, twice if nobody stops it. The first run can have changed files by then. So a repeat gets `409 already_begun`, with the ID of the run and what became of it, and the task is not done once more.

- A repeat is known by the header `x-stainless-retry-count` that these clients send, by the token and by every byte of the body. The same request without this header is a new wish, and a new run.
- The gateway remembers this for an hour and for the last 200 requests, and only as long as it runs. It counts for an answer that was sent as well, because nobody can tell here whether your program has read it. So a second try is refused too when the same request was done within the hour and only the new first try did not get here: send it once more yourself. After a new start of the gateway a repeat begins a new run.

### What a request may have

| Fields | What happens |
|---|---|
| `model`, `messages`, `stream`, `stream_options` (`include_usage`), `tools`, `tool_choice` | used |
| `temperature`, `top_p`, `presence_penalty`, `frequency_penalty`, `max_tokens`, `max_completion_tokens`, `seed`, `parallel_tool_calls`, `store`, `metadata`, `prediction`, `user`, `safety_identifier`, `prompt_cache_key`, `prompt_cache_retention`, `reasoning_effort`, `verbosity`, `service_tier` | checked and not used, because a run asks the model in its own way. The header `x-not-used` of the answer names those that you sent. The limits of a run are the ones of `sisyphus gateway` |
| `n`, `stop`, `logprobs`, `top_logprobs`, `logit_bias`, `modalities`, `response_format` | only with the value that means "as usual". Anything else is refused |
| any other field | refused with `400 unknown_parameter` |

- **Messages** have a `role` (`system`, `developer`, `user`, `assistant`) and text. Pictures, sound and answers of tools are refused, and a `name` is not used and is named in `x-not-used`. All of them together have up to 100,000 characters.
- **Tools** are those of the harness, and a request can choose among them by name: `{"type": "function", "function": {"name": "read"}}`. There are `read`, `edit`, `write` and `bash`, and `search` for all that ask about the whole project, such as `code_search`. Without `tools` a run has all that its mode allows; with `[]` or `tool_choice: "none"` it has none. A function of your own, with a description or parameters, is refused: the harness cannot call it. What the harness does with its tools is not in the answer as `tool_calls`, because your program would try to do it once more.
- **`finish_reason`** is `stop`, or `length` when a limit of the run was reached.
- **`usage`** is there when the model has said how much it used, and is left out when not.

### Errors

They have the form `{"error": {"message", "type", "param", "code"}}`, and `param` says where in the request the mistake is, for example `messages[1].role`.

| Status ([source](../../packages/gateways/src/openai/server.ts)) | `code` |
|---|---|
| 400 | `invalid_json`, `invalid_value`, `unknown_parameter`, `invalid_header`, `invalid_request`, `query_not_allowed` |
| 401 | `invalid_api_key` |
| 403 | `api_off`, `forbidden` (a page in a browser, or a tunnel from outside), `not_allowed` (the rules of this computer do not let this run begin) |
| 404 | `unknown_url`, `model_not_found` |
| 405, 413, 415 | `method_not_allowed`, `request_too_large` (more than 1 MiB), `unsupported_media_type` |
| 409 | `already_begun` (the client sends a request again by itself, and a run has begun for it already) |
| 421 | `wrong_host`. The message says which address is right |
| 429 | `rate_limit_exceeded` (four runs work for programs already), `insufficient_quota` (a limit that you have set is used up) |
| 500 | `run_failed`, `run_cancelled`, `internal_error` |
| 503 | `model_failed`, `service_unavailable`, `outcome_unknown` (nobody knows whether the run has begun: look into `sisyphus history` before you ask again) |

When a run was made and then failed, or nothing could begin to work on it, the answer has `x-should-retry: false`, so that a client does not do the task a second time by itself. In a stream that has begun, the error comes as the last event, and `[DONE]` does not come.

## Webhooks

<!-- check: help the second one keeps a secret in the keychain of this computer, and the third works until you stop it -->
```bash
sisyphus flags set gateway.webhooks on
sisyphus gateway hook calendar --event calendar_changed --new-secret
sisyphus gateway
```

And the job that it starts:

<!-- check: help it asks before it saves a job -->
```bash
sisyphus cron add "when calendar_changed happens" --does "Look at the calendar"
```

A sender posts JSON to `http://127.0.0.1:7422/hooks/calendar` and signs it as [Standard Webhooks](https://www.standardwebhooks.com) describe it, with `webhook-id`, `webhook-timestamp` and `webhook-signature`. A signed message makes the jobs of the calendar due that wait for this event ([CRON.md](CRON.md)). The words of the message start nothing and are not given to the job: a job does what you have written into it, with the rights that you gave it.

- The secret (`whsec_…`) is in the kernel only. The kernel checks the signature itself and gives the secret to nobody. `config/webhooks.json` has the name of the secret and the event. If others than you can change that file, it is not read.
- While a sender changes its secret, `gateway hook` takes both with a space in between.
- A message counts once, by its ID, also after a new start. The same message again gets `200` with `duplicate: true`; the same ID with another body gets `409`.

| Status ([source](../../packages/gateways/src/webhooks/receiver.ts)) | `code` |
|---|---|
| 400 | `ERR_WEBHOOK_HEADERS`, `ERR_WEBHOOK_ID`, `ERR_HEADER_TWICE`, `ERR_BODY` |
| 401 | `ERR_WEBHOOK_SIGNATURE`, `ERR_WEBHOOK_TIME` (more than 5 minutes away) |
| 404, 405 | `ERR_NOT_FOUND`, `ERR_METHOD` |
| 409 | `ERR_WEBHOOK_REPLAY` |
| 413, 415 | `ERR_TOO_LARGE` (more than 256 KiB), `ERR_CONTENT_TYPE` |
| 503 | `ERR_WEBHOOK_OFF`, `ERR_WEBHOOK_NOT_READY` (the secret is missing), `ERR_KERNEL_UNAVAILABLE` |

## Channels

The core is built and tested with a played channel (`APP_GATEWAY_MODE=mock`). The one channel for people is [WhatsApp](WHATSAPP.md), behind the flag `gateway.whatsapp`. While it is off, `sisyphus gateway` says "no channel for messages is connected".

- A message is written down before anything is done with it, so a stop at any moment loses none, and none is handled twice.
- An unknown sender gets no answer. In a group only a message that names the assistant is taken, and only when you have allowed the group.
- A message names its project with `#name`, best at its beginning or right after the name of the assistant ("Hi @assistant #shop …"). A name there that fits no project is asked about, and so is everything else that is not clear. Anywhere else it can be a word like "issue #12".
- More messages than the limit of a minute (`max_replies_per_minute`) wait for the next one, in their order. None is lost. The chats take turns, so somebody who writes very much, or again after each answer, holds up only their own chat.
- You can write to yourself from the account that the harness is connected to. What it has sent itself is known by its ID and by the 🤖 in front, and is not answered. What you write to others from this account is not answered either.
- The secrets that you have stored (`sisyphus key set`) are taken out of an answer before it is written down or sent. `***` stands in their place.
- An answer goes through the outbox of the kernel. When nobody knows whether a part of it arrived, the channel is asked first, and if it cannot tell, you are: `sisyphus gateway questions`. Until you answer, nothing else goes into that chat, and nothing is sent twice.
- A message without words is no task: an edited message, and a picture or a file, are answered with one sentence.
- What a message says can ask for work. It can never change rights, senders or rules.
- Messages that are done are forgotten after 30 days, with their words. One that still waits for you stays.

## What is open

- **Jobs start only while the lasting program runs** (`sisyphus daemon start`). A webhook makes a job due, and the scheduler in that program starts it.
- **WhatsApp** has not been tried with the real library or a real phone.
- **The commands of WhatsApp** (`approve`, `/status` and the others) wait in one line for all chats, and the limit of replies in a minute is one for the channel. Somebody else whom the owner allows could hold up the owner's commands with many of their own. Today the program lets only the owner in.
- The answers of the API come from the run, so they need longer than those of a bare model, and `temperature` and the like have no effect.

## Where the code is

`packages/gateways/src/core/` (channels, outbox, the door that listens), `packages/gateways/src/webhooks/`, `packages/gateways/src/openai/`, and the commands in `packages/cli/src/commands/gateway*.ts`.
