# Gateways: channels, webhooks and the local API

This guide says what the gateway layer does, which parts are on, and how to switch each one on or off. It covers only what is built and tested in `packages/gateways`. Anything marked **open** is not working yet.

## What is built

- **The core.** A message from a channel is accepted once (a repeat is not handled twice). Our own echoes are dropped. An unknown sender gets no answer; the refusal is counted once and holds no sender or text. A message names its project with `#<name>`. When the project is unclear, or two projects share a name, the owner is asked. Replies are limited per channel per minute. Long answers are cut at words, never inside a code block, a Greek accent or an emoji.
- **The outbox worker.** Replies go through the kernel's durable outbox. Before any send, the worker asks the channel whether a part is already there. A part that is surely absent is sent; a part that is present is not sent again. When the channel cannot tell, the owner is asked. Order inside one chat is kept. Real `SIGKILL`s at each point of a send lose nothing and double nothing.
- **Webhooks** (`POST /hooks/<name>`). Standard Webhooks signatures (HMAC-SHA256 over the id, the time and the exact raw body). A time more than 5 minutes away is refused. Each id is accepted once, also after a kernel restart. A hook writes only to the target its own configuration names.
- **The local API** (`/v1/...`). An OpenAI-compatible surface on `127.0.0.1` and `::1` only.

## Endpoints

| Route | Method | Status |
|---|---|---|
| `/hooks/<name>` | POST | Works. Needs the signing key (see open items). |
| `/v1/models` | GET | Works. Lists the kernel's model profiles by their `profile_id`. |
| `/v1/chat/completions` | POST | **Open.** The request is checked strictly, then answered `501 not_implemented`. Nothing runs. |

The two `/v1` routes need `Authorization: Bearer <token>`; without it they get `401` in the OpenAI error shape. An unknown path gets `404`.

## Settings and switches

Both surfaces are **off by default**. The owner turns each on with `enabled: true` in the configuration that starts it. Any other value (such as `"yes"`) is refused, so a typo cannot turn a surface on.

| Surface | Start function | Switch | Off means |
|---|---|---|---|
| Webhooks | `startWebhooks` | `enabled` | Nothing listens; start fails with `ERR_WEBHOOK_OFF`. |
| Local API | `startLocalApi` | `enabled` | Nothing listens; start fails with `ERR_LOCAL_API_OFF`. |

Other settings:

- **Hooks**: a list of `{ name, secret, target }`. The name is lower-case letters, digits and dashes. The target is an outbox target name. Duplicate names are refused.
- **Token file** (for the local API): a file holding only the SHA-256 digest of the token, written by `createToken` with mode `0600`. The token itself is shown once and never stored. A file that others can read is refused at start.
- **Limits**: a webhook body is at most 64 KiB and a request must finish within 5 s. A local API body is at most 1 MiB. Both are refused before they are parsed, and a body that grows past its limit gets `413`.
- **Channel rules**: allowed senders per channel, whether groups are on, which groups are allowed, the mention that a group message needs, and `max_replies_per_minute`.

## How requests are refused

- **Host** must be exactly `127.0.0.1:<port>` or `[::1]:<port>`. Any other name (including `localhost`) gets `403`. This stops DNS rebinding.
- **Origin**: a request that carries an `Origin` header comes from a browser page, so it gets `403`. No `Access-Control-*` header is ever sent. A preflight carries an `Origin`, so it gets `403` too.
- **Query string**: a request with `?` in its address gets `400`. A token is never accepted from an address.
- **Repeated headers** on a webhook (`webhook-id`, `webhook-signature`, and others) get `400`.
- **Unknown fields** in a chat request get `400 unrecognized_request_argument`. Only the fields the API knows are accepted.

## Open items

- **Webhook signing key.** The kernel does not give a secret's value to a verifier, by design. Until a broker method exists, a production webhook gets `503 ERR_WEBHOOK_KEY_UNAVAILABLE` and writes nothing. The tests hold their own key.
- **Chat completions**, including streaming (`stream: true`) and tools, need the run path (the runtime worker and an owner-configured model). Until then, valid requests get `501`.
- **Kernel flags** are not used for the switches. Kernel flags are model experiments that need a proven benefit; the switches above are owner settings.
- **Crash gap.** An inbound message accepted before a crash, but not yet answered, is lost. There is no inbound replay queue yet.
- **In-flight sends.** A send still in flight when the worker gives up can arrive later. A later lookup may then say "absent", which would allow a second copy. A grace window is not built.
- **Real channels** are not connected. They are pending a live check with the owner's session.

## Where the code is

- `packages/gateways/src/core/` (the core, the worker, the mock transport)
- `packages/gateways/src/webhooks/` (signatures, the receiver, the hook configuration, the key source)
- `packages/gateways/src/openai/` (the token, the guard, the errors, the chat check, the server)
- `packages/gateways/test/` (the tests; `hostile.test.ts` holds the attack cases)
