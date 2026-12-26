# The page in the browser (`sisyphus web`)

The Studio: the pages on this computer in which you begin a task, follow it, see what it changed and what proves it, and take your decisions.
The view of one run was built in M2.7, the frame around it, the panes, the previews and the comments in M7.2 (plan §14, Appendix C, Appendix D,
H13, H15). The server is `packages/bff`, the page is `apps/web`, and the command is `packages/cli/src/commands/web.ts`.

## Open it

```bash
sisyphus web              # the page at http://127.0.0.1:7420, with the code for signing in
sisyphus web last         # the same, at the newest run
sisyphus web -C DIR       # the page sees only this project
```

The terminal shows a code. Type it into the page. A code is good for one browser and for ten minutes, and Enter in the terminal shows the
next one. A session lasts twelve hours, or until you sign out or stop the command with Ctrl-C. Runs that work in the background go on, and the command names those that have not ended.

Without `-C` the page sees every run of this computer and begins new ones in the project of the folder that you are in. With `-C` it sees
only that project: another run looks the same as one that does not exist.

## Where things stand

The pages stand at the side, in the areas Work, Review, History, Learn and Settings. On a narrow window they are behind the menu. `Alt+1` to
`Alt+5` open an area, and `Ctrl+K` (`⌘K` on a Mac) finds a page, a run or a command of the terminal by its Greek or its English name. A command
that has a page opens it, and the line of any other one is copied, so that you can run it yourself. Each part of the frame can be used with the
keyboard alone.

| Page | What it is for |
|---|---|
| Overview (`/`) | The project and its branch, what a run may do, what works or waits, the proof of the last result, and a new task |
| A run (`/runs/ID`) | Its activity, changes, checks and details, the questions it asks, and a word to it while it works |
| Side by side (`/work/split`) | One to four runs in panes |
| Files (`/work/files`) | The files of the project, or of the folder in which a run works (`/work/files/ID`). Only reading |
| Review (`/review`) | Everything that waits for your decision, the larger consequence first, then what ends first |

The rest of the pages come with M7.3 to M7.5.

**Side by side.** Each pane names its project, its branch, its model, how much of the context is used, and who writes. A new run beside one that
writes begins in a copy of its own, unless you choose otherwise. On a narrow window you see one pane at a time and go from one to the other with
buttons. Which runs stand there is kept in this browser and nowhere else.

**Previews.** HTML, SVG, Markdown, Mermaid diagrams and pictures (PNG, JPEG, GIF, WebP) can be seen as what they are. See
[below](#what-a-preview-cannot-do) for what they cannot do.

**Comments.** Press the number of a line, in a change, in a file, in the source of a preview or in an answer of the agent (its plan, for example:
"Comment on its lines"), and write what should happen there. With the keyboard: `Tab` reaches the numbers, the arrows go from line to line, `Enter`
opens the field and `Ctrl+Enter` keeps the comment. While you write, the lines stay as they are, also when the file changes. The comments wait in
this window until you send them. Then they are one instruction with the file, the line, the line itself and your words. Signs that nobody sees are
written out in it (`⟨U+200B⟩`), so a file cannot say anything in your name. A run at work gets it after the step that it does, an ended one goes on with a new run in the same
session, and comments on the files of the project become the goal of a new task.

**This computer** (at the foot of the side) shows how full the memory is, how busy the processors and the graphics are, the heat, the power, and
what background work waits for. It asks only while it is open.

## What it can do

- Begin a run in the four modes, open a run by its ID, and see which runs wait for an answer.
- Follow a run from its first event. The page keeps to the end while you are there, and stays where you read when you go up.
- Stand in many windows at once. Each one follows its run over one WebSocket, up to 16 of one browser, and says so when there are more.
- Keep what you have typed and not sent, also in another tab, another pane or a narrower window. Closing the page forgets it.
- Say what it does not know. When no answer comes within 30 seconds (60 for a new run and for the changes), a yes, a stop or a new run is
  shown as uncertain, never as done or refused, and can be sent again without doing it twice.
- Read the changes since the commit of the run, with the files that the run wrote apart from those of anybody else, the checks with their
  output, and the receipt. All of it is the record of the kernel, the same as in `sisyphus review`.
- Allow or refuse a command. The page shows the whole command, the folder in which it runs, the rights, the end of the question and how
  things stand. Nothing is shown as decided before the kernel has said so. The yes begins to work one second after a question has come, and
  again after every change of the questions, so a press that was meant for the one before never counts. The no works at once.
- Stop a run, after a second question.
- Give back what came too late. Words that a person sent to a run, and that the run had no time to read, stand on its page when it has ended.
  A new run in the same session can begin with them, or they are left. Nothing is lost silently, and nothing begins by itself. Words in which
  a stored secret was hidden begin no run: write them again without it.
- Say of an end only what is so. "Done, and the checks passed" stands there when a program has run every check. A run without one says "Done",
  and names what only you can say.

What it cannot do yet:

- **A question about a file** (mode `ask`, tools `edit` and `write`) is answered only in the terminal where the run was started. Its lines
  are not in the record of the kernel, so the page can say that it waits, and nothing more.
- What the program itself cannot do yet answers `ERR_UNAVAILABLE` with status 501. The list is `packages/bff/src/table.ts`, and
  [API.md](API.md) shows it with the reasons.

## A phone

```bash
sisyphus web --home-lan ADDRESS --cert FILE --key FILE    # also an HTTPS way in for phones, at an address of your home network
sisyphus devices                                          # the paired phones, and whether one may answer for you
sisyphus devices allow ID                                 # or: disallow ID, remove ID
```

You ask for the invitation in a session at this computer: four words, good for one phone and for two minutes. They end when you sign out.
The phone types them at the HTTPS address. The page at `127.0.0.1` does not take them, and without `--home-lan` none are given.

- A phone reads the rows that [API.md](API.md) marks as mobile, and no others. It never gets the switches of this computer, the keys, the
  persona or the list of the devices.
- **It answers no question for you unless you say so**, at the invitation or later with `devices allow`. Until then it does not see the
  questions that are addressed to you. The stream of a run still tells it that a question waits, what the run asks for and the short code. The
  code is for the terminal of this computer: the phone cannot answer with it.
- When you withdraw it, here or in the terminal, its next request is refused, and a stream that is open ends within some seconds.

## Stored secrets

The server takes every stored secret out of what it sends, and `***` stands in its place: in answers, streams, files and messages of
errors. It asks the kernel each time. When the kernel does not answer, no text is shown.

A text with something hidden is not saved over the real one. The page gets `ERR_HAS_SECRET` (409), and the file stays as it is: change it at
your computer, or write that part anew. A secret is found also with escapes, in hexadecimal and in
base64. One that a program has turned around or encrypted is not, and seven letters of a secret or fewer stay as they are. In the changes of a
run each line is looked at alone, so a secret in base64 or hexadecimal that goes on over several lines is hidden there only in its first line.

## How it is closed to others

The page is served on `127.0.0.1` and at no other address. With `--home-lan` there is a second way in, for phones alone. Before anything reads a request, `src/guard.ts` compares the
host, the origin and the port letter by letter. `localhost`, a name that points here, a page of another port and a proxy are refused.
Then comes the session with its token, then the project of the run, and at the end the kernel, which decides.

- The code stands in the terminal only: not in the address, in no log and not in the JSON of the command. Without a terminal it is shown
  only with `--print-code`.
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

The address of a preview works once, for fifteen seconds, and only for the session that asked. A text above 200,000 signs and a file that cannot be
drawn stand there as text. The tests send many hostile pages through it (`e2e/support/hostile.ts`), and a server beside them listens for
anything that gets out. Every page is tried twice: without the walls it must get out, or it would prove nothing.

A text can also keep the browser busy for ever, with a page of a few lines. `Document-Isolation-Policy` gives each preview a process of its own in
Chrome, Edge and Brave, so the page around it and the next preview go on. Safari and Firefox do not know this word: there such a text stops its
window until you close it, and the other windows go on. The page says that the preview is being drawn for as long as it is not there, and
"Show as text" always works beside it.

What we have not tried: previews in browsers other than Chromium. What stands here about Safari and Firefox comes from the same Chromium without
the word, where the window stopped.

## Memory and settings (Μνήμη και ρυθμίσεις)

The settings pages sit under `/settings` and keep the owner's choices on this computer. The memory pages sit under `/learn/memory` and show
the notes that the program keeps about a project. File names are under `apps/web/src/studio/` unless a full path is given. Each page has four
lines. A line that neither the words nor the page code states reads "Not stated yet" (Δεν αναφέρεται ακόμη), and names the files that were checked.

### Settings (Ρυθμίσεις) — `/settings`
- **What it does** (Τι κάνει): Shows the kill switch (the switches for evolution and growth), automatic promotion, away mode (read only here), what waits for your yes, and what is missing. The growth switch can be turned on here, but growing itself is not built yet: its route comes with M5.2. — Δείχνει τον διακόπτη ασφαλείας (τους διακόπτες εξέλιξης και ανάπτυξης), την αυτόματη έγκριση, τη λειτουργία απουσίας (μόνο για ανάγνωση εδώ), ό,τι περιμένει το ναι σου και ό,τι λείπει. Ο διακόπτης της ανάπτυξης ανοίγει εδώ, αλλά η ίδια η ανάπτυξη δεν είναι ακόμη φτιαγμένη: η διαδρομή της έρχεται με το M5.2.
- **Default** (Προεπιλογή): Evolution, growth and automatic promotion are off. A missing or broken settings file counts as off. — Η εξέλιξη, η ανάπτυξη και η αυτόματη έγκριση είναι κλειστές. Ένα αρχείο ρυθμίσεων που λείπει ή είναι χαλασμένο μετράει ως κλειστό.
- **Cost** (Κόστος): Evolution and growth: not measured yet. Automatic promotion: the switch itself spends nothing. — Εξέλιξη και ανάπτυξη: δεν έχει μετρηθεί ακόμη. Αυτόματη έγκριση: ο ίδιος ο διακόπτης δεν ξοδεύει τίποτα.
- **Way back** (Πώς γυρίζει πίσω): Switch it off again here. Away mode is set at this computer, and this page only shows it. — Κλείσ' τη ξανά εδώ. Η λειτουργία απουσίας ορίζεται σε αυτόν τον υπολογιστή, και αυτή η σελίδα μόνο την δείχνει.

### Models and keys (Μοντέλα και κλειδιά) — `/settings/models`
- **What it does** (Τι κάνει): Lists the models and their providers, sets the default model, and writes or removes a provider's key. A key is never shown again. — Δείχνει τα μοντέλα και τους παρόχους τους, ορίζει το προεπιλεγμένο μοντέλο, και γράφει ή αφαιρεί το κλειδί ενός παρόχου. Ένα κλειδί δεν ξαναφαίνεται ποτέ.
- **Default** (Προεπιλογή): Not stated yet for the saved default model (`settings/models.tsx`, `settings/words.ts`). The choice starts at the first model in the list. No key is set until one is written. — Δεν αναφέρεται ακόμη. Η επιλογή ξεκινά από το πρώτο μοντέλο της λίστας. Δεν υπάρχει κλειδί ώσπου να γραφτεί ένα.
- **Cost** (Κόστος): Measuring a model costs money, because it sends real requests. This page starts no measure: the command is typed in a terminal. — Η μέτρηση ενός μοντέλου κοστίζει, γιατί στέλνει πραγματικά αιτήματα. Η σελίδα δεν ξεκινά καμία μέτρηση· η εντολή γράφεται σε τερματικό.
- **Way back** (Πώς γυρίζει πίσω): Make the earlier model the default again. A removed key is gone, so write a new one. — Κάνε ξανά προεπιλογή το προηγούμενο μοντέλο. Ένα αφαιρεμένο κλειδί έφυγε, γι' αυτό γράψε ένα νέο.

### Profiles (Προφίλ) — `/settings/profiles`
- **What it does** (Τι κάνει): Lists the settings each model runs with, which run measured it, and whether it is verified, not verified or retired. — Δείχνει τις ρυθμίσεις με τις οποίες τρέχει κάθε μοντέλο, ποια εκτέλεση το μέτρησε, και αν είναι επαληθευμένο, μη επαληθευμένο ή αποσυρμένο.
- **Default** (Προεπιλογή): Not stated yet for a model with no profile (`settings/profiles.tsx`, `settings/words.ts`). A profile that was not measured with this version says so: "Not measured with this version yet: the numbers are careful." — Δεν αναφέρεται ακόμη για μοντέλο χωρίς προφίλ (`settings/profiles.tsx`, `settings/words.ts`). Ένα προφίλ που δεν μετρήθηκε με αυτή την έκδοση το λέει: «Δεν έχει μετρηθεί ακόμη με αυτή την έκδοση· οι αριθμοί είναι επιφυλακτικοί.»
- **Cost** (Κόστος): A profile is made when a model is measured, and a measure costs money. — Ένα προφίλ φτιάχνεται όταν μετριέται ένα μοντέλο, και η μέτρηση κοστίζει.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the page has no change. — Δεν υπάρχει τι να γυρίσεις πίσω: η σελίδα δεν έχει αλλαγή.

### Logs (Καταγραφές) — `/settings/logs`
- **What it does** (Τι κάνει): Lists the traces of recent runs, with when each ended, how long it took, and how many steps failed. A trace holds no text of a run. — Δείχνει τα ίχνη των πρόσφατων εκτελέσεων: πότε τελείωσε καθεμία, πόσο κράτησε και πόσα βήματα απέτυχαν. Ένα ίχνος δεν κρατά κείμενο εκτέλεσης.
- **Default** (Προεπιλογή): The hooks write the traces, and a step leaves one only while they are on. They are off in a new profile. — Τα ίχνη τα γράφουν οι έλεγχοι, και ένα βήμα αφήνει ίχνος μόνο όταν είναι ανοιχτοί (σε νέο προφίλ είναι κλειστοί).
- **Cost** (Κόστος): Not stated yet (`settings/logs.tsx`, `settings/words.ts`). — Δεν αναφέρεται ακόμη.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the page only reads, and its one switch only filters the list. — Δεν υπάρχει τι να γυρίσεις πίσω: η σελίδα μόνο διαβάζει, και ο μοναδικός διακόπτης της μόνο φιλτράρει τη λίστα.

### Privacy (Απόρρητο) — `/settings/privacy`
- **What it does** (Τι κάνει): Shows what may send something out of this computer: the three switches, the model providers with their key names, the tool servers, and the network table. — Δείχνει τι μπορεί να στείλει κάτι έξω από αυτόν τον υπολογιστή: τους τρεις διακόπτες, τους παρόχους μοντέλων με τα ονόματα των κλειδιών τους, τους διακομιστές εργαλείων και τον πίνακα του δικτύου.
- **Default** (Προεπιλογή): Off, as the switches of the overview are: only you can switch them on, at this computer. — Κλειστοί, όπως οι διακόπτες της επισκόπησης: μόνο εσύ μπορείς να τους ανοίξεις, σε αυτόν τον υπολογιστή.
- **Cost** (Κόστος): Not stated yet (`settings/privacy.tsx`, `settings/words.ts`). The network table says what each part sends. — Δεν αναφέρεται ακόμη. Ο πίνακας του δικτύου λέει τι στέλνει κάθε μέρος.
- **Way back** (Πώς γυρίζει πίσω): The switches change on the overview page. The network table says how to switch off each part. — Άλλαξέ τους στην επισκόπηση. Ο πίνακας του δικτύου λέει πώς κλείνει κάθε μέρος.

### Limits (Όρια) — `/settings/limits`
- **What it does** (Τι κάνει): Shows how much may run at once on this computer, as the hardware measure says, the away-mode budget, and the budgets in `config/limits.json`. It changes none of them. — Δείχνει πόση δουλειά μπορεί να τρέχει ταυτόχρονα σε αυτόν τον υπολογιστή, όπως το λέει η μέτρηση του υλικού, τον προϋπολογισμό της λειτουργίας απουσίας και τους προϋπολογισμούς που είναι γραμμένοι στο `config/limits.json`. Δεν αλλάζει κανέναν.
- **Default** (Προεπιλογή): Nothing is limited until `config/limits.json` writes a limit: a limit that is not written is no limit, and a limit of zero means that nothing may cost money. — Τίποτα δεν έχει όριο ώσπου το `config/limits.json` να γράψει ένα: όριο που δεν είναι γραμμένο σημαίνει χωρίς όριο, και όριο μηδέν σημαίνει ότι τίποτα δεν επιτρέπεται να κοστίζει χρήματα.
- **Cost** (Κόστος): Not stated yet (`settings/limits.tsx`, `settings/words.ts`). A measure runs in a terminal and takes a little while. — Δεν αναφέρεται ακόμη. Μια μέτρηση τρέχει σε τερματικό και παίρνει λίγο χρόνο.
- **Way back** (Πώς γυρίζει πίσω): Write `config/limits.json` again, or take out the wrong line. The page reads it again for each call. — Γράψε ξανά το `config/limits.json` ή βγάλε τη λάθος γραμμή. Η σελίδα το διαβάζει ξανά σε κάθε κλήση.

### Files (Αρχεία) — `/settings/files`
- **What it does** (Τι κάνει): Shows the folders the program keeps under its own folder, with their sizes and whether each may go. It links to the project tree. — Δείχνει τους φακέλους που κρατά το πρόγραμμα μέσα στον δικό του φάκελο, με τα μεγέθη τους και αν μπορεί ο καθένας να σβηστεί. Συνδέεται με το δέντρο του έργου.
- **Default** (Προεπιλογή): Not stated yet as a setting: the page has none. Each folder shows May go (Μπορεί να σβηστεί) or Never (Ποτέ). — Δεν αναφέρεται ακόμη ως ρύθμιση: η σελίδα δεν έχει καμία. Κάθε φάκελος δείχνει «Μπορεί να σβηστεί» ή «Ποτέ».
- **Cost** (Κόστος): Not stated yet as money. Counting a folder stops after a time or a number of files, and the page says so. — Δεν αναφέρεται ακόμη ως χρήμα. Η καταμέτρηση ενός φακέλου σταματά μετά από χρόνο ή αριθμό αρχείων, και η σελίδα το λέει.
- **Way back** (Πώς γυρίζει πίσω): Nothing is changed or deleted here, so there is nothing to take back. — Τίποτα δεν αλλάζει ούτε σβήνεται εδώ, άρα δεν υπάρχει τι να γυρίσεις πίσω.

### Context and tokenizer (Πλαίσιο και μετρητής) — `/settings/context`
- **What it does** (Τι κάνει): Shows each model's window, its output limit and the setting that counts for it, the point where a conversation is shortened, and how exact the token count is. — Δείχνει το παράθυρο κάθε μοντέλου, το όριο εξόδου του και τη ρύθμιση που ισχύει γι' αυτό, το σημείο όπου συντομεύεται μια συνομιλία, και πόσο ακριβές είναι το μέτρημα των διακριτικών.
- **Default** (Προεπιλογή): Not stated yet for the value (`settings/words.ts`, `packages/bff/src/ports.ts`). The server sends it, and every model without its own setting uses it. — Δεν αναφέρεται ακόμη η τιμή. Την στέλνει ο διακομιστής, και τη χρησιμοποιεί κάθε μοντέλο χωρίς δική του ρύθμιση.
- **Cost** (Κόστος): Not stated yet as money. Measuring the count again costs money, is not on the server yet, and the page offers no button for it. — Δεν αναφέρεται ακόμη ως χρήμα. Η νέα μέτρηση του μετρήματος κοστίζει χρήματα, δεν είναι ακόμη στον διακομιστή, και η σελίδα δεν έχει κουμπί γι' αυτήν.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back here: this page changes none of the numbers. — Δεν υπάρχει τι να γυρίσεις πίσω εδώ: αυτή η σελίδα δεν αλλάζει κανέναν αριθμό.

### Hooks (Έλεγχοι (hooks)) — `/settings/hooks`
- **What it does** (Τι κάνει): Lists the hooks with their state (off, approved and ready to run, waits for your approval, broken) and what each one is. It starts none. — Δείχνει τους ελέγχους με την κατάστασή τους (ανενεργός, εγκεκριμένος και έτοιμος για εκτέλεση, περιμένει τη συγκατάθεσή σου, χαλασμένος) και τι είναι ο καθένας. Δεν ξεκινά κανέναν.
- **Default** (Προεπιλογή): Off. Nothing runs at a step until you switch them on. — Ανενεργοί. Τίποτα δεν τρέχει σε βήμα ώσπου να τους ενεργοποιήσεις.
- **Cost** (Κόστος): Each hook adds the time of its program at each of its steps. Not measured yet. — Κάθε έλεγχος προσθέτει τον χρόνο του προγράμματός του σε καθένα από τα βήματά του. Δεν έχει μετρηθεί ακόμη.
- **Way back** (Πώς γυρίζει πίσω): Not on this page yet. For a hook that waits for your approval, the page shows the command to type in the terminal. — Δεν είναι ακόμη σε αυτή τη σελίδα. Για έναν έλεγχο που περιμένει τη συγκατάθεσή σου, η σελίδα δείχνει την εντολή που γράφεται στο τερματικό.

### Skills (Δεξιότητες) — `/settings/skills`
- **What it does** (Τι κάνει): Lists the skills with their state and origin. It keeps, lets go of, puts away or brings back a skill. It runs nothing. — Δείχνει τις δεξιότητες με την κατάσταση και την προέλευσή τους. Κρατά, αφήνει, βάζει στην άκρη ή φέρνει πίσω μια δεξιότητα. Δεν τρέχει τίποτα.
- **Default** (Προεπιλογή): Not stated yet for a skill's state (`settings/skills.tsx`, `settings/words.ts`). A run uses a skill only when it asks for it. — Δεν αναφέρεται ακόμη για την κατάσταση μιας δεξιότητας. Μια εκτέλεση χρησιμοποιεί μια δεξιότητα μόνο όταν τη ζητήσει.
- **Cost** (Κόστος): Each skill in the short list adds its size in the prompt to every prompt. — Κάθε δεξιότητα της σύντομης λίστας προσθέτει το μέγεθός της στην προτροπή σε κάθε προτροπή.
- **Way back** (Πώς γυρίζει πίσω): Bring a put-away skill back here. The model reads it again from the next run. — Φέρε πίσω εδώ μια δεξιότητα που είναι στην άκρη. Το μοντέλο την διαβάζει ξανά από την επόμενη εκτέλεση.

### Diagnosis (Διάγνωση) — `/settings/diagnosis`
- **What it does** (Τι κάνει): Shows the checks made on this computer, what is missing for each, and the next step. — Δείχνει τους ελέγχους που γίνονται σε αυτόν τον υπολογιστή, τι λείπει σε καθέναν και το επόμενο βήμα.
- **Default** (Προεπιλογή): Not stated yet (`settings/diagnosis.tsx`). The page has no setting. — Δεν αναφέρεται ακόμη. Η σελίδα δεν έχει ρύθμιση.
- **Cost** (Κόστος): Nothing: it sends no key and starts no model. — Τίποτα: δεν στέλνει κλειδί και δεν ξεκινά μοντέλο.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back, since it changes nothing. Read it again for what is true now. — Δεν υπάρχει τι να γυρίσεις πίσω, γιατί δεν αλλάζει τίποτα. Διάβασέ το ξανά για ό,τι ισχύει τώρα.

### Tool servers (Διακομιστές εργαλείων) — `/settings/tools`
- **What it does** (Τι κάνει): Lists the tool servers in your own file, adds one, and removes one. A server starts only when a run asks for it, and the run asks you first. — Δείχνει τους διακομιστές εργαλείων του δικού σου αρχείου, προσθέτει έναν και αφαιρεί έναν. Ένας διακομιστής ξεκινά μόνο όταν το ζητήσει μια εκτέλεση, και η εκτέλεση σε ρωτάει πρώτα.
- **Default** (Προεπιλογή): Only the tools that come with the program, until a server is added. A new server is a program on this computer, unless you give an address. — Μόνο τα εργαλεία που έρχονται με το πρόγραμμα, ώσπου να προστεθεί διακομιστής. Ένας νέος διακομιστής είναι πρόγραμμα σε αυτόν τον υπολογιστή, εκτός αν δώσεις διεύθυνση.
- **Cost** (Κόστος): Not stated yet (`settings/tools.tsx`, `settings/words.ts`). — Δεν αναφέρεται ακόμη.
- **Way back** (Πώς γυρίζει πίσω): Remove the server here. It leaves your own file, for every project. — Αφαίρεσε τον διακομιστή εδώ. Βγαίνει από το δικό σου αρχείο, για κάθε έργο.

### Scheduled jobs (Προγραμματισμένες δουλειές) — `/settings/jobs`
- **What it does** (Τι κάνει): Lists the jobs with their next moments, last run and history. It pauses or resumes a job, starts one now after you say yes, and saves a new job only after you have seen its next moments. — Δείχνει τις δουλειές με τις επόμενες φορές τους, την τελευταία εκτέλεση και το ιστορικό. Παύει ή συνεχίζει μια δουλειά, ξεκινά μία τώρα αφού πεις ναι, και αποθηκεύει μια νέα μόνο αφού δεις τις επόμενες φορές της.
- **Default** (Προεπιλογή): The time zone is that of this browser. Whether a new job starts active is not stated yet (`settings/jobs.tsx`, `settings/words.ts`). — Η ζώνη ώρας είναι η ζώνη του προγράμματος περιήγησης. Το αν μια νέα δουλειά ξεκινά ενεργή δεν αναφέρεται ακόμη.
- **Cost** (Κόστος): Not stated yet (`settings/jobs.tsx`, `settings/words.ts`). Starting a run now asks you first. — Δεν αναφέρεται ακόμη. Το να ξεκινήσεις μια εκτέλεση τώρα σε ρωτάει πρώτα.
- **Way back** (Πώς γυρίζει πίσω): Pause the job. Nothing runs until it is resumed, and resuming plans from then on (`docs/guides/CRON.md`). No delete is offered: the route table has none (`packages/bff/src/table.ts`). — Παύσε τη δουλειά. Τίποτα δεν τρέχει ώσπου να συνεχιστεί, και η συνέχιση προγραμματίζει από εκείνη τη στιγμή και μετά (`docs/guides/CRON.md`). Δεν προσφέρεται διαγραφή: ο πίνακας των διαδρομών δεν έχει καμία (`packages/bff/src/table.ts`).

### Channels and webhooks (Κανάλια και webhooks) — `/settings/channels`
- **What it does** (Τι κάνει): Lists the paired phones and the webhooks. It pairs a phone, takes a phone or a webhook away, and adds a webhook. WhatsApp is not part of this version, and the page starts nothing. — Δείχνει τα συζευγμένα τηλέφωνα και τα webhooks. Συζεύγνυει ένα τηλέφωνο, αφαιρεί ένα τηλέφωνο ή ένα webhook, και προσθέτει webhook. Το WhatsApp δεν είναι μέρος αυτής της έκδοσης, και η σελίδα δεν ξεκινά τίποτα.
- **Default** (Προεπιλογή): A paired phone only reads, and letting it answer for you is off. — Ένα συζευγμένο τηλέφωνο μόνο διαβάζει, και το να απαντά για σένα είναι κλειστό.
- **Cost** (Κόστος): Not stated yet as money. Pairing gives a phone no right to a project or to publishing, and its words are valid for two minutes. — Δεν αναφέρεται ακόμη ως χρήμα. Η σύζευξη δεν δίνει στο τηλέφωνο δικαίωμα σε έργο ή σε δημοσίευση, και οι λέξεις της ισχύουν δύο λεπτά.
- **Way back** (Πώς γυρίζει πίσω): Take the phone away from the list. To pair it again, make new words. Or take a webhook away: it leaves the list. — Αφαίρεσε το τηλέφωνο από τη λίστα. Για να το συζεύξεις ξανά, φτιάξε νέες λέξεις. Ή αφαίρεσε ένα webhook: φεύγει από τη λίστα.

### Voice (Φωνή) — `/settings/voice`
- **What it does** (Τι κάνει): Shows the programs that understand voice notes and speak answers, and whether ffmpeg is there. It starts nothing and changes no setting. The test sentence is not offered yet. — Δείχνει τα προγράμματα που καταλαβαίνουν φωνητικές σημειώσεις και μιλούν τις απαντήσεις, και αν υπάρχει το ffmpeg. Δεν ξεκινά τίποτα και δεν αλλάζει ρύθμιση. Η δοκιμαστική φράση δεν προσφέρεται ακόμη.
- **Default** (Προεπιλογή): A fresh home has no hearing program, and the voice of the system for speech. — Ένα νέο σπίτι δεν έχει πρόγραμμα κατανόησης, και για ομιλία ισχύει η φωνή του συστήματος.
- **Cost** (Κόστος): Not stated yet as money. Voice notes from messengers need ffmpeg, and a program that works on a sound runs behind a wall of the system, with no network. — Δεν αναφέρεται ακόμη ως χρήμα. Οι φωνητικές σημειώσεις από μηνύματα θέλουν ffmpeg, και ένα πρόγραμμα που δουλεύει σε ήχο τρέχει πίσω από ένα τείχος του συστήματος, χωρίς δίκτυο.
- **Way back** (Πώς γυρίζει πίσω): Not stated yet (`settings/voice.tsx`). The page changes no setting, and a program is named in `config/voice.json`. — Δεν αναφέρεται ακόμη. Η σελίδα δεν αλλάζει ρύθμιση, και ένα πρόγραμμα ορίζεται στο `config/voice.json`.

### Persona (Περσόνα) — `/settings/persona`
- **What it does** (Τι κάνει): Keeps your text on how the program should speak to you. It gives no right and changes no rule. Runs do not read it yet. Once they do, a change counts from the next conversation. — Κρατά το κείμενό σου για το πώς πρέπει να σου μιλά το πρόγραμμα. Δεν δίνει δικαίωμα και δεν αλλάζει κανέναν κανόνα. Οι εκτελέσεις δεν το διαβάζουν ακόμη. Όταν το διαβάζουν, μια αλλαγή μετράει από την επόμενη συζήτηση.
- **Default** (Προεπιλογή): No persona is set, and nothing changes for the conversations. — Δεν έχει οριστεί περσόνα. Τίποτα δεν αλλάζει για τις συζητήσεις.
- **Cost** (Κόστος): At most 1,000 tokens of text. The count is shown as you write. — Το πολύ 1.000 διακριτικά κειμένου. Το μέτρημα φαίνεται όσο γράφεις.
- **Way back** (Πώς γυρίζει πίσω): Go back to the version before. The text you have now is kept as that version. — Γύρνα στην προηγούμενη έκδοση. Το κείμενο που έχεις τώρα μένει ως προηγούμενη έκδοση.

### Memory (Μνήμη) — `/learn/memory`
- **What it does** (Τι κάνει): Searches the notes of this project by words or by meaning. It shows where each note came from, corrects or forgets a note, and rebuilds the index. — Ψάχνει τις σημειώσεις αυτού του έργου με λέξεις ή με νόημα. Δείχνει από πού ήρθε κάθε σημείωση, διορθώνει ή ξεχνά μια σημείωση, και ξαναχτίζει τον κατάλογο.
- **Default** (Προεπιλογή): The search mode starts as "By words" (`memory/explorer.tsx`). — Η λειτουργία αναζήτησης ξεκινά ως «Με λέξεις».
- **Cost** (Κόστος): Not stated yet on this page for what search by meaning sends. The words name the address of an embedding server (`memory/words.ts`). — Δεν αναφέρεται ακόμη στη σελίδα τι στέλνει η αναζήτηση με νόημα. Οι λέξεις ονομάζουν τη διεύθυνση ενός διακομιστή ενσωμάτωσης (`memory/words.ts`).
- **Way back** (Πώς γυρίζει πίσω): The words say the note file goes at once when a note is forgotten. Notes made from it may still repeat it: the page says how many, after the forgetting. A correction is a note of its own, and the old one ends when the new one is in force. — Οι λέξεις λένε ότι το αρχείο της σημείωσης φεύγει αμέσως όταν ξεχαστεί. Σημειώσεις που έγιναν από αυτή μπορεί να την επαναλαμβάνουν: η σελίδα λέει πόσες, μετά τη λήθη. Μια διόρθωση γίνεται σημείωση δική της, και η παλιά τελειώνει όταν ισχύει η νέα.

### Inbox (Εισερχόμενα) — `/learn/memory/inbox`
- **What it does** (Τι κάνει): Lists the notes that wait for your yes. You confirm each one, or refuse it with a reason. — Δείχνει τις σημειώσεις που περιμένουν το ναι σου. Επιβεβαιώνεις καθεμία, ή την απορρίπτεις με λόγο.
- **Default** (Προεπιλογή): A note is used in answers only after you confirm it. — Μια σημείωση χρησιμοποιείται σε απαντήσεις μόνο αφού την επιβεβαιώσεις.
- **Cost** (Κόστος): Not stated yet (`memory/inbox.tsx`, `memory/words.ts`). — Δεν αναφέρεται ακόμη.
- **Way back** (Πώς γυρίζει πίσω): Not stated yet for an undo (`memory/inbox.tsx`). A refused note is kept with the reason you give (`memory/words.ts`). — Δεν αναφέρεται ακόμη για αναίρεση (`memory/inbox.tsx`). Μια απορριμμένη σημείωση μένει με τον λόγο που δίνεις (`memory/words.ts`).

### Map (Χάρτης) — `/learn/memory/map`
- **What it does** (Τι κάνει): Draws the notes of this project as points, one column for each layer, with their links. The table shows the same map in words. It only reads. — Σχεδιάζει τις σημειώσεις αυτού του έργου ως σημεία, με μία στήλη για κάθε επίπεδο και τους συνδέσμους τους. Ο πίνακας δείχνει τον ίδιο χάρτη με λέξεις. Μόνο διαβάζει.
- **Default** (Προεπιλογή): The map asks for up to 2,000 notes. When not all fit, the pinned ones come first, then the newest. — Ο χάρτης ζητά έως 2.000 σημειώσεις. Όταν δεν χωρούν όλες, πρώτα μπαίνουν οι καρφιτσωμένες και μετά οι νεότερες.
- **Cost** (Κόστος): Not stated yet (`memory/map.tsx`, `memory/words.ts`). — Δεν αναφέρεται ακόμη.
- **Way back** (Πώς γυρίζει πίσω): Nothing to take back: the map only reads. — Δεν υπάρχει τι να γυρίσεις πίσω: ο χάρτης μόνο διαβάζει.

## Add a page

Each area has a file `src/studio/<area>/pages.ts` that lists its pages. An interface plugin is the same in a folder of its own,
`src/organs/<ID>/pages.ts`, and its pages stand below `/organs/<ID>`. It is code inside of the page, so it is Ring 1: a person reads and merges it.
`e2e/fixtures/organs/weather` is a small whole one, and `e2e/organs.spec.ts` builds the page with it. Use the controls of `src/ui`, the reads of
`src/api` and the words of both languages; a page that fails shows its failure in its own place, and the others go on.

## Work on it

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
that are not sent yet (`src/preview/comments.ts`) and the words that stand in a field (`src/ui/draft.ts`).
