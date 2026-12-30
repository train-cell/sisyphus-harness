# The page in the browser (`sisyphus web`)

The Studio: the pages on this computer in which you begin a task, follow it, see what it changed and what proves it, and take your decisions.
The server is `packages/bff`, the page is `apps/web`, and the command is `packages/cli/src/commands/web.ts`.

## Open it

<!-- check: help each of these serves a page until you stop it -->
```bash
sisyphus web              # the page at http://127.0.0.1:7420, with the code for signing in
sisyphus web last         # the same, at the newest run
sisyphus web -C DIR       # the page sees only this project
```

The terminal shows a code. Type it into the page. A code is good for one browser and for ten minutes, and Enter in the terminal shows the
next one. A session lasts twelve hours, or until you sign out or stop the command with Ctrl-C. Runs that work in the background go on, and the command names those that have not ended.
What you have begun and not sent is gone when the session ends: words, pictures, comments and the answer that they are about. The next one who signs in on this page can be somebody else.

Without `-C` the page sees every run of this computer and begins new ones in the project of the folder that you are in. With `-C` it sees
only that project: another run looks the same as one that does not exist.

## Where things stand

The pages stand at the side, in the areas Work, Review, History, Learn and Settings. On a narrow window they are behind the menu. `Alt+1` to
`Alt+5` open an area, and `Ctrl+K` (`⌘K` on a Mac) finds a page, a run or a command of the terminal by its Greek or its English name. A command
that has a page opens it, and the line of any other one is copied, so that you can run it yourself. Each part of the frame can be used with the
keyboard alone.

| Page | What it is for |
|---|---|
| Overview (`/`) | The project and its branch, what a run may do, what your reminders without a channel have said since yesterday, what works or waits, the proof of the last result, and a new task |
| A run (`/runs/ID`) | Its activity, changes, checks and details, the questions it asks, and a word to it while it works |
| A link to a conversation (`/s/ID`) | Goes to its newest run. It only shows, and says so when there is no such conversation. The desktop app has `sisyphus://session/ID` for it |
| Side by side (`/work/split`) | One to four runs in panes |
| Files (`/work/files`) | The files of the project, or of the folder in which a run works (`/work/files/ID`). Only reading |
| Review (`/review`) | Everything that waits for your decision, the larger consequence first, then what ends first |
| History (`/history`) | What you have asked for, by project, branch, end, time and words. "Whose work" adds the jobs, the measurements of a model and what the harness tries for itself. The first page, the list at the side, the palette and the panes show only your own runs too, and "Now" also a job that is running |
| The turns of a run (`/history/run/ID`) | What the model had in each turn, what changed from the turn before, what the run used and for what, and what you can do with it |
| The steps in time (`/history/trace/ID`) | The turns, requests and tools of a run as bars in time, with a table of the same numbers |
| What changed (`/learn`) | What the harness changed in itself, the newest first: why, what it promised, what came of it, what it saves in tokens, money and minutes, and the button that takes it back |
| To approve (`/learn/approve`) | What waits for your yes, with everything that the yes is about: rights, lines, tests, critic, cost and how long it waits |
| Before and after (`/learn/change/ID`) | One change: the numbers with it and without it, how sure they are, each check, its lines and its way step by step. Of a change of the program itself also the report of the engine, and whether it still fits |
| Refused (`/learn/refused`) | The changes that were refused, and why |
| What was missing (`/learn/gaps`) | What the harness did not have while it worked, and how often. Your model makes a tool for it when you ask, and the tool waits for its trial and your yes |
| Ideas from outside (`/learn/ideas`) | Ideas from other projects, as quoted text |
| Cost and gain (`/learn/money`) | Your limits with what is used, what is held back, why no experiment begins by itself, and the button that lets them go on after a month that has not paid |
| Plugins in use (`/learn/parts`) | Which plugins are used, which are not, which are in the archive, and why |
| Safety and limits (`/learn/safety`) | Ring 0, the kill switch, harmless changes without your yes, the limits of this computer, the level of each model, the brake, and the last good state |
| Away mode (`/settings/away`) | Whether the computer is kept awake while you are not here, until when, what may begin and what it may cost, and the button that switches it. A phone that may act for you switches it too, from its Status tab or from your own WhatsApp chat. Below it, what works without you: the same as `daemon status` in the terminal |

The notes stand under Learn and the pages for models, limits, logs and the rest under Settings; [below](#memory-and-settings-μνήμη-και-ρυθμίσεις)
each one is told in both languages.

**Files that the run wrote.** Above the changes stand the files that the run itself wrote, each with its size as it is now, and a press opens it. The list
comes out of the record of the run and never out of the words of the model. A file that a command wrote is not in it, because a command does not say what it
writes: the changes below show it. A helper has a run and a list of its own.

**The order of the changes.** The changes stand in the order of their names. "First what others use" puts the files first that other files of the project
use, the most used first, because a mistake there reaches the furthest, and last what a program writes, such as a lock file: the same order as
`check-changes --files` in the terminal. The first time it makes the index of the project, which can take half a minute. The browser keeps the choice.

**Names.** The bar of a run has the name of its conversation, and a button that gives it one, changes it or takes it away. The same name stands in the
history, in the list of the first page, in the palette, on the phone and in `sessions` of the terminal ([source](../../apps/web/src/run/conversation.tsx)).

**Side by side.** Each pane names its project, its branch, its model, how much of the context is used, and who writes. A new run beside one that
writes begins in a copy of its own, unless you choose otherwise. On a narrow window you see one pane at a time and go from one to the other with
buttons. Which runs stand there is kept in this browser and nowhere else.

**Previews.** HTML, SVG, Markdown, Mermaid diagrams and pictures (PNG, JPEG, GIF, WebP) can be seen as what they are. So can the picture that the
[browser of a run](BROWSER.md) has kept of a web page: open the answer of its call. See
[below](#what-a-preview-cannot-do) for what they cannot do.

**Comments.** Press the number of a line, in a change, in a file, in the source of a preview or in an answer of the agent (its plan, for example:
"Comment on its lines"), and write what should happen there. With the keyboard: `Tab` reaches the numbers, the arrows go from line to line, `Enter`
opens the field and `Ctrl+Enter` keeps the comment. While you write, the lines stay as they are, also when the file changes. The comments wait in
this window until you send them. Then they are one instruction with the file, the line, the line itself and your words. Signs that nobody sees are
written out in it (`⟨U+200B⟩`), so a file cannot say anything in your name. A run at work gets it after the step that it does, an ended one goes on with a new run in the same
session, and comments on the files of the project become the goal of a new task.

**An answer to one answer.** Press "Answer this" beside something that the agent has said. Its beginning stands above the field until you send your
message or press "Not about this", and the agent gets it with your words. A file that only the answer names is not taken along.

**What you can do with an old run.** Look at it, and nothing runs. Replay its recording: the page shows again what the run said and did, from the
record, and sends nothing. Fork from a turn: a new conversation gets the words up to there, or the words and the files of that turn in a copy of the
project. The page says before the button what the fork will not have. Run again: a new run with the same goal, after a question that names the mode,
the model, the first run's time and tokens, and what is not taken over.

**When the harness changes itself.** "What changed" lists what is or was in use. "Take back" says first what comes back, which later changes go
along, and which files you have edited yourself: both versions stand there, and yours is written over only when you say so for exactly that edit,
with a copy put aside. Under "To approve" your yes counts for the version that you have read. When it has moved on meanwhile, the yes does not
count, and the page says how the change stands now. A yes to a change of the program itself merges nothing: you merge the folder that the page names.
"Not decided" and "Not measured" are answers like the others, and numbers from a recording say that they are.

**What the harness may do.** Harmless changes come into use without your yes only while Ring 0 is sealed, and only after you have typed the words
that the page asks for, at this computer. The brake stops a model after some bad changes in a row, until you let it go on. "Back to the last good
state" shows each part that would move, and moves nothing else.

**What a run used.** The turns of a run come with its receipt: useful work, planning, retries, checks and learning apart from each other, the context
that a server read again, the time to the first word, and which model was chosen and why. What nobody measured is called "not measured".
`sisyphus costs --run ID` has the same numbers.

**This computer** (at the foot of the side) shows how full the memory is, how busy the processors and the graphics are, the heat, the power, and
what background work waits for. Below that stand your models: which one each server on this computer has in memory, how large it is and until
when it stays, how long the last call of each model took to its first word, how many tokens a second it wrote and how long ago that was, and how
many requests of the harness are under way and wait for a first word. A model that nobody called in the last 24 hours is "not measured today" ([source](../../packages/cli/src/web/numbers.ts)).
A server that wants a key, or whose list does not say what is loaded, says so. A provider on the internet is never asked. While evolution waits,
the reason stands above: the computer, or the money of the month. It asks every two seconds, only while it is open and the page is seen.

## What it can do

- Begin a run in the four modes, open a run by its ID, and see which runs wait for an answer.
- Follow a run from its first event. The page keeps to the end while you are there, and stays where you read when you go up.
- Show who works for a run: its helpers, and whoever does a part of it, plans or judges. Each one stands there with what it was asked, what it does now
  or how it ended, its time and its cost, and leads to its own page. The numbers are those of `/helpers` in the terminal. An agent hears nothing of you there.
  While it works, the list is up to three seconds old. When nobody knows what one costs, or its model has no price, the list says that and shows no amount.
- Give pictures along with a task or a message: paste one into the field, drop it there, or choose it with "Add a picture". PNG and JPEG, 8 MB each
  and eight for one message. The server looks at each one, makes it anew from its points as `/paste` in the terminal does ([CLI.md](CLI.md), "Pictures"),
  and says before you send when the model of the conversation gets none. One press takes a picture out again.
- Stand in many windows at once. Each one follows its run over one WebSocket, up to 16 of one browser, and says so when there are more.
- Keep what you have typed and not sent, also in another tab, another pane or a narrower window. Closing the page forgets it.
- Say what it does not know. When no answer comes within 30 seconds (60 for a new run and for the changes), a yes, a stop or a new run is
  shown as uncertain, never as done or refused, and can be sent again without doing it twice.
- Read the changes since the commit of the run, without what an earlier task of the conversation had left there, with the files that the run wrote
  apart from those of anybody else, the checks with their output, and the receipt. All of it is the record of the kernel, the same as in `sisyphus review`.
- Allow or refuse a command. The page shows the whole command, the folder in which it runs, the rights, the end of the question and how
  things stand. Nothing is shown as decided before the kernel has said so. The yes begins to work one second after a question has come, and
  again after every change of the questions, so a press that was meant for the one before never counts. The no works at once.
- Allow or refuse a change of files. In the mode "Ask first" each change that the agent wants to make with `edit` or `write` is a question: every file with how many
  lines come and go, and the lines themselves. The kernel has made them from the files, so they are what will be written, and the yes begins to work only when
  they are there. What is not shown is said: more than 2,000 lines
  ([source](../../crates/harness-kernel/src/changed_lines.rs)), a file that may hold keys, a covered key. When the file is another one by the time of your yes, nothing is
  written over it and the agent asks anew. A task that you began here needs no terminal for it.
- Answer similar questions together. When the agent wants several like commands, or several files of one folder, in one answer, they are one card that shows each of them whole, and
  one button allows exactly these, once each. A no is for all of them. The run goes on when each has an answer ([CLI.md](CLI.md)).
- Allow all commands like one, from now on. Where the command has a kind that one line can say, a third button shows the rule that would be written into
  `config/rules.toml`, and only a second yes writes it ([CLI.md](CLI.md), "Always for commands like this"). A phone has no such button.
- Say yes or no to what the folder of the project starts by itself: its tests and its servers. The list is the one of `folders allow` ([CLI.md](CLI.md)). It stands in the form of a
  new task when the tests would not run without your yes, beside a check that did not run for want of it, and in the settings under Rules and folders. The yes is for exactly what the list
  shows. A phone never gets it.
- Stop a run, after a second question.
- Give back what came too late. Words that a person sent to a run, and that the run had no time to read, stand on its page when it has ended.
  A new run in the same session can begin with them, or they are left. Nothing is lost silently, and nothing begins by itself. Words in which
  a stored secret was hidden begin no run: write them again without it.
- Say of an end only what is so. "Done, and the checks passed" stands there when a program has run every check. A run without one says "Done",
  and names what only you can say.

What it cannot do yet:

- **A question of a hook alone, about an address or about a tool of a server** is not kept by the kernel. Only the terminal in which the run was started can answer it, and for a
  run that has none the answer is no.
- A route whose part of the program is not there answers `ERR_UNAVAILABLE` with status 501 and says what is missing
  ([source](../../packages/bff/src/table.ts)). With the whole program there is none.

## A phone

<!-- check: help it needs an address, a certificate and a phone of yours -->
```bash
sisyphus web --home-lan ADDRESS --cert FILE --key FILE    # also an HTTPS way in for phones, at an address of your home network
sisyphus devices                                          # the paired phones, and whether one may answer for you
sisyphus devices allow ID                                 # or: disallow ID, remove ID
```

**The phone has a page of its own, and it is not the Studio.** On the HTTPS address of the home network it serves a small page under `/m/`, and the
routes that a phone may use. The Studio is not served there. The guide is [MOBILE.md](MOBILE.md). It was tested in a browser, not on a real phone.

You ask for the invitation in a session at this computer: four words, good for one phone and for two minutes. They end when you sign out.
The phone gives them at the HTTPS address. The page at `127.0.0.1` does not take them, and without `--home-lan` none are given.

- A phone reads the rows that [API.md](API.md) marks as mobile, and no others. It never gets the switches of this computer, the keys, the
  persona or the list of the devices.
- **It answers no question for you unless you say so**, at the invitation or later with `devices allow`. Until then it does not see the
  questions that are addressed to you. The stream of a run still tells it that a question waits, what the run asks for and the short code. The
  code is for the terminal of this computer: the phone cannot answer with it.
- **A change of the harness** can be such a question too. The page shows a phone no line of a change, so it takes the phone's no, and you say yes
  at this computer. A change that asks for new rights, for example the network or a command, never comes to a phone.
- When you withdraw it, here or in the terminal, its next request is refused, and a stream that is open ends within some seconds.

## Stored secrets

The server takes every stored secret out of what it sends, and `***` stands in its place: in answers, streams, files and messages of
errors. It asks the kernel each time. When the kernel does not answer, no text is shown.

A text with something hidden is not saved over the real one. The page gets `ERR_HAS_SECRET` (409, see [`clean.ts`](../../packages/bff/src/clean.ts)), and the file stays as it is: change it at
your computer, or write that part anew. A secret is found also with escapes, in hexadecimal and in
base64. One that a program has turned around or encrypted is not, and seven letters of a secret or fewer stay as they are. In the changes of a
run each line is looked at alone, so a secret in base64 or hexadecimal that goes on over several lines is hidden there only in its first line.

## How it is closed to others

The page is served on `127.0.0.1` and at no other address. With `--home-lan` there is a second way in, for phones alone. Before anything reads a request, `src/guard.ts` compares the
host, the origin and the port letter by letter. `localhost`, a name that points here, a page of another port and a proxy are refused.
Then comes the session with its token, then the project of the run, and at the end the kernel, which decides.

- The code stands in the terminal only: in no log, and in the JSON of the command only with `--print-code`, for a program that opens the page
  itself, such as the desktop app. Such a program puts it behind the `#` of the address, which no server gets, and the page takes it out
  before its first request.
- The key of the session is a cookie that no script can read. Cookies know no ports, so the browser also shows it to another program that
  listens on `127.0.0.1` and that you open there. For that reason every request also needs a token. It is given once, when you sign in, and
  is kept only for this port. The cookie alone can read nothing, change nothing and approve nothing.
- Everything that tools, models and files say is shown as text. Signs that a terminal obeys and signs that nobody sees are taken out, or
  written out (`⟨U+202E⟩`) where you decide by them. There that also means joiners, fillers, variants of a letter and every space but the
  usual one, because a command runs with them; the list is `UNSEEN` in `packages/tools/src/text.ts`, and the questions of the terminal use
  it too. In the lines of a changed file pictures and languages keep the joiners that they need. A web address becomes a link only when it leads to a public name.
- Whoever can start programs under your name on this computer can also ask the kernel directly. The page does not protect against them.

## What a preview cannot do

A preview shows what a model, a tool or a file has written, so it may want anything. It is drawn in a frame that is closed four times:

1. What is shown is a picture of the content and not the content: the program of the frame builds the page anew out of a list of allowed parts
   (`src/preview/frame/clean.ts`). There is no script in it, no form, no frame and no address that loads something. Links are only text.
2. The server gives the frame a document of its own with `sandbox allow-scripts`, so it has no origin: no cookies, no storage, and no way to the
   page around it or to a question that waits.
3. The policy of that document loads nothing from anywhere, and only the program with the word of this one answer runs.
4. `Connection-Allowlist: ()` forbids every connection, also the calls between two browsers that no policy knows. A browser that does not know this
   header yet has no such calls in the document instead.

The address of a preview works once, for fifteen seconds, and only for the session that asked. A text above 200,000 signs ([source](../../packages/bff/src/wire.ts)) and a file that cannot be
drawn stand there as text. The tests send many hostile pages through it (`e2e/support/hostile.ts`), and a server beside them listens for
anything that gets out. Every page is tried twice: without the walls it must get out, or it would prove nothing.

A text can also keep the browser busy for ever, with a page of a few lines. `Document-Isolation-Policy` gives each preview a process of its own in
Chrome, Edge and Brave, so the page around it and the next preview go on. Safari and Firefox do not know this word: there such a text stops its
window until you close it, and the other windows go on. The page says that the preview is being drawn for as long as it is not there, and
"Show as text" always works beside it.

What we have not tried: previews in browsers other than Chromium. What stands here about Safari and Firefox comes from the same Chromium without
the word, where the window stopped.

## Memory and settings (Μνήμη και ρυθμίσεις)

The settings are under `/settings`, and the notes that the harness keeps about a project are under `/learn/memory`. Each page has up to four
lines here: what it does, its default, its cost and the way back. A line with nothing to say is left out.

Οι ρυθμίσεις είναι κάτω από το `/settings`, και οι σημειώσεις που κρατά το harness για ένα έργο κάτω από το `/learn/memory`. Κάθε σελίδα έχει
εδώ ως τέσσερις γραμμές: τι κάνει, τι ισχύει στην αρχή, τι κοστίζει και πώς γυρίζεις πίσω. Όποια δεν έχει κάτι να πει, λείπει.

### Settings (Ρυθμίσεις) — `/settings`
- **What it does** (Τι κάνει): Three switches: evolution, growth and automatic promotion. It also shows away mode, what waits for your yes, and what is missing here. While the switch for growth is on, `sisyphus grow` may make a new tool in the terminal. The page has no button for it. — Τρεις διακόπτες: εξέλιξη, ανάπτυξη και αυτόματη προαγωγή. Δείχνει και τη λειτουργία απουσίας, τι περιμένει το ναι σου και τι λείπει εδώ. Όσο ο διακόπτης της ανάπτυξης είναι ανοιχτός, η `sisyphus grow` μπορεί να φτιάξει ένα νέο εργαλείο στο τερματικό. Η σελίδα δεν έχει κουμπί γι' αυτό.
- **Default** (Προεπιλογή): All three are off. A settings file that is missing or broken counts as off. — Και οι τρεις είναι κλειστοί. Αν το αρχείο της ρύθμισης λείπει ή έχει χαλάσει, μετρούν ως κλειστοί.
- **Cost** (Κόστος): Not measured yet for evolution and growth. The switch of automatic promotion spends nothing by itself. — Για την εξέλιξη και την ανάπτυξη δεν έχει μετρηθεί ακόμη. Ο διακόπτης της αυτόματης προαγωγής δεν ξοδεύει τίποτα μόνος του.
- **Way back** (Πώς γυρίζει πίσω): Switch it off again here. Away mode is only shown here: its button is on its own page (`/settings/away`), and its command is `sisyphus away`. — Κλείσε τον διακόπτη ξανά εδώ. Η λειτουργία απουσίας εδώ μόνο φαίνεται: το κουμπί της είναι στη δική της σελίδα (`/settings/away`), και η εντολή της είναι η `sisyphus away`.

### Models and keys (Μοντέλα και κλειδιά) — `/settings/models`
- **What it does** (Τι κάνει): Shows the models and their providers, changes the default model, and saves or removes the key of a provider. A key is never shown again. — Δείχνει τα μοντέλα και τους παρόχους τους, αλλάζει το προεπιλεγμένο μοντέλο, και αποθηκεύει ή σβήνει το κλειδί ενός παρόχου. Ένα κλειδί δεν φαίνεται ποτέ ξανά.
- **Default** (Προεπιλογή): The default model is the one of a run that names none. Without a default, each run has to name its model. — Το προεπιλεγμένο μοντέλο είναι για όποια εκτέλεση δεν λέει μοντέλο. Αν δεν έχεις διαλέξει κανένα, κάθε εκτέλεση πρέπει να λέει το δικό της.
- **Cost** (Κόστος): A measurement of a model sends real requests, so with a paid model it costs money. The page starts none: it shows the command for the terminal. — Η μέτρηση ενός μοντέλου στέλνει πραγματικά αιτήματα, οπότε με ένα μοντέλο επί πληρωμή κοστίζει χρήματα. Η σελίδα δεν ξεκινά καμία: δείχνει την εντολή για το τερματικό.
- **Way back** (Πώς γυρίζει πίσω): Make the model from before the default again. After the only key of a provider is removed, that provider cannot be used until you save a new one. — Κάνε ξανά προεπιλογή το προηγούμενο μοντέλο. Αν σβήσεις το μόνο κλειδί ενός παρόχου, αυτός δεν χρησιμοποιείται ώσπου να αποθηκεύσεις άλλο.

Beside a model stand its second names, which you give it in the terminal with `models alias`. A name whose model is gone is said, and so is a file of names
that cannot be read: neither takes a model away from the page.

A provider with [several keys](CLI.md#several-keys-for-one-provider) has each of them here, in the order in which they are used, with its name and whether
it is stored. You save or remove each one alone. Which ones belong to the list, and their order, is changed in `config/models.json`.

### Profiles (Προφίλ) — `/settings/profiles`
- **What it does** (Τι κάνει): Shows the profile of each model: how the harness works best with it, and which run has proved that. — Δείχνει το προφίλ κάθε μοντέλου: πώς δουλεύει καλύτερα το harness μαζί του, και ποια εκτέλεση το απέδειξε.
- **Default** (Προεπιλογή): There is no profile until you measure a model. Until then the model works with careful settings. A profile counts as verified only when a run has proved it. — Δεν υπάρχει προφίλ ώσπου να μετρήσεις ένα μοντέλο. Ως τότε το μοντέλο δουλεύει με προσεκτικές ρυθμίσεις. Ένα προφίλ μετρά ως επαληθευμένο μόνο όταν το έχει αποδείξει μια εκτέλεση.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the page only reads. — Τίποτα: η σελίδα μόνο διαβάζει.

### Logs (Καταγραφές) — `/settings/logs`
- **What it does** (Τι κάνει): Shows the newest runs: when each one ended, how long it took, and how many of its steps failed. The text of a run is never kept here. — Δείχνει τις τελευταίες εκτελέσεις: πότε τελείωσε καθεμία, πόσο κράτησε και πόσα βήματά της απέτυχαν. Το κείμενο μιας εκτέλεσης δεν κρατιέται ποτέ εδώ.
- **Default** (Προεπιλογή): A step leaves a trace only while the hooks are on, and in a new profile they are off. So the page is empty at first. — Ένα βήμα αφήνει καταγραφή μόνο όσο οι έλεγχοι (hooks) είναι ανοιχτοί, και σε νέο προφίλ είναι κλειστοί. Γι' αυτό στην αρχή η σελίδα είναι άδεια.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the page only reads. — Τίποτα: η σελίδα μόνο διαβάζει.

### Privacy (Απόρρητο) — `/settings/privacy`
- **What it does** (Τι κάνει): Shows everything that can use the network: what it sends, where to, whether it is on now, and how to switch it off. It also names the model providers, whether each key is there, the tool servers, and the host of your collector of traces when you have set one. — Δείχνει ό,τι μπορεί να χρησιμοποιεί το δίκτυο: τι στέλνει, πού, αν είναι ανοιχτό τώρα, και πώς κλείνει. Λέει και ποιοι είναι οι πάροχοι των μοντέλων, αν υπάρχει το κλειδί τους, ποιοι είναι οι διακομιστές εργαλείων, και ποιος είναι ο συλλέκτης σου για τα traces, αν όρισες έναν.
- **Default** (Προεπιλογή): A new profile sends nothing on its own. — Ένα νέο προφίλ δεν στέλνει τίποτα από μόνο του.
- **Way back** (Πώς γυρίζει πίσω): The page changes nothing. Each row says how that part is switched off. — Η σελίδα δεν αλλάζει τίποτα. Κάθε γραμμή λέει πώς κλείνει εκείνο το μέρος.

### Limits (Όρια) — `/settings/limits`
- **What it does** (Τι κάνει): Shows how much may work at once on this computer, how much away mode may spend, and your limits in tokens and in money, with what is used and what is left. It changes none of them. — Δείχνει πόσα μπορούν να δουλεύουν μαζί σε αυτόν τον υπολογιστή, πόσα μπορεί να ξοδέψει η λειτουργία απουσίας, και τα όριά σου σε tokens και σε χρήματα, με όσα ξοδεύτηκαν και όσα μένουν. Δεν αλλάζει κανένα.
- **Default** (Προεπιλογή): Without a limit in `config/limits.json`, nothing that costs money is allowed. — Χωρίς όριο στο `config/limits.json`, δεν επιτρέπεται τίποτα που κοστίζει χρήματα.
- **Way back** (Πώς γυρίζει πίσω): Repair the file, or write it again. While it cannot be read, no call is allowed. It is read for each call, so a change counts at once. — Διόρθωσε το αρχείο ή γράψε το ξανά. Όσο δεν διαβάζεται, δεν επιτρέπεται καμία κλήση. Διαβάζεται σε κάθε κλήση, οπότε μια αλλαγή μετρά αμέσως.

### Files (Αρχεία) — `/settings/files`
- **What it does** (Τι κάνει): Shows what the harness keeps in its own folder, how large each part is, and what you may delete by hand. The files of the project are on their own page, `/work/files`. — Δείχνει τι κρατά το harness στον δικό του φάκελο, πόσο χώρο πιάνει κάθε μέρος, και τι μπορείς να σβήσεις εσύ. Τα αρχεία του έργου έχουν δική τους σελίδα, `/work/files`.
- **Default** (Προεπιλογή): Each part says one of three things: do not delete it, delete only the older copies and never the newest, or delete it only while the harness is stopped. — Κάθε μέρος λέει ένα από τα τρία: μην το σβήσεις, σβήσε μόνο τα παλιότερα αντίγραφα και ποτέ το τελευταίο, ή σβήσε το μόνο όσο το harness είναι σταματημένο.
- **Cost** (Κόστος): The count takes two seconds at the most. A size that is not complete says “at least”. — Η μέτρηση κρατά το πολύ δύο δευτερόλεπτα. Όποιο μέγεθος δεν είναι ολόκληρο λέει «τουλάχιστον».
- **Way back** (Πώς γυρίζει πίσω): The page deletes nothing. What you delete by hand does not come back. — Η σελίδα δεν σβήνει τίποτα. Ό,τι σβήσεις εσύ με το χέρι δεν γυρίζει πίσω.

### Context and tokenizer (Πλαίσιο και μετρητής) — `/settings/context`
- **What it does** (Τι κάνει): Shows how much text each model can hold, how much it writes at the most, when a long conversation is made shorter, and whether the tokens are counted exactly or estimated. A press measures the count of every model again, as `sisyphus models tokens` does: it compares it with what the provider has said about your requests until now, and says what was learned and whether it is in use. — Δείχνει πόσο κείμενο χωράει σε κάθε μοντέλο, πόσο γράφει το πολύ, πότε μια μεγάλη συνομιλία γίνεται πιο σύντομη, και αν τα tokens μετριούνται ακριβώς ή με εκτίμηση. Με ένα πάτημα μετριέται ξανά κάθε μοντέλο, όπως με το `sisyphus models tokens`: συγκρίνει τη μέτρηση με όσα είπε ο πάροχος για τα αιτήματά σου ως τώρα, και λέει τι έμαθε και αν είναι σε χρήση.
- **Default** (Προεπιλογή): The first of these that is there counts: your setting, the setting of the project, what the harness has learned, the profile of the model, the default. — Ισχύει το πρώτο που υπάρχει: η δική σου ρύθμιση, η ρύθμιση του έργου, όσα έμαθε το harness, το προφίλ του μοντέλου, η γενική ρύθμιση.
- **Cost** (Κόστος): Nothing. No provider is asked for the measurement. — Τίποτα. Για τη μέτρηση δεν ρωτιέται κανένας πάροχος.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: a measurement changes nothing. What was learned is switched on in the terminal, and the page shows the line for it. — Τίποτα: μια μέτρηση δεν αλλάζει κάτι. Ό,τι έμαθε ανοίγει από το τερματικό, και η σελίδα δείχνει τη γραμμή.

### Hooks (Έλεγχοι (hooks)) — `/settings/hooks`
- **What it does** (Τι κάνει): Shows the small programs that look at each step of a run, and the state of each one: not approved, approved, stopped, or broken. Each one has its five newest runs in your last 30 runs: how it ended, when, and the first lines of what it said. — Δείχνει τα μικρά προγράμματα που κοιτούν κάθε βήμα μιας εκτέλεσης, και σε τι κατάσταση είναι το καθένα: δεν έχεις πει ναι, έχεις πει ναι, σταμάτησε, ή είναι χαλασμένο. Για το καθένα φαίνονται οι πέντε τελευταίες φορές που έτρεξε, μέσα στις 30 τελευταίες εκτελέσεις σου: τι αποφάσισε, πότε, και οι πρώτες γραμμές από όσα είπε.
- **Default** (Προεπιλογή): Off. No hook runs until you have approved it. — Κλειστοί. Κανένας δεν τρέχει χωρίς το ναι σου.
- **Cost** (Κόστος): Each hook makes its steps a little slower. How much is not measured yet. The words of a hook stay on this computer for 14 days. — Κάθε έλεγχος κάνει τα βήματά του λίγο πιο αργά. Δεν έχει μετρηθεί ακόμη πόσο. Τα λόγια ενός ελέγχου μένουν σε αυτόν τον υπολογιστή 14 μέρες.
- **Way back** (Πώς γυρίζει πίσω): The page only shows them. You approve them and switch them on and off in the terminal, and the page shows the command. — Η σελίδα μόνο τους δείχνει. Λες ναι, και τους ανοίγεις ή τους κλείνεις, από το τερματικό. Η σελίδα δείχνει την εντολή.

### Skills (Δεξιότητες) — `/settings/skills`
- **What it does** (Τι κάνει): Shows the skills, which are texts of instructions for one kind of work. You keep a skill, let it go, put it away or bring it back. Each one says how often a task got it and when the last time was, or that nobody counts and how that begins. The skills that came with the harness say what they do in the language of the page; what you or somebody else wrote stays as it is. — Δείχνει τις δεξιότητες, δηλαδή κείμενα με οδηγίες για ένα είδος δουλειάς. Από εδώ κρατάς μια δεξιότητα, σταματάς να την κρατάς, τη βάζεις στην άκρη ή τη φέρνεις πίσω. Η καθεμιά λέει πόσες φορές την πήρε μια εργασία και πότε την τελευταία, ή ότι δεν μετριέται και πώς αρχίζει να μετριέται. Όσες ήρθαν με το harness λένε τι κάνουν στη γλώσσα της σελίδας, και όσα έγραψες εσύ ή κάποιος άλλος μένουν όπως είναι.
- **Default** (Προεπιλογή): The model sees a short list of the names and reads a skill only when it needs it. — Το μοντέλο βλέπει μια μικρή λίστα με τα ονόματα, και διαβάζει μια δεξιότητα μόνο όταν τη χρειάζεται.
- **Cost** (Κόστος): The list takes a few tokens in each prompt, and the page says how many. — Η λίστα πιάνει λίγα tokens σε κάθε αίτημα, και η σελίδα λέει πόσα.
- **Way back** (Πώς γυρίζει πίσω): Bring the skill back here. It counts again from the next run. — Φέρε τη δεξιότητα πίσω από εδώ. Μετρά ξανά από την επόμενη εκτέλεση.

### Diagnosis (Διάγνωση) — `/settings/diagnosis`
- **What it does** (Τι κάνει): Shows what this computer has and what it lacks, and what to do about it. It is the same as `sisyphus doctor`, in the language of the page. Only the message of a check that broke, what the kernel says of a part in trouble, and why `config/network.json` cannot be read are in English there too. — Δείχνει τι έχει και τι λείπει από αυτόν τον υπολογιστή, και τι να κάνεις. Είναι το ίδιο με το `sisyphus doctor`, στη γλώσσα της σελίδας. Στα αγγλικά μένουν μόνο το μήνυμα ενός ελέγχου που δεν τελείωσε, όσα λέει ο πυρήνας για ένα κομμάτι με πρόβλημα, και γιατί δεν διαβάζεται το `config/network.json`.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: it changes nothing, sends no key and starts no model. — Τίποτα: δεν αλλάζει τίποτα, δεν στέλνει κλειδί και δεν ξεκινά μοντέλο.

### Tool servers (Διακομιστές εργαλείων) — `/settings/tools`
- **What it does** (Τι κάνει): Shows the programs and addresses that give the harness more tools: those of your own file and those of the project. It adds one to your own file, and removes one from it. — Δείχνει τα προγράμματα και τις διευθύνσεις που δίνουν στο harness περισσότερα εργαλεία: όσα είναι στο δικό σου αρχείο και όσα είναι στο έργο. Προσθέτει έναν διακομιστή στο δικό σου αρχείο, ή τον σβήνει από εκεί.
- **Default** (Προεπιλογή): There is none, and the harness has its own tools. None starts by itself: a run asks you first. — Δεν υπάρχει κανένας, και το harness έχει τα δικά του εργαλεία. Κανένας δεν ξεκινά μόνος του: μια εκτέλεση σε ρωτά πρώτα.
- **Way back** (Πώς γυρίζει πίσω): Remove it here. It goes out of your own file, for every project. A server of the project's file stays. — Σβήσε τον από εδώ. Φεύγει από το δικό σου αρχείο, για κάθε έργο. Ό,τι είναι σε αρχείο του έργου μένει.

### Rules and folders (Κανόνες και φάκελοι) — `/settings/permissions`
- **What it does** (Τι κάνει): Shows your own permission rules, also those from a yes to all commands like one, and what you have said about the tests and servers of each project folder. It says when a folder has changed since. — Δείχνει τους δικούς σου κανόνες, και όσους έγιναν από ένα ναι σε κάθε τέτοια εντολή, και τι είπες για τα τεστ και τους servers κάθε φακέλου. Λέει και πότε ένας φάκελος άλλαξε από τότε.
- **Default** (Προεπιλογή): Empty. The rules of the program count, and no folder starts its tests without your yes. — Άδεια. Ισχύουν οι κανόνες του προγράμματος, και κανένας φάκελος δεν ξεκινά τα τεστ του χωρίς το ναι σου.
- **Way back** (Πώς γυρίζει πίσω): The page changes nothing. Each entry has the line for the terminal that takes it back: `sisyphus rules withdraw ID` or `sisyphus folders withdraw FOLDER`. — Η σελίδα δεν αλλάζει τίποτα. Κάθε εγγραφή έχει τη γραμμή για το τερματικό που την παίρνει πίσω: `sisyphus rules withdraw ID` ή `sisyphus folders withdraw FOLDER`.

### Scheduled jobs (Προγραμματισμένες δουλειές) — `/settings/jobs`
- **What it does** (Τι κάνει): Shows the jobs with their state and their next moments. You pause a job, resume it, ask for one run now, or make a new job. A new job is saved only after you have seen its next moments and said yes. Below them stand the commands that a run has left at work in the background, and how each ended. — Δείχνει τις δουλειές, την κατάστασή τους και τις επόμενες φορές τους. Σταματάς μια δουλειά για λίγο, τη συνεχίζεις, ζητάς μία εκτέλεση τώρα, ή φτιάχνεις νέα. Μια νέα αποθηκεύεται μόνο αφού δεις τις επόμενες φορές της και πεις ναι. Από κάτω φαίνονται οι εντολές που άφησε μια εκτέλεση να δουλεύουν στο παρασκήνιο, και πώς τελείωσε η καθεμία.
- **Default** (Προεπιλογή): Jobs start only while the lasting program works (`daemon start`); without it the page says that what you save here waits. A new job says a text, and asks no model. — Οι δουλειές ξεκινούν μόνο όσο δουλεύει το μόνιμο πρόγραμμα (`daemon start`). Χωρίς αυτό η σελίδα λέει ότι όσα αποθηκεύεις εδώ περιμένουν. Μια νέα δουλειά λέει ένα κείμενο, και δεν ρωτά κανένα μοντέλο.
- **Way back** (Πώς γυρίζει πίσω): Pause the job. When you resume it, the schedule goes on from then, and what came during the pause does not run. A job cannot be deleted here. — Σταμάτησέ την για λίγο. Όταν τη συνεχίσεις, οι ώρες της μετρούν από τότε, και ό,τι ήρθε στο μεταξύ δεν τρέχει. Από εδώ δεν σβήνεται καμία δουλειά.

### Channels and webhooks (Κανάλια και webhooks) — `/settings/channels`
- **What it does** (Τι κάνει): Shows the phones that are connected and the webhooks. A phone is connected on the Devices page, which this page links to; you disconnect a phone here, and add a webhook or take it away. For WhatsApp you turn the channel on, see what is still missing, and pair your phone with the code on the page. — Δείχνει τα συνδεδεμένα τηλέφωνα και τα webhooks. Ένα τηλέφωνο συνδέεται στη σελίδα Συσκευές, στην οποία σε στέλνει αυτή η σελίδα. Εδώ αποσυνδέεις ένα τηλέφωνο, και προσθέτεις ή αφαιρείς ένα webhook. Για το WhatsApp ανοίγεις το κανάλι, βλέπεις τι λείπει ακόμη, και συνδέεις το τηλέφωνό σου με τον κωδικό της σελίδας.
- **Default** (Προεπιλογή): A connected phone only reads. You choose whether it may also answer for you. WhatsApp is off. — Ένα συνδεδεμένο τηλέφωνο μόνο διαβάζει. Εσύ διαλέγεις αν μπορεί και να απαντά για σένα. Το WhatsApp είναι κλειστό.
- **Way back** (Πώς γυρίζει πίσω): Turn WhatsApp off, and nothing connects; `gateway whatsapp remove` in the terminal takes the computer out of your account. Disconnect the phone, and it sees nothing more. Take the webhook away, and messages to its address are refused and its secret is deleted. You can add both again. — Κλείσε το WhatsApp, και τίποτα δεν συνδέεται· το `gateway whatsapp remove` στο τερματικό βγάζει τον υπολογιστή από τον λογαριασμό σου. Αποσύνδεσε το τηλέφωνο, και δεν βλέπει πια τίποτα. Αφαίρεσε το webhook, και όσα μηνύματα έρχονται στη διεύθυνσή του δεν γίνονται δεκτά, και το μυστικό του σβήνεται. Μπορείς να τα προσθέσεις ξανά.

### Voice (Φωνή) — `/settings/voice`
- **What it does** (Τι κάνει): Shows the programs that turn a voice note into text and those that speak an answer, and what is missing for each. You turn voice notes and spoken answers on and off, and hear a test sentence when you press for it. Opening the page opens no microphone and plays no sound. — Δείχνει τα προγράμματα που κάνουν κείμενο ό,τι λες και όσα διαβάζουν δυνατά μια απάντηση, και τι λείπει στο καθένα. Ανοίγεις και κλείνεις τα ηχητικά μηνύματα και τις απαντήσεις με φωνή, και ακούς μια δοκιμή όταν το πατήσεις. Από μόνη της η σελίδα δεν ανοίγει το μικρόφωνο και δεν παίζει ήχο.
- **Default** (Προεπιλογή): No program understands voice notes until you name one in `config/voice.json`. Both switches are off. Once you turn them on, answers are spoken by the voice of the system. — Κανένα πρόγραμμα δεν ακούει ώσπου να γράψεις ένα στο `config/voice.json`. Και οι δύο διακόπτες είναι κλειστοί. Όταν τους ανοίξεις, τις απαντήσεις τις διαβάζει η φωνή του συστήματος.
- **Way back** (Πώς γυρίζει πίσω): Turn the switch off again. The programs are named in `config/voice.json`, in the folder of the harness. — Κλείσε πάλι τον διακόπτη. Τα προγράμματα γράφονται στο `config/voice.json`, στον φάκελο του harness.

### Persona (Περσόνα) — `/settings/persona`
- **What it does** (Τι κάνει): Keeps your text on how the harness should speak to you. It is a wish and gives no right: the rules, the permissions and the tools stay the same. A run reads it once, when it starts. Scheduled jobs, helpers and tests do not get it. — Κρατά το κείμενό σου για το πώς θέλεις να σου μιλά το harness. Δεν δίνει κανένα δικαίωμα: οι κανόνες, οι άδειες και τα εργαλεία μένουν ίδια. Μια εκτέλεση το διαβάζει μία φορά, όταν αρχίζει. Οι προγραμματισμένες δουλειές, οι βοηθοί και οι δοκιμές δεν το παίρνουν.
- **Default** (Προεπιλογή): There is none, and the harness speaks as always. A ready text to begin with goes into the field with one button, and only you save it (`defaults/persona/SOUL.md`). — Δεν υπάρχει καμία, και το harness μιλά όπως πάντα. Ένα έτοιμο κείμενο για αρχή μπαίνει στο πεδίο με ένα κουμπί, και το αποθηκεύεις μόνο εσύ (`defaults/persona/SOUL.el.md`).
- **Cost** (Κόστος): It goes with every request of a run, so its tokens count each time. The most is 1,000 tokens. Without a tokenizer for your model the count is an estimate on the safe side: about 400 words in English or 140 in Greek always fit. — Πηγαίνει με κάθε αίτημα μιας εκτέλεσης, οπότε τα tokens της μετρούν κάθε φορά. Το πολύ είναι 1.000 tokens. Αν δεν υπάρχει tokenizer για το μοντέλο σου, το μέτρημα είναι μια προσεκτική εκτίμηση: περίπου 140 λέξεις στα ελληνικά ή 400 στα αγγλικά χωράνε πάντα.
- **Way back** (Πώς γυρίζει πίσω): Go back to the version before with one button. The change counts from the next run. — Γύρνα στην προηγούμενη έκδοση με ένα κουμπί. Η αλλαγή μετρά από την επόμενη εκτέλεση.

### Memory (Μνήμη) — `/learn/memory`
- **What it does** (Τι κάνει): Searches the notes of this project. You read a note and see where it came from, correct it or forget it. You can also build the index again. — Ψάχνει στις σημειώσεις αυτού του έργου. Διαβάζεις μια σημείωση και βλέπεις από πού ήρθε, τη διορθώνεις ή την ξεχνάς. Μπορείς και να ξαναφτιάξεις τον κατάλογο.
- **Default** (Προεπιλογή): The search is by words. A search by meaning works only when you have set it up. If it is not there, the words are searched, and the page says so. — Η αναζήτηση γίνεται με λέξεις. Με νόημα γίνεται μόνο αν την έχεις ρυθμίσει. Αν δεν υπάρχει, ψάχνονται οι λέξεις, και η σελίδα το λέει.
- **Cost** (Κόστος): A search by meaning sends the texts of the notes and your question to the server that you have set up for it. — Η αναζήτηση με νόημα στέλνει τα κείμενα των σημειώσεων και την ερώτησή σου στον διακομιστή που έχεις ορίσει για αυτήν.
- **Way back** (Πώς γυρίζει πίσω): A correction becomes a new note, and the old one ends when the new one is in force. A note that you forget is gone from every answer at once, and it does not come back. Copies of the ledger can still have it, and notes that were made from it can repeat it: the page says how many. — Μια διόρθωση γίνεται νέα σημείωση, και η παλιά παύει να ισχύει μόλις ισχύσει η νέα. Μια σημείωση που ξεχνάς φεύγει αμέσως από κάθε απάντηση, και δεν γυρίζει πίσω. Μπορεί να υπάρχει ακόμη σε αντίγραφα του ledger, και να τη λένε σημειώσεις που βγήκαν από αυτήν: η σελίδα λέει πόσες.

### Inbox (Εισερχόμενα) — `/learn/memory/inbox`
- **What it does** (Τι κάνει): Shows the notes that wait for your yes. You read each one and say yes, or no with a reason. — Δείχνει τις σημειώσεις που περιμένουν το ναι σου. Διαβάζεις καθεμία και λες ναι, ή όχι με έναν λόγο.
- **Default** (Προεπιλογή): A note that waits is used in no answer. — Όσο μια σημείωση περιμένει, δεν χρησιμοποιείται σε καμία απάντηση.
- **Way back** (Πώς γυρίζει πίσω): A note with a no is kept with your reason. A note with a yes can be corrected or forgotten on the memory page. — Μια σημείωση με όχι κρατιέται μαζί με τον λόγο σου. Μια σημείωση με ναι τη διορθώνεις ή την ξεχνάς στη σελίδα της μνήμης.

### Map (Χάρτης) — `/learn/memory/map`
- **What it does** (Τι κάνει): Draws the notes of this project as points with their links. The table under it says the same in words. — Σχεδιάζει τις σημειώσεις αυτού του έργου ως σημεία, με τις συνδέσεις τους. Ο πίνακας από κάτω λέει το ίδιο με λέξεις.
- **Default** (Προεπιλογή): It shows 2,000 notes at the most: the pinned ones first, then the newest. The page says when there are more. — Δείχνει το πολύ 2.000 σημειώσεις: πρώτα όσες μένουν πάντα, μετά τις πιο νέες. Αν υπάρχουν κι άλλες, η σελίδα το λέει.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the map only reads. — Τίποτα: ο χάρτης μόνο διαβάζει.

## Add a page

Each area has a file `src/studio/<area>/pages.ts` that lists its pages. An interface plugin is the same in a folder of its own,
`src/organs/<ID>/pages.ts`, and its pages stand below `/organs/<ID>`. It is code inside of the page, so it is Ring 1: a person reads and merges it.
`e2e/fixtures/organs/weather` is a small whole one, and `e2e/organs.spec.ts` builds the page with it. Use the controls of `src/ui`, the reads of
`src/api` and the words of both languages; a page that fails shows its failure in its own place, and the others go on.

## Work on it

<!-- check: reason it builds the page and installs a browser for the tests; it needs the network -->
```bash
pnpm --filter @harness/web build                         # the page, into apps/web/dist (not in git)
pnpm exec playwright install --only-shell chromium       # the browser of the tests, once, into .cache/playwright (needs the network)
pnpm exec playwright test -c apps/web/playwright.config.ts
PAGE_PICTURES=/some/folder pnpm exec playwright test -c apps/web/playwright.config.ts looks    # pictures of every view
```

`scripts/env.sh` has to be read first: it keeps the browser inside of the project. The tests build the page, start a kernel in a folder of
their own and answer as a recorded model, so they need no network. `scripts/check.sh --full` runs them as the step `test-browser`.

The messages between both sides are the types in `packages/bff/src/wire.ts`. The page has three places for what it knows: TanStack Query
for what the server says, one reducer (`src/run/timeline.ts`) for the events of a run, and small stores for what only this browser knows: the look (`src/ui/layout.ts`), the panes (`src/studio/work/split-store.ts`), the comments
that are not sent yet (`src/preview/comments.ts`) and the words that stand in a field (`src/ui/draft.ts`). A store of what a person has begun says in `src/ui/begun.ts` how it is emptied when the session ends.
