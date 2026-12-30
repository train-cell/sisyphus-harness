# WhatsApp

Give the harness work from your own WhatsApp chat, get its answers there, and say yes or no to its questions. It is off until you switch it on.
**Nobody has tried it with a real account or a real phone yet.** The Greek words for a beginning are in [GREEK.md](GREEK.md#whatsapp).

## Switch it on

WhatsApp may restrict or close an account that uses a program like this one. Read [the notice](#notice) first, and decide whether you want that.

<!-- check: help the second line needs your yes, the library that you install yourself, and your phone -->
```bash
sisyphus flags set gateway.whatsapp on
sisyphus gateway whatsapp setup              # says what is still to do, step by step
sisyphus gateway whatsapp status             # what is there, and what is missing
sisyphus gateway whatsapp allow-approvals    # only if your account may also answer questions
sisyphus daemon start                        # keeps the channel at work
```

1. `setup` names the switch, the library and the pairing. The library is not a part of this program: you install it by hand, in the version that was read
   ([how](#where-the-library-goes-and-how-it-is-checked)).
2. At a terminal, and only after your yes, `setup` shows a code for your phone.
3. Your number stands in [your file](#the-owners-file), or comes from the paired account.

To end it: `sisyphus gateway whatsapp remove` takes the device back and deletes the folder of the channel, and `sisyphus flags set gateway.whatsapp off` closes
the switch.

## How far it is

Built in part. Two transports exist: the played one (`mock`), which tests and demos use, and the library one (`library`), which is written and tested against a stand-in of the library. The library is not installed or run in this repository, no real WhatsApp connection has been made, and nothing here pairs a phone. The live check stays pending. The folder of the plugin (`packages/gateways/src/whatsapp`) can be removed: the rest of the program works without it, and whoever asks for the channel is told in one sentence that it is not there.

## What it does today

- **Off by default.** The channel starts only when the owner turns on the flag `gateway.whatsapp`. Without the flag the start is refused, nothing is loaded, and no folder is made.
- **Two modes.** `APP_GATEWAY_MODE=mock` is the played transport, used by tests and demos. `APP_GATEWAY_MODE=library` is the WhatsApp library through this plugin's socket. Without the variable the library mode is used when a session is paired on this computer, and the played one otherwise. The library mode needs the switch on and the library installed by the owner, and it never pairs by itself. Any other value is refused. A transport that is not on this computer (not a loopback address) is refused.
- **What a phone sends besides a text.** A picture, a file, music, an edited message and a text of more than 20,000 characters get one sentence each and begin no task. A reaction, a message taken back, a vote and a pin are signals of the phone, and get no answer. A text of a chat with disappearing messages is read like any other.
- **Owner's commands.** `/status` (connections, disk, waiting questions, models) and `/models` (the models that you have set up, which one works when a task names none, and the speed of the last call of each) are answered from the kernel's own figures and from your file of models.
- **Approval cards.** When the kernel has an open question, the owner gets a card with a number (`SIS-n`) and the question's short code. Replies: `diff SIS-n`, `approve SIS-n CODE`, `reject SIS-n <reason>`. In Greek `δες`, `ενέκρινε` or `έγκρινε`, and `απέρριψε` or `απόρριψε`, with or without the accent. A yes has nothing behind its code: with more words, for example a condition, it is refused, and the reply says why, because nobody would read them. Until the owner has paired the account (`gateway whatsapp allow-approvals`), the card says to answer at the computer, with the command, and an answer from WhatsApp is not sent on. The lines of a card, `diff` included, are shown only in the chat that has the card.
- **Words that are nearly an answer.** A short yes or no that names no card, typed or spoken, or a thumb, decides nothing while a question waits, and begins no task: the answer is the card once more. So is the answer to a card with other words, such as `SIS-1 ναι`. A spoken yes or no to a `rollback` or a reminder does not count either: the answer says to type it, and asks the question of the `rollback` once more. While nothing waits, the same words go on with the talk. A command with a wrong word behind its name is told how it is written.
- **Only its own change.** The tasks of a chat go on in one copy of the project. An answer tells the files, the lines and the part of the change of its own task, and a question after a change hears that no file was changed. The branch keeps the work of all of them.
- **One task after the other.** A task that comes while an earlier one of the chat still works, typed or spoken, is kept, and the chat says that it waits its turn, and which question of yours holds the earlier one up. It says so once, not for each message that waits.
- **Changes of the harness.** A change of the harness that waits for you gets a card too, with the ring, the kind and what the trial has measured. With a paired account you decide it in the chat, in two steps: `diff SIS-n` shows every line, and `approve SIS-n CODE` or `reject SIS-n <reason>` answers. The section "What the phone can do with a change of the harness" has the rest.
- **Taking a change back.** `rollback SIS-n` (in Greek `αναίρεσε SIS-n`) names the change and what goes back with it, and asks. A `yes` or `ναι` in the same chat within ten minutes does it.
- **Refusals.** A reply is refused when it quotes another message, comes from another chat, is more than two minutes older than its card (so much the clock of the phone and the one of this computer may differ), has a wrong code, or stands alone as a bare code. After five wrong codes the kernel takes no code from the chat for fifteen minutes, not even the right one; a no needs no code, and at the computer you can answer all the same. A closed question is refused as closed. A yes that the kernel took before the program was killed is told as taken after the next start, once, and the kernel decides nothing a second time. Unknown senders and group messages get no answer.
- **Owner only.** `approve`, `reject`, `diff` (cards, from the owner's account) and `rollback`, `/away`, `/screenshot` (settings, from the owner's own chat) are for the owner. Another allowed sender hears that this is for the owner.
- **Away mode.** `/away on` keeps the computer awake for ten hours from your message, `/away off` ends that. The chat names no time: what you chose at the computer, a longer time or other work, stays when the mode is on already. A message that waited while the computer slept does not undo a choice that you made at the computer after you sent it. So an `/away on` from before the mode ended does not bring it back, whether you, its time or the battery ended it: the answer says that it has ended since, and you send it again if you still want it. It is refused below 20 % of battery, and it gives no right to anything ([Away mode](AWAY.md)). The answer says until when, and whether your scheduled jobs can begin: they need the lasting program.
- **Pictures.** `/screenshot` sends one picture of a page of this program, once you have allowed it at the computer ([below](#a-picture-of-what-works-now)).
- **Memory and voice.** `/recall` and `/remember` are answered by the memory program when it is connected, and say that it is not connected when it is not. `/voice auto|text|audio` sets how answers come.
- **How an answer looks.** Bold words, headings and links of a model are written as WhatsApp shows them. Code stays as it is.

### The commands and their names

Each command has an English and a Greek name, and both work, with or without accents and in any letter size. `/help` and `/βοήθεια` show this table.

| English | Greek | What it does |
|---|---|---|
| `/help` | `/βοήθεια` | this list |
| `/status` | `/κατάσταση` | the computer: connections, memory, disk and waiting questions |
| `/models` | `/μοντέλα` | the models that are set up, with the status of those that were measured, and how fast each one was at its last call |
| `/away on\|off` | `/λείπω ναι\|όχι` | keeps the computer awake for ten hours while you are away, or ends that |
| `/screenshot` | `/οθόνη` | a picture of this program's own page, when you have allowed it at the computer |
| `/subscribe <number> <days>` | `/εγγραφή <αριθμός> <μέρες>` | alerts go to a number that the owner has allowed, for some days |
| `/unsubscribe` | `/ακύρωση` | alerts stop |
| `/briefing HH:MM\|off` | `/ενημέρωση ΩΩ:ΛΛ\|όχι` | a daily briefing at a time, or off |
| `/recall <words>` | `/βρες <λέξεις>` | what the memory of the project has on these words |
| `/remember <text>` | `/κράτησε <κείμενο>` | a note for the memory of the project, found after your yes |
| `/voice auto\|text\|audio` | `/φωνή auto\|text\|audio` | how answers come: always text, always sound, or sound only for a voice note (auto) |

The speeds of `/models` are those of the last 24 hours ([source](../../packages/gateways/src/whatsapp/words.ts)). A model that nobody called in that time is not in that line, and an answer in one piece has no speed.

## What the kernel decides

Approvals are decided only by the kernel. This layer passes the full answer on (approval id, decision, revision, short code, surface `whatsapp`) and never says yes by itself. A short code alone is never an answer.

The owner's yes from WhatsApp goes to the kernel over the connection of a **paired device**. The WhatsApp account of the owner is a device that acts for the owner. The owner pairs it at this computer with `gateway whatsapp allow-approvals` and takes it back with `gateway whatsapp deny-approvals`. The same device answers the changes of the harness. Without the pairing, a card says to answer at the computer, with the command, and nothing is approved from WhatsApp. The card of something that leaves this computer, for example a `git push`, says the same with the pairing too: the kernel takes that answer from no device. The channel keeps the device's token in its own folder (`device.json`, mode 0600, [source](../../packages/gateways/src/whatsapp/device.ts)), and a file with other rights is not used. It opens a connection of that device only to pass an answer on, and never uses the connection of the owner. Taking the device back ends its token at once, also when its file has open rights, is damaged or is gone.

## What the phone can do with a change of the harness

The harness proposes changes of itself: of its settings, its rules, its skills. The ones that need your word come to you as a card. The kernel asks the question and decides the answer. The code on the card is the kernel's own, it belongs to one version of one change, and it lives for a day.

| You write | What happens |
|---|---|
| `diff SIS-n` | every line of this version comes, in one message |
| `approve SIS-n CODE` | the change is approved, when all its lines have come to this chat before. If they have not, they come now, nothing is approved, and you send the same words again when you have read them |
| `reject SIS-n <reason>` | the change is refused, and the reason is kept with it. This works also when you have switched off that the harness changes itself |
| `rollback SIS-n`, `rollback CHANGE` or `rollback <part>` | the change is named, with every later change that goes back with it. Then `yes` within ten minutes takes it back, and `no` leaves it |

After a yes the change goes the same way as after a yes at the computer: it is watched, then tried, and comes into use when that goes well. Each step needs a pass of the engine. The lasting program (`daemon start`, [Away mode](AWAY.md)) makes one each night, while the switch `evolve.propose` is on and no run is at work. So the first step after your yes comes in the next night, not at once. Without that program, or when you do not want to wait, you start a pass at the computer with `python -m harness_evolve rollout --app-home <folder>`, as [Promotion](PROMOTION.md) says. Besides that it needs only your usual conversations: by them it is watched and tried.

**Only at the computer.** The card then has no code and names the command. A no is taken from the phone all the same.

- A lesson out of your own corrections. It gets no card at all: it waits at the computer, where `learn` shows it and `learn yes` takes it in.
- A change of the core (Ring 1): you merge it yourself.
- A change that asks for a new right.
- A change whose lines cannot all be shown: more than 40 lines or 3,000 characters, a file that is not text, a private file or a stored secret in it, a sign that nobody can see in a chat, or a file that begins or stops being a program.
- A change with a damaged record or a damaged file. It keeps no other change from its card. One of which nothing can be read has no card at all, and `history --changes` names it at the computer.
- Taking back a change of the core, one that is still being tried by the gate, or one whose files somebody has edited since: the kernel never writes over the words of a person.

**When something moves.** A new version of the change, another word of the gate, another live version of the part, a day, or a second device that may decide ends the question. You get a new card with a new code, and the old card says which one counts now. A yes to an old card decides nothing.

**A yes to a rollback** belongs to one change, one chat and ten minutes. A `yes` that was sent before its question had come does not count. When something else was sent to this chat after the question, or a later change would go back that the question did not name, it is asked once more. The `yes` that keeps a reminder takes no change back.

### If your phone is lost or stolen

Whoever holds the phone with your WhatsApp open is you for this channel, and so is whoever has linked another device to your WhatsApp. The codes do not help then, because they stand in the same chat. This person can read the cards, the lines of the changes and the answers of your tasks, start tasks in your projects, switch away mode on and off, answer an open question of a task, say yes or no to a change of the harness that is not one of the core and asks for no new right, and take a change back.

This person cannot merge a change of the core, give a new right, propose a change, switch anything else on or off, change your rules file, pair another device, or say yes to lines that were not shown.

To end it, at the computer:

1. `gateway whatsapp deny-approvals`: the kernel ends the device at once, with every question that waits for it. From then on nothing is decided from WhatsApp, and each card names the command for the computer.
2. `flags set gateway.whatsapp off`, and stop the gateway: then tasks and answers do not go through WhatsApp either.
3. In WhatsApp on your new phone, log out the devices that are linked to your account.
4. `history --changes` lists what was decided meanwhile, and `undo CHANGE` takes a change back.

## The owner's file

The owner sets the rules of the channel in one file: `$APP_HOME/gateways/whatsapp/owner.json`. The program reads it again at each start, so a change takes effect at the next start. The file must belong to the owner's account and have no rights for the group or the others (mode 0600); a file that is shared, a link, or bigger than 64 KiB is refused at the start ([source](../../packages/gateways/src/whatsapp/owner-rules.ts)), and the start names the file and the rule, never the content. A missing file is the safe default: no alerts to any other number, and the time zone of this computer.

A group is never answered, also when somebody names the harness in it, and nobody but the owner can give it a task. No key of this file and no command opens that.

| Key | What it sets | Default when missing | Limits |
|---|---|---|---|
| `subscriptions.destinations` | the phone numbers that alerts may go to, for `/subscribe <number> <days>`. Your own number has to stand here too, when you want the alerts of all jobs. Your own reminders and briefing need no entry | none: `/subscribe` says that the owner has not set up alerts for other numbers, and nothing is subscribed | a list of phone numbers, no number twice |
| `subscriptions.max_days` | the longest subscription, in days | 1 | a whole number from 1 to 30 |
| `timezone` | the zone of the owner, for reminders and quiet hours | the zone of this computer | a zone name such as `Europe/Athens` |
| `aliases` | the phone number of a person who appears to the channel as `lid:NUMBER` | none: a private message under a `@lid` address is nobody's and gets no answer, also when the library names a phone number beside it. The log then says `ERR_LID_WITHOUT_ALIAS`, without the number | `lid:NUMBER` mapped to a phone number, no number twice |
| `owner` | the owner's phone number, whose messages are the owner's | `APP_WHATSAPP_OWNER` | a phone number, its digits with the country code; `+30 …`, `0030 …` and `+44 (0)20 …` are read as that number, and a number that begins with 0 is refused, because its country code is missing |
| `account` | the number of the account that the channel uses | the paired session's own number when a session is paired; then this file; then `APP_WHATSAPP_ACCOUNT` | a phone number |
| `projects` | the folders of the projects in which your phone may give work. The command below writes them | none: the phone has the project in which the gateway works | at most 50 whole folders, none twice |
| `allow_screenshots` | whether `/screenshot` may send a picture. The command below writes it | `false` | `true` or `false` |

No other key is accepted: a key that the owner cannot set stops the start, and its name is said.

The owner's own chat is allowed as a destination. List the owner's number among the destinations to have alerts in the owner's own chat. An example, with test numbers:

<!-- check: parse -->
```json
{
  "subscriptions": { "destinations": ["15555550101", "15555550100"], "max_days": 2 },
  "timezone": "Europe/Athens",
  "aliases": { "lid:200000000000001": "15555550101" }
}
```

### Your projects on the phone

Until you say more, a message works in the project in which the gateway runs. To name others, at a terminal:

<!-- check: help each line needs your yes and a folder of yours -->
```bash
sisyphus gateway whatsapp add-project ~/work/shop      # asks you, then the phone may give work there
sisyphus gateway whatsapp add-project ~/work/garden
sisyphus gateway whatsapp remove-project ~/work/shop   # takes it away with the next message
sisyphus gateway whatsapp status                       # shows them, with their names
```

- As soon as you name one, the list counts and nothing else: the folder of the gateway is in it only when you name it too.
- With more than one, begin a message with the name: `#garden water the flowers`. Without a name the channel asks which one, and nothing begins. A name in
  front works for the memory too: `#garden /recall when did we plant`.
- The name is the last folder of the path. When two are the same, the folder above stands before it: `#work-api` and `#home-api`.
- The list is read at each message, so nothing has to begin anew. The other lines of the file are read at each start.
- What you said with `folders allow` is about the tests of a folder. It gives your phone nothing ([source](../../packages/cli/src/gateway/phone-projects.ts)).

### A picture of what works now

`/screenshot` is off until you allow it, at a terminal:

<!-- check: help the first line needs your yes -->
```bash
sisyphus gateway whatsapp allow-screenshots   # asks you, and tries at once whether a picture can be drawn
sisyphus gateway whatsapp deny-screenshots    # takes it back, also for a picture that is being drawn
```

- **What is in it:** up to three of your tasks with their state, the names of the projects of your phone, the tools that worked and how each ended, the
  questions that wait, memory and load.
- **What is hidden:** the goal of a task, its words, commands, files and folders. A grey bar stands in their place. They are left out before the page is
  made, so they are not under the bar either.
- **What is never in it:** the screen of your computer, its windows and other programs. No message can ask for that.
- It goes to your own chat and to no other one. It goes through the servers of WhatsApp, as every message does. No file keeps it: only the library
  writes it, encrypted, into the temporary folder while it sends it, as was read in its code.
- It needs the browser of the harness ([BROWSER.md](BROWSER.md)). When that is missing, the first command says how to get it.

## Second deliveries

A message can come twice: the account can send it again after a cut, or the owner can repeat it. Each of the commands below gives the same answer to the second copy, and nothing is done twice.

- **A reminder request** (`remind me …` or `θύμισέ μου …`) that comes twice gets the same offer, in the same words. One yes keeps one reminder, also when the yes comes again after the program was killed in between.
- **`stop the reminder …`** that comes twice pauses the reminder once, and writes no second note.
- **`/subscribe`** that comes twice writes the same subscription once.
- **`/recall`** that comes twice is answered with the same words, and changes nothing in the memory.

A reminders file that is damaged (a half-written line, or a list in the place of the object) is kept beside, under the name `reminders.json.damaged-<time>`. The channel starts with an empty list, and the owner is told once, in one sentence. The reminders that the kernel has are not changed, so they still run. Known limit: the list of the reminders that the channel saved is lost with the damaged file, so `stop the reminder` and the list of reminders cannot see the saved ones until they are made again.

## Where its files are

Everything the plugin keeps is below `$APP_HOME/gateways/whatsapp/`, mode 0700 (`tmp/` for temporary files, [source](../../packages/gateways/src/whatsapp/paths.ts)). No other path is opened by the plugin's sources. The files of the plugin are `owner.json` (the owner's rules, read by the owner; see above), `alerts.json` (the subscriptions), `reminders.json` (the offers that wait for a yes, and the saved reminders), `cards.json` (the cards, their numbers, the lines that have come to the chat, by their key only, and the count of wrong codes), `undo.json` (the question of a rollback that waits for its yes), `morning.json` (the morning message and the kept briefing), `voice.json` (what `/voice` was set to), `notes.json` (library mode: where the sound of a voice note is and the key that opens it, for one day and at most 500 notes, and only of the owner's: the notes of others are neither loaded nor kept), `confirmed.json` (library mode: the IDs that the server has taken), `connection.json` (the state of the connection, for `status`), `device.json` (the paired device, if any), `whatsapp.log` (what the channel refused or could not do: the time, what happened and its code, without a word or a number of a person; at most three files of 16 KiB; of what strangers decide, and of a fault that lasts, only the 1st, 2nd, 4th, 8th … of a day is written, here and on the terminal, so that nobody can push your own lines out), the folder `session/` (the paired session, in the library's own form) and the folder `library/` (the library that the owner installs). A file that the plugin writes for itself and that is damaged is put beside under its name with `.damaged-<time>`; a wrong `owner.json` stops the start, and a wrong `device.json` is not used.

## Notice

Before the first real use the owner must read the notice: WhatsApp may restrict or ban accounts that automate messages. The setup words say so in Greek and in English.

## Status lines

`gateway whatsapp status` prints these lines: `channel:` (the switch), `numbers:` (given in the owner's file, by the paired session or in the environment), `library:` (installed, with its version; not checked while the switch is off), `paired:` (the session folder holds a paired device) and `connected:`. `connected` is yes only while the gateway process that wrote `connection.json` in the plugin folder is alive. That file holds the process number and the connected flag, and no message or phone number. A process that stopped without closing leaves no connection.

## The library: Baileys 7.3.0 (read, not installed)

The socket library is Baileys. It was read as data in this repository, and it is **not installed and not loaded**: no `pnpm install` of it, no import, no script of it has been run. The read was `npm pack baileys@7.3.0 --ignore-scripts` into a scratch folder, then the tarball was unpacked and its files read.

- **Version read:** 7.3.0 (tarball shasum `416cacc7d32357ee1e6b76d89f13683efb5dd8aa`, 268 files).
- **Licence:** MIT (the `LICENSE` file of the package).
- **Install scripts:** the package has a `preinstall` that runs `engine-requirements.js`, which stops with an error on Node.js below 20. Its `prepack` builds the package when it is packed; a plain install does not build it. A real install runs the `preinstall`, so the owner runs it on purpose, with the check below first.
- **Native code:** `better-sqlite3` (an optional peer, not used by the file-based session) has an install script that compiles a native module (`prebuild-install`, or `node-gyp rebuild`). `sharp` (an optional peer) uses native libvips binaries. The other direct dependencies and peers (`@cacheable/node-cache`, `@hapi/boom`, `async-mutex`, `long`, `lru-cache`, `pino`, `protococktail`, `baileys-core`, `libsignal`, `ws`, `audio-decode`, `jimp`, `link-preview-js`) have no install script and no `gypfile` in the latest version of their range, as read from the registry.
- **Dependencies:** `@cacheable/node-cache`, `@hapi/boom`, `async-mutex`, `long`, `lru-cache`, `pino`, `protococktail`, `baileys-core`, `libsignal`, `ws`; the peers listed above.

The shapes that the [adapter](../../packages/gateways/src/whatsapp/library-socket.ts) uses, in 7.3.0 (file and line in the package):

| What | Where | Shape |
|---|---|---|
| the socket | `lib/Socket/index.d.ts:2`, default export `:308` | `makeWASocket(config)` |
| the session | `lib/Utils/use-multi-file-auth-state.d.ts:39` | `useMultiFileAuthState(folder)` |
| the close reasons | `lib/Types/index.d.ts:39`, `:56` | `DisconnectReason`: `loggedOut = 401`, `connectionLost = 408`, `connectionReplaced = 440`, `connectionClosed = 428` |
| a send | `lib/Socket/messages-send.d.ts:79` | `sendMessage(jid, content, options?)` returns the message or `undefined` |
| our ID of a message | `lib/Types/Message.d.ts:399` | the option `messageId` |
| the message key | `lib/Types/Message.d.ts:49` | `WAMessageKey` |
| connection events | `lib/Types/Events.d.ts:19` | `'connection.update'` |
| incoming messages | `lib/Types/Events.d.ts:83`, `:85`; `lib/Types/Message.d.ts:555` | `'messages.upsert'` with `type: 'append' \| 'notify'`. `append` is what came while this device was not connected (`lib/Socket/messages-recv.js:2093`, `:2343`), so both are answered. Old history has an event of its own (`'messaging-history.set'`) and is not read |
| delivery status | `lib/Types/Events.d.ts:69`, `:93` | `'messages.update'`, `'message-receipt.update'` |
| the word of the server about a message of ours | `lib/Socket/socket.d.ts:15`, `lib/Socket/messages-recv.js:2428`, `:2610` | the frame `'CB:ack,class:message'` of `socket.ws`: `attrs.id`, and `attrs.error` when the server refuses it. The library gives no event when the server takes a message, so the plugin listens to the frame. A send is `delivered` only with this word, `refused` with an error, and after 10 seconds without a word nobody knows: then the owner is asked, and nothing is sent twice |
| our own copy of a sent message | `lib/Socket/messages-send.js:1882` | `'messages.upsert'` with `type: 'append'` and `fromMe`: it comes from the library and not from the server, so it proves nothing |
| the files of the session | `lib/Utils/use-multi-file-auth-state.js:127` | written beside and renamed, the old one kept as `.bak`, with ordinary rights. So the folder has to be closed (0700), which is checked at each start, and the plugin sets each file to 0600 at the start, at the end and when the credentials change |
| the sound of a voice note | `lib/Utils/messages.js:1075`, `lib/Utils/messages.d.ts:87` | `downloadMediaMessage(message, 'stream', options)`: the plugin gives it the address and the key of the note, takes the bytes up to the limit of the speech program, and waits a minute at most |
| pairing by code | `lib/Socket/socket.d.ts:52` | `requestPairingCode(phoneNumber, customPairingCode?)` |
| what a message holds | `lib/Utils/messages.js:859`, `lib/Utils/group-status.js:14`, `lib/Utils/message-addon.js:9` | the content is taken out of up to 5 wrappers (disappearing messages, view once, a file with words). An edit is a `protocolMessage` with `editedMessage` in it, and its kind is a number. A reaction, a message taken back and the keys of a group are signals, and get no answer |
| a device that is paired | `lib/Types/Auth.d.ts:58`, `lib/Utils/validate-connection.js:189`, `lib/Socket/socket.js:1250` | `creds.account` is there, and `'connection.update'` says `isNewLogin`. The library then sends its last word, and the server closes the connection (code 515). `creds.registered` is not used: the library sets it for a phone number only, before the server has answered (`lib/Socket/messages-recv.js:1607`) |

## Where the library goes, and how it is checked

The library has one place: `$APP_HOME/gateways/whatsapp/library/node_modules/baileys`. The folder `library` must have mode 0700 and belong to you ([source](../../packages/gateways/src/whatsapp/loader.ts)), and no link may be on the way to it. A link, or a folder that others may write, is refused in one sentence, and nothing is read through it. Nothing else is read for the library, and no environment variable can point the program at another file.

The owner puts the library there by hand. `gateway whatsapp setup` prints this command when the library is missing, and never runs it:

<!-- check: reason it takes a package from the network, and only the owner does that, after reading what stands here -->
```bash
mkdir -m 700 -p '<APP_HOME>/gateways/whatsapp/library' && npm install --prefix '<APP_HOME>/gateways/whatsapp/library' --ignore-scripts baileys@7.3.0
```

`--ignore-scripts` leaves out the `preinstall` of the package (see above). The owner runs the checks of this section before any install that compiles the native parts. The version is the one that was read.

`gateway whatsapp status` says `library: installed, version X, in <place>` when it finds the package there, `not installed. Its place is <place>` when it does not, and `not safe: <why>` when the place is a link or is not mode 0700 ([source](../../packages/gateways/src/whatsapp/loader.ts)). It does not load the library to say so.

The time that the owner has to take a pairing code is `gateway whatsapp setup --wait SECONDS`, from 30 to 600, and 180 by default ([source](../../packages/gateways/src/whatsapp/pair-program.ts)). A value outside that range is refused before anything starts.

`gateway whatsapp setup` asks, after your yes, whether the code is shown here for the phone to scan (the QR code, drawn as text; a new code replaces the old one on the screen), or whether you type the phone number and the code for that number is shown. The code is drawn with black ink on white paper, so it reads the same in a dark terminal. A terminal narrower than the code is told so, with the columns that the code needs, and the phone number is offered instead; nothing is paired until you say so. The code is drawn by the QR package `qrcode-generator` (MIT, version 2.0.4, pinned in `packages/gateways/package.json`, with no install script).

**On the page.** Settings, Channels has the same steps for whoever does not want the terminal: the switch of the channel, what is still missing with the command to type, and "Pair my phone". After your yes the pairing program of the terminal starts, with the same clean environment, and the page shows each code as a picture for the camera of the phone. It ends after 180 seconds ([source](../../packages/gateways/src/whatsapp/pair-program.ts)), when you stop it, or with the program that serves the page (Ctrl-C, or a kill), and then nothing of it is left. A tab that you close or leave does not end it: it waits out its time, and no code is shown anywhere meanwhile. One pairing works at a time on this computer: a second one, from a terminal or from a page, says that another is under way and touches nothing of it. A pairing whose program was killed holds nobody up. Only a session of this computer sees the code (`GET /api/v1/gateways/whatsapp/status`, `POST /api/v1/gateways/whatsapp/pair`); a paired phone never does. The page also says whether the numbers are given (never the numbers), whether your account answers questions of the harness, and how many messages wait.

## Not in this build (open or owner-side)

- **Real connection and pairing.** The owner pairs the phone, in a separate process, with a cleaned environment. This layer never pairs a device.
- **Baileys.** The library is not installed and not loaded here. Its version, licence, install scripts and native dependencies were read (see the section above). The owner runs the install on purpose, after reading that section, and the shapes must still be checked with the real library before its first use (pending-live).
- **Voice notes.** Transcription needs the local speech programs of [VOICE.md](VOICE.md), which the owner installs, and the switch `voice.hear`. In the library mode a spoken answer goes out as a voice note only when the speech program gives Ogg sound; anything else is refused, and the text comes.
- **Voice answers** (`/voice auto|text|audio`, `voice.ts`, `packages/voice/src/mode.ts`): `text` sends text. `audio` sends the sound, and the text only when no sound can be sent. `auto` (the default) sends text for a written message; for a voice note it sends **both**: the sound of the first line, then the text in full, so a diff, the counts and the command are still read. A sound that is not sent leaves the text to come.
- **Sends and a crash** (`worker.ts` in the core, `socket.ts`): every reply is an outbox row of the kernel, and the ID of each part is written before the part is sent. After a kill the channel asks the account about that ID: a message the account has is noted and not sent again; one it does not have is sent once more after the settle time; one the account cannot say about waits for the owner, and is never sent again by the channel itself.
- **Memory** (`memory.ts`, `answer.ts`): `/remember` keeps a note that waits for the owner's confirmation, and `/recall` finds only confirmed notes of the chat's project, with their titles and passages. The memory program (`python -m harness_memory`) never indexes a `private/` folder, and it refuses a note that says `#noai`; the phone gets a short sentence for that, never the program's words. Only the program that a person sits in front of can confirm a note (`--as-owner`). The gateway starts the memory program at the first question, when the owner has installed the memory.
- **Alerts** (`alerts.ts`, `subscription.ts`): cron's messages for `alert-whatsapp` go to the one subscribed destination. cron holds them through its quiet hours (the pass honors the time cron wrote), an alert outside them goes out at once, and sending stops at the end of the subscription or when it is taken back. `/subscribe <number> <days>` and `/unsubscribe` work from the owner's own chat, for the destinations that the owner's file names (see above). The file is asked at each message: a number that the owner has taken out gets nothing more after the next start, also when its days are not over. Another number than the owner's gets the alerts only: a reminder, the briefing and the digest of the changes go to the owner's own chat. What waited for you in a sleep goes there only while your own number is subscribed, and `whatsapp.log` says `ERR_NOT_SUBSCRIBED` of every message that went nowhere. A morning message with alerts that a kill has left unsent is not sent after `/unsubscribe`. An urgent alert, such as the one of a job that was paused after five failures, goes at once, also in the quiet hours.
- **What has a time needs the lasting program** (`daemon start`, [Away mode](AWAY.md)). A reminder and a daily briefing that the owner has kept are jobs of the calendar, and that program starts them at their minute, together with every other job and its alerts. It keeps the channel at work too. With `gateway` alone the chat says "Kept" and `show my reminders` lists it, but **it does not come** before the lasting program runs again: a reminder whose minute was missed then comes once. The morning message with the digest comes from the channel and does not need the calendar.
- **Reminders** (`reminders.ts`): say `remind me tomorrow at 9 to call …` (or in Greek, `θύμισέ μου αύριο στις 9 να …`) in the owner's own chat. The answer says what was understood and asks for a yes; a yes in the same chat, once, keeps it. It comes to this chat without a subscription, because you have asked for it here, and so does the daily briefing. `/unsubscribe` stops the alerts and none of these: `stop the reminder …` and `/briefing off` do that. Quiet hours (22:00 to 07:00) hold a reminder unless the owner named that very time. Two times in one sentence and a day that is over are asked about, not guessed.
- **Morning message:** the alerts that quiet hours held, the digest of the changes that the gate decided alone (Ring 2A), and the daily briefing, if the owner kept one, go into one message. Without a kept briefing it goes at 07:00 in the owner's zone; with one, it goes when the briefing is due. A briefing that does not come (its job is paused or skipped, or nothing runs the calendar) holds nothing back for the day: half an hour after its time, the held alerts and the digest go without it. A change that is in use or taken back by itself needs the owner's automatic promotion, and that needs a sealed checkout (`scripts/seal_ring0.sh`).
- **Pictures** (`screen.ts`; `gateway/screen.ts` and `gateway/screen-page.ts` of the command line): the page is made without anything private, the browser of the harness draws it, and it can reach this one page and nothing else. The bytes are in no outbox, no file and no log. A copy of the same message brings no second picture.
- **Forwarded messages** are another person's words. The socket layer passes them on marked as forwarded, and the core gives them to the answer as quoted data (`forwarded` in the inbound shape: a change of the core). A forwarded text is never a command, never an answer to a card, and names no project by its tags. **Edited messages** change nothing: the first text counts, and the chat is told to write it again as a new message.
- **The socket** (`socket.ts`) holds the calls the plugin makes to the WhatsApp library and nothing else, the mapping of a raw message to the core's shape (forwarded, edited, bot, own echo, voice note, mention), and the marks of its own parts (`outgoing.ts`). The library is not installed and not loaded here. Its raw shapes must be checked with the real library before its first use (pending-live). A send that throws is uncertain, and `lookup` decides.
- **What WhatsApp itself can lose.** The library tells the server that it has a message before the plugin gets it, so a kill in these few milliseconds loses that message, and nothing here can see it. A message that the library cannot open is asked for again by the library alone. And WhatsApp says when its server has a message, not when you have read it: a `yes` that your phone has held back without a connection, and sends when the lines or the question are already with WhatsApp, counts.
- **A change between the card and the yes** is refused when the run uses the approval, not at the yes: a changed file gives `ERR_APPROVAL_DRIFT`, and a commit of the project in between gives `ERR_STALE_BASE` (trace R68). The kernel is not changed for this.

Tests: `packages/gateways/test/whatsapp/`. Run them with a kernel binary built from this worktree. Tests and demos set `APP_GATEWAY_MODE=mock`: the process helper does so unless a test asks for another mode. A test that reaches the library mode without a module of its own fails, because the library is not installed here; the test `in the library mode without the library` shows that. The tests of the library mode put the stand-in into the library folder of their own temporary home, the place where the owner puts the library by hand (`installStandIn` in `packages/gateways/test/support/standin-library.ts`). The stand-in is a copy of the fixed file `packages/gateways/test/support/whatsapp-standin.mjs`, which has the library's names and reads the address of its server from a data file beside it; the server is `packages/gateways/test/support/whatsapp-server.ts`, and it runs on this computer. Nothing reaches WhatsApp there, and no phone is paired. The program reads the library from that place only, so the tests walk the same way the owner's install does. The pairing's time is given by `--wait` (30 to 600 seconds), which a test gives too.
