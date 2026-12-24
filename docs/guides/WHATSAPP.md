# WhatsApp channel (M6.4)

Status: built in part. This build has the channel on a mock transport only. No real WhatsApp connection exists in this repository, and nothing here pairs a phone.

## What it does today

- **Off by default.** The channel starts only when the owner turns on the flag `gateway.whatsapp`. Without the flag the start is refused, nothing is loaded, and no folder is made.
- **Mock mode only.** `APP_GATEWAY_MODE=mock` is the only mode. Any other value is refused. A transport that is not on this computer (not a loopback address) is refused.
- **Owner's commands.** `/status` (connections, disk, waiting questions) and `/models` (model profiles) are answered from the kernel's own figures.
- **Approval cards.** When the kernel has an open question, the owner gets a card with a number (`SIS-n`) and the question's short code. Replies: `diff SIS-n`, `approve SIS-n CODE`, `reject SIS-n <reason>`. Answers in Greek (`δες`, `ενέκρινε`, `απέρριψε`) work the same way.
- **Refusals.** A reply is refused when it quotes another message, comes from another chat, comes before its card, has a wrong code, or stands alone as a bare code. A closed question is refused as closed. Unknown senders and group messages get no answer.
- **Honest "not yet".** `/screenshot` is refused in this build. `/away`, `/recall`, `/remember`, `/voice`, `rollback` say that they are not connected yet.

## What the kernel decides

Approvals are decided only by the kernel. This layer passes the full answer on (approval id, decision, revision, short code, surface `whatsapp`) and never says yes by itself. A short code alone is never an answer.

Today the kernel refuses the channel's decision: `trust.approval_resolve` accepts only the owner or a paired device. So an approval sent from WhatsApp comes back as refused, and the question stays open. Approving from WhatsApp needs a kernel change, which this chunk does not make.

## Where its files are

Everything the plugin keeps is below `$APP_HOME/gateways/whatsapp/`, mode 0700 (`tmp/` for temporary files). No other path is opened by the plugin's sources.

## Notice

Before the first real use the owner must read the notice: WhatsApp may restrict or ban accounts that automate messages. The setup words say so in Greek and in English.

## Not in this build (open or owner-side)

- **Real connection and pairing.** The owner pairs the phone, in a separate process, with a cleaned environment. This layer never pairs a device.
- **Baileys.** The socket library is not in this repository and is not installed. The owner checks its version, licence and install scripts before the first real use. The loader names it only after the switch is on, and says what to install when it is missing.
- **Voice notes.** Transcription needs the local speech model of M6.3, which the owner installs.
- **Alerts, memory, subscriptions, review and rollback, logs, and a day on the simulated clock with a real kill.** Planned in the trace (`docs/trace/M6.4.md`), not built here.
- **Forwarded and edited messages** are not recognised, because the core's message shape has no field for them.

Tests: `packages/gateways/test/whatsapp/`. Run them with `APP_GATEWAY_MODE=mock` and a kernel binary built from this worktree.
