# The phone page

The phone page is a small web app for a phone on the home network. It lives under `/m/`. It is a bundle of its own: it loads nothing of the Studio, and the Studio loads nothing of it. The rows of the local API that the phone may call are marked `mobile` in `packages/bff/src/table.ts`; `docs/guides/API.md` lists them.

## Setting it up

1. Make a certificate and its key as PEM files that the phone trusts. The phone reaches this computer over HTTPS only; plain HTTP is never answered on the home-network address. A phone that does not trust the certificate shows a warning before the page opens. When you go past that warning, the page notices it: it does not pair the phone, gives it no microphone and says why ([source](../../apps/web/src/mobile/trust.ts)), because somebody else in your network could have shown you the page. There is no installation and no shell for a broken line then either.
2. Start the server with the home-network address of this computer:

   `sisyphus web --home-lan ADDR --cert FILE --key FILE`

   `ADDR` is one private address of this computer, for example `192.168.1.20`. `--home-port N` picks the port (0 takes a free one, [source](../../packages/cli/src/commands/web.ts)). The command prints the address it serves on, `on the home network: https://ADDR:PORT`.
3. On the computer, open the Devices page under Settings and make the words. The page shows a picture for the camera of the phone, the address, and four words. They count once, and for two minutes. The next words make the ones before them worth nothing. After five wrong tries they end.
4. On the phone, point the camera at the picture and open the address that it finds, or open `https://ADDR:PORT/m/` and type the four words. Give the phone a name and press Pair phone: an address alone pairs nothing. The words stand behind the `#` of the address, which a browser sends to nobody, and the page takes them out of the address at once.

The phone then has a session of its own. Its cookie is `HttpOnly`, `Secure` and `SameSite=Strict`, and the device token is never shown in any answer. The session lives in the memory of the server and in the open page. After a new start of the server, or when the phone has closed the page, the phone is paired again with new words. The entry of the old pairing stays in the list of the Devices page until you withdraw it.

## What a phone may do

- **Read.** A phone shows the conversations and what each run says, what proves the last result, the changes of a run on a sheet, and the status: the server, away mode, the kill switch, memory and graphics, the models that answer on this computer and the ones that are in memory, the names and times of the next jobs, and the messaging channel. The server makes each answer for a phone out of the parts that its page shows, and gives no other part: it is not told why you are away, what a job does or has said, what a run has cost, or where the projects lie on the disk (only a question that this phone may answer names the folder that it is about). What a run itself has said, and the lines that it has changed, come as they are.
- **Answer.** A phone answers for the owner only when the owner allows it: switch "Let it answer for me" on in the Devices page, or run `sisyphus devices allow ID`. This counts at once, also for a phone that is paired already, and for every question that is asked from then on. Until then the phone only reads. It is told how many questions wait at the computer, and no word of them. The conversation of any phone says that a run has asked, and not what: a question is read under Approvals.
- **Send a message.** Only a phone that may answer can send a message to a conversation, because a message starts a run. The run goes on in the mode of the conversation; a phone names no mode. A phone that only reads has no field for it, and the server refuses it with 403 `ERR_DENIED`. While a run of the conversation is open no other one begins, so the message goes to that run, which reads it after the step that it does.
- **Add a picture.** "Add a picture" chooses a PNG or JPEG of the phone, 8 MB at most, and up to eight go along with one message. The computer makes each one anew from its points, without the place and the time that a camera writes beside them. It says before you send when the model gets no pictures. The phone never hears where a picture lies.
- **Answer a question of the model.** With `tools.ask` on, a model can ask one question with choices in the middle of its work. A phone that may answer shows a button for each choice and one for no answer. The choice goes to the run as a message: it is words and allows nothing. A phone that only reads shows the question alone.
- **Switch away mode.** A phone that may act turns it on for ten hours, for your scheduled jobs, or turns it off, on the Status tab. It names no time, no limit and no other work, as the chat does not ([away mode](AWAY.md)). A mode that is on already stays as you have chosen it at the computer, and an off asks first, because a time and a limit of yours end with it. When the lasting program does not run, the tab says that no job begins and that the mode can end before its time. It also says when the computer is not kept awake (Linux), and when you have chosen at the computer that your jobs wait.
- **Speak.** Hold the large button while you speak, or tap it once to begin and once more to end, for a minute at most. The recording goes to the voice program of this computer (see `docs/guides/VOICE.md`), with the same switch as the voice notes of the messenger. The words come to a field, where you check them. Nothing is sent before you press Send. A recording is thrown away when you leave the tab or the page.
- **Listen.** Under each finished answer stands "Read it aloud". The computer makes the sound with your own voice program, and only for a phone that may answer for you. While the switch `voice.speak` is off, the phone says so.
- **Approve or deny a question.** A press opens the question, and so does a swipe, which does nothing else. The first press of Approve asks again and names what happens. The phone then reads the question once more, and the answer carries the revision and the digest that it has shown. It is sent once. A lost answer is not sent again by itself. Similar questions that came together stay single ones on the phone. Each says how many wait together, and the run goes on when all of them have an answer.
- **Allow or refuse a change of files.** The card names each file with its lines, as the page and the terminal do. A yes is possible only when this phone was given every line,
  whole: at most 400 lines ([source](../../packages/bff/src/phone-wire.ts)), no covered key, no file that may hold keys. Otherwise the card says why, and the yes is said at the computer. A no is always possible.
- **Decide about a change of the harness itself.** The card shows what was measured, the word of the critic and every line. A yes also needs the code that stands on the card. When not every line can be shown, because there are too many, or a secret or a hidden sign is in them, the card says why, and the yes is said at the computer.

## What a phone may not do

- It is never offered an external action, such as `git push`, or a question of ring 3 or higher. The kernel gives those to the owner alone. The phone says only how many there are.
- It says no yes to a question that it cannot show whole: one that is too long, or one in which a secret is hidden.
- It says no yes to a job that works, because the job goes on when the phone is gone. It can deny one, and it can answer both ways about a reminder.
- It does not change the other switches of this computer (kill switch, flags, jobs), and it starts no run while it only reads.
- It answers nothing without a line, and it keeps nothing to send later. There are no push messages.

## Without a line

The page keeps its own shell (its HTML, its program, its styles and its icons) in the browser, so it opens and says that the server does not answer. It keeps no answer of the server and no name of a project. Sign out asks once more, because the way back needs new words from the computer. After it nothing of the session is left on the phone. Without a line at that moment the server hears nothing of it and ends the session itself after twelve hours at most; the phone cannot open it any more. The language of the page is the only thing that it remembers.

## A phone that is lost

Withdraw it on the Devices page, or run `sisyphus devices remove ID`. Its next request is refused, and its open stream ends within a few seconds. Whoever holds the phone until then can do what this guide lists above for that phone, and nothing else: every other row of the API, and every file of the Studio, does not exist at the home-network address. A computer that is away for a moment does not withdraw a phone.

## What was tested, and what was not

Tested in Chromium against the real server, the real kernel and a real home-network listener, with a self-signed test certificate, and with the stand-in microphone of the browser. The browser tests are `apps/web/e2e/mobile*.spec.ts`; the server tests are `packages/bff/test/phone-page.test.ts`, `home-mobile.test.ts`, `phone.test.ts`, `home.test.ts` and `devices.test.ts`, and `packages/cli/test/web/phone*.test.ts`.

Not tested: a real phone, Safari, a certificate that a phone trusts, and the real keyboard of a phone. The state of each requirement is in `docs/trace/M7.6.md`.
