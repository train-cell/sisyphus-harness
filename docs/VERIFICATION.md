# What was tried by hand

The tests of this project run by themselves, and the papers of the build say what each of them shows. This page is about something else: somebody used the program as a person does, with the real command, the real kernel and a real browser, and wrote down what happened. The list of cases came from [the plan](PLAN.md) and not from our tests.

It has two parts. The [first one](#first-part-the-terminal) is the terminal: tasks, models, rights, files, memory, going back, limits and what happens when something breaks. The [second one](#second-part-pages-phone-jobs-and-installation) is the pages, the phone, WhatsApp, jobs, the desktop app and the installation.

Everything here was tried on 2026-12-29, on one Mac with Apple silicon. The first part was tried in the morning, with the code around `23e6db0ab`, and looked at again in the afternoon ([how](#tried-a-second-time)); the second part with the code of that day up to `1c00dd31d`. Where a line names a commit, the case went wrong first, and this commit repaired it.

- **right**: it did what the plan says.
- **repaired**: it was wrong, and after the repair it was tried again, by hand or by a new test.
- **open**: it is wrong or not nice, and it stays so for now.

## First part: the terminal

The list had 141 cases. 96 of them were tried in the morning: 80 were right and 16 were wrong. Five more were tried [later the same day](#tried-later-the-same-day): four were right and one was wrong. The other 40 were not tried, and [their list](#not-tried-in-the-first-part) stands at the end of this part. A bare number in these tables is the exit code of the command; the [guide](guides/CLI.md#versions-and-what-goes-away) says what each of them means.

### What was not real in the first part

| In place of | There was |
|---|---|
| a model | a small server on this computer that says prepared answers and asks for prepared tools. No case here says how good a model is, or what a real one would do with a sentence |
| a provider that costs money | the same server, which also played its mistakes: too busy, a limit, a wrong key, an answer that is cut |
| a person at the keyboard | a program that types into a real terminal, for the cases with a question. The others ran without a terminal |
| servers of tools, hooks and plugins of others | small ones, written for these cases |
| the home of a person | a new, empty folder for each case |

### Beginning

| What a person does | Result |
|---|---|
| Types each of 184 commands as the very first one in a new home (all but those that run until you end them) | open, found on 2026-12-29 (repaired: not yet): `servers` and `servers add` said that the folder of the project is not there. The others were right |
| Types each command with an option that does not exist, or with a word too many | right: 2, one line that names the help, and nothing in the output |
| Asks 180 commands for `--json` | open, found on 2026-12-29 (repaired: not yet): one value each, also after a mistake. But `plugin look`, `get`, `update`, `try` and `add` say a mistake in another form (`refused` and not `error`), and `plugin look` writes it into the output |
| Leaves 180 commands alone with an input in which nobody writes | right: only `key set` waits, because it reads the key there. A command that has a question ends with 3 and says what to add |
| Uses the commands before the kernel is built | right: 83 need it, and end with 6 and the command that builds it. The others work, and none hangs |
| Begins a task without a model | right: 2, and the two commands that help |
| Begins a task while the model server is down | right: two more tries, then 6 with the reason |
| Reads the help of every command | right: every option that is meant for a person stands there |
| Runs the tour (`demo`) without a network, twice, and stops it once with Ctrl-C | right: 130 after the stop, and nothing is left at work |
| Opens the terminal in an empty home, and types before it is ready | right: it says that no model is chosen, with two commands. What was typed stands in the line, and nothing is lost |
| Comes back to a question that waits and a task that has not ended | right: both stand on the first screen, with the commands for them |

### Asking for work

| What a person does | Result |
|---|---|
| Gives the task through a pipe: Greek, empty, only blanks, 3 MB, control signs | right: each is taken or refused with a reason |
| Gives it through a pipe in another encoding (ISO 8859-7) | open, found on 2026-12-29 (repaired: not yet): the model got question marks in place of the words, and nobody was told |
| Writes code, paths, options, numbers, quotes, two blanks and a tab | right: the model gets them letter by letter |
| Names a file that is not there | right, with `runtime.input_check`, which is off at first: the model is told before its first request. A file that is to be made stops nothing |
| Asks from the home folder, and two projects have the same name | right: 3, both are named, nothing was read and no model was asked |
| Asks from the home folder with the name of a project in the words | open, found on 2026-12-29 (repaired: not yet): it finds the project and asks. But of `proj` and `work/proj` it named only the first |
| Asks in `/`, in a folder above projects, in one without git, in one that is gone | right: refused with the reason, or done where it can be done |
| Allows reading only (`--mode plan`) | right: the model gets no tool that writes, and a command that would write is refused |
| Wants the work in a copy (`--mode worktree`) | right: the project stays as it was. A project that has changes in no commit is told that the copy does not have them |
| Says "without changes" and then "go on" | right: `plan` stays. Such words count in a next message when `context.follow_up_rules` is on. In the first one only `--mode` counts |
| Says "go on" in another project | right: refused, because that project has no conversation |
| Says "yes, change it" in a conversation that only reads | right: words give no right. `--mode` does, and it stays |
| Sends the task into the background | right: it says how to look and how to stop |
| Gives a check (`--check`) that is red, that does not exist, or none | right: red is 1 and no success. Without a check it says that nobody but you can say whether it is done |
| Keeps everything on this computer (`--local-only`), and the local model is down | right: 6, and no other model is asked |
| Chooses economy, balanced or thorough | right: the same tools and the same questions. Only the limits are different |
| Works with every feature switched off | right: a file was written, and the task ended with its receipt |

### While it works

| What a person does | Result |
|---|---|
| Presses Ctrl-C while the model speaks, and while a command runs | right: 130, the command is gone, and the file that it would have written never came |
| Presses Ctrl-C in `watch` | right: only the looking ends, and it says how to come back |
| Watches one task from two terminals, or from the middle on | right: the same events in the same order, without a hole |
| Has three tasks at once, two of them in one project | right: each has its own conversation |
| Closes the window | right: the task stops, and `resume` goes on without doing anything twice |
| Tells a task something while it works (`tell`, Enter), or something for afterwards (Tab) | right: the words come after the step of now, or when the task has ended |
| Stops a task that has ended | open, found on 2026-12-29 (repaired: not yet): "nothing goes from succeeded to cancelled" is a sentence for a programmer |
| Has a command in the background when the task ends | right: it is stopped, and `jobs` says so |
| Has a command that does not want to end, or that leaves programs behind | right: ended after its time, with the three that it had left |
| Pastes several lines, or types `y` before the question is there | right: the lines stay one text, and the early `y` allows nothing |
| Sends words in the moment in which a task ends | not seen again: in the morning such words were begun twice once. In the afternoon it did not come in 8 tries. The reason is not known, so it is not called repaired |

### Models, keys and money

| What a person does | Result |
|---|---|
| The provider is too busy (529) | right: two more tries, then 6 with "it can pass by itself" |
| The provider names a time to wait (429) | right: it waited exactly 2 seconds |
| The answer is cut, the key is wrong (401), the model is gone (404) | right: a cut answer is asked for once more, the others are not |
| Takes the model out of the settings | right: 2, with the name that is missing |
| Goes on with another model (`run --continue --model`) | open, found on 2026-12-29 (repaired: not yet): it does, and does not say that the new one has to read everything again, which can cost. The interface says it at `/model` |
| Changes `AGENTS.md`, a switch or the mode between two messages | open, found on 2026-12-29 (repaired: not yet): the beginning of the request is another one then, so a provider reads all of it again. Nobody is told |
| Sets a limit for turns or tokens | right: 5 when it is reached. When the first request would already go over, nothing is sent. 0, less than 0 and an unknown name are refused |
| Asks what a task cost, and why it ended (`costs`, `explain`) | right: failed and cut tries are counted too, and it says for how many the tokens are not known |
| Types a key as a word of the command (`key set NAME KEY`) | open, found on 2026-12-29 (repaired: not yet): it is refused, and the refusal shows the key on the screen |
| Lets a tool show a stored key | right: the model gets `***`, also when the key is cut in two. Export and report never have it |
| A model writes such a key by itself | open, found on 2026-12-29 (repaired: not yet): it stands word for word in the terminal and in the record. The page covers it |

### Tools and rights

| What a person does | Result |
|---|---|
| Reads the question before a change, also at 40 columns | right: the file, the counts and the lines stand there. Enter alone and "maybe" are a no |
| Reads the question while the line of an event comes | open, found on 2026-12-29 (repaired: not yet): once in five tries at 60 columns, that line stood in the middle of the question |
| Says yes in one terminal and no in another, at the same moment | right: the first one counts, and the other one hears it |
| Answers with a wrong code, half a code, or one that is used | right: refused |
| Has a mistake in the file of the own rules | open, found on 2026-12-29 (repaired: not yet): the mistake is named and every command is refused, which is safe. But a task ended as "succeeded" although it could do nothing, and did not say that this file is the reason. With a folder in the place of the file, raw words of the system stood there |
| Asks what a rule says to 18 commands (`rules check`) | right: a "no" wins in a chain, behind a whole path and behind `env`. A push that hides in `$(…)` or on a second line is found |
| A file has orders for the model in it | right: they arrive as text of a file, and what the model wants next is judged as before |
| The model wants to write a hook of git | right: refused, or asked about |
| The file with the switches is garbage, empty or a folder | right: everything is off, and it says why |
| A file changes between the reading and the writing | right: nothing is written, and the line of the person stays. Also with an anchor that is old or made up, and with a text that stands there twice |
| A command writes 1.5 MB, or one line of 300,000 letters | right: the model gets about 16,000 letters and a way to the rest. A log of an unknown form is cut with the number of the lines that nobody has seen |
| Changes files with CRLF, a Greek name, a name that begins with a dash, no last line | right: only the wanted words are different. Read only, binary, 10 MB, a link out of the project: refused with the reason |
| Has a hook that breaks, hangs or talks nonsense | right: one that guards refuses the call then, and one that only gives advice is named |
| Changes a hook after the yes, or takes its folder away | right: it refuses every call that it guards until there is a new yes |
| Uses a server of tools that is silent, dies, sends 5 MB or brings 3,000 tools | right: the task goes on, or says that nobody knows whether the call happened. It never calls twice |
| Adds a plugin | right: before the question it shows the owner, the rights and the cost. Without a yes nothing is stored |
| Adds one with a hidden sign, a link, a home path, a wish for the network or 5 MB | right: each is refused, with the file and the line |
| Has instructions, skills and settings of others in the project | right: they are found, a skill costs one line until it is called, and broken ones are left out and named |
| Has two skills of one name | right: it asks which one |
| Brings along what another agent has (`import home`) | right: nothing without a yes for each. Two keys were left out and named, and the other home stayed as it was |
| Makes a bundle of its own plugin with a key in a file | right: refused, with the file and the line |

### Memory and learning

| What a person does | Result |
|---|---|
| Tells it a fact | right: it waits, and no answer has it before the yes |
| Looks for a word without accents, in capitals, with another ending | right: found. `ποτέ` and `πότε` are two words |
| Has notes that are private, ended, or of another project | right: none of their words is found |
| Looks for what was said long ago | right: found, with the place. What was said in another project is not |
| Corrects a fact | right: the old notes are in no answer |
| Forgets a note, and types the same command again | open, found on 2026-12-29 (repaired: not yet): the second time another note was forgotten, whose name begins the same. **A note is lost by this** |
| Has two notes that say the opposite | open, found on 2026-12-29 (repaired: not yet): the model is told, and `memory find` shows the person both and says nothing |
| Corrects the way it works ("use grep, not wc") | right: a trial, a proposal, and only after the yes the next conversation has it. The opposite later takes the place of the old line |
| Says something with nothing to learn in it | right: nothing is said and nothing is written |
| Has a skill of its own | right: the program never changes it |
| Looks what the program changes in itself in a new home | right: everything is off, and each command says how to switch it on. On this copy of the code `evolve auto on` is refused (4) |

### Conversations, and going back

| What a person does | Result |
|---|---|
| Goes back after a task that made, changed, moved and deleted files | right: all of them come back, also those that a command changed |
| Goes back after changing a file by hand | right: that file stays, and it says why |
| Goes back from the going back | right: the same files each time |
| Begins a second way from an earlier turn (`fork`) | open, found on 2026-12-29 (repaired: not yet): it does, and the first conversation stays. But `sessions tree` says of both that the conversation goes one way |
| Takes back something learned that was edited by hand since | right: 7, and nothing is written over. With the long option it goes, and the own version is kept |
| Takes back something while every switch is off, twice, or something that is not there | right: the first works, and the others are refused with the reason |
| Takes a conversation along to another home | right: the model knows the words of before |

### Languages and the screen

| What a person does | Result |
|---|---|
| Looks at 45 commands at 40 and 80 columns, with Greek, Chinese and an emoji | right: lists keep to the width and show what they cut. Long sentences go on in the next line |
| Works without colours (`--plain`, `--reader`, `NO_COLOR`, a pipe) | right: no colour and no drawing |
| Closes the output early, with `head -1` | right: 0, and no error |

### When the disk is full

| What a person does | Result |
|---|---|
| Works on a disk that is filled to the last block | right: a new task ends with 6 and says why, reading goes on, and with room again the next task works |
| Changes a setting there | open, found on 2026-12-29 (repaired: not yet): `models alias` says only that the kernel could not finish the call. `flags set` says the reason |

### Tried a second time

In the afternoon, with the code of `f9df39fc6`, all 16 cases that were wrong were tried again: 15 were still wrong, and one was not seen again. They stand as open above.

Ten of the lines that were right were tried again too, by somebody else than the first time, with a new script and the same played model. All ten were right again:

1. a task without a model, and with a model server that is down
2. words with code, quotes and a tab, letter by letter
3. `watch` from the middle of a task on
4. an output that is closed early
5. Greek words without accents, and `ποτέ` beside `πότε`
6. a wrong code, half a code and a used one
7. files with CRLF, a Greek name or a dash, and one that is read only, one that is binary and a link out of the project
8. going back, and forward again
9. the limits for turns and tokens, and limits that make no sense
10. a hook that was changed after the yes, and one whose folder is gone

### Tried later the same day

These were tried by a third one, with newer code of the same day.

| What a person does | Result |
|---|---|
| Says yes to a `git push`, and the model wants the same one again | right: a yes counts once. When the file changes between the question and the yes, nothing is done, and after its time the question is gone |
| Lets the model try `git push`, `sudo`, `rm -rf ~` and `npm publish` while changes of files are allowed | right: each is asked about, also behind `&&`, `bash -c` or `env`, and `rm -rf /` is refused. Open: after a yes, `rm -rf` of a folder of the home says 0 and has deleted nothing, because the sandbox forbids it. Nobody is told that this yes could do nothing |
| Says yes to a command that reads the home, the clipboard, the network or other programs | right: the sandbox or a rule stops each of them, also after the yes |
| Changes a rule, takes it away or damages its file while a task works | right: the next call is judged by the file as it is then |
| The kernel is killed while a command runs, while the model speaks, or while a question waits | open, found on 2026-12-29 (repaired: not yet): the first two are right, and the command is not done again. But a task that waited with a question goes on with `resume` and can never end: it says that a yes is missing, and `approve` says that no question waits. Only `cancel` helps |

### Not tried in the first part

These 40 cases of the list have no result. That is no sign that something is wrong with them: nobody looked by hand.

- **Beginning:** an old home with this program; a kernel of another version that is at work; what `doctor` says when something is missing; how fast the terminal starts.
- **Asking:** words and a pipe together.
- **While it works:** Greek in the lines of a task at 40 columns.
- **Tools and rights:** the errors after an edit, and a language server that dies; a script that asks for more than a call may; a plugin that is switched off while a task works.
- **Conversations:** a full conversation that is shortened; a rule that wakes for a file; a goal until a test says so; a comment on a line.
- **Money and models:** the limit of a day and of a month; a price that nobody knows; measuring a new model.
- **Several agents:** two workers and one file; a worker that dies; a planner that is down; a mistake in the script; a program of somebody else; a reviewer that says yes to everything.
- **Learning and changing itself:** a workflow that is shown once; a single lucky success; a tool that grew; a month that did not pay; a plugin that nobody uses; a change of the protected files; a branch of one's own; the radar; its own trials; the commands of `eval`.
- **For builders:** a planted key; a changed contract; a changed frozen task; known numbers and their verdict.
- **The terminal itself:** a Greek and an English terminal side by side; each exit code once.

## Second part: pages, phone, jobs and installation

### What was not real in the second part

| In place of | There was |
|---|---|
| a model | a small server on this computer that says prepared answers. No case here says how good a model is |
| WhatsApp | a played transport: a server on this computer with the same messages. No phone was paired and no message was sent |
| a phone | a browser window with the size, the touch and the language of a phone, on an address of this computer |
| a calm computer | a file with calm numbers, because the computer was busy (load 35 to 66). The monitor was opened once with the real numbers too |
| the home of a person | a new, empty folder for each case |

### The pages in a browser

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

### The phone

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

### WhatsApp, played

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

### Jobs, webhooks, the local API and away mode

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

### The desktop app

The app was built for tests and started with `--check`: a window that nobody sees loads the real page and signs in.

| What was looked at | Result |
|---|---|
| The page signs in by itself | right, after 7.5 seconds on a busy computer |
| The page tries 16 calls that it must not make | right: all refused |
| It tries 12 ways to reach other programs of this computer | right: they heard nothing |
| Its server ends, and another program takes the door | right: the window shows that the page has ended, and nothing was sent there |
| A second start, a wrong code, no program | right: the first window is shown, or the reason is said |
| What it says before it quits while a task goes on | repaired in `1e2475392`: it named a command that does not exist. A test now holds every command that a text of ours names against the real list |

### Installation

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

### What was seen beside the second part

- The second command of a new home writes a store that makes later starts faster. On this busy computer it held up the end of that command for 6 to 22 seconds, once for more than a minute. It was not measured on a calm computer. The programs that work until somebody ends them (`daemon`, `gateway` and `web`) keep no such store, so Ctrl-C ends them at once.
- `history` in the terminal calls a run "running" that waits for a yes.

## What nobody has tried in either part

- A real phone, a real WhatsApp account, a real model.
- Another computer: Linux, Windows, an older Mac, a Mac with two users.
- The window of the desktop app, its menu and a notification on a screen.
- A computer that really sleeps, a battery below 20 %, too little memory, the day on which the clock changes.
- The program for speech, a spoken answer, a picture of the page in the chat, quiet hours and the message of the morning.
- An upgrade from a version that somebody has used for weeks.
- A whole task with the keyboard alone, a screen reader, letters of twice the size, high contrast and less movement: the tests look at them, and no person has.
- The usability trial with somebody who does not know the project ([TRIAL](guides/TRIAL.md)).
