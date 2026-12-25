# WhatsApp channel (M6.4)

Status: built in part. This build has the channel on a mock transport only. No real WhatsApp connection exists in this repository, and nothing here pairs a phone.

## What it does today

- **Off by default.** The channel starts only when the owner turns on the flag `gateway.whatsapp`. Without the flag the start is refused, nothing is loaded, and no folder is made.
- **Mock mode only.** `APP_GATEWAY_MODE=mock` is the only mode. Any other value is refused. A transport that is not on this computer (not a loopback address) is refused.
- **Owner's commands.** `/status` (connections, disk, waiting questions) and `/models` (model profiles) are answered from the kernel's own figures.
- **Approval cards.** When the kernel has an open question, the owner gets a card with a number (`SIS-n`) and the question's short code. Replies: `diff SIS-n`, `approve SIS-n CODE`, `reject SIS-n <reason>`. Until the owner has paired the account (`gateway whatsapp allow-approvals`), the card says to answer at the computer, with the command, and an answer from WhatsApp is not sent on. Answers in Greek (`δες`, `ενέκρινε`, `απέρριψε`) work the same way.
- **Refusals.** A reply is refused when it quotes another message, comes from another chat, comes before its card, has a wrong code, or stands alone as a bare code. A closed question is refused as closed. Unknown senders and group messages get no answer.
- **Owner only.** `approve`, `reject`, `diff` (cards, from the owner's account) and `rollback`, `/away`, `/screenshot` (settings, from the owner's own chat) are for the owner. Another allowed sender hears that this is for the owner.
- **Honest "not yet".** `/screenshot` is refused in this build. `/away`, `/recall`, `/remember`, `/voice`, `rollback` say that they are not connected yet.

## What the kernel decides

Approvals are decided only by the kernel. This layer passes the full answer on (approval id, decision, revision, short code, surface `whatsapp`) and never says yes by itself. A short code alone is never an answer.

The owner's yes from WhatsApp goes to the kernel over the connection of a **paired device** (decision D49). The WhatsApp account of the owner is a device that acts for the owner. The owner pairs it at this computer with `gateway whatsapp allow-approvals` and takes it back with `gateway whatsapp deny-approvals`. Without the pairing, a card says to answer at the computer, with the command, and nothing is approved from WhatsApp. The channel keeps the device's token in its own folder (`device.json`, mode 0600), and a file with other rights is not used. It opens a connection of that device only to pass an answer on, and never uses the connection of the owner. Taking the device back ends its token at once, also when its file has open rights.

## Where its files are

Everything the plugin keeps is below `$APP_HOME/gateways/whatsapp/`, mode 0700 (`tmp/` for temporary files). No other path is opened by the plugin's sources.

## Notice

Before the first real use the owner must read the notice: WhatsApp may restrict or ban accounts that automate messages. The setup words say so in Greek and in English.

## Not in this build (open or owner-side)

- **Real connection and pairing.** The owner pairs the phone, in a separate process, with a cleaned environment. This layer never pairs a device.
- **Baileys.** The socket library is not in this repository and is not installed. The owner checks its version, licence and install scripts before the first real use. The loader names it only after the switch is on, and says what to install when it is missing.
- **Voice notes.** Transcription needs the local speech model of M6.3, which the owner installs.
- **Voice answers** (`/voice auto|text|audio`, `voice.ts`, `packages/voice/src/mode.ts`): `text` sends text. `audio` sends the sound, and the text only when no sound can be sent. `auto` (the default) sends text for a written message; for a voice note it sends **both**: the sound of the first line, then the text in full, so a diff, the counts and the command are still read. A sound that is not sent leaves the text to come.
- **Sends and a crash** (`worker.ts` in the core, `socket.ts`): every reply is an outbox row of the kernel, and the ID of each part is written before the part is sent. After a kill the channel asks the account about that ID: a message the account has is noted and not sent again; one it does not have is sent once more after the settle time; one the account cannot say about waits for the owner, and is never sent again by the channel itself.
- **Memory** (`memory.ts`, `answer.ts`): `/remember` keeps a note that waits for the owner's confirmation, and `/recall` finds only confirmed notes of the chat's project, with their titles and passages. The memory program (`python -m harness_memory`) never indexes a `private/` folder, and it refuses a note that says `#noai`; the phone gets a short sentence for that, never the program's words. Only the program that a person sits in front of can confirm a note (`--as-owner`). Not built yet: reminders and the daily briefing, and the gateway does not start the program itself in this build.
- **Alerts** (`alerts.ts`, `subscription.ts`): cron's messages for `alert-whatsapp` go to the one subscribed destination. cron holds them through its quiet hours (the pass honors the time cron wrote), and sending stops at the end of the subscription or when it is taken back. Not built yet: urgent alerts at once, the digest in the morning briefing, and a command to subscribe from the chat.
- **Reminders** (`reminders.ts`): say `remind me tomorrow at 9 to call …` (or in Greek, `θύμισέ μου αύριο στις 9 να …`) in the owner's own chat. The answer says what was understood and asks for a yes; a yes in the same chat, once, keeps it. A reminder reaches the chat only while the chat is subscribed to the alerts (`/subscribe <number> <days>`). Quiet hours (22:00 to 07:00) hold a reminder unless the owner named that very time. Two times in one sentence and a day that is over are asked about, not guessed.
- **Alerts, memory, subscriptions, review and rollback, logs, and a day on the simulated clock with a real kill.** Planned in the trace (`docs/trace/M6.4.md`), not built here.
- **Forwarded messages** are another person's words. The socket layer passes them on marked as forwarded, and the core gives them to the answer as quoted data (`forwarded` in the inbound shape: a change of the core). A forwarded text is never a command, never an answer to a card, and names no project by its tags. **Edited messages** are refused by the socket layer, so that an edit is never read as a new message. The socket layer is not connected to the channel yet.
- **The socket** (`socket.ts`) holds the calls the plugin makes to the WhatsApp library and nothing else, the mapping of a raw message to the core's shape (forwarded, edited, bot, own echo, voice note, mention), and the marks of its own parts (`outgoing.ts`). The library is not installed and not loaded here. Its raw shapes must be checked with the real library before its first use (pending-live). A send that throws is uncertain, and `lookup` decides.
- **A change between the card and the yes** is refused when the run uses the approval, not at the yes: a changed file gives `ERR_APPROVAL_DRIFT`, and a commit of the project in between gives `ERR_STALE_BASE` (trace R68). The kernel is not changed for this.

Tests: `packages/gateways/test/whatsapp/`. Run them with `APP_GATEWAY_MODE=mock` and a kernel binary built from this worktree.
