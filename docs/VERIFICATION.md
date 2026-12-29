# What was tried by hand

The tests of this project run by themselves, and the papers of the build say what each of them shows. This page is about something else: somebody used the program as a person does, with the real command, the real kernel and a real browser, and wrote down what happened. The list of cases came from [the plan](PLAN.md) and not from our tests.

It is the second half of this work: the pages, the phone, WhatsApp, jobs, the desktop app and the installation. The first half (the terminal, the tasks and their limits) is not on this page yet.

Everything here was tried on 2026-12-29, on one Mac with Apple silicon, with the code of that day up to `1c00dd31d`. Where a line names a commit, the case went wrong first, and this commit repaired it.

- **right**: it did what the plan says.
- **repaired**: it was wrong, and after the repair it was tried again, by hand or by a new test.
- **open**: it is wrong or not nice, and it stays so for now.

## What was not real

| In place of | There was |
|---|---|
| a model | a small server on this computer that says prepared answers. No case here says how good a model is |
| WhatsApp | a played transport: a server on this computer with the same messages. No phone was paired and no message was sent |
| a phone | a browser window with the size, the touch and the language of a phone, on an address of this computer |
| a calm computer | a file with calm numbers, because the computer was busy (load 35 to 66). The monitor was opened once with the real numbers too |
| the home of a person | a new, empty folder for each case |

## The pages in a browser

| What a person does | Result |
|---|---|
| Opens the page with the code of the terminal | right: the code is in no address afterwards. The same code opens nothing in a second browser, and six made-up codes open nothing |
| Another page, a program without the cookie, a program under another name and a form send a task | right: each is refused with its own code, and no task began. A body of 40 MB is refused too |
| Begins a task with nothing in the field, or only blanks | right: the page says what is missing and begins nothing |
| Presses the button twice, quickly | right: one task |
| Writes a task with `<script>` in it | right: it stands there as text and runs nowhere |
| Writes a task of 100,000 letters | right: it is taken whole |
| Has the same run open in two browsers | right: both show the same, one yes counts, and the other one hears it |
| Loses the connection in the middle of an answer | right: nothing is missing and nothing stands there twice. Open: after four seconds the page had not said yet that the line is gone |
| The kernel is killed while the page is open | right: the page says so after about ten seconds, with the command that goes on |
| The session ends while something is written | right, as it was decided: the page asks for a new code. What was typed is forgotten with the session, also when the same person comes back. That can be a loss after a long text |
| Opens 28 pages in Greek, at 320 and 768 pixels and at 1440 | right: nothing is cut and nothing is wider than the window. The three sizes were not tried in English by hand |
| Starts the page a second time, or on a door that another program has | right: it says that the port is not free, asks whether the page is open already, and names the command for another port |
| Goes through the first page with the Tab key alone, 14 stops | right: each stop can be seen, and the first one leads past the menu |
| Looks for a page by typing its name without accents | right: it is found, and nonsense says that nothing has this name |
| Opens an address that does not exist | open: the answer is one English sentence, also for a Greek person, and there is no way on |
| Opens a page that needs a run, without one | repaired in `26d3c33e5`: it said that nothing was measured. Now the person can choose a run |
| Opens the diagnosis in a new home | repaired in `afaa9940b`: it said that the file with the switches was broken. Nothing was broken |
| Begins a task without a model, or a job without a name, in Greek | repaired in `bd7baafa7`: English sentences of the server stood there |
| Opens the monitor of this computer | right: the numbers are those of the system, the load of the graphics too (0 % then) |
| Reads an answer with bold words, lists or tables | open: the page shows the marks (`**so**`) and not what they mean |

## The phone

| What a person does | Result |
|---|---|
| Types four wrong words, five times | right: refused each time, and then the right words are worth nothing either. The same words work only once |
| Opens the four tabs in Greek, dark, 320 pixels wide | right: nothing is cut |
| Reads an answer while the owner takes the phone back at the computer | right: after four to five seconds the text is gone, and nothing of the session is left on the phone |
| The phone is taken back between the first and the second press of a yes | right: the yes does not count |
| Has a question open and loses the network | right: the yes cannot be pressed, the page says that nothing is sent by itself, and nothing was sent when the network was back |
| Wants to speak on a device without a microphone | right: it says so, and the field for writing stays |
| The program for the page is started again | right, as it is documented: the phone has to be paired again |
| Looks at the card of a run on the first tab | open: it can be up to ten seconds old |

## WhatsApp, played

| What a person does | Result |
|---|---|
| A stranger writes, a group writes, the own answer comes back, a message comes twice, a message was forwarded | right: only the owner's own chat gives work, and each message counts once |
| Sends a task, and the answer is long | right: it comes in pieces of at most 4,000 letters |
| Says yes with a wrong code, an old code or a code in a sentence | right: refused. After five wrong codes nothing is taken for 15 minutes |
| Gets a card for something that only the computer may allow, such as `git push` | repaired in `7487989dd`: it offered a code that was never taken. Now it says the command for the computer |
| Answers a card with a bare yes or a thumb | repaired in `177fe065f`: it was kept without a word and became a new task. Now the card comes again and says how to answer |
| Sends a second task while the first one waits for a yes | repaired in `177fe065f`: it waited without a word. Open: a third task still hears nothing |
| Asks for the models | repaired in `177fe065f`: it said that no model was set up, although one worked |
| Says no | right, and since `909b93828` the answer says what happens then |
| The network is away for 25 seconds while an answer is ready | right: the answer came once, seven seconds after the network was back |
| An answer arrives, and the word that it has arrived is lost | right: it was looked up first and did not come twice |
| The program is killed in the middle of a task | right: after the start the answer came once |
| The program is killed while a card waits | right: the same code was still good afterwards, and the task went on |
| The yes is sent, and the network goes away at once | right: it counted once, and the result came later |
| Sends 40 questions at once | right: 28 answers in the first 25 seconds, the rest in the next minute, none twice |
| Sends a voice note without a program for speech | right: it says that voice notes are off, and no sound was left on the disk |
| Asks to be reminded, yesterday | right: it says that this time has passed |
| Turns the switch of WhatsApp off while the program works | as it is documented: the program goes on until it is stopped too. The command does not say so |

## Jobs, webhooks, the local API and away mode

| What a person does | Result |
|---|---|
| Gives a time in words: every Monday at 9, in ten minutes | right: the job is shown with its next times before anything is saved |
| Yesterday, 31 February, 25:00, "sometime" | right: each is refused in words. "Every 3 seconds" is refused as if no time had been found |
| The hour that does not exist in March | right: 03:30 becomes 04:00, and it is shown before the yes |
| Saves the same job a second time | right: there is one job. Open: the sentence is one for a programmer ("the command key was used with other content") |
| Pauses a job twice, goes on, asks for a run during a pause | right. Open: "nothing goes from paused to due" does not say what to do |
| Wants to take a job away | open: the command line has a pause and no removal |
| The time of a job comes while nothing runs | right: it is made up once, and the reminder says that a time was missed |
| Starts the lasting program twice, kills it, stops it twice | right: one program, and the status says what is true each time |
| Turns away mode on twice, off twice, and kills the lasting program meanwhile | right: it stays as the person chose it, and it says that it gives no right to anything |
| A webhook is signed right, wrong, ten minutes ago, for later, twice, with other content, not at all | right: only the right one counts, and once, also after the program was killed |
| A webhook brings its event | right: the job ran once |
| A webhook with three megabytes | the connection is closed before the sender has said everything, so the sender reads no reason |
| Calls the local API without a token, with a wrong one, from another page, under another name | right: refused, each with its reason |
| Asks for something over the API that needs a yes | right: nothing is done, and the answer has the command for the computer |
| Leaves in the middle of an answer of the API | right: the run is cancelled |
| Takes the token back | right: the next request is refused |
| Starts the API on a door that is taken | right: it says so and opens nothing |

## The desktop app

The app was built for tests and started with `--check`: a window that nobody sees loads the real page and signs in.

| What was looked at | Result |
|---|---|
| The page signs in by itself | right, after 7.5 seconds on a busy computer |
| The page tries 16 calls that it must not make | right: all refused |
| It tries 12 ways to reach other programs of this computer | right: they heard nothing |
| Its server ends, and another program takes the door | right: the window shows that the page has ended, and nothing was sent there |
| A second start, a wrong code, no program | right: the first window is shown, or the reason is said |
| What it says before it quits while a task goes on | repaired in `1e2475392`: it named a command that does not exist. A test now holds every command that a text of ours names against the real list |

## Installation

Two versions were packed from this code, `0.1.0` and `0.1.1`, and used with a new home in Greek.

| What a person does | Result |
|---|---|
| Installs a damaged file, or one without its sums | right: refused, and nothing is written |
| Installs into a folder with other files | right: refused |
| Has only the old Python of the system | right: it says what to install |
| Installs, asks for the version, runs `doctor` and the demo without a network | right: 8 to 14 seconds for the installation, once 99 on a very busy computer |
| Installs a second time | right: it says that there is an upgrade |
| Upgrades while the kernel works | right: refused with the line that ends the kernel. After that line the upgrade kept the runs |
| Goes back | right: it says first what would be lost, and how nothing is lost. A second step back is refused |
| Uninstalls | right: the data stay, and a new installation finds them |
| Uninstalls with the data | right: it says first how much that is. A file of the person beside them stays |
| Chooses a folder inside of one that everybody may write into | repaired in `42d497918`: it was accepted, and another user of the same computer could put another program in its place. Now it is refused with the name of that folder |

## What was seen beside these cases

- The second command of a new home writes a store that makes later starts faster. On this busy computer it held up the end of that command for 6 to 22 seconds, once for more than a minute. It was not measured on a calm computer. The programs that work until somebody ends them (`daemon`, `gateway` and `web`) keep no such store, so Ctrl-C ends them at once.
- `history` in the terminal calls a run "running" that waits for a yes.

## What nobody has tried

- A real phone, a real WhatsApp account, a real model.
- Another computer: Linux, Windows, an older Mac, a Mac with two users.
- The window of the desktop app, its menu and a notification on a screen.
- A computer that really sleeps, a battery below 20 %, a full disk, too little memory, the day on which the clock changes.
- The program for speech, a spoken answer, a picture of the page in the chat, quiet hours and the message of the morning.
- An upgrade from a version that somebody has used for weeks.
- A whole task with the keyboard alone, a screen reader, letters of twice the size, high contrast and less movement: the tests look at them, and no person has.
- The usability trial with somebody who does not know the project ([TRIAL](guides/TRIAL.md)).
