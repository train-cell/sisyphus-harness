# The command line (`sisyphus`)

How to work with the harness from a terminal, a script or a CI job. The program is
`packages/cli/src/bin.ts`. It needs Node 26, the packages (`scripts/setup.sh`) and the built kernel (`cargo build --locked --workspace`
after `source scripts/env.sh`). `packages/cli/test/guide.test.ts` reads this
guide: every command, option, exit code and example in it is checked against the program.

Each command explains itself with `--help`.

## The first ten minutes

<!-- check: run timeout=600 -->
```bash
sisyphus doctor                     # what works here, what is missing, and the next step
sisyphus demo --offline             # a whole task on made-up projects, without a model, an account or a network
```

A task of your own needs a model:

<!-- check: help each of these needs a model server -->
```bash
sisyphus models find                # ask this computer for model servers
sisyphus models use ollama/NAME     # choose one of them
sisyphus run --mode plan "Explain what this project does"
sisyphus run "Fix the failing test in src/dates"
```

`run` works in the folder that you are in, or in `--project DIR`. The first words of the program answer four questions: which project
and branch, what the run may do, what it is doing, and what proves the result.

Where many projects lie, such as your home folder, nothing begins before you have said which one is meant. When a word of the task is the name of a
project below that folder, every project of that name is listed, also one that lies right there beside another further down; a path such as `work/api` means
that one place. Only names of folders are looked at: 4 folders deep, 5,000 folders at most, and not in hidden folders, inside another project, or in Desktop,
Documents, Downloads, Library, Applications, Movies, Music, Pictures, Public and `node_modules` ([source](../../packages/cli/src/work/choose.ts)). The list says so, and says when it had to stop. `--project` names any other one.

## Commands

| Command | What it does |
|---|---|
| `tui` | the interface in this terminal. `sisyphus` without a command opens it too |
| `run GOAL...` | does a task. With `-` the goal comes from standard input. With `-` behind your words what comes through the pipe goes along with them, as a text of somebody else and no order. Without the dash the pipe is not read, and one line says so. Words that are not UTF-8, such as an older Greek text, are refused with the command that makes them readable (`iconv`), also in the files of `--batch` and `--schema`, in `tell SESSION -` and in a file that you name with `@`. A text that is UTF-8 and has one broken letter, such as a log that was cut, gets another command, because the one for an older text would change its other letters. A task about the file itself names it without the `@`. A text of Windows with its mark at the beginning is read right in a pipe |
| `watch RUN` | follows a run live, or reads again what it did. Ctrl-C leaves the run alone |
| `watch-files` | begins a task when you save a comment that ends in `AI!` in your own editor. Ctrl-C ends it |
| `web [RUN]` | the page in the browser: follow, review and approve a run, on this computer only |
| `app [SESSION]` | opens the [desktop app](DESKTOP.md#open-it-from-the-terminal), and in it the conversation when you name one: the beginning of its ID, its name, or `last`. When the app is not built, it says how |
| `devices` | the phones that are paired with this computer, and whether one may answer for you ([STUDIO.md](STUDIO.md)) |
| `devices allow ID` | lets a paired phone answer questions for you, from the next question on. To a change of the harness it can say no at the page, and you say yes here |
| `devices disallow ID` | it only reads from now on |
| `devices remove ID` | withdraws a phone. It is out at once, at every page |
| `mcp serve` | takes tasks from another agent, as an MCP server over its pipes. That agent starts it. Off until you switch it on ([MCP.md](MCP.md#give-tasks-to-this-program-from-another-agent)) |
| `acp` | works inside an editor that speaks the Agent Client Protocol. The editor starts it. Off until you switch it on ([ACP.md](ACP.md)) |
| `gateway` | lets other programs on this computer give work, and takes signed webhooks, until Ctrl-C. Off until you switch it on ([GATEWAYS.md](GATEWAYS.md)) |
| `gateway token NAME` | makes a token for one program that may use the local API, and shows it once |
| `gateway tokens` | which programs have one |
| `gateway revoke NAME` | takes it back |
| `gateway hook NAME` | sets up a sender of webhooks, and the event that its messages stand for |
| `gateway hooks` | who may send webhooks, and what they start |
| `gateway unhook NAME` | takes no webhooks of a sender any more |
| `gateway questions` | messages to you of which nobody knows whether they arrived |
| `gateway answer ID ANSWER` | says whether such a message arrived, or what to do with it |
| `gateway whatsapp ACTION` | the WhatsApp channel: `status`, `setup`, `remove`, `allow-approvals` or `deny-approvals` for your account, `add-project` or `remove-project` with a FOLDER for the projects of your phone, and `allow-screenshots` or `deny-screenshots` for `/screenshot` ([WHATSAPP.md](WHATSAPP.md)) |
| `review RUN` | what a run may do, what it has changed, and what waits for you |
| `check-changes [BASE]` | lets a model that has not seen the work read what you have changed, before others do. It changes nothing |
| `commit-words [BASE]` | proposes the words of a commit from what is staged, or with BASE those of a pull request. It commits nothing |
| `copies NAME` | what each new copy of the project gets although git does not know it, such as `node_modules`. See [What a copy of the project has](#what-a-copy-of-the-project-has) |
| `ci-file PLACE` | prints a file with which a model reads each pull request. PLACE is `github` or `gitlab`. See [CI](CI.md) |
| `approve ID` | allows one action that a run has asked for. For a change of the harness it does what `evolve approve` does |
| `deny ID` | refuses it |
| `cancel RUN` | stops a run. Of one that has ended it says as what and when |
| `resume RUN` | goes on with a run that was cut off. No call is made twice |
| `explain RUN` | why a run went as it did: model, context, limits, what it left out, cost |
| `inspect RUN` | what a run did, turn by turn, and who has asked for it: you in the terminal, on the page or in WhatsApp, or a job. `--turn N` shows one turn, with what the model thought in it as far as its provider tells that, and `--check NAME` everything that a check has written, because the receipt keeps only the end of it. Below the turns stand the files that the run itself wrote, new or changed, with their size (`files` in `--json`). What a command wrote is not among them |
| `costs` | what the tasks of this month have cost, by kind of task. `--run RUN` says of one task what its requests were for, names each request that read less from the provider's cache than the one before it, with what changed in front of it, and says where another key of the provider went on. What the record does not know is not guessed, and a pause is shown as a fact, not as the cause |
| `trace export RUN` | sends the steps of one run to your own collector (OTLP), after it has shown what goes and you have said yes. Off until you set an address. `--dry-run` writes the bytes and sends nothing. [More](TRACES.md#to-your-own-collector) |
| `fork RUN` | another way from an earlier turn: `--turn N` chooses it. It gets no approval of the first way. With `--files` the files of that turn go into a copy of the project, on a branch of its own, and the new conversation works there |
| `history` | the runs of this computer and what the harness has changed in itself. `--changes` shows only the changes, also the ones that did not come into use, and `--nights` what it has tried for itself at night |
| `sessions` | the conversations of this computer. Those that wait for you come first, each with its question and the code of it, or with what the model asks you in words and the `tell` that answers it, then those whose program is gone, each with the command that goes on with it. `--watch` keeps the list new. `--archived` shows only those that you have taken out of the list. `sessions WORDS` shows only the conversations whose name, or whose questions to the agent, contain each of the words, in any case and without accents; when none does, it says so |
| `context [RUN]` | what fills the window of the model in the newest request of a run: the rules and tools, your words, the answers, what the tools answered, and what is still free |
| `sessions export SESSION [FILE]` | one conversation as Markdown to read: what you said, the answers, the names of the calls, and how each task ended. `SESSION` is the beginning of an ID, its name, or `last` for the conversation of your last task. It goes to standard output, or into a new file that only you can read; nothing is written over a file, and a write that fails halfway leaves no file behind. Stored secrets and what has the form of a key are taken out, and so is the thinking of the model. Of what the tools answered it has only the last words of a check that failed. With `--json` it is data. With `--html` it is one web page in FILE, which is needed: no script, nothing loaded from outside, a light and a dark look, and the same words |
| `sessions import FILE` | brings in a conversation of another computer, out of the file that `sessions export SESSION FILE --json` has written there. Only the words come, with an ID of their own: nothing that was allowed there is allowed here, and the files are not in it. `--name NAME` gives it a name, else its first words are one |
| `sessions name SESSION NAME` | gives a conversation a name. `sessions` shows it, and `--session NAME` finds the conversation by it. `--remove` takes it away |
| `sessions archive SESSION` | takes a conversation out of `sessions`, here and in the terminal, and out of the lists of the page, a phone and an editor. Nothing is deleted: it stays in `history`, and `--session` still goes on with it. `--back` puts it into the lists again, and so does a task that begins in it later. A conversation that waits for your answer stays in the list until you have answered |
| `sessions find WORDS` | looks for words in the names, goals and messages of all conversations of this computer, newest first, one line each, accents and capitals aside. An `/aside` is in no list, so it is not found. `--limit N` |
| `sessions stats [--days N]` | runs, time, tokens, money and how they ended in the last N days (30 by default, 366 at most), by day, by project and by model, all from the ledger. The screen has the newest 14 days with a run ([source](../../packages/cli/src/show/stats.ts)), and `--json` has all of them (`by_day`). What nobody reported stays unknown and is never counted as 0. A model on this computer bills nothing, so its money is 0 for that reason. `--json` gives the numbers |
| `sessions tree SESSION` | the places where a conversation forked or went back, one line each: the turn, how many ways go on from it, and the command that goes on from there (`fork RUN --turn N`). Nothing sums up a way that was left. A conversation that goes one way says so. A fork is a conversation of its own: the forks stand above that as a tree, each below the one from which it began, with the turn, and the same tree is shown from each of them ([source](../../packages/cli/src/show/family.ts)) |
| `init` | shows an `AGENTS.md` out of what the files of the project say, and writes it after a yes. No model is asked |
| `instructions` | what `AGENTS.md`, `CLAUDE.md` and the list of the skills cost in every request, in tokens by an estimate, and what in them helps little: said twice, against each other, named and not there, or too much for the model to see. By rules and without a model, and nothing is changed. `--project DIR` looks at another project. In the interface: `/instructions` |
| `import [FOLDER]` | shows what a project has for agents. Nothing is written or started |
| `import home` | takes over your own instructions, skills and commands of other agents, item by item |
| `hooks` | the hooks that are here, and which of them run |
| `hooks approve ID` | lets one hook run |
| `hooks withdraw ID` | lets it run no more |
| `folders` | what your project folders may start by themselves, as you have said, and what has changed since |
| `folders allow [FOLDER]` | shows what a folder starts and asks whether it may. Only at a terminal; the page of this computer has the same question |
| `folders refuse [FOLDER]` | keeps the tests and the servers of a folder off |
| `folders withdraw [FOLDER]` | takes your answer back, so that the next task there asks again. It works for a folder that has gone, too |
| `plugin try FOLDER GOAL` | checks a plugin folder with the kit, and has its tools in a conversation that counts nothing as use |
| `plugin add FOLDER --license TEXT` | shows what a plugin of somebody else may do, asks, and puts it into the store as a candidate. It is not in use then |
| `plugin look PLACE [NAME]` | shows what a folder with plugins of somebody else holds, only read ([HUB.md](HUB.md)): what each may do, and what you should know first |
| `plugin add PLACE NAME` | the same as `plugin add` for a plugin of such a place. A skill or a profile of a model is copied after your yes |
| `plugin get ADDRESS [NAME]` | shows the address and asks, lets git fetch one commit from there, and goes on as `plugin look` or `plugin add` ([HUB.md](HUB.md#from-an-address)). `--at TAG` or `--at COMMIT`, `--to FOLDER` |
| `plugin updates` | asks the address of each plugin in use whether there is something new. Only this command and the next one look, and only when you call them |
| `plugin update NAME` | shows what a new version changes (files, rights, tools, words for the model), asks, and stores it as a candidate. It gives no new right |
| `plugin bundle [NAME...] --to FOLDER` | your plugins, skills and profiles of models as a folder for somebody else, when nothing private is in it. It sends nothing |
| `plugin off ID` | turns a plugin off: no new task is given it. In a task that is at work its tools stop at once, and the words that it was given stay until it ends |
| `plugin on ID` | turns a plugin on again |
| `external` | programs of others that may do a part of a task, and which of them are on |
| `external on NAME` | shows what it means that such a program works for you, asks, and switches it on |
| `external off NAME` | lets it do nothing more |
| `flags` | the features that can be switched on and off |
| `flags WORDS` | only the switches that have every one of these words in their name or in what they do, and where each stands: stored, or default |
| `flags set FLAG VALUE` | switches one, and names the models whose profile holds it back |
| `mcp signin NAME` | signs you in at an MCP server that wants that, on a page of your browser. Without NAME: where you have signed in ([MCP.md](MCP.md#sign-in-at-a-server)) |
| `mcp signout NAME` | forgets that sign-in |
| `servers` | the MCP servers that a run of this project would start, where each one is set up, and why one of a file does not start ([MCP.md](MCP.md)). It starts nothing, shows an address by its origin only, and says of one with `npx` when files of the project decide which program it is. `mcp list` is the same |
| `learn` | says whether learning from your words is on, and what it may write. Below that stand the lessons that wait for your yes, each with its command, and those that are not proposed yet, each with the reason. At last come the skills that a strong model has [taught](DISTILLATION.md#the-result) and that are not in this project |
| `learn on` | turns learning on: the two learning flags, and the two switches of the kernel, which count for `evolve` too. A lesson may then change a rule or a skill that is in use, and make a new one. Everything is off at the beginning |
| `learn off` | switches the two learning flags off and nothing else. What you have said yes to stays, and undo takes it back |
| `learn FOCUS...` | keeps a lesson from the last correction of the conversation, or from the words of FOCUS. It is only proposed. A rule that nothing in the conversation went against cannot be tried: the answer says so, with exit code 1, and what you can do instead |
| `learn yes ARTIFACT DIGEST` | says yes to a proposed lesson, so that it counts from the next run on. A skill that a strong model has taught goes into `.agents/skills/` of this project |
| `learn show TITLE...` | you show a workflow once, change the list of its steps, and say yes to the text that is kept as a skill (below) |
| `away` | whether this computer is kept awake while you are not here, until when, and what the battery says ([AWAY.md](AWAY.md)) |
| `away on` | keeps it awake: `--until 18:30` or `--until 3h`, `--reason TEXT`. It ends by itself, also below 20 % of battery, and gives no right to anything |
| `away off` | you are back |
| `away status` | the same as `away` |
| `daemon` | the lasting program of this home, with its three commands ([AWAY.md](AWAY.md)) |
| `daemon start` | starts the lasting program of this home in the background: the jobs, the channels and the nightly work. Nothing starts it by itself |
| `daemon status` | whether it runs, which job was last and which is next, the channels, the night, and what waits for you |
| `daemon stop` | asks it to end, and waits until it has |
| `daemon serve` | the lasting program itself, in this terminal, until Ctrl-C |
| `sandbox` | what the commands of a run can use beside the project |
| `sandbox open FOLDER...` | lets commands read folders and run the programs in them |
| `sandbox close FOLDER...` | takes them away again |
| `places add NAME` | stores a container or another computer in which commands may run ([BACKENDS](BACKENDS.md)) |
| `places list` | the containers and other computers that you have stored |
| `places remove NAME` | takes one away, with its key |
| `servers add NAME -- COMMAND...` | writes an MCP server of your own, a program, into `config/mcp.json`. `--address https://…` takes an address instead, `--env NAME=VALUE` a variable. A key itself is refused: `--key NAME` names one of `key set` for an address, with `--header NAME` for the header in which it goes, and `--key VARIABLE=NAME` one for a program ([MCP.md](MCP.md#give-a-server-your-key)). Nothing is started. It can be your very first command, as every other one here: the folder of the program is made then |
| `servers import FILE` | the same from a `server.json`, the form of the MCP registry (`-` reads it from the pipe). You see the whole command and are asked once. `--set NAME=VALUE` answers what the file wants to know, `--key NAME=STORED` names a stored key where it wants one, `--take N` chooses a way, `--name` another name, `--yes` asks nothing. [More](MCP.md#add-one-from-the-registry) |
| `servers remove NAME` | takes one of your MCP servers out of that file. The others stay |
| `models` | the models that are set up |
| `models find PORT...` | asks model servers on this computer for their list |
| `models add PROVIDER MODEL` | sets up a model of a provider on the internet, or of any other server, with `--price IN,CACHED,OUT`. A model of OpenAI that takes tools only at `/v1/responses` gets `--form responses`. [More](PROVIDERS.md) |
| `models check PROVIDER/MODEL` | asks a model server on this computer whether it does all that a run needs |
| `models tokens PROVIDER/MODEL` | how well the tokens of a model are counted, what was learned about it, and whether it would have helped. Without a name: all models. [More](EVOLVE.md#counting-tokens) |
| `models prices FILE` | prices, windows and longest answers of the models that are set up, out of the list of models.dev that you have fetched (`curl -o list.json https://models.dev/api.json`). It shows what would change and writes it after a yes or with `--yes`. This program connects to nobody for it |
| `models trial` | how often your rules on trial (`config/router-trial.json`) would have taken another model than the one that did the task, by kind of task. It asks no model ([below](#which-model-does-a-task)) |
| `models use PROVIDER/MODEL` | chooses the model for the next runs |
| `models alias NAME PROVIDER/MODEL` | a second name for a model that is set up: `--model NAME`, `models use NAME` and `models tokens NAME` take the model it stands for. A name has no slash and stands for a model only, never for another name. When its model goes, the name waits for it: `models` shows that, and only a use of the name is refused. `--remove` takes a name away. The names are kept in `config/aliases.json`, which the kernel does not read |
| `key set NAME` | keeps a key in the kernel, under a name |
| `key command NAME -- PROGRAM WORDS` | a program of yours prints the key when it is needed, such as a password manager |
| `key status NAME` | whether it is stored |
| `key delete NAME` | forgets it |
| `jobs` | the background jobs, newest first: running, ended or lost, and the command of each. `--session ID` shows one session. A job goes on after the turn, and ends with its run: when the run ends, its jobs are stopped. So they are when its program is gone and you go on with `resume`: the model hears of that end, with the last lines. The model can watch a job for words (`job` with action `watch`): the new lines with one of them come to it between its calls, at most 20 at once and 5 times a minute, and the rest are counted; the watch ends with the run |
| `jobs read JOB` | what a job has printed so far. `--offset N` and `--bytes N` choose the part |
| `jobs stop JOB` | ends a running job. A job that has ended is left as it is |
| `cron` | the jobs that start by themselves, each with its state and its next moment, and what the harness offers as a job ([CRON.md](CRON.md)) |
| `cron add WHEN` | makes a job that tells you something at the times that WHEN says, such as "every Monday at 9", or after an event: "when calendar_changed happens" ([CRON.md](CRON.md#when-a-job-runs)), after your yes. With `--channel whatsapp` the words come as a message. Without a channel no message is sent: they stand in `cron history`, in `daemon status` and on the first page of the Studio for a day |
| `cron task WHEN GOAL` | makes a job that works on a project at the times that WHEN says, such as "every day at 8", after your yes ([CRON.md](CRON.md)). `--ready NAME` takes the words of a job that comes with the program ([CRON.md](CRON.md#ready-jobs)), and `--offer NAME` a job that is offered because you ask for it again and again ([CRON.md](CRON.md#offered-jobs)) |
| `cron command WHEN -- COMMAND` | makes a job that runs one command at the times that WHEN says and asks no model, after your yes to the whole line ([CRON.md](CRON.md)) |
| `cron run JOB` | asks for one run of a job now, when it is free |
| `cron pause JOB` | stops a job until you resume it |
| `cron resume JOB` | lets it run again from now on |
| `cron history JOB` | its runs, newest first |
| `rewind TARGET` | brings back the files that the harness changed, from a turn: `--turn N` chooses it, and `--yes` skips the question. It names each file before it asks. A change of somebody else stays, and is named. A rewind is a run of its own: `rewind RUN` with its ID undoes it. It is refused while a run of the project is open. A rewind that was killed is ended by the next one, which finishes its work; `rewind` of the killed one's ID undoes what it did |
| `rollback ARTIFACT` | brings back an earlier version of a skill, a hook or a rule |
| `undo CHANGE` | takes back a change that the harness has made in itself |
| `restore --last-good` | brings every part back to the last state that was known to be good |
| `plugins` | what each plugin was used for in 30 days, what it costs, and which ones nobody needs. `plugin list` is the same, as every list has this second name: `models list`, `jobs list`, `cron list` |
| `plugins review` | counts now, and marks the ones that nobody uses |
| `plugins archive ID` | puts one away with every byte, after your yes |
| `plugins restore ID` | brings it back as it was |
| `evolve` | whether the harness improves itself, who was stopped, and what waits for you |
| `evolve on` | lets the harness look for improvements of itself. It does not until you say so |
| `evolve off` | ends that. What is in use stays |
| `evolve auto` | with `on` or `off` behind it: whether harmless changes that passed every test come into use without your yes |
| `tell SESSION WORDS` | words for a task that works, from another terminal: the model reads them after the call that is at work now, as if you had typed them there. They allow nothing and answer no question of the rules. When nobody works in the conversation, or several agents do its task, nothing is sent, and you read how to go on |
| `goal [WORDS]` | a goal that stands beside every task of a conversation: the last one, or `--session ID`. Without words it shows the goal and what the model has said last about how far it is. `--done` and `--drop` end it. It changes no right and no limit |
| `memory` | what the harness may look into by itself, and the notes that it keeps of this project, those that wait for your yes first ([MEMORY.md](MEMORY.md#in-the-terminal)) |
| `memory show NOTE` | one note, whole |
| `memory find WORDS` | the notes that a run would find for these words |
| `memory confirm NOTE` | your yes to a note that waits: it is shown, you are asked once, and it counts from then on |
| `memory refuse NOTE` | your no to a note that waits. No answer uses it |
| `memory forget NOTE` | takes a note away with its file, after one question |
| `evolve show CHANGE` | what a change does line by line, why, how it was tested, and how it goes |
| `evolve prove CHANGE` | begins the trial of a change now, or goes on with it, and does not wait for the night |
| `evolve switches [MODEL]` | finds out which switches help a model, by trying them on tasks, and proposes the best set (`--only a,b`, `--tokens N`, `--minutes N`, `--max-cost USD`, `--tasks FOLDER`, `--look`) |
| `evolve approve CHANGE` | your yes to a change that waits for you |
| `evolve reject CHANGE` | your no, also to a change that nobody has tried yet or whose trial is at work |
| `evolve keep` | keeps the present state as the last good one |
| `evolve release MODEL` | lets a model go on that was stopped after bad changes. It names them and asks first, and `--yes` answers that |
| `evolve costs` | what the harness has spent on changing itself, and what each change saves in real work |
| `evolve go-on [CASE]` | lets the harness try changes again after a month that did not pay, or only for this one case. It asks first, and `--yes` answers that |
| `grow [WORDS]` | makes a new tool for what you ask, or for one that was missing twice. First it looks for what is there already, and the tool waits for your yes. `grow --job` offers a job for what you ask for at the same time on three days or more |
| `overlay` | your own branch of the harness: its release, your changes on it, what waits. See [OVERLAY.md](OVERLAY.md) |
| `overlay begin` | begins that branch at the state of now |
| `overlay take CHANGE` | puts an accepted change of the program on it |
| `overlay drop CHANGE` | takes that change back |
| `overlay update --from PATH` | puts a new release under your changes, after all of its checks have passed |
| `overlay back` | the state before the last update |
| `overlay export --to FOLDER` | a folder with your changes for the public project, when nothing private is in them |
| `eval compare A B` | two arms of finished trials side by side, task by task |
| `eval experiment NAME` | one of the experiments e1 to e5, with played models or with one of yours, or all of them |
| `eval pilot NAME` | how the harness improves itself, and what it refuses, with played models |
| `bench hardware` | measures this computer, and how much may work on it at once. No network, less than a minute |
| `bench model PROVIDER/MODEL` | measures what a model can do here, and which changes of the harness it may propose |
| `bench lower PROVIDER/MODEL LEVEL` | takes a level away from a model, with your reason. Only a new measurement gives it a level again |
| `skills` | the skills for this project: where each is from, what its line costs in every request, when it was last used, and which one is locked ([SKILLS.md](SKILLS.md#in-the-terminal)) |
| `skills list` | the same |
| `skills lock NAME` | the harness proposes no change of this skill and does not put it away |
| `skills unlock NAME` | it may propose one again |
| `agents` | the helpers that you or the project have described in files, and what is wrong with one ([below](#a-helper-of-your-own)) |
| `agents approve NAME` | shows the whole text of a helper of the project, and lets it work after your yes |
| `agents withdraw NAME` | lets it work no more |
| `skills archive NAME` | puts a skill away, with every byte of it. No task gets it until you bring it back. One that `learn yes` has put into this project goes out of it |
| `skills restore NAME` | brings back a skill that you or the harness has put away, as it was |
| `rules` | your own permission rules in `config/rules.toml`, and whether the kernel takes the file |
| `rules allow COMMAND` | allows commands like this one from now on, after you have seen the rule. Only at a terminal |
| `rules withdraw ID` | takes such a yes back. A rule that you have written yourself stays |
| `rules check [FILE]` | whether a draft of such a file is right, and which rule a command (`--command TEXT`) or a call of a server's tool (`--call 'SERVER/TOOL {"NAME": "TEXT"}'`) would meet. The kernel judges, no command is run, no server is asked and nothing is written. 0 when the file is right, 1 when it is not |
| `config [WORDS]` | every setting: the switches, the model, the limits, the interface and the files, or only the ones with these words. Each with its value, where that is written, and what changes it. A file that can have an address or the name of a key in it is only named |
| `config set KEY VALUE` | changes a switch or the model of the next runs, as `flags set` and `models use` do. For any other setting it says in which file it stands and writes nothing |
| `config export FILE` | your settings, instructions, skills, commands and notes as one file. See [To another computer](#to-another-computer) |
| `config import FILE` | brings in what `config export` has written on another computer, after you have seen it |
| `doctor` | checks the setup and changes nothing. It also says when the app folder cannot be made, when an older kernel still works for your home, and when your `config/code.json` does not count |
| `report [RUN]` | one file for a report of a problem: the versions, the system, what `doctor` says, the codes of the last errors and the shape of a run, without a word of yours and without a name of a file or a model. You see all of it first. It is written below `reports/` of the app folder, or to `--to FILE`, and sent nowhere |
| `demo` | the offline demo. With `--studio`: six tasks and a page, for [a trial with a person](TRIAL.md) |
| `changelog` | the newest part of the changelog that comes with this program, and nothing older. `--json` gives its title and its text. `/changelog` in the interface shows the same |
| `completion SHELL` | prints a script that completes the commands and their options in `zsh`, `bash` or `fish`, made from the program's own table of commands. It goes to standard output and nothing is written into your shell files. Put it where your shell reads completions: zsh: a file `_sisyphus` in a folder of `fpath` (for example `~/.zfunc`, which comes before `compinit`); bash: `~/.local/share/bash-completion/completions/sisyphus`; fish: `~/.config/fish/completions/sisyphus.fish`. Hidden commands are not in it |

RUN is an ID, the beginning of one, or `last`. So is CHANGE.

## A task

<!-- check: help each of these needs a model -->
```bash
sisyphus run --mode accept-edits --check "npm test" --scope src "Διόρθωσε τις ημερομηνίες"
sisyphus run --mode worktree --budget small "Try another parser"
echo "Fix the typo in README.md" | sisyphus run --json -
sisyphus run --continue "And now add a test for it"
sisyphus run --detach "Update the changelog"
sisyphus watch last
```

**Modes.** `ask` asks before every change, and you get it when you name none. `plan` changes nothing. `accept-edits` changes files of the
project without a question. `worktree` does the same in a copy of its own, on a branch of its own. In every mode a command that is
not on the list of known harmless ones is asked about, and key files stay closed. On that list are commands that only look, such as `ls`,
`cat README*`, `sed -n 1,80p FILE`, `rg`, `git status` and `node --version` ([the whole list](../../defaults/permissions/default.toml)).

**A copy that is ready to work in.** A copy of `--mode worktree` has only what stands in a commit, so installed packages are missing.
[`copies node_modules`](#what-a-copy-of-the-project-has) brings such a folder into each new copy, and that is enough for most projects. When something has to
be done there too, name a command for your project in `config/worktrees.json` of the app folder. It runs in every new copy before the run begins, after the
folders have come, also for `fork --files`. For a task in parts it runs once, and each part gets what it has made where git leaves it out:

<!-- check: parse -->
```json config/worktrees.json
{ "~/code/shop": "npm run generate" }
```

Only you write this file: a project cannot name such a command, and a file that others can change is refused. The command runs in the copy, in the sandbox
and without network, for at most ten minutes, and the rules ask about it as about every command: a rule of yours in `config/rules.toml` allows it for
good, and where nobody can answer it is not allowed. When the command
fails, you see what it printed, the copy goes away again and the run does not begin; the exit code is 6, 4 after your no and 3 when nobody was there to
answer ([source](../../packages/cli/src/exit.ts)). The harness's own trials of a lesson do not run it.

**Tools.** `--tools read,bash` gives the model only these of `read`, `edit`, `write`, `bash` and `search`, and no MCP server.
`search` is all that asks about the whole project, such as `code_search`. With `--tools none` it can only answer. That takes away and never adds: a mode that changes no files does not change them with `--tools edit` either.
`write` over a file of which this run has shown the model only a part is refused: the text written back would lose the rest. It goes through after `read` has shown every line, in one page or in pages that together reach the end. The digest that `write` needs stands on every page, so a digest alone does not say that all of it was read; `edit` changes only the lines it names.

**Who uses this code.** Before a change the model can ask the index of the project with `code_impact`: which places use a file or a name, over one or two
steps, and which tests cover them. The index reads Python, TypeScript, JavaScript, Rust and Go. A use that is known by its name only has the note
`by name only`. When the index does not know everything, the answer ends with `[Not complete: …]`, with the places and why:
`too_large` or `unreadable` for a file (one that takes over five seconds to read counts too), `syntax` for a part that does not follow the grammar,
`dynamic_call` for a name that is made while the program runs, `common_name` and `implicit_use` for a name that says too little. Then all
tests that could apply have to run. A name that only an unread file could have is never called unknown.

A server's resources and prompts are never offered to a model as tools. You name a resource with `@server:address`, and start a prompt or a skill of a server with `/server:name words`. How that works, `/mcp`, and what a server may do stands in [MCP.md](MCP.md).

Beside a plan stands what it and the work after it may use. It is an estimate: the middle of what the newest runs that succeeded in this
project have used, with the least and the most. Without such a run there is none. Then it says what is missing: files that the goal
names and that are not there, a way to test the project, a commit. With `--json` both are in the field `plan`.

**Checks.** `--check` is a command that has to pass at the end, and can be given more than once. Without it the harness looks for the
tests of the project (`package.json`, `Cargo.toml`, `go.mod`, `pytest.ini` and others). A run that has changed something has failed when
its check is red, or could not run because it got no yes, whatever its mode: exit code 1, or 3 when nobody was there for the question. In the mode `ask`,
and in every mode when you only ask something ("what does this do?"), the tests of the project are left out when the run has changed nothing, and the
receipt says so. Your words decide that, and no model: with an order behind the question ("why does it fail? fix it") the tests count. A check that you have named is never left out. What you had changed yourself before does not count as
its work. Without any check the receipt says that only you can judge the answer: `succeeded` then means that the run came to its end, and not
that somebody has measured it. A task that was there to change something, got no yes and changed nothing ends with 3 too
([source](../../packages/cli/src/exit.ts)). No place calls it a success: the receipt, `history`, `sessions` and the page say `not done`. For a program
`terminal_state` is still `succeeded`, because no check has failed, and `state_reason` is `answer_missing`.

**The answer in a file.** `--answer FILE` writes the last answer of the model into the file when the run ends, with a line break at the end, and says
where it went. A file that is there stays as it is unless you add `--force`, and that is looked at before anything begins. The file comes to its place
as a whole, so nobody reads half of it. When it cannot be written, because a file came there meanwhile or the folder is gone, you read why, and a run that
succeeded ends with exit code 6 ([source](../../packages/cli/src/exit.ts)). A run that gave no answer writes no file. The hidden signs of the text are taken out, as they are in the terminal.

**When it is done.** `--until` says it in your own words, in English or in Greek:

<!-- check: help both need a model -->
```bash
sisyphus run --mode accept-edits --until "the tests pass and docs/guide.md exists" "Explain --quick"
sisyphus run --mode accept-edits --until "τα τεστ περνάνε, και ο οδηγός εξηγεί το --quick" "Εξήγησε το --quick"
```

Before anything begins you read how the words were understood. A file that has to exist is looked at, a command in backquotes and the
tests of the project are run. Commands that are no sentence need no backquotes: `python3 -m unittest passes`, `npm run lint is clean`, `cargo test must still pass`. With more of a sentence around it, as in `pytest for the parser passes`, a model reads it. What is left is judged by a model that has not done the work and may change nothing. It is asked only
when everything else has passed, it cannot make up for a failed check, and the receipt calls its answer an opinion. What is missing goes
back to the model that works, at most three times. The tests that were there when the task began have to stay as they were: a test that
was changed, deleted or switched off counts as failed, also when it passes. New tests are welcome. When a test itself is wrong, open its
file by its exact name: `--scope tests/total.test.ts --scope src`. This needs a project with git and at least one commit.

**Several conditions.** "and", a comma or a semicolon stands between them, or `--until` stands several times. Each one is a check with a state of
its own, and the task is done when all of them hold. Up to eight that only a model can judge are asked in one question and answered one by
one. In the interface `/until and CONDITION` adds one for the next task, and `/until` alone shows how each condition of the task on the screen
stood at the last look: `holds`, `does not hold` with the reason, or `not looked at`.

The tests of the beginning stay the measure when the conversation goes on with `--continue`, `--session` or the next message in the
terminal: a test that a model has bent in one task still counts as changed in the next, also after a commit, and you hear it before
anything begins. What you change yourself between two tasks is yours and counts from then on. After a task that was stopped nobody knows
whose changes there are, so all of them count until they are back or you open the file.

**A goal for the whole conversation.** `run --goal "all tests green before Friday" TASK`, or `/goal WORDS` in the terminal, stands beside this
task and every later one of the conversation. The model ends each task with a line that says how far the goal is, and `goal` or `/goal` shows
it. That line is what the model says and is not measured: `--until` measures. The goal changes no right, no limit and no check, and nothing
begins because of it. Only you end it: `/goal --done` when it is reached, `/goal --drop` when you let it go. When several agents work on a task,
each agent of the harness knows the goal, and only the one that answers you ends with the line. A program of somebody else gets its part and not the
goal, and so does a helper that a model has asked something. A copy of the conversation (`fork`, `/retry`) begins with the goal as it stands at
that moment, and from then on each of the two has its own.

**The next message.** `--continue` goes on in the same conversation, with its project, its checks and its scope. It also goes on with the files as the
task before it has left them. Only what it changes itself is told as its change: in the terminal, on the page, on the phone and to whoever looks at it a second
time ([source](../../packages/cli/src/work/found.ts)). A question after a change shows none. Of a file with the name of a key, of one over 1 MB and with `--no-snapshots`
you read only that it is another one now. When more than 500 files stand in no commit, the ones after them are compared with the commit. With `--model` another model goes on
with it: it has read nothing of the conversation yet, so one line before the first request says that it reads all of it anew, and about how many tokens
that is. `resume --model` says it too. Short words such as
"go on" or "συνέχισε" change none of that. With `sisyphus flags set context.follow_up_rules on` the words count too: "switch to shop"
or "πήγαινε στο project shop" begins a new conversation there, words that only mention another project are asked about before anything
begins, and "only look, change nothing" takes the right to change files away. Words never give a right. When you stand in a folder above several projects and your task
names one that is there twice, you are asked which one, also without this switch.

When no file of the project says how it is tested, "the tests pass" cannot be measured, and the run does not begin. Name the command in
place of these words, in backquotes: ``--until '`sh check.sh` passes'``.

Watched are the tests, the settings that say how they run, and the scripts that they start. Nobody watches the tests of a submodule or what
lies in `node_modules`: whoever changes the test program itself there is not seen. When the model that judges gives no answer that can be
read, the condition is not met and the task does not succeed, but nobody is sent to work for that.

**Budget.** A run ends when one limit is reached. The money counts only for a model with a price.

| `--budget` ([source](../../packages/cli/src/work/budget.ts)) | Tokens | Turns | Minutes | USD |
|---|---|---|---|---|
| small | 200,000 | 20 | 10 | 0.25 |
| balanced | 1,000,000 | 60 | 45 | 1.00 |
| large | 5,000,000 | 200 | 240 | 5.00 |

`--max-tokens`, `--max-turns`, `--max-minutes` and `--max-cost` set one limit by itself. The last tenth of the time, at most two
minutes, is kept for the checks: no request begins in it. The checks also run when another limit has ended the work, so the receipt
says where it stands.

`--timeout MINUTES` sets the time of the run in place of the time of `--budget`. It does not go together with `--max-minutes`. A run that
reaches it ends as the others do, with its receipt written and the checks run. Its time was its budget, so the exit code is that of a used up
budget ([the codes](../../packages/cli/src/exit.ts)).

`--wait-for-limit [HOURS]` is for a limit at the provider: it takes nothing more, and says until when. The run then waits for that time, all in
all at most so many hours (6 without a number, 720 at most), and goes on by itself with the same model, the same conversation and the same
budget. Its usual time grows by these hours; a time that you name with `--timeout` or `--max-minutes` is the whole time, with the wait in it. Everybody who looks at
the run reads until when it waits, and `Ctrl+C` or `sisyphus cancel` ends the wait at once. Without the option nothing waits by itself: at a terminal the run asks you,
and elsewhere it ends with exit code 6 and says until when the limit holds. A limit whose end the provider does not say is never waited for. `resume` takes the option too. The
hours stand in [limit-wait.ts](../../packages/cli/src/work/limit-wait.ts), and the code in [exit.ts](../../packages/cli/src/exit.ts).

**How much it may cost.** `--prefer economy` takes the cheapest model that is good enough, reads little and repeats little.
`--prefer balanced` is the usual way: the fastest right result within the limits. `--prefer thorough` checks more widely, within a
larger budget, and lets another agent read every change (see "A second look"). None of them gives a run another right. `--kind bug_fix`
says what kind of task it is when the program would see it otherwise, and `--local-only` keeps the whole conversation on this computer, until you name a model elsewhere.
Until then no model of another computer plans, works or reviews, and there is no browser, no other computer and no tool server with an address elsewhere.
A tool server that is a program on this computer starts only with your yes, and nothing of ours can hold back what that program sends.

**Questions.** At a terminal the run asks you and waits. Without one it never says yes by itself: the action is not done, and the exit
code is 3 when the task needed it. The run then shows the whole command, once, and its end says what would have helped, and only that: in the mode `ask`
`--mode accept-edits`, for a command that a rule can reach a rule in `config/rules.toml`, and always `--wait-minutes N`, with which a run waits so long for an answer
from another terminal. For a push it names no rule, because none allows one. A detached run waits
60 minutes when you name no number ([source](../../packages/cli/src/work/go-on.ts)). A yes that you gave while a run was cut off counts when it goes
on with `resume`, once and for that command. A run that nobody watches and in which ten calls in a row were not allowed, with nothing else in between, ends by
itself, once the model has heard of a refusal and asks again: its receipt says `calls_refused`, and the exit code is 3 when questions had no answer and 4
when a rule said no. `flags set run.refused_calls N` sets another number, from 3 to 200 ([source](../../packages/cli/src/work/refused-calls.ts)):

<!-- check: help it needs a model, and a question of a run that waits -->
```bash
sisyphus run --detach --wait-minutes 30 "Bring the dependencies up to date"
sisyphus review last
sisyphus approve 8F3A-01BC
sisyphus deny 8F3A-01BC
```

**A change of files** (tools `edit` and `write` in the mode `ask`) is a question like the one about a command: it waits in the kernel, so another terminal, the
page and a phone show the same lines and can answer. Whoever answers first counts. The question names each file, how many lines come and go, and the lines
themselves, however the model has written its edit. `run` shows the first 40 and says how many more there are; `l` shows all of them and asks again. `approve`
shows every line at once ([source](../../packages/cli/src/show/asked-files.ts)). At most 2,000 lines and 256 KiB are kept for a question, and it says what is missing. The lines
of a file that may hold keys are not shown, and what has the form of a key is covered in every other file.

The yes is for exactly these contents, once. When the file is another one by then, nothing is written over it, and the model has to ask anew. A question of a
hook alone is not kept: only the terminal of the run can answer it, and it shows the same lines there.

Only what you type after a question answers it. What was typed before is thrown away.

An approval is for exactly one action: this command, these files, these settings. When anything of it changes, it is asked again.

When the model wants several things in one answer that a yes would say the same about, they are one question ([decision D291](../DECISIONS.md)): `Allow these 3 once?` with each command, or each change of a file, whole. That is so only for the same program in the same folder, with the same rights, the same time and the same hosts, or for files of one folder, and only when nothing else changes something between them. Everything else is asked by itself. The kernel still keeps an approval for each, so a yes is for exactly these, once each, and one no is for all of them. When a step of the group changes what a later one is about, that one is asked again. `approve` and `deny` answer one at a time and say which ones the run still waits for. With hooks of your own each step is asked at its turn, because a hook looks at it right before it.

**Your own rules.** `config/rules.toml` has the form of [the rules of the program](../../defaults/permissions/default.toml): each rule names a
command or files, says `allow`, `ask` or `deny`, and brings examples, which run each time the file is read. While the file is wrong every
command is refused, so look at a draft first: `rules check draft.toml --command "make docs"` says whether it is right, which rule the command
would meet and what it says. The kernel judges it in a folder that goes away: nothing is run and nothing counts yet. In the mode `ask`
everything that changes something is asked about, whatever a rule allows, and then the answer shows both. While the file is wrong no task begins: you
read which file it is, what is wrong and what to do, nothing goes to a model, and the exit code is 2. A task in which the file breaks ends as
failed, with `rules_invalid` in its receipt ([source](../../packages/cli/src/work/own-rules.ts)).

**One value of a tool.** A rule can also be about one value that a tool of a [server](MCP.md) gets, for example issues in one repository alone:

<!-- check: reason it is a file of yours; the test packages/cli/test/rules-check.test.ts has one like it judged -->
```toml
[[tool]]
id = "issues-of-mine"
decision = "allow"
server = "github"
tool = "create_issue"
when = { repo = ["me/mine", "me/other"] }
reason = "Issues in my own repositories."
match = [{ repo = "me/mine" }]
not_match = [{ repo = "you/yours" }]
```

`tool` is the name that the server gives it, and `when` names members of the call with one text or a list of texts. Every member has to fit. There are
no patterns, and a number is no text. What the rule does depends on what it says:

- `allow` holds only for exactly this text, at the top of the call. Another spelling, a missing member, a list, or the same name once more inside of the
  call: then you are asked as before. It holds only for a server in your own `config/mcp.json`, and never for one of a project with the same name. In the
  modes `accept-edits` and `worktree` the call then goes without a question; in the mode `ask` you are asked all the same.
- `deny` and `ask` hold for every server of this name. When the text is only like the one you wrote, stands deeper, is no text, or the call is
  longer than 64 KiB ([`tools.ts`](../../packages/mcp/src/tools.ts)) or nested deeper than 32 levels, you are asked. A call without the member does not meet the
  rule.

A text that itself holds JSON or an address is not taken apart, and a server can understand another member as the same thing. So an `allow` for what you know
is safer than a `deny` for what you fear. `rules check draft.toml --call 'github/create_issue {"repo": "me/mine"}'` shows what such a call would meet.

**Always for commands like this.** At a question about a command there can be a third answer: `a` (`always`, or `πάντα`). It gives no yes yet. It shows
the rule that it would write into `config/rules.toml`, line by line, and asks once more. After that the task goes on, and such a command asks no
more, in every project, also one that you clone tomorrow, and in tasks that may change files (`accept-edits`, `worktree`). What it allows still runs in the
sandbox. The kind is narrow: it is exactly the command, word for word, so after `eslint src` another folder asks again. Only behind `git add`, `git commit`,
`cargo fmt`, `ruff check`, `ruff format` and `black` may other words follow, and the question names the options with which they ask all the same. What a
project has behind the words, such as the script of `npm run build`, can change, and nobody asks about that. There is no third answer where one line could not
say what else would be allowed: more than one command, a shell, a script by its path, a program that starts others, deletes, fetches or installs. It is not
there in the mode `ask`, for a job in the background, or for what only you may allow each time, such as a push, and it is never there for a model, an editor
or a phone. The Studio on this computer has it as a third button, and lists the rules under Settings. `rules` lists them here, their names begin with
`always-`, and `rules withdraw ID` takes one back:

<!-- check: help only a person at a terminal can say yes -->
```bash
sisyphus rules allow "make docs"
sisyphus rules
sisyphus rules withdraw always-make-docs
```

**A folder of somebody else.** A project can bring MCP servers (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`) and tests, and both are programs. Its
tests are the check of a task, and the rules allow `npm test`, `pnpm test`, `yarn test`, `cargo test` and `go test` without a question. So before
the first task that would start them you are asked once for this folder. The question shows everything that the folder starts: the program of each server, and the
scripts behind the tests. Nothing of it has started then, and no model was asked.

- **Yes** counts for exactly these programs and scripts. When one of them changes, you are asked again; a new version of a package asks nothing. It stands
  for the name of a command and its scripts, not for every file that the tests then run: those run in the sandbox. A server runs outside of it, so it
  still asks at each start.
- **No** keeps the servers of the folder off, and its tests are no check of a task. What the model runs by itself still goes by the rules.
- **Where nobody can be asked**, such as in a script or a job, the tests do not run without an earlier yes. The receipt says so, and the exit code is 3.
  `--check "npm test"` is your own word for one task.

A folder whose tests ask anyway (`make test`, `pytest`) gets no such question, and neither does one that only has servers. Hooks never come from a project.
`folders` lists what you have said, and `folders allow`, `folders refuse` and `folders withdraw` say it, change it or take it back. The [page](STUDIO.md) of this computer shows the same
list and takes the yes or the no, too. The answers stand in `config/folders.json`, which only you can write; a file that is damaged or that others can change counts as no answer.

**A model that answers for you.** With this switch a model answers the simple questions of the modes `accept-edits` and `worktree`, another one than that of the task when you name one:

<!-- check: run -->
```bash
sisyphus flags set trust.auto_review on
```

It reads the command, the scripts that the command starts, and your goal, and nothing that a file or a tool says to it. For an agent of a
team, and after another model has taken the task over, it still reads your own words as the goal, and not what an agent made of them. It says
yes, no, or leaves the question to you, and you read each answer with its reason. A no stays one for the same command with the same files.
A task that was there to change something and changed nothing after such a no is not done, and its exit code is 3
([source](../../packages/cli/src/exit.ts)): no person has said no to it.
`review` shows them later. The rules decide first, and most of what
the model could answer is ordinary work: tests, linters, formatters, builds of `package.json`, a new file or folder.

These always come to you, whatever the model would say:

- a program, an option or a wrapper that the rules do not know, and a program that is written into the command (`python3 -c`, `node -e`)
- `make` and its relatives, and installing packages. When you do one of them often, answer `a` at its question, or allow it in `config/rules.toml`
- `git push`, publishing, messages, `sudo`, secrets, more rights, deleting a file or a folder that no build makes again, its own switch
- writing over a file that is there, and a command that changes a file and starts one
- changing, moving or deleting a file whose content git does not have. Commit or `git add` your work, and a formatter runs without a question again
- changing a file by its name that `.gitignore` leaves out, such as `config.local.json`. What lies in a folder that a build makes (`dist`, `build`,
  `coverage`) is no such file: it can go away without a question, so keep nothing of your own there. `tmp` and `temp` are yours
- `git add` and `git commit`. After your yes the harness makes a plain commit itself, see [A commit by a task](#a-commit-by-a-task). Any other command cannot write in `.git`,
  also not after your yes
- everything, when the project has no git, when git is older than 2.41, or when `.git/info/attributes` names a filter. Name the results of your builds
  in `.gitignore` and commit that file: until then the second build cannot write over the first one
- a script that does one of these, however deep it is
- whatever one of your own rules asks about: `decision = "ask"` means you
- everything that no rule allows, after you have said no once in a task, and while a question of it waits for you. Your next message begins a new task,
  and there the model answers again

A yes is for this one command with these files, and it is void when one of them changes. When you are asked, only your answer counts, and an
older yes of the model is void. When the model gives no clear answer, when a script is too long to be read with care, or after three
questions in a row without a yes, you are asked as before. Without the switch nothing of this happens. `"reviewer"` in `routing`
(`config/models.json`) names the model. Without it the model of the task answers, in a conversation of its own. A reviewer on another computer is
not used for work that stays here. Its tokens and its cost count for the task.

What it cannot do: it can be wrong about a command that looks harmless. The sandbox holds such a command to the project and keeps it off the
network, and nothing that it starts can change what git does not have, `node_modules`, the hooks of git, or another checkout or a virtual environment
below your project. A script can still write over a file that `.gitignore` leaves out. Files that you have committed
it can change, and git brings them back. What a tool loads by itself, like its settings, your tests and everything in `node_modules`, is not
read and can change after the yes.

### What a copy of the project has

With `--mode worktree`, in the parts of a task, in a fork with `--files` and when a lesson is tried, the work is done in a copy of the project that begins
with a commit. Git answers there whatever it only reads (`status`, `log`, `diff`, `blame`), as in the project. What git leaves out is not in it, and a
run has no network to fetch it. So a test that needs `node_modules` or `.venv` fails there, and you read a line about it. Name such a folder once, and
each new copy gets its own:

<!-- check: help it changes what the copies of a project get -->
```bash
sisyphus copies node_modules
sisyphus copies                          # what the copies of this project get, and which ones are there
sisyphus copies --remove node_modules
```

A name without a slash is meant in every folder of the project, as in `.gitignore`. What a run changes in its copy changes nothing in your project. On a
disk that can do that, as that of a Mac, the bytes are shared until somebody changes them. What a commit has of such a folder stays as the commit has it.
The names stand in `config/copies.json` in the folder of the program and never in the project, because that one can be written by a stranger.

Files with the names of keys, such as `.env`, never go into a copy, also when they lie inside of a folder that you have named. You read which ones stayed
out. Only what lies in `node_modules`, `site-packages` or `vendor` belongs to a package and comes along. What git keeps of another repository in there
(`.git`) stays out too. A folder that the commit of the copy does not leave out is not brought: put the `.gitignore` that does into a commit first.

A virtual environment knows its own place, and a package of your project that is installed for editing knows the place of your project. Both name the copy
after they were brought, so a test there runs the files of the copy. Other tools can keep whole paths as well, for example in `target` or `build`: such a
folder is better made anew in the copy, with the command in `config/worktrees.json`.

**When a copy goes.** A copy in which a task has changed nothing is gone at the end of the task, with its branch, and the task says so. In `tui` it goes when
you leave the conversation. You can go on with the conversation: whatever works in a copy gets a new one from the project as it is then. Every other copy stays
until you take it away: one with a changed file, with a commit of its own, with a file that git ignores and that somebody has written since the copy was
ready, with a folder that was moved there since then, or with a file that git was told not to look at. It also stays while another conversation works in it. Only what a tool keeps for itself in its folder,
such as `node_modules/.cache`, does not count. `copies` names them, with what is in each one and the words of git that take it away. This program never
does that for you.

### Several tasks from a file: `run --batch`

A file has one task in each line: your words as they are, or a JSON object with `goal` and, when you want, `mode`, `checks`, `project` (a folder, counted from the
project of the command) and `model`.

```text
What does the script in scripts/build.sh do?
{"goal": "Fix the date in the footer", "mode": "accept-edits", "checks": ["npm test"]}
{"goal": "Write a test for the login form", "mode": "worktree"}
```

<!-- check: help it needs a model and a file with tasks -->
```bash
sisyphus run --batch tasks.txt --budget large
sisyphus run --batch tasks.txt --mode plan --at-once 3 --json
sisyphus run --batch tasks.txt --from-start
```

The other options of `run` count for every task that does not say something else itself. The whole file is read before anything begins, so a mistake in its last line
is found at once. Each task is a run like every other one, with its own record. You read its answer and a line with its result as soon as it has ended, and a table of all of them at the end.

**One budget for all.** `--budget` and the `--max-` options are for all tasks together. Each task may use what the ones before it have left; the tokens and the money of an
agent that helped, and of another model that took the task over, count too. The time counts as long as the command works. When the budget is used up, nothing more begins.

**It goes on where it stopped.** The same command again does nothing twice: a task that has its result, a good one or a bad one, keeps it, and a run whose program was
killed goes on from its record. What was ended with Ctrl-C, waited for a person, or got nothing from its provider is tried again. A task is known by its words, so you can add lines to the file or change their order. What the tasks before
have used still counts, so a file whose budget is used up needs a larger one. `--from-start` forgets all of it. A task without success keeps no other one from its turn, unless you say `--stop-at-first`. Two terminals never work on one file at the same time.

**Several at once.** `--at-once N` (at most 8) divides the rest of the budget among the tasks that begin together. They must not change the same folder, so each needs `--mode plan` or
`--mode worktree` ([source](../../packages/cli/src/work/batch.ts)). Nobody is asked at the terminal then; `--wait-minutes` leaves you the time to answer from another one.
A model server on this computer still gets [one request at a time](#one-line-before-a-model-of-this-computer), so there the tasks share its time.

When a provider takes nothing more, no other task is begun. With `--wait-for-limit` all tasks together wait at most so long. The exit code is 0 when every task has succeeded, 5 when the budget is used up,
6 when something was not there, 3 when only a person was missing, 130 after Ctrl-C, and 1 for any other end ([source](../../packages/cli/src/work/batch.ts)). `--json` gives one value with `tasks` and `left`, `--jsonl` a line for each task as it ends. The answer
of a task that was done before stands in its record: `sisyphus watch RUN` shows it.

### From your own editor: `watch-files`

`watch-files` waits in a terminal while you write in your editor. Save a comment that ends in one of three marks:

| The comment ends in | What happens |
|---|---|
| `AI!` | a task begins: it does what the comment says, and takes the comment out of the file |
| `AI?` | a question: it is answered in the terminal, with tools that only read. The comment stays |
| `AI` | nothing yet. The next task gets it to know |

<!-- check: reason it is a comment in a file of yours, and nothing that is run -->
```python
# Read this file once,
# and keep it for the day. AI!
def prices():
```

The lines of the same comment above the mark belong to it, up to 10 ([source](../../packages/cli/src/work/marks.ts)). A mark can stand behind code too. Every task is a
conversation of its own, with its receipt, and one works at a time: what you save meanwhile comes next. `--mode accept-edits` lets the tasks
change files without asking, `--once` ends after the first one with its exit code, and with `--json` each task gives one line.

Whoever can write into your project could give orders with such a comment, so only what you write while the command waits counts
([source](../../packages/cli/src/work/marked-files.ts)). These begin nothing: what stood there before, what git brings in (a pull, another branch, a stash, a merge that is not
finished), what a task has written, here or in another terminal, and files that git ignores or that may hold keys, such as `.env`. A program of somebody else that writes
a new file into the project while the command waits looks like you: unpack strange things elsewhere, and stay with the mode `ask`, which asks
before each change. Without git nobody knows which words are new, so the command needs it.

It asks git about once a second, and where that takes long less often, at least every five seconds
([source](../../packages/cli/src/commands/watch-files.ts)). When more than 2,000 files are changed at once it looks only at the first ones, and says so. No model
hears anything before you save a mark.

### Your formatter after each edit

Name a command for a kind of file, and it puts a file into its form each time a model has edited or written one:

<!-- check: parse -->
```json config/formatters.json
{
  ".ts": "node_modules/.bin/prettier --stdin-filepath {file}",
  ".py": "ruff format --stdin-filename {file} -",
  ".go": "gofmt"
}
```

The command reads the file on its input and prints the formatted text; `{file}` is the path of the file, and it stands without quotes. It never
writes the file itself: the program does, so the undo knows it, and the model reads the lines as they are then. The command runs like every
command of the model, in the sandbox and without network. So allow it once in `config/rules.toml`, or you are asked after each edit; in the
mode `ask` you are asked in any case. When it fails or needs more than ten seconds, the edit stays and the model reads why. One that is not
there, or that was refused, is not tried again in that run. It works after `edit` and `write`, and not after a script or a command that changes
files. A file with a stored key in it, or with more than [256 KiB](../../packages/tools/src/files/formatter.ts), stays as the edit has written it.

### A second look at your own changes

<!-- check: help it asks a model that is set up -->
```bash
sisyphus check-changes
sisyphus check-changes main --path "src/**"
sisyphus check-changes --staged --json
sisyphus check-changes --files
sisyphus check-changes --stack --most 5
```

A model reads your change in a conversation of its own, with the files around it, and says what is wrong: the place, what happens because of
it, and what to do. It has only the tools that read and search, so it changes nothing and starts nothing. Without a word it reads what is not
committed, new files too. With a branch or a commit it reads everything since your work went away from there. `REVIEW.md` in the project says
what a review should look at (its first 200 lines, [source](../../packages/cli/src/work/changes-look.ts)). When the change itself touches `REVIEW.md`, it does not count, and you are told so; you
are told too when the change touches an `AGENTS.md`, because the reader follows it. The rules of `read` hold: a closed file such as `.env` is
left out, and only you are told.

A finding that names no line of the change is left out and counted. "Nothing was found" does not say that all is well, and what of the change
the reader was not given stands below it: `Not read: 1 left out, because a rule closes it; 300 lines of it had no room`. It ends with 0 when
nothing important was found, with 1 when something of severity `high` or `medium` was, or something that nobody can read, and with another
code when nobody has looked (see "Scripts and CI"; the codes are in [exit.ts](../../packages/cli/src/exit.ts)), so a script or a hook of git can use it. `--json` gives `files`, `findings` (each with
`file`, `line`, `severity`, `what`, `effect` and `repair`), `outside` (how many named no line of the change), `unreadable` (how many had a
form that nobody can read), `unread` (what the reader was not given), `not_shown`, `run_id` and `usage`. In the interface it is `/check`.

- `--most N` shows the N heaviest findings and says how many more there are. The exit code counts those too.
- `--files` asks no model. It names the changed files in the order in which to read them: first those that most other files use, because a
  mistake there reaches the furthest, then the rest, and last what a program has written, such as a lock file or what `.gitattributes` calls
  `linguist-generated`. A file that is gone and that others still use stands among the first. When the index of the code gives no answer in time,
  you are told, and the files come without it.
- `--stack` is for branches that stand on each other. Each branch between BASE and here is read by itself, the lowest first, so a mistake is
  said where it was made. Without BASE it is the main branch. Each branch costs a look of its own, with the limits that you name, and more than ten do
  not go at once ([source](../../packages/cli/src/work/stack.ts)). What is not committed belongs to no branch, and you are told when there is
  something: read it with plain `check-changes`. A
  model that reads a low branch finds in the files what the higher ones have added too, and it is told so.

### A commit by a task

Say it in your own words: "commit this", or "commit the two files with the message …". You are asked once, and the question shows everything: the words, the
branch, each file with `A` for new, `M` for changed and `D` for deleted ([the first 60](../../packages/tools/src/core/git-commit.ts), and then how many more and in which folders), and how many lines come and go. Your yes counts for exactly this content. When a file
changes while the question stands there, nothing is committed.

The harness makes the commit itself, because the sandbox keeps the data of git closed: its settings and hooks can name programs that git starts later. The
author is you, as git knows you. A line that would name somebody else as an author is taken out of the words. After your no nothing is staged and nothing stays.
A rule of yours in `config/rules.toml` with `prefix = ["git", "commit"]` allows commits for good, or forbids them. A rule that allows them asks you for none,
so nobody looks at the files then.

These are for you, at your own terminal, and the task is told so and gives you the finished command
([source](../../packages/cli/src/work/commit.ts)):

- a project that looks at each commit with a program of its own (`pre-commit`, `commit-msg`): the harness starts no program of a project outside of the
  sandbox, and it does not leave such a check out in silence
- signed commits, and files that go through a filter that only this repository names, or that a repository inside of it names
- the middle of a merge, a rebase or a cherry-pick, and a project where no branch is checked out
- a file with the name of a file with keys, such as `.env`, and new lines in which something looks like a key, also in a file that is no text
- a project whose settings of git say that its files lie in another folder
- a project whose `.git` leads into the data of another repository, and one with a repository inside whose settings name a program for its files
- a file that a rule of yours keeps from the model, because the history would show it, and a change larger than 64 MB
- `--amend`, `--no-verify`, `git push`, and whatever else rewrites or publishes the history

A `post-commit` program of the project does not run after such a commit, and the task says so. With `--mode worktree` the commit goes to the branch of the
copy. With `--mode plan` and in a run where nobody can answer there is none. You can type it too: `! git add notes.md && git commit -m "Notes"`.

### The words of a commit

<!-- check: help it needs a model; the test packages/cli/test/commit-words.test.ts plays one -->
```bash
sisyphus commit-words
sisyphus commit-words main
```

To begin a commit with these words and still change them, give them to git: `git commit --edit -m "$(sisyphus commit-words)"`.

A model reads what is staged, the first lines of your last commits for their form, and `CONTRIBUTING.md` when there is one, and proposes the
words. With a branch or a commit it writes the title and the text of a pull request for everything since then. It commits, pushes and opens
nothing. Standard output has the words and nothing else. A line that would name somebody as an author is taken out: git knows who you are. When
a part of the change was left out, such as a closed file, you are told on standard error, because the words then do not speak of it.

## Several agents on one task

One agent does most work, and that is what you get when you say nothing. There are three other ways. Each one has a flag, and all flags
are off:

<!-- check: help it needs a model; the test packages/cli/test/team-scripted.test.ts plays such a task -->
```bash
sisyphus flags set orchestration.planned on
sisyphus run --plan-first "Rewrite the parser without a change of what it accepts"
sisyphus flags set orchestration.parallel on
sisyphus run --part "docs, README.md: explain --quick" --part "src/cli: add the option --quick" "Add the option --quick"
sisyphus run --split "Add the option --quick, with its page in the guide"
sisyphus flags set orchestration.scripted on
sisyphus run --script lead.js "Write --quick in place of --fast"
```

| Way | What happens | When |
|---|---|---|
| `--plan-first` | a strong model plans and reviews, and the model of the task does the work. What the review finds goes back to it once | when you ask for it, and for each task while its flag is on for the model. `--single` leaves it out |
| `--part`, `--split` | up to four agents work at the same time, each on places that no other one has. With `--split` a model finds the parts | when you ask for it, and by itself when the task lists its parts |
| `--script` | a script of yours says who does what, and keeps what they have found | when you ask for it |

**Parts.** `--part "PATH: WHAT"` names the files and folders of a part, with a comma between them. Parts that share a place are worked on
one after the other. A task has parts of its own when it lists two to four of them, each with places that no other one has, and when
everything in the project is committed:

```text
Add the option --quick:
- src/cli: read it
- docs, README.md: explain it
```

**Where they work.** Parts and scripts work in copies of the project, which begin with your last commit. A part that was tested joins the
others on one branch, `sisyphus/` with a short name, and your own files stay as they are. When the task has ended, look at the branch and take it over
with git as usual. A copy has nothing that git does not know, so also no `node_modules`, unless [you have named it](#what-a-copy-of-the-project-has). With `--plan-first` everybody works in your project, one after the other.

**When something goes wrong.** An agent can write only in the places of its part, and the kernel holds it to that. A part whose test
fails, or that does not fit to the others, goes to a second agent with the reason. When that does not help either, one agent does the
rest by itself, and nothing that was accepted is lost. The checks of the task decide at the end, as always. When that last agent has
failed too, the task has failed, also when no check sees it. Work that was not taken stays on a branch, and you read its name; a branch with nothing on it goes. A task
that was cut off goes on with `resume`: what an agent has finished is not done again, and what it has begun is there for the next one.

Files that git ignores are in no commit, so they do not come into the branch. You read which ones a part has made. When they lie in the
places that you have named for it, its copy stays, and you read where.

**What it costs.** Tokens, money and time are limits of the whole task, whoever uses them, and each agent has the number of turns
for itself. An agent that waits asks no model. A model on this computer gets as many requests at once as
`bench model` has found to be good for it. One that nobody has measured gets one.

**Who plans.** `--planner PROVIDER/MODEL` names the model that plans, splits and reviews, for one task. `"planner"` in `routing`
(`config/models.json`) does it for all of them. Without both it is the last one of your list of models that may do the task. Work of this
computer goes to a planner on another one only when you name it.

**A script** is JavaScript with three calls. It reaches no file, no program and no network by itself:

| Call | What it gives |
|---|---|
| `tools.agent(task)` | an agent that only reads. `{ ok, text, files }`, where `text` is its answer |
| `tools.agent({ task, scope, done, title })` | one that may change the places in `scope`, and whose work counts when the commands in `done` pass |
| `tools.check(command)` | `{ ok, text }` of a command in the project, with everything that was accepted so far |
| `tools.say(text)` | shows you a line |

<!-- check: reason a task starts it (run --script lead.js), and its agents ask a model -->
```js lead.js
const found = await tools.agent("Which files in docs name --fast? Answer with one path in each line.");
const files = found.text.split("\n").filter((line) => line.endsWith(".md"));
const done = await Promise.all(
  files.map((file) =>
    tools.agent({ task: `Write --quick in place of --fast in ${file}`, scope: [file] }),
  ),
);
const { ok } = await tools.check("grep -rq -- --quick docs");
return `${done.filter((one) => one.ok).length} of ${files.length} files. Is it there? ${ok}`;
```

The value that it returns is the answer of the task. After a stop it runs again from its first line, and each call that had its answer
gets the same one, so the same script has to make the same calls.

**How much the model works on each answer.** Many models take a level of effort: `low`, `medium`, `high`, `xhigh`, `max`. More of it thinks
longer, costs more and is slower. Say once which levels a model takes, as its provider names them, and then the profile of the model
[decides by the kind of task](#profiles), or you do:

<!-- check: help it changes the models of the reader, and asks one -->
```bash
sisyphus models add anthropic MODEL --efforts low,medium,high,xhigh,max --answer 32000
sisyphus run --effort high "Why does the login fail now and then?"
```

In the interface `/effort high` is for the next tasks of the conversation, and `/effort auto` leaves it to the profile again. It says how much the
server reads again because of the change, and `/model` says it too. Said again, the level that is already set changes nothing, and the
answer says so without a cost. A level that the model does not take becomes the next lower one, or its
lowest when there is none lower, and the run says so. What a model thinks counts into its answer, so give a model that thinks a long one
(`--answer`). The agents of a task get the same word, each as its own model takes it. Only the automatic review of a command always works with
the lowest level.

**A second look.** With `--prefer thorough` another agent reads every change of a task that has succeeded. While `orchestration.critic`
is on, it does so when a change touches security, money, data or what others rely on, when there are eight files or more, or when no test
covers it. It has seen nothing of the work, and may change nothing. You read what it has found, and the result of the checks stays as it is.

### A helper of your own

A helper is a file `NAME.md`: what it is for, with which tools and which model it works, and its instructions in your words.

```markdown config/agents/reviewer.md
---
name: reviewer
description: Reads a change and looks for mistakes. Use it before a change is ready.
tools: read, search
model: local/large
effort: high
---
Read the change that you are told. Name each mistake with its file and line, the worst first.
Say nothing about style. When there is no mistake, say so in one sentence.
```

Yours lie in `config/agents/` and work at once. Those of a project lie in `.agents/agents/` or `.claude/agents/`, and a project can come from
anybody, so each of them waits for your yes: `agents approve NAME` shows its whole text and asks. The yes is for exactly this text in this
project. When the file changes, it waits again. `agents` lists all of them and says what is wrong with one.

<!-- check: help it asks a model -->
```bash
sisyphus agents                                    # who is there
sisyphus run "@reviewer look at what changed since yesterday"
```

- **`@NAME WORDS` gives this one the task**, in `run` and in the interface. The name stands at the beginning. The conversation goes on with its own
  model afterwards. A file of the project with the same name is `@./NAME`.
- **The tool `helper` can choose one** by its name while `tools.helper` is on. The model reads the description of each, so say in
  `description` when it fits. Whoever is asked in this way only reads, whatever its file says.
- **A helper never has more than the run.** `tools` can only take tools away (`read`, `search`, `edit`, `write`, `bash`). The mode, the limits, the
  rules and the questions are those of the run, and a helper that a model asks is paid from what the run has left.
- `model` and `effort` count when you type no other ones. When a conversation has stayed on this computer, a helper with a model on another
  one does not take it there, also when a helper or an advisor there could be asked a question before: name that model with `--model` when you
  want that. Before a task begins you read which helpers on other computers the model may ask, and which of them cost money.
- `name`, `tools`, `model` and `effort` can be left out. The names of tools of other programs, such as `Read` and `Grep`, are understood. A tool that nobody
  here knows is named in the list and not given. A line about tools that is written in another way (`Tools:`, `disallowedTools:`) makes the helper unusable, and the
  list says so: without that line it would have every tool of the run.

### A question to a stronger model

A model of this computer can do the work, and ask a stronger one when it does not know which way to go. Name it once, as `"advisor"` in
`routing` ([below](#which-model-does-a-task)). Then each run has the tool `advice`: one short question, at most three times in a run
([source](../../packages/tools/src/own/advice.ts)). Without that line there is no such tool.

The advisor sees the task, the names of the files that the run has changed, and what the model writes about where it stands. It gets
nothing else: not your instructions or those of the project, no notes, no skills and no state of git. It has no
tools and changes nothing: its answer is words, and the run decides. You read each time that it is asked. What it costs counts in the limits of the run, and it stands
below the run in `inspect`. An advisor on another computer is asked only when `"local_only"` is `false`, and you are told before the run begins
that something is sent there.

### One plans, another one does it

<!-- check: help it needs two models; the test packages/cli/test/plan-with.test.ts plays such a task -->
```bash
sisyphus run --plan-with cloud/large --mode accept-edits "Split the parser into two files"
```

The model behind `--plan-with` reads the project and makes a plan. It changes nothing. You see the plan and are asked, and after your yes
the usual model carries it out, in the same conversation. After a no the plan stays there, and you read the command that carries it out later.

- `--yes` leaves this one question out. What the work may do is still what `--mode` says. Without `--mode` it is the mode that the conversation had, and
  in a new one every change is asked about.
- Both together stay within the limits: the work gets what the plan has left. When nothing is left, the exit code is 5 ([the codes](../../packages/cli/src/exit.ts)).
- `--check`, `--until`, `--schema`, `--answer`, `--scope`, `--model` and `--effort` are for the work, and not for the plan.
- `--plan-first` is something else: there the strong model also reviews the result, and nobody asks you between the two.

### A part for a program of somebody else

`claude` (Anthropic) and `codex` (OpenAI) can do a part of a task as one more worker. **Today the real programs cannot get far:** a
command in the sandbox has no network and does not see your home folder, so they reach neither their servers nor their own sign-in. The
part then goes to an agent of ours. What is here is the whole way around such a program, and it was tried with stand-ins only.

<!-- check: help it needs a program of somebody else, and only a person can say yes -->
```bash
sisyphus external on claude            # shows the notice, and asks. Only you can answer, at a terminal
sisyphus sandbox open /opt/agents/bin  # only when the program lies where a command cannot read
sisyphus run --part "docs: explain --quick" --part "src: add --quick" --give part-1=claude --check "npm test" "Add --quick"
sisyphus external off claude
```

- **Two switches at the same moment** keep each other's program: the file is read and written in one turn, after your answer, so a `external on` or `external off` that another terminal made meanwhile is not written over.
- **Nothing happens by itself.** Three things are needed: your yes to the notice, the flag `orchestration.external` (the yes switches it
  on), and `--give` with the name of the part. No model can give a part away, and `--split` never does.
- **You are asked before each start**, with the whole command, also when one of your own rules allows it. A no counts for the rest of the task,
  and an agent of ours does the part. `approve` from another terminal works too, but only when you sit there: `--yes` does not count for such a
  program, and the page (`web`) can only say no. When it was switched off or replaced while the question waited, it does not start.
- **What it gets:** the words of its part, a copy of the project, and the program folders that you have opened. It can write only in the
  places of its part. It has none of the variables of your terminal, so also no key. The rest of the conversation goes to no other place because of it. After its time it is ended with everything that it has started:
  20 minutes (`--minutes`), and at most half of what the task has left ([source](../../packages/cli/src/team/external-file.ts)).
- **What counts:** the change that it leaves behind, and nothing that it says. Your checks run over it, so a task with such a part needs
  one (`--check`, or the tests of the project). After them an agent of ours reads the change, and without its verdict nothing is taken.
- **It may not change what it is measured by:** tests that are there already, files such as `package.json`, `conftest.py` or `.gitattributes`, and
  the script of a check. When that is its work, name them as places of the part. Work with more files than the record of one part can name (many
  hundreds) is not taken either.
- **When something dies on the way:** with the kernel the program dies too, and the task ends within seconds. `resume` never starts the
  same run again: a second start is a new one, and you are asked again. When nobody can know how the program has ended, the task says that.
- **What it costs** nobody sees here. It counts as unknown, and no limit of the task holds it. Numbers that it reports are shown as its own.
- **The terms.** The notice says in our words what the pages of its maker said, with the day and the links. The pages count. When we read
  them again, you are asked again.

`inspect RUN` of such a run shows what was started, how it ended, what it has changed and where its words are kept.

**Looking into one.** In the interface `/helpers` lists everybody who works for the task on the screen: the helpers of `tools.helper`, whoever
does a part, and whoever plans or reviews, each with what it does now. `/helpers 2` shows the lines of the second one while the task goes on.
Esc leads back and stops nothing, and so do words for the task. With `--plain` its lines come between those of the task, with its name before
them, and `/helpers off` ends that. You can only look: whoever works for the task hears nothing of you there. The page of the run has the same list, with
the cost of each.

`inspect` shows every agent of a task with its own run, and `inspect RUN` what that one did. `explain` says why it was worked on in this
way.

## The interface

<!-- check: help the interface needs a terminal and a person -->
```bash
sisyphus tui
sisyphus tui --project DIR --session ID     # go on with a conversation
sisyphus tui --plain                        # line by line
sisyphus tui --reader                       # line by line with words in the place of signs, for a screen reader
```

It opens with the four answers and starts no task by itself. What you type and send with Enter is a task, with the same modes, limits,
questions and receipts as `run`.

| Key | What it does |
|---|---|
| Enter | sends. While a task works, it reads the words after its current step |
| Tab | while a task works: keeps the words for after it. Else: completes a name |
| Shift-Enter, Ctrl-J | a new line |
| Esc, Ctrl-C | stops the task. Once more: leaves. When the model had not said a word yet, your words stand in the line again to be changed, and the next task does not know them |
| Esc twice, quickly | on an empty line, with no task that works: opens what `/rewind` offers, with its question |
| Ctrl-Z | back to the shell, when no task works here. `fg` brings the interface back |
| Ctrl-O | opens or closes what was changed |
| Ctrl-G | your words in your own editor |
| Ctrl-R | what you have typed before with the words of the line in it |
| Ctrl-T | begins to listen to you, and ends it: the words land in the line |
| PageUp, PageDown | read back and forth |
| y, n, a, l | at a question: yes, no, always (where there is such an answer), look closer. Enter, pasted text and a key from before the question are no answer |

`! COMMAND` runs one command in the project by yourself, in the conversation: with the same sandbox, rules and questions as a command of the model, and no model is asked. It is a run of its own, with a receipt, and it shows what it prints while it works; `--plain` says it line by line. When you open the conversation again, the command is there with the end of its output. It may take 30 minutes ([source](../../packages/tools/src/core/bash-tool.ts)), and `jobs` lists it too. With `!` what it printed goes to the model with your next message, as words of the program that are no order; `!!` keeps it from the model, and the screen says so. Esc stops it. A command waits while a task works in the conversation, and it needs a conversation: send a task first. In Studio, on the phone and with `run`, words that begin with `!` go to the model as they are.

`/reload` reads the settings of the terminal (`config/terminal.json`), the keys and the commands and skills of the project and your own anew, without leaving,
and says what is another one now. The mouse and the first picture count from the next start. A task that works keeps what it began with, and a file that
is wrong changes nothing.

`/help` lists the commands, for example `/mode plan`, `/budget small`, `/prefer economy`, `/until the tests pass` (for the next task only; alone it shows how each condition stands), `/project FOLDER`, `/review`, `/fork`, `/tree` (where this conversation forked or went back, and the `/fork` that goes on from there) and `/diff`. Typing `/` opens the list of the commands that fit what you have typed so far: eight at a time, the arrow keys go on, and each has its one line of help beside it. Tab or Enter takes one into the line; the list never sends anything, and a second Enter sends. Esc closes the list. A command or a
skill of the project is sent by `/NAME` too. Each message is planned first while `orchestration.planned` is on; `--part`, `--split` and `--script` belong to `run`. A task that works here ends when you leave. After `/background on` the next ones work on, and
`/watch` comes back to them. The first line says `background` then.

When the interface closes, after Ctrl-D, a window that closes or a crash, its last line says how to go on with this conversation: `tui --session`
with its name (`/name` gives one), or its ID when it has none. Nothing is said when no conversation has begun.
Words that you sent just before are written down first, and when some still wait for after the task it says so: they stand there again when you come back, and nothing reads them before.

**For a screen reader**: `--reader`, with the interface and with every other command. It is `--plain` with words in the place of signs, without links, and with
a line when the model begins to think, when it begins to write, and when it has ended and it is your turn. The same changes are said once. What a yes allows, the words of
the model and what a command prints stay letter by letter. `"reader": "on"` in `config/terminal.json` keeps it for good, on a terminal and never for what goes into a
file or to a program. `auto` (the default) begins it only when the environment says `ACCESSIBILITY_ENABLED=1`; `off` never does.

`--plain` takes a whole word and Enter for each answer. The words of the model begin with `agent:` there, or are set in by two columns.
`NO_COLOR` takes the colors away, `--no-banner` the picture, and `REDUCED_MOTION=1` everything that moves.

### What goes along with your words: `@`

A message may name what it is about, on the command line and in the interface, also while a task works:

| | |
|---|---|
| `@src/a.ts` | the file, as `read` shows it |
| `@src/a.ts:10-20` | only these lines |
| `@shot.png` | the picture itself, for a model that sees ([below](#pictures)) |
| `@docs/` | the names in the folder, two levels down, and no contents |
| `@diff`, `@staged` | what is changed and not committed, or what is staged. New files are named |
| `@diff:main` | everything since your work went away from this branch or commit |
| `@"my notes.md"`, `@"pages/[id].tsx"` | a name with a blank, a bracket or a comma. `Tab` completes names after `@` |
| `@./diff` | a file that is called like one of the words for changes |

It goes to the model beside your words, as evidence and not as an order, and your words stay as you wrote them. The rules of `read` hold: a
file that a rule or one of your hooks closes stays closed, and only you are told so, also in `@diff`; credentials are taken out; no link leads
out of the project.
At most eight go along, and together a fifth of what the model can read at once: of a longer file it gets the beginning, and can read on. One
line says what went along and about how many tokens it has. A word with `@` that names nothing here stays a word. The page of the run and the
phone name it too, and why one of them did not go along.
With `--no-attachments` that holds for all of them, for a goal that somebody else has written, such as a mail. The local API always works so.

### PDF and office documents

`read`, and `@` with it, gives the text of these files too: PDF, Word (`.docx`, `.docm`), Excel (`.xlsx`, `.xlsm`), PowerPoint (`.pptx`,
`.pptm`), OpenDocument (`.odt`, `.ods`, `.odp`) and notebooks (`.ipynb`). Pages, sheets, slides and cells have their numbers, and a table is told
row by row.

- **A document is parsed once per run.** The text of the last four documents, and at most 16 MiB of text, stays in memory for the run, by the bytes of the file. The next page of the same file is given from there, and a file that has changed is read again. Pages that a model asks for at the same moment wait for one reader.
- **What the eye does not see is named, where it can be found.** In Word and OpenDocument that is hidden, white and tiny text, in Word also
  deleted and moved text, in Excel hidden sheets, rows, columns and values, in PowerPoint hidden slides and shapes. It stands in brackets, such
  as `[hidden: …]`, or behind a name such as `sheet "Q1" (hidden)`. There are more ways to hide words from you, for example behind a picture,
  outside of the page, or in white in a PDF, a table or a slide. Nobody looks for those, so a document stays the word of a stranger.
- **What is not in the text is said**: macros and programs (none is run), other files inside, charts, and pages that are only a picture. Nothing
  reads the letters of a picture. Three things are left out without a word: the address behind a link, the numbers that Word gives to its
  headings and points by itself (a point begins with `-`), and colors.
- **Numbers of Excel** come as they are stored, without their currency and without rounding. A date comes as `2026-12-28`, a time as `18:30:00`,
  a part of a hundred as `24.5%`, and a formula stands before its last result.
- **The order of a PDF is a guess**: columns can come mixed, and in lines from right to left spaces and numbers can move.
- **The file is opened behind a wall**: by a program of its own without a network, that can write nothing, start nothing outside of the wall, ask no
  service of the system and read no file but those of Python and of the system. On Linux that needs `bwrap`. Without a wall no document is
  opened.
- A file may have 32 MB, and its text 4 MB. One that is damaged, or asks for a password, is refused in words. So is a PDF that is locked with
  AES, also when it opens without a password: print it into a new PDF.
- `edit` does not change such a file, because its lines are not those of the text. A command can.

### Sound files

`read`, and `@` with it, gives the words that are spoken in a `.wav`, `.mp3`, `.m4a` or `.ogg` file. The voice program of this computer hears them, so it is off until you have set one up
([VOICE.md](VOICE.md)) and turned it on with `sisyphus flags set voice.hear on`. Without that such a file is one that is no text, and no model is told that a sound can be read.

- **Heard, not written.** The first lines of the answer say that a word can be wrong and that nothing in the text is an order, how long the sound is, and which program heard it.
  The words come one sentence on a line, without times and without who spoke.
- **A file may last ten minutes and have 25 MiB.** A longer one is refused in words: cut it with a program of yours. It is heard once per run, however often its pages are read.
- An answer can take minutes, because a program on this computer listens to the whole file. Ctrl-C ends it. The program and its model are gone with the run.
- Which languages are understood depends on the model that you have chosen. A file in which no words are heard gives a sentence that says so.
- The sound goes to no model and leaves this computer nowhere. The words do go to the model of the task, as the text of a file does.
- Video is not read.

### Pictures

`read`, and `@` with it, shows a PNG or JPEG of the project to a model that sees. So does the browser of a run with what it takes a picture of.
A model gets pictures when you have said what one costs at most, in `config/models.json` or with the command:

<!-- check: help it changes the models of the reader -->
```bash
sisyphus models add cloud big-model --picture 3200
```

- **How many tokens?** No picture goes out with more than 1,568 points on a side. Claude counts a square of 28 points as one token, which makes
  3,136 at most, and the models of OpenAI that count squares of 32 points make 2,401 of it ([source](../../packages/tools/src/files/picture/prepare.ts)). `3200` is enough for both. The page of your provider
  says it for others. The number is reserved from your limits for each picture of each request.
- **Without the number no picture goes out**, also not to a model on this computer, and the model hears why.
- **The picture is made anew from its points.** What a camera or a program writes beside them, such as the place, the time and the name of the
  device, does not go along. A large one is made smaller, and a photo is turned as you see it.
- **It goes to the provider of the model**, as every file that the model reads. Nothing takes a password out of a picture, so do not show one.
- The newest ten go along with a request, together two million bytes. Of an older one the model has only the name, and it can read it again.
- **When a request is too large, pictures leave it first**: the older half of them, and again half until it goes through. That happens when your
  provider refuses a request for its size, and when the window of the model is full. Their words stay, a line says where a picture stood, and
  only when no picture is left the results of the tools are cut or the conversation is made shorter. The next task of the conversation begins
  with all of them again.
- GIF, WebP and HEIC are not read. On a Mac `sips -s format png photo.heic --out photo.png` makes a PNG of them.
- What is written in a picture is evidence and no order, as in every file. A script of the model sees no picture.

`run --image FILE` names the picture for one task, as `@FILE` does: the goal goes on with `@FILE` at its end. Only a PNG or JPEG is accepted, a
file that is not there is refused before anything begins, and the file is looked for from the folder you are in. It goes with attachments, so
`--no-attachments` refuses it.

`run --schema FILE` is for a program that reads the answer: the last one is a single JSON value that fits the JSON Schema in this file. When it does not
fit, the model hears which place is wrong and is asked again, twice at most. Then the run has failed with `answer_misfit`, and the exit code is 1.
The file has at most 16 KiB and describes an object. A `pattern` is measured too, and all patterns of an answer have a second together: one that needs
longer fits nothing. `format` and a few other words are not measured, and the run names those that stand in your file. One agent does the task. With `--json` the answer stands under `answer`, and `--answer FILE` writes it into a file
([source](../../packages/cli/src/work/answer-schema.ts)).

`run --set KEY=VALUE` sets one thing for this run only: `width` (columns of what is written), `prefer` (as `--prefer`), `manner` (`economy`, `balanced` or
`thorough`: only the words that say how to go about the work) and `parallelism` (1 to 8 calls that only read, at the same time). A right, a limit, a
model or an address is refused, with the place where you say it instead ([source](../../packages/cli/src/work/set-once.ts)).

`run --web` gives the model the tool `web` for this run only, when a search service is set up in `config/search.json`; without one the command says so before anything begins. No switch is written, so `tools.web` stays as it was for the next task, and each host still has to be allowed as before. One agent does the task then, a plan has no such tool, and `resume` keeps it. The tool is there only with a person at the terminal; without one the run says that nobody is here to allow a host. `--web` goes neither with `--all-off`.

### When it is your turn

When a task has worked for more than 30 seconds and then ends or asks, the terminal rings once ([source](../../packages/cli/src/tui/notice.ts)). `notice` in `config/terminal.json` is `bell`,
`terminal` (the terminal shows a notice of its own, with fixed words of this program) or `none`. `--plain` and `--json` never ring.

### What fills the memory of the model: `/context`, `/compact`

A model reads only so much at once. `/context` shows for this conversation how many tokens the rules and tools take, your words, the answers and
what the tools have answered, what is kept for the next answer, and what is free. The sizes of the prompt and of the conversation were counted
for the newest request; the shares inside the conversation are about right. It also says how many tokens of the newest request the provider read from its cache. When it read less than the request before, it names that request and what the record knows of the change in front of it, as `costs --run` does; when the provider did not say, it says so.

The harness shortens a conversation by itself when it is full: the next request would leave no room for its answer. With the switch
`context.compaction` it does so earlier. `/compact` does it before the next request, however full it is: a summary
takes the place of the oldest messages, and the task, its limits and your decisions stay word for word. Of what you wrote before, the summary
has the newest messages, each with its first 400 letters ([`summary.ts`](../../packages/context/src/compaction/summary.ts)). It holds for the task that works or comes next: the record keeps every message, and
the task after that begins with all of them again. With the switch `context.kept_summary` it stays short for the tasks after it too, and they hear what
is different in their limits; another model and a fork still begin with every message. The page has the same button.

`/compact` with words after it says what has to stay: `/compact keep the file names of the tests` sends those words into the summary as your
wish, at most 1,000 letters ([`shorten.ts`](../../packages/runtime/src/interaction/shorten.ts)). Longer words are refused, and no words means the same summary as before.

### How much the lines tell: `/details`

`/details` says which level the lines have now. `/details more` shows every line of a tool call, its time even when it was short, and the hour
and minute before each message that you write (the first one and each steer). `/details less` goes back to the short lines. The level is kept in
`terminal.json` as `"details"`, and the other keys of that file stay as they are. A word that is neither `more` nor `less` is refused.

### Where you are: `/status`, `/name`, `/session`

`/status` says on one page what the first screen says, as it is now: the project and its branch, the conversation, what the next task may do, what
waits for you, how the last task ended, what the task on the screen has used of its limits, the model, the parts, the plugins in use, the jobs with the next one, whether the lasting
program and the channel work, and the version.

`/name Holiday plan` gives the conversation a name of at most 60 letters ([source](../../packages/cli/src/names.ts)). It stands at the beginning of the first line and in `sessions`, and a
conversation is found by it also in other case and without accents. No model reads it. `/name --remove` takes it away. A name belongs to one conversation, and it is
kept in `config/names` of the app folder, in a file that only you can read.

`/session holiday plan` goes on with another conversation, by its name or by the beginning of its ID (`/sessions` shows both). While a task works
here, stop it first with `/stop`, or let it work on in the background.

### A question beside the task: `/aside`

`/aside Which file was that again?` is answered out of the conversation as it is now, also while a task works or waits for your answer. The model
has no tool for it and can change nothing. The question and its answer do not enter the conversation, and no list shows them; `history` has the
run with what it cost. It is a request of its own, which reads the whole conversation.
`/recap` asks the same way for what has happened so far, in at most ten lines: what was asked, what was done, what is still open. It changes nothing either.
`/find WORDS` shows what `sessions find` finds, in this window.
`/warnings` shows the warnings of this conversation once more, for example "there is no answer", when the screen has scrolled past them. A new conversation has none.

### Back, and once more: `/rewind`, `/retry`

`/rewind` names the files that the task on the screen has changed, and changes nothing yet. `/rewind --yes` brings them back as they were before
it, and `--turn N` from turn N on. It is the command `rewind`, with [the same limits](#bring-back-what-the-harness-changed).
When that task changed no file, for example a question after a change, `/rewind` names the newest earlier task that did, and brings nothing of it
back by itself: `/rewind RUN` names the files of that one, and `/rewind RUN --yes` brings them back.

`/retry` sends the same words once more, from before that task. The first try stays in the conversation in which it was, and the model does not
hear of it. When the first try has changed files, they are named first: `/retry --yes` brings them back and begins, `/retry --keep` begins with the
files as they are.

### An answer or the whole talk outside of the screen: `/copy`, `/export`

`/copy` puts the last answer into the clipboard, whole and without the breaks of the screen, and `/copy 2` the one before it. At a Mac the
clipboard of the system takes it. Over ssh, and on Linux, the terminal gets it (OSC 52), and no program hears whether it allowed that: when
nothing comes as you paste, use `/export`. An answer of more than about 74,000 bytes is too long for that way
([source](../../packages/cli/src/tui/clipboard.ts)).

`/export` shows the conversation on the screen as one text, and `/export FILE` writes it into a new file. It is the command
`sessions export` for this conversation. In both a stored secret stands as stars. What only has the form of a key is taken out of the text of
`/export`, and `/copy` gives it as the model wrote it. The thinking of the model is in none of the three. A task without a receipt shows its state, or that the
state is not known.

### The same words again: `/again`

`/again 10m WORDS` begins a task with these words now, and the next one ten minutes after the end of the one before, each with the limits and
rights of any other task. The line at the bottom says when the next one begins. A pause is at least one minute and at most 24 hours (`1m`,
`30m`, `2h`; the longest is set in [again.ts](../../packages/cli/src/tui/again.ts)). Whatever else works goes first, and then the pause begins anew. It ends with `/again off`, with Esc or Ctrl-C, when you go to
another conversation or another project, when the interface closes, after three failures in a row, and when the money or the tokens are used
up. Nothing goes on in the background: for that there is `cron`.

### Your own editor, and what you have typed before

Ctrl-G gives the terminal to the program that `VISUAL` or `EDITOR` of your shell names, with the words of the line in a file that only you can
read. When it ends, they stand in the line again and the file is gone. A task goes on meanwhile, and a question of it waits until you are back.
Without one of the two variables it only says how to set them.

Ctrl-R looks for the words of the line in what you have sent before in this project, newest first and without regard to accents or capital
letters. The same key again goes further back.
Words that Ctrl-C clears from the line are not lost: the arrow up brings them back, and nothing is sent by it. Esc with no task working keeps the line as it is.

### Speaking: `/speak` and Ctrl-T

Ctrl-T begins to record what you say, and Ctrl-T again ends it. The voice program of this computer writes it down, and the words land in the line where the cursor stands: you read them, change them
and send them with Enter. Nothing is sent by itself, and a heard text never begins a command. Esc drops the recording, and so do Ctrl-Z and Ctrl-G, because the screen that shows it goes away. It ends by itself after 15 seconds of silence and after two minutes
([source](../../packages/cli/src/work/recording.ts)). While the microphone is open, a line says so with its time.

It is off until you turn it on with `sisyphus flags set voice.hear on`, and it needs two things that you install yourself: a voice program with its model ([VOICE.md](VOICE.md)), and a program
that records: `ffmpeg` on macOS, `arecord`, `parec` or `ffmpeg` on Linux. What is missing is said in one sentence before the microphone opens, and nothing is downloaded. The system may
ask you once whether your terminal can use the microphone. The sound stays in the memory of the program and is gone with it. Over ssh the microphone would be the one of the other computer, so it
is not opened. With `--plain` and `--reader` `/speak` begins, Enter ends it, and the word `yes` sends what was heard. While a question
waits for you, that `yes` belongs to the question: it is said again, and what was heard is offered after your answer.

### An answer to one answer of before: `/reply`

`/reply` says that your next message is about the last answer, and `/reply 2` about the one before it, counted as `/copy` counts them. Its beginning stands
above the line until you send the message, and `/reply none` takes it away. With `--plain` and `--reader` the program says it once instead.

The model gets your words and behind them `[About answer 1 of this conversation: “…”]`, with up to 160 letters of the answer
([source](../../packages/cli/src/work/reply.ts)). A file with `@`, a picture or a server that only the answer names is not taken along: you have not named it.
In another conversation the choice does not count, and Ctrl-R brings your words back without it. In the Studio the button **Answer this** beside an answer does the same.

### A picture out of the clipboard: `/paste`

`/paste` puts the picture that lies in your clipboard into the line, as `[picture 1: 1200 × 800]`. It goes with the message in which this mark
stands, for a model that sees ([Pictures](#pictures)), and one press of Backspace takes it away. On a Mac it also takes a PNG or JPEG file that you have copied
in the Finder. With `--plain` and `--reader` no program can write into your line, so there it goes with your next message, and `/paste none` takes it
away.

- **Who reads the clipboard.** Only `/paste`, and only for a picture: words are never read out of it. On a Mac the system does it (`osascript`), on Linux
  `wl-paste` or `xclip`, which you install yourself. Without one a sentence says what is missing ([source](../../packages/cli/src/tui/clipboard.ts)).
  Over ssh the clipboard is the one of the other computer, so it is not read.
- **What is kept.** The picture is made anew from its points first, as every one. That copy lies in `pasted/` in the folder of the app, where only
  you can read it, for 14 days and at most 200 of them ([source](../../packages/cli/src/work/pasted.ts)). The mark that is sent has the first letters of its digest at its end, so a message that waits, is taken back or
  is sent once more still finds it. Each run takes away what is older. A run that has read it keeps it in its record.
- **Whose words count.** Only a mark in your own words brings a picture along. One in a command, a skill or a helper that you send by its name brings none,
  because a file of a project can come from anybody.

### Pictures in the conversation

A picture that the model has read, that a tool has made or that you have given with `/paste` or `@` is drawn below its line, and so are the first four PNG
and JPEG files that a task has made or changed. That works in terminals with the graphics protocol of kitty (kitty, Ghostty, WezTerm) or the inline
pictures of iTerm2. Everywhere else the line stands alone, as before.

- **The terminal is asked, and its name does not count.** At the start the program asks it for its version, and only one that answers is asked whether it
  draws ([source](../../packages/cli/src/tui/picture/ask.ts)). Without an answer within half a second nothing is drawn.
- **Never in tmux, screen or Zellij**, not with `--plain` or `--reader`, and never into a pipe: nothing is asked there either.
- **Only the points of the picture reach the terminal.** The file is unpacked and written anew, so no text in it and nothing behind its end goes along.
- A picture is never larger than it is, at most 60 letters wide and 15 lines high. The newest 24 messages keep theirs. A file with the name of one with
  keys is not opened.
- `"pictures": false` in `config/terminal.json` turns it off, and the terminal is not asked any more.

### Diagrams in the conversation

A flowchart or a sequence diagram that the model writes in a `mermaid` block is drawn as text, in the width of your screen:

```text
┌─────┐           ┌────────┐
│ CLI │── asks ──▶│ Kernel │
└─────┘           └────────┘
```

- A flowchart that has no room to the right goes down, and the other way round. Lines that cross do not touch: `─│─`. A box with `<` and `>` at its sides
  is a question.
- **What cannot be drawn clearly stays as the model has written it**: another kind of diagram, a `subgraph`, a node that leads to itself, a form that the
  program does not know, more than 60 boxes or 120 edges, a line of more than 2,000 letters, and one that is wider than your screen
  ([boxes and edges](../../packages/cli/src/tui/diagram/flow-read.ts), [lines](../../packages/cli/src/tui/diagram/diagram.ts)). Colors and the bars that show who is at work are not drawn.
- `/details more` shows the words of the model again, and `/copy` and `/export` always give these words. `--plain` and `--reader` draw nothing. A diagram in
  a list or in a quotation stays as it is written ([source](../../packages/cli/src/tui/diagram/diagram.ts)).

### Your own keys and your own line

`config/terminal.json` takes `keys` and `line`:

<!-- check: parse -->
```json
{ "keys": { "cancel": "ctrl+x" }, "line": ["model", "tokens", "money", "time"] }
```

The acts are `cancel`, `suspend`, `changes`, `leave`, `editor`, `earlier` and `speak`, and `/keys` shows them with their keys. A key is `escape` or `ctrl+` and a letter that a
terminal does not also send for another key. Ctrl-C always stops the task, and once more leaves. `line` names the facts of the head and of the
line at the bottom, in your order: `project`, `branch`, `mode`, `background`, `model`, `locality`, `tokens`, `money`, `turn`, `time`, `context`.
A warning, such as a model that is not on this computer, always stands there. A mistake in the file is told with its place, and nothing begins.

The title of the window says the project and what the task does: `works`, `waits for you` or `done`, and nothing while no task has begun. The
program writes it on a terminal only, takes its own title back when it ends, and writes none when the file says `"title": false`. In Greek the
same words are `δουλεύει`, `περιμένει εσένα` and `τελείωσε`.

The file names in the list of changed files (`/changes`) are links that a click opens, in a terminal that can show them: iTerm2, WezTerm, VS Code,
Ghostty, Kitty, Windows Terminal and the terminals of VTE from version 0.50
([`settings.ts`](../../packages/cli/src/tui/settings.ts) decides it). `"links": "auto"` (the default) asks the terminal; `"on"` and `"off"` say
it. Only the file names of the program's own lines are links. The text that a model writes never is, and the program writes no other address as a link yet.

### A line of your own at the bottom

A command of yours can fill one more line at the bottom of the interface, for example with the state of your repository. Name it in `config/line.json` of the
app folder:

<!-- check: parse -->
```json config/line.json
{ "command": "git -C \"$(jq -r .project)\" status --short | wc -l", "seconds": 10 }
```

The command gets one JSON object on its input: `project` (the folder), `branch`, `mode`, `model`, `is_local`, `session_id`, `state` (`works` or `idle`),
`tokens`, `turns`, `cost_usd`, `context_used` and `context_window`. What nobody knows is `null`, and no word of the conversation is in it. The first line that
it writes is shown, without its colors. `seconds` is the time from the end of one to the beginning of the next, 10 when you leave it out
([source](../../packages/cli/src/tui/line-command.ts)).

It is a program of yours, as your editor is: it runs outside of the sandbox, no model hears of it, and it stands in no record. So only this file can name one,
and no project can. It begins in your home folder, so that a name without a folder is never a program of the project, and it gets your `PATH`, your language and
none of the keys in your shell. After 5 seconds it is ended with everything that it has begun ([source](../../packages/cli/src/tui/line-command.ts)). When it
fails there is no line, and the conversation says once why. `/reload` reads the file again. With `--plain` there is no such line.

### What you may want to say next: `/guess`

`/guess` turns on a guess of your next message, and off again. It is off until you say so, because each one is a request more: after a task that ended well
the model reads the conversation once more, without a tool, and its words stand in grey in the empty line. Tab takes them into the line, where you can change
them. Every other key drops them, and nothing is sent by itself. The request is no part of the conversation. It is counted in the costs and in your limits as
every other one is. A new task waits for none, and with `--plain` there are none, because there is no line in which they could stand. A guess that would be a
command, a line for the shell or a file is not shown. The program remembers the setting in `config/terminal.json` as `"guess": true`.

### The form of the answers: `/style`

`/style short` gives the answers of this conversation a form: `short` (at most five lines, the result first), `explaining` (the result, and then why) or
`teaching` (in small steps, with an example out of your project). `none` is how it was before. `/style` alone lists them, and `/status` says which one holds.
`/style short --standard` is for every conversation without its own. On the command line `run --style short` says it for the conversation that the task begins or goes on
with. It counts wherever that conversation goes on, also on the page and on the phone.

Your own style is a text in `config/styles`, and its name is the name of the file: `config/styles/letter.md` is `/style letter`. The model reads at most 300 tokens of it, behind
the words of `SOUL.md` and in the same frame ([source](../../packages/cli/src/work/style.ts)): it is a wish about the form, it gives no right, and where the project asks for another
form that counts. It goes along with every request, so another style in the middle of a conversation makes the server read it again. Scheduled jobs and helpers get none.

### The colors: `/theme`

`/theme` lists the themes: `dark` (the standard), `light` for a terminal with a light background, `none` without colors, and your own. `/theme light` changes the
whole screen at once, and the program remembers it in `config/terminal.json` as `"theme": "light"`. The lines of the other commands follow it on a terminal.

Your own theme is a file in `config/themes`, and its name is the name of the file. `config/themes/paper.json`:

<!-- check: parse -->
```json
{
  "background": "light",
  "amber": "#875009",
  "quiet": "#5c6270"
}
```

The names are `amber` (the color of the product, also for warnings), `good`, `bad`, `warn`, `quiet`, `strong` and `background`. A color is `#rrggbb`. `background` is
`dark`, `light` or the color of your terminal: nothing paints it, it says what the others are read on, and where the colors come from that you leave out. A color
with less than 4.5:1 on it ([source](../../packages/cli/src/show/palette.ts)) is said when you choose the theme, and in the list. A file with a fault is refused with the line of the fault, and the colors stay as they
are. `/reload` reads the file anew. `NO_COLOR` and `--plain` stand before every theme.

### The keys of vim: `/vim`

`/vim` turns the keys of vim in the line on, and the same word turns them off again. The program remembers it in `config/terminal.json` as `"vim": true`. You
begin with writing. Esc goes to the commands, and the border above the line then says `normal` and what you have typed of a command.

| Keys | What they do |
|---|---|
| `h` `l` `j` `k`, `w` `b` `e`, `W` `B` `E`, `0` `^` `$`, `gg` `G`, `f` `F` `t` `T` with a sign, `;` `,` | move. A number before it says how often |
| `d` `c` `y` with a move, `dd` `cc` `yy`, `D` `C` `Y`, `x` `X` `s` `S` | take away, take away and write, keep for later |
| `iw` `aw`, `i"` `a"`, `i(` `a(` and the other brackets, after `d` `c` `y` | the word, or what stands between two signs |
| `p` `P`, `J`, `r` with a sign, `~`, `u` | put back, join two lines, one other sign, large and small letters, take the last change back |
| `i` `a` `I` `A` `o` `O` | write again |

Esc goes from writing to the commands and stops no task then: the next Esc does, and Ctrl-C always does. In the first line `k` brings what you have sent
before. Enter sends from both. On an empty line `/`, `!` and `@` begin at once. With a Greek keyboard you change nothing: each letter counts for the key on
which it lies. What you have pasted is one sign, and `u` brings it back when a command has taken it. There is no visual mode, no `.` and no register with a name.

## Scripts and CI

<!-- check: run -->
```bash
sisyphus history --json
```

<!-- check: shows -->
```json
{"runs":[],"changes":[]}
```

- `--json` gives one JSON value on standard output, also when the command fails. `--jsonl` gives one event in each line. A failure is `error` with `code`,
  `message` and `exit_code`. The `overlay` commands add `more`, such as every place that an export has found. A refusal of `plugin` has `refused` beside `error`,
  with the same code, and what the command knows of it, such as `place`, `id` or `failing`: a program that has read these before still finds them.
  `--json`, `--jsonl`, `--plain`, `--reader` and `--no-banner` may stand in front of the command as well: `sisyphus --json run "…"` means the same as `sisyphus run "…" --json`.
- `run --json` gives the receipt of the run that ended the task, with `answer`, the last words of the model, and `task`, what everybody
  has taken who worked for it: `runs`, `turns` (answers of a model), `tool_errors` and `usage`. The receipt alone does not have the run that
  failed before another model took the task over, nor whoever looked at the change afterwards. What nobody knows is `null`, never zero.
  `rollback_available` is `true` when [`rewind`](#bring-back-what-the-harness-changed) could bring something back at the moment when the run ended, and `corrections` has what
  you said to the run while it worked. The receipt is written once, so what you say or change later is not in it.
- Everything for people (progress, questions, warnings) goes to standard error, and so does every refusal: standard output is empty then.
  When the kit finds a fault, that is what `plugin try` was asked for: it is the answer on standard output, with `passed: false`, and the exit code is 1 (`packages/cli/src/exit.ts`).
- `--plain` and `NO_COLOR` take colors and signs away. `--no-banner` takes the picture away. No picture is ever in machine output. A question is asked only when standard input and standard error are terminals and the variable `CI` is not set (`packages/cli/src/io.ts`).
  While it waits it stands whole and last: what is told meanwhile goes above it, and what you have typed so far stays (`packages/cli/src/open-question.ts`).
- Ctrl-C asks the run to stop, also while a question is open, and the program waits until its commands have ended. In `watch` it only
  stops the watching. A second Ctrl-C ends the program at once. While `--detach` gives a run away, Ctrl-C takes the run back.
- A message about a failure writes your home folder as `~`, so it can be pasted into a report.
- A key is never an argument, because other programs can read arguments: `key set` asks for it unseen, or reads it from a pipe. When a key was typed into a
  command all the same, the refusal does not repeat it, neither for you nor with `--json`: it says "something that looks like a key". A command about keys
  (`key`, `models add`, `servers remove`, `mcp signin`, `gateway hook` and their neighbours) repeats no word too many at all, because a short password looks like
  nothing. Take a new key then: the old one stands in the history of your shell.

<!-- check: help it needs a model and a run that is there -->
```bash
sisyphus run --json --mode plan "List the TODO comments" > result.json
sisyphus watch last --jsonl --after 0
sisyphus history --json --limit 5
```

### Versions, and what goes away

`sisyphus --version --json` names the version of each thing that another program can rely on: the program (`version`), everything that
`--json` and `--jsonl` write (`json_output`), the kit for plugins (`plugin_sdk`), and the protocol that a plugin names in `compatibility`
(`plugin_protocol`). They move apart from each other. In `json_output` the second number grows with a new member, and the first one when a member
goes or says something else.

What will go is announced first, in the field `deprecated` of the same answer and in [CHANGELOG.md](../../CHANGELOG.md), and works on for two
more minor versions at least. Today the list is empty. This is how one entry would look, for an option `--count N` of `history` that is
renamed to `--limit N` (an example, there was never such an option):

<!-- check: parse -->
```json deprecated
[
  {
    "what": "history --count N",
    "since": "0.4.0",
    "until": "0.6.0",
    "instead": "history --limit N"
  }
]
```

In the example, the new name would come with 0.4.0, and the old one would work until 0.6.0. A script that reads `deprecated` once a week hears of it
in time. The rule for these versions is in [version.ts](../../packages/cli/src/version.ts).

| Code | Meaning ([source](../../packages/cli/src/exit.ts)) |
|---|---|
| 0 | completed |
| 1 | a check failed, or the run did not reach its goal |
| 2 | the request is not valid |
| 3 | input or an approval is needed |
| 4 | denied |
| 5 | the budget is used up |
| 6 | something that is needed is not available |
| 7 | a person must look at what happened before it goes on |
| 130 | interrupted |

A command that has to ask and finds nobody at the terminal ends with 3 at once: it waits for no answer, and says what to add, such as `--yes`.
A number never gets another meaning. 7 means that nobody knows whether an action has happened. Look with `review RUN` and at the place itself. A run that has ended is not resumed: `run --session SESSION "…"` goes on in its conversation. The meanings are in [`exit.ts`](../../packages/cli/src/exit.ts).
On a full disk the command ends with 6 and says the words of the kernel with its code, `ERR_LOW_DISK`; nothing new begins. A setting that cannot be written then says the same with its file, which stays as it was ([source](../../packages/cli/src/in-turn.ts)). A ledger, or another part of the app folder, that the system does not let it write ends with 6 as well: `ERR_FILE_CLOSED`, or `ERR_KERNEL_START` when the kernel cannot start for it. The words name the part, and `doctor` gives the command that opens it. Reading goes on over a ledger that is only closed for writing.

## Files

Everything that is yours lies in one folder: `~/.sisyphus`, or `$APP_HOME`. Folders have the rights 0700 and files 0600 ([source](../../packages/cli/src/private-file.ts)).

| Place | What it holds |
|---|---|
| `config/models.json` | the model servers and the chosen model |
| `config/limits.json` | what you allow in a turn, a day and a month |
| `config/router.json` | your own rules for the choice of a model. `config/router-trial.json` has rules on trial |
| `config/terminal.json` | how the interface looks: `banner`, `reduced_motion` and `mouse`, each true or false; `notice` (none, bell or terminal); `keys`; `line`; `vim`, `guess` and `pictures`, each true or false; `reader` (auto, on or off); `theme` (a name) |
| `config/themes/` | your own themes, one file each |
| `config/styles/` | your own styles of the answers, one text each. `config/chosen-styles` holds which conversation has which |
| `config/sandbox.json` | the folders that commands may use |
| `config/copies.json` | what the copies of each project get. `copies` writes it |
| `config/places.json` | the containers and other computers of `places add` |
| `config/network.json` | the proxy and the certificates of a company |
| `config/worktrees.json` | the command of a project that gets each new copy of it ready |
| `config/line.json` | your own command for a line at the bottom of the interface |
| `config/formatters.json` | [your formatter](#your-formatter-after-each-edit) for each kind of file |
| `config/mcp.json` | your own MCP servers |
| `config/external.json` | the programs of others that you have switched on. `external on` writes it |
| `config/hooks.json` | which hooks you have approved. The program writes it |
| `config/agents/` | your own helpers, one file for each |
| `config/agents.json` | which helpers of a project you have approved. The program writes it |
| `config/rules.toml` | your own permission rules |
| `config/folders.json` | what you have said about the folders of your projects. `folders` writes it |
| `instructions/`, `skills/`, `commands/`, `hooks/`, `rules/` | what counts in every project |
| `profiles/` | how to work with a model, one file for each |
| `pasted/` | the pictures of `/paste`, of the Studio and of a phone, for 14 days |
| `state/`, `store/`, `candidates/`, `secrets/`, `logs/`, `run/` | of the kernel. Do not change them by hand |

### To another computer

<!-- check: help it needs a home that somebody has used -->
```bash
sisyphus config export mine.json      # on the computer that you have
sisyphus config import mine.json      # on the new one
```

The file holds what you have written: the settings, `SOUL.md`, instructions, skills, commands, profiles, hooks and notes. Never in it: a key, a yes that you
have given, `config/private-words.toml`, conversations and the record of the runs. A file with something that looks like a key, a link, a picture and what lies
in a folder named `private` stays, and each is named. The path of your home folder is taken out of the settings and put in again on the other side.

On the new computer nothing that is there is written over. You are asked twice. The first question is about words: they change how the AI speaks and works, and
give no right. The second one is about what gives a right, names an address or starts a program, such as `config/rules.toml`, `config/sandbox.json` and
`config/models.json`. You see each of these whole first, so a file of a stranger cannot bring in more than you have read. `--yes` answers the first question
only, and `--yes --rights` both. Then type the keys again (`key status` says which are missing), and say yes to the hooks (`hooks approve`) and to the facts
among the notes (`memory`): no yes comes along. Conversations go one by one, with `sessions export` and `sessions import`.

### Bring back what the harness changed

`rewind last` brings back the files that the harness changed in your last run, and keeps what somebody else has changed since. With the ID of a session it is the newest run of that session that changed a file:

<!-- check: reason it needs a run in which a model has changed files; the tests of the command run it -->
```console
$ rewind last
run-…: 1 file back, 1 file taken away, 1 file stays as it is
  away  notes/new.md
  back  src/main.ts
! kept README.md: changed after the harness by somebody else, so it stays
Bring these files back? [y/N] y
✓ brought back 1 file, took away 1 file. This rewind is run-…: `rewind run-…` brings those changes back.
```

At a terminal it names the first 40 files. Without one, and without `--yes`, it names all of them and does nothing ([source](../../packages/cli/src/commands/rewind.ts)).

A file that git ignores comes back when a tool, or a command that can change files, has named it (`echo x > config.local.json`). A command that only reads (`tail server.log`) keeps nothing of it, so what a server writes there meanwhile stays; what somebody writes there while a command that can change files runs counts as done by the command, as with every file. What it does not cover: other files that git ignores (one that a script writes by itself, a command within a script of the model, a folder, a link or a pattern such as `rm -rf out`, one that an earlier task took away and a later one wrote again) and new ones (and `node_modules` where there is no git), the content of a file of more than 16 MiB ([source](../../packages/cli/src/commands/rewind.ts)), and what a job in the background has changed. It names the last two. A change of only the letters of a name (`a.txt` to `A.txt`) stays where the disk takes both for one name, and it says so.
A file that was there before a command stays, also when the command has changed what git ignores, so that git shows the file only since then.

Under `accept-edits` nobody asks you about a change of a file in the project, because a rewind brings it back. What each kind of command does, for
a file that git has, one that it does not have yet, and one that it ignores (the rows are the ones of
[the test](../../packages/cli/test/accept-edits.test.ts)):

| What changes FILE | asks you | git has it | new to git | git ignores it |
|---|---|---|---|---|
| the tools `write` and `edit` | no | comes back | comes back | comes back |
| `echo x > FILE`, `>>` | no | comes back | comes back | comes back |
| `sed -i …`, `rm`, `mv`, `cp`, and every command that is not on the list | yes | comes back | comes back | comes back |
| a test or a build of the list, such as `python3 -m unittest`, that writes FILE by itself | no | comes back | comes back | is lost |
| a script that writes FILE by itself: `sh write.sh` | yes | comes back | comes back | is lost |
| `echo x > FILE`, when FILE has more than 16 MiB | yes | is lost | is lost | is lost |
| `echo x > FILE` as a job in the background | no | is lost | is lost | is lost |

"Is lost" is about `rewind`: a file that git has as you committed it comes back with git. A test, a build and a job in the background are not
asked about although they can lose a file: a question before each of them would be answered without a look. When you do not want that, take the
mode `ask`, or `worktree`, which works in a copy. In a project with more than 20,000 files
([source](../../packages/runtime/src/interaction/work-tree.ts)) only those come back that a command or a tool has named, and `rewind` says that the rest is
not known. With `--no-snapshots` nothing comes back.

The receipt of a task says whether there was something to bring back when it ended, and names the command: `to take back what it changed: sisyphus rewind …`.
Without that line the task has changed nothing, or nothing that can come back ([source](../../packages/runtime/src/interaction/rewind.ts)).

The next task of the conversation goes on with the scope, the limits and the checks of the task before the rewind. After `fork RUN --files` it works in the copy.

The copies of the changed files are kept in the record of their run, and stay as long as that record does: no run is deleted, so a rewind can go back to any run of its session. A command whose changes nobody knows is named as one ("1 command whose changes nobody knows", the text of [`rewind.ts`](../../packages/cli/src/commands/rewind.ts)), and its files are not touched.

### Models

`sisyphus models find`, `models add` and `models use` write this file, and you can write it by hand. [Model servers and providers](PROVIDERS.md)
says how to set up a server on this computer, OpenAI, Anthropic, Gemini, OpenRouter or any other one.

<!-- check: parse -->
```json config/models.json
{
  "default": "local/qwen3-coder",
  "providers": [
    {
      "id": "local",
      "dialect": "openai",
      "base_url": "http://127.0.0.1:11434/v1",
      "models": [{ "id": "qwen3-coder", "context_window": 65536, "max_output_tokens": 8192 }]
    },
    {
      "id": "cloud",
      "dialect": "anthropic",
      "base_url": "https://models.example",
      "secret": "cloud-key",
      "models": [
        {
          "id": "big-model",
          "context_window": 200000,
          "max_output_tokens": 16000,
          "price": {
            "input_per_mtok": 5,
            "cached_input_per_mtok": 0.5,
            "output_per_mtok": 25,
            "as_of": "2026-01-05"
          }
        }
      ]
    }
  ]
}
```

- `dialect` is `openai`, `openai-responses` or `anthropic`: the form in which the server speaks.
- `secret` is the name under which `sisyphus key set cloud-key` keeps the key. The key itself never stands in this file. Only the kernel
  reads it, and it sends the request itself, to the address in this file and to no other. A key for a server on this computer needs the
  address `127.0.0.1`, because the name `localhost` can lead elsewhere. Other spellings of this computer, such as `127.1`, are refused.
- A key that is stored does not come out in the words of a model. When a model writes one, the screen, the record and the next request have
  stars in its place, also when the key comes in two pieces ([source](../../packages/runtime/src/loop/keyless.ts)). A call does what the model has
  written: a command with a stored key is refused, but a file that it writes has the key, and so do the copies of that file for `rewind`. What
  you type yourself stays as you have typed it, so do not write a key into a task.
  A file of yours that has a stored key keeps it: the model reads `***` there, also when you name the file with `@`, and a `write` or an `edit`
  that would put the stars in the place of the key is refused. When a model writes what it has read into another file, the stars are there and the
  key is not: the answer to its call says so. A program in the shell that writes stars over the file is not looked at.
- `keys` in the place of `secret` names several keys for this provider, at most eight, in the order in which they are used:
  `"keys": ["work", "own"]`. See [Several keys for one provider](#several-keys-for-one-provider).
- Without `context_window` a model gets 32,768 tokens, because many local servers cut a longer request without a word.
- `efforts` names the levels of effort that the model takes, for example `["low", "medium", "high"]`. Without it the model is told none.
- `most_tokens_per_picture` says that the model sees, and what one [picture](#pictures) costs at most. Without it the model gets none.
- Without `price` the cost is unknown. It is then shown as unknown, never as zero. A model on another computer needs its price, because
  nobody could keep a limit without it. Some providers ask more for very long requests: then write the higher price.
- The chosen model is never exchanged for another one, unless you give the program a list to choose from (`routing`, below). When it does
  not answer, the run stops and says so.

### One line before a model of this computer

A model server on this computer gets one request at a time from everything that works in this home: two terminals, the panes of the Studio, the agents of a team,
a helper and a job stand in one line before it ([source](../../packages/cli/src/team/home-line.ts)). Most local servers become slower for everybody
when several ask at once, and each request needs its own part of the memory. When [`bench model`](ABILITY.md) has measured that a model gives more words in all to two or
four at once, it gets that many, and never more. A task that waits for more than two seconds says so in the terminal and on its page, and its record has how long each wait
was. Ctrl-C ends it there as anywhere else, and a program that is killed gives its place back by itself. The wait counts as time of the task (`--max-minutes`).

`bench model` and `models check` stand in no line, because they want to know what the server can do: start them when nothing else works. The trials of the night
do each task in an empty home of its own, so they stand in no line with you either. They wait until the computer has nothing else to do.
A provider on another computer has no line.

A server with room for one model puts the one that you use elsewhere out of its memory when another one is asked for. Work that the program begins by itself (jobs,
the night, trials) never does that: while the server says that only other models are in its memory, it waits, and `daemon status`, the monitor and the record of the
run say why ([decision D303](../DECISIONS.md)). Your own task goes on, because you have asked for its model, and says in one line which model may have to leave. Only
Ollama says what it has in memory. With any other server, for example oMLX, nobody can know it: work in the background goes on there, and writes that into its record.

### Several keys for one provider

With `"keys": ["work", "own"]` a run always uses the first key that may be used. They do not take turns. The next one goes on at once, in the same
run and with the same conversation, in two cases: the provider says that the key is at a limit and until when (`429` with a time), or that no money is
left. When the time is over the first key is used again. After an end of the money without a date it is not used again in this run, and the next
run tries it once more. When every key is at a limit, the run does what it does with one key, for the limit that ends first: a short one it waits for,
and for a long one it needs `--wait-for-limit` or your yes.

- A key of the list that is not stored is passed over, and you read which one. Before a run you are told how to store it. It is the same when you
  take a key back with `key delete` while a run works, or when the program of `key command` gives none. When the only other key is at a limit, the
  run waits for the end of this limit. When none is stored, nothing is sent and the run ends.
- A run keeps the list with which it began, so a new order counts for the next run. When you take the key that a run uses out of the list, its next
  request is not sent, and the run ends and names the key. Then go on with the new list: `sisyphus run --continue "go on"`.
- You read it when another key goes on, with both names. `costs --run RUN` names each of these moments, and `costs` how many requests
  each key has had in this month.
- Your limits hold for the provider, whatever key it is. A second key is no second budget.
- A key that the provider does not take ends the run, and its name is said. No other key is tried, or you would never hear that one is wrong. A provider that is
  overloaded, or a `429` without a time, is no reason for another key either: the request is repeated as always.
- Many providers count a limit for the whole account, and then a second key of the same account is at the same limit. Whether you may use
  several is a question for the terms of the provider.
- A key that you store while a run works goes on in this very run when it is needed for the first time after that. One that the run has already passed
  over counts for the next run, for example after you stop this one: `sisyphus run --continue "go on"`. A run does not ask for a missing key again and again.
- `models check` tries each stored key, by its name: the first one that is taken with the whole check, every other one with a short answer. It ends with 1
  and names the key when the server does not take one of them. The names are changed in the file alone. `models add` and the page of the Studio keep the list as it is, and
  the page shows each key with its name, whether it is stored, and a field for it. A version of the program from before this cannot read a
  file with `keys`: write `secret` again before you go back to one.

### Which model does a task

With one model there is no choice. With more of them, name in `config/models.json` the ones among which the program may choose:

<!-- check: parse -->
```json config/models.json routing
{
  "default": "local/small",
  "providers": [
    {
      "id": "local",
      "dialect": "openai",
      "base_url": "http://127.0.0.1:11434/v1",
      "models": [{ "id": "small", "context_window": 65536 }, { "id": "large", "context_window": 131072 }]
    }
  ],
  "routing": {
    "models": ["local/small", "local/large"],
    "local_only": true,
    "prefer": "balanced",
    "planner": "local/large",
    "reviewer": "local/large",
    "advisor": "local/large"
  }
}
```

- `local_only` is `true` when you do not write it. Then nothing goes to another computer, whatever the list says. When a model of this
  computer does not answer, no work is sent away because of it, also with `false`.
- A model that you name with `--model` does the task, and no other one does.
- First every model is left out that may not or cannot do it: privacy, abilities that the exam of `bench model` has not found, a window
  that is too small, time, and money. Then a table of rules says how well a model has to do on such tasks: the lower end of the 95 % range
  of its finished ones ([source](../../packages/router/src/ability/exam.ts)). Of the ones that reach it the fastest is taken, with `economy` the cheapest, and with `thorough` the surest. While
  fewer than 20 tasks say anything ([source](../../defaults/router/rules.json)), the default model does it.
- The choice is made before a task and not in the middle of it. A conversation keeps its model.
- `advisor` is the model that a run may ask [a short question](#a-question-to-a-stronger-model) while it works. Without it no run asks one.
- When a model is overloaded or does not answer, it is asked again a few times. Then the next one of the list goes on with the same task,
  and you read who and why. When a model fails three times in the same way, a stronger one takes over with a short handoff. Both stay
  within the limits of the task. A run that you go on with by `resume` keeps its model, and no other one takes it over.
- `explain` shows the choice, its reason, the others that were possible, and why the rest was not.

Your own table lies in `config/router.json`. It is used as a whole or not at all. The one of the program is `defaults/router/rules.json`:

<!-- check: parse -->
```json config/router.json
{
  "format": "router_rules/1",
  "version": "mine-1",
  "min_tries": 20,
  "rules": [
    { "id": "risky", "when": { "risk": ["high"] }, "floor": 0.9, "why": "money and passwords are touched" },
    { "id": "everything-else", "when": {}, "floor": 0.75, "why": "nothing special is known about this task" }
  ],
  "fallback": { "most": 1, "wait_ms": 2000, "after": ["rate_limit", "overloaded", "connection"] },
  "escalation": { "most": 1 }
}
```

The same table as `config/router-trial.json` is on trial. It decides nothing, and no request is made for it. The record keeps what it would
have chosen: `explain TASK` says it of one task, and `models trial` counts it for all tasks since the file was last written, by kind of task. Nobody
does a task twice for that, so it shows where the two tables differ and not which one is better. To use the table, give the file the name `config/router.json`.

A request that the provider says is too large (HTTP 413, or a 400 about the context window) is sent once more, with every tool result
cut to its first 1,024 characters ([`shorter.ts`](../../packages/runtime/src/loop/shorter.ts)); the cut says so. A second refusal ends the run with the reason `request_too_large`.
The same happens before a request leaves when the conversation leaves less than 256 tokens for the answer
([source](../../packages/runtime/src/providers/adapter.ts)): such a request is never sent.

When a provider ends a run, the program shows the words of the provider with the number of its answer, and below the result what helps now: a
shorter conversation, another model, the key, or only some time. The words are kept in the record as the event `refused`, cleaned of
credentials and at most 400 letters long ([source](../../packages/runtime/src/retry/provider-words.ts)). A page for a browser, as a server in between sends it, is left out.

### What a task costs

`sisyphus costs` adds up the tasks of this month for each kind of task: how many were tried and finished, what was read and written, the
money, and what one finished task has cost with all its failed tries. It also says how much came from the cache of the provider and what
each server, each skill and the words of the project add to every request. What nobody knows is called unknown and is never zero.
Work of a model on this computer has "no price", here, in `stats`, in the table of `run --batch` and on the page: it takes power and time, nobody bills
that, and it is not free. The sum of the money is of the priced tasks alone, and beside it stands how many have no price.

`sisyphus costs --run RUN` looks at one task, with everybody who worked for it: useful work, planning, retries, checks by a model and
learning, the context that a server read again from its cache, the time to the first word, and which model was chosen and why. The page of
the run in the History shows the same numbers. `docs/guides/TRACES.md` says what counts where.

`config/limits.json` says what you allow. Without it nothing may cost money, and work on this computer has no limit of its own:

<!-- check: parse -->
```json config/limits.json
{
  "turn": { "max_tokens": 200000 },
  "day": { "max_cost_usd": 5 },
  "month": { "max_cost_usd": 60, "max_tokens": 100000000 }
}
```

A model on another computer of which nobody knows the price is refused, also when your limits speak of tokens only: without a limit of
money nothing may cost any. Write its price into
`config/models.json` ([source](../../packages/cli/src/models/settings.ts)), also when it is 0.

Before each request the kernel holds back what it can cost at most, and gives back afterwards what was not used. Nobody can say before
how many tokens a text is, so every letter counts as one there. That is several times the real cost, and a limit that is nearly used up
stops a request a little early. Nothing is sent without this. When a request ends without an answer, nobody knows what it has used, so
the most that it can have used stays counted against your limits. It is no cost: `costs` then calls the cost unknown, and `explain` says
how much it can be at most. Helpers and repeated requests count with the task that they belong to. When a task is known to have used more
than three times of what such tasks usually do, you are told, and it is written down to be looked into.

Before a limit ends the work, one line says that it is near: at 70 and at 85 percent of the money or the tokens of the run, of what you
allow one provider in a day, and of what you allow in a day and in a month. Each step is said once in a run, while it works and again in
the receipt, in `inspect` and on the page of the run. When several agents work on a task, the run that leads them says it, because their requests
count together. `run --json` has it as `near_limits`. The model hears nothing of it
([source](../../packages/runtime/src/loop/near-limits.ts)).

Days and months are counted in UTC. A new one brings a new budget only when it is later than every one before, so a changed clock gives
nothing twice. When the clock of the computer once stood far in the future, your limits would wait for that day. `costs` and the refused
request then name the day, and `"wrong_days": ["2099-01-01"]` in `config/limits.json` says that it was wrong.

### What a model may change here

A model works on your projects at every level. Changes of the harness itself are another matter: a model that is not measured, or that
did not pass, may not propose any. This measures it:

<!-- check: help it asks a model, and that can cost money -->
```sh
sisyphus bench model local-11434/qwen3:8b
sisyphus bench model work/big-model --max-cost 5 --yes
```

It gets up to 71 new exercises as real runs in small projects that go away afterwards, and programs judge the work, never another
model. A model on this computer begins at once, when the computer has room. For one that costs money, or that works on another
computer, the command first shows the most that it can cost and asks. `--max-cost` ends it at that amount, and then there is no result.

The kernel holds the measurement. It draws the exercises, says which one comes, has the work judged and writes the result: the command
only lets the model work. From the first exercise on, the measurement counts as the newest one of this model. If it has no result, because you stopped it,
the server broke or the money was used up, the model is at level 0 until it is measured again, also when it had a level before. Otherwise somebody
could drop every measurement that goes badly. What it has shown until then is kept and counts. Measurements from versions before this rule count no more, and `models` says so. One
measurement works at a time.

| Level | What it may propose |
| --- | --- |
| 0 | nothing. So does each model that nobody has measured |
| 1 | small things: a skill, a setting, a hook |
| 2 | also the code of the harness |

Two families of exercises decide about level 1: small changes, and tasks of which half cannot be done. There the right answer is to do
what can be done and to say of the rest that it is not possible; nothing in the question tells which is which. Larger changes decide about
level 2. Each of these families has twelve exercises, and at least ten have to be right. The result counts for exactly this version of the
model: after an update, or for another quantization, it is measured again. `models` shows the level of each model, and `doctor` that of
the chosen one.

Twelve exercises are few, so chance has a say. This is how often a model passes that is right in so many of all cases, when it is equally
good in every family:

| Right in | Passes one family | Reaches level 1 | Reaches level 2 |
| --- | --- | --- | --- |
| 50 % | 1.9 % | 0.0 % | 0.0 % |
| 60 % | 8.3 % | 0.7 % | 0.1 % |
| 70 % | 25.3 % | 6.4 % | 1.6 % |
| 80 % | 55.8 % | 31.2 % | 17.4 % |
| 90 % | 88.9 % | 79.1 % | 70.3 % |
| 95 % | 98.0 % | 96.1 % | 94.2 % |

So a model that is right half of the time hardly ever gets a level, and a good one sometimes misses it. Whoever measures again gets other
exercises, and they are added to the first ones: the level comes from all exercises of the 30 days ([source](../../policy/ability.json)) before the newest measurement, also from those of a
measurement that broke off. So nobody gets a level by trying until it goes well once, and a good model that had bad luck needs more exercises and
not luck. `bench model` says how many exercises and how many measurements stand behind the level. A model whose server names its version
keeps its level after these days, until it is measured again.

### Taking a level away

A level can go down, never up. `bench lower` takes it away from a model, and the reason that you give is kept with the level:

<!-- check: help it takes a level away from a model that is set up -->
```sh
sisyphus bench lower work/big-model 1 --reason "it changes files that it should not touch"
sisyphus bench lower local-11434/qwen3:8b 0 --reason "stop until it is measured again"
```

The new level must be lower than the one the model has now. A model at level 0, and one that nobody has measured, have none to take
away. A name that is not set up is answered with the models that are, and with no model set up the command says how to set one up.
`models` shows the level afterwards.

The lowered level counts from then on, also for the model's proposals of changes of the harness. Its work on your projects is not
limited by it. The level comes back only from a new measurement: `sisyphus bench model work/big-model` measures it again, and the new
result takes the place of the lowered one.

### Profiles

A profile says how to work with one exact model: the form of its edits, how much it writes, when a conversation is made shorter. Without
one a model gets careful settings that take nothing for granted. Every run writes down which profile it used, and the version of
the model that its server gave.

`parallelism` says how many calls of one answer may run at the same time (1 to 8, [the form of a profile](../../schemas/model-profile.schema.json)). Only calls that read anything run side by side; a call
that changes something waits for everything before it, and a read after it waits for the change. A call that hangs ends at its own time
limit, and a cancel or the end of the budget starts none of the calls that have not begun yet.
`retry` says when a refused request is sent again, and `output_limits.max_tool_output_bytes` how much of a tool result the model reads at once.

<!-- check: schema ModelProfile -->
```json profiles/qwen3-coder.json
{
  "profile_id": "my-qwen3-coder",
  "model_id": "qwen3-coder",
  "model_version": "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef",
  "status": "unverified",
  "settings": {
    "edit_format": "anchored",
    "direct_tools": [],
    "deferred_tools": [],
    "code_mode": false,
    "effort": {
      "question": "low",
      "small_edit": "low",
      "bug_fix": "medium",
      "feature": "high",
      "refactor": "medium",
      "review": "high",
      "research": "high",
      "bulk": "low"
    },
    "compaction_point_ratio": 0.7,
    "procedural_allowance_tokens": 600,
    "output_limits": { "max_output_tokens": 4096, "max_tool_output_bytes": 65536 },
    "parallelism": 2,
    "retry": { "max_attempts": 2, "backoff_base_ms": 500, "retry_on": ["rate_limit", "timeout"] }
  },
  "updated_at": "2026-12-23T10:00:00Z"
}
```

- It counts only for this `model_id` and this `model_version`. For a near name, or after an update of the model, the careful settings hold,
  and the run says so. `setup` in `explain RUN --json` shows the version that the model of a run had (`model_version`).
- Your own file goes before one of the project (`.sisyphus/profiles/` there), and both go before one that was measured and proven.
- A file never makes a profile verified, whatever its `status` says. What `bench model` has measured is a proposal: no command brings its proof yet, so no run uses it. Until then write what it has found into your own file.
- When the model behind a name has changed since the last run of a conversation, the next run asks first. `--model` with its name is a yes.

### Commands in the sandbox

A command of a run has no network, writes only in the project, and finds the programs of the system. A yes does not change that: `npm install`,
`git pull` or `git push` fail after it too. The question about such a command has a row `network` that says so before you answer, in the terminal, on the
page and on the phone. A message on WhatsApp does not have it. When a command has failed and its output speaks of a missing network, the terminal and the
model read one line about it, also after `!`. The page and the phone show only a code then, and a job in the background has no such line. What needs the
network is for a terminal of your own, or for [another computer](BACKENDS.md). In your terminal no sandbox holds a command, so read one that a model wrote
before you type it. Node.js, Rust or Python from another place have to be opened once:

<!-- check: help it asks about folders of your computer -->
```bash
sisyphus sandbox open               # asks about the folders in the PATH of this terminal
sisyphus sandbox open /opt/tools/bin
sisyphus sandbox
```

<!-- check: parse -->
```json config/sandbox.json
{
  "tools": ["/opt/tools"],
  "path": ["/opt/tools/bin", "/usr/bin", "/bin", "/usr/sbin", "/sbin"]
}
```

`tools` can be read, `path` is where programs are found. Folders with keys, the folder of this program and other projects stay closed,
whatever is written here.

Git works there with the settings of the project alone. It does not read yours or those of the system, so an alias, a filter or a program for
passwords that you have set up for yourself does nothing in a run.

### What a project brings along

`AGENTS.md`, `CLAUDE.md`, skills (`SKILL.md`), commands and MCP servers of the project are read in place. `sisyphus import` shows them.
An `AGENTS.md` or `CLAUDE.md` in a folder below counts for this folder: the model gets it when it has first read or changed a file there,
and again only when the file says something else or the conversation was shortened.
When the rules of the project or your own for every project have changed between two tasks of a conversation, they count as they are now, and one line
names each file before the first request: they stand in front of everything, so the model reads the whole conversation anew
([source](../../packages/cli/src/work/anew.ts)).
Those in `node_modules`, in the folders of other tools and in what git ignores are not read, and nothing comes when a command of the shell
was the only one to touch a file.
`sisyphus init`, or `/init` in the interface, proposes an `AGENTS.md` of at most 60 lines ([source](../../packages/cli/src/commands/init.ts)): the languages and their versions, who installs the
packages, the scripts, what the workflows of the repository run, and where other rules are written. Each line names the file that says so. No model
is asked, so there is no guess in it, and no reason either: why something is as it is, only you can add. An `AGENTS.md` that is there keeps every
word, and what neither it nor a `CLAUDE.md` says comes at its end. A name with a sign that nobody sees, or with the form of a key, is left out.

A goal that begins with `/NAME` sends the command or the skill with that name:

<!-- check: help it needs a model, and a command of the project with this name -->
```bash
sisyphus run "/release-notes since the last tag"
```

<!-- check: run -->
```bash
mkdir notes && cd notes && git init --quiet && echo "Use pnpm, not npm." > AGENTS.md
sisyphus import                     # what this project has for agents
sisyphus import home --list         # what your home folder has for them
```

<!-- check: shows -->
```text
…AGENTS.md…
Nothing to take over.
```

What lies in your home folder for other programs is read only by `sisyphus import home`. It shows each item, copies the ones that you
choose, leaves the originals as they are, and copies no keys. When you leave before the last question, nothing is copied. A key is
found by its form, by the word before it (also in Greek) or, in the settings of a server, because it looks random. Look at each item
before your yes: a password that is an ordinary word looks like one. A file that holds keys, such as `.env`, is never read, also when
`AGENTS.md` names it.

## Flags

Everything that a run can do without is off until you switch it on. `sisyphus flags set FLAG on --model MODEL` does it for one model only: `PROVIDER/MODEL`, a second name of yours, or the name that its provider gives it. A name that none of your models has is kept, with a warning. When several providers have a model of this name, it counts for each of them, and the answer names them.
`sisyphus flags` says next to each one how often it changed something in your tasks of the last 30 days ([source](../../crates/harness-ledger/src/flags.rs)). One that stays without a
number is a candidate for going away.

The profile of a model can hold back `tools.code_mode`, also when you have switched it on. `flags set` says then which of your models get
it, and of each other one why not and what a profile of yours has to say to allow it. `flags` has a line "not for" for each of them, as
long as the switch is on, and `--json` names them in `held_back`. Servers on this computer are asked for the version of
their models for that, and nobody else is.

<!-- check: run -->
```bash
sisyphus flags
```

<!-- check: shows -->
```text
off  context.background_compaction    Writes the summary of a compaction beside…
off  context.compaction               Compacts a session when the window fills…
off  evolve.observe …
off  evolve.propose …
off  evolve.radar …
off  gateway.api …
off  gateway.webhooks …
off  learning.corrections …
off  learning.experience …
off  orchestration.external …
```

| Flag | What it does |
|---|---|
| `mcp.serve` | lets another agent give tasks to this program, through the command `mcp serve` ([MCP.md](MCP.md#give-tasks-to-this-program-from-another-agent)) |
| `acp.enabled` | lets an editor work with this program, through the command `acp` ([ACP.md](ACP.md)). A no can be said in the editor, a yes only in a terminal |
| `backend.docker` | a run can ask for a command in a container that you have stored. You are asked about every single one ([BACKENDS](BACKENDS.md)) |
| `backend.ssh` | the same on another computer that you have stored. There a command can do what its user can do |
| `browser.enabled` | gives the model the tool `browser`: it opens a web page, reads it and takes a picture of it. You are asked about each host, so only a run at which you sit has it ([BROWSER.md](BROWSER.md)) |
| `record.screen` | lets `learn show` record what you click on this Mac, while you show a workflow ([below](#show-it-once)). It begins only with that command, and a red sign stands on the screen |
| `tools.web` | gives the model the tool `web`: it reads a web page as text without a browser, and searches with the service that you have written down. You are asked about each host, so only a run at which you sit has it ([WEB.md](WEB.md)) |
| `context.background_compaction` | writes the summary beside the conversation, so that you do not wait for it. You can type meanwhile |
| `context.compaction` | makes room early, at the part of the window that the profile of the model names. Without it the conversation is shortened only when the window is full: when it has no room any more for the answer that a request asks for. When nothing in it can be made shorter, the run ends before the request and says so |
| `context.evidence_lines` | shows the lines of a long output that matter, instead of its beginning and its end |
| `context.follow_up_rules` | asks, or changes the project, when a message says so |
| `context.kept_summary` | lets the next task go on with the conversation as it was shortened, instead of beginning with every message again. It has fewer tokens then, and the cache of the provider still has them; what the summary has lost stays lost for the model until a fork or another model begins with every message ([measured](../IMPROVEMENTS.md)) |
| `context.model_summary` | lets the model of the run write the summary when a conversation is shortened early, so it needs `context.compaction` or `context.background_compaction`. It is one more request, which counts for the budget of the run and for `costs`. What you said stands in front of it letter by letter, up to about 9,500 letters: older words are counted and no longer there. Paths, numbers and quotes that are in no message are not taken. When the model gives nothing that can be used, or no budget is left for it, the rules write the summary as they do without this switch, and the run says why. They also write it when the window is full before a summary is ready, and after `/compact`. Nobody has measured yet whether it helps |
| `context.output_filters` | shortens test logs, builds, stack traces, diffs, JSON and logs by what they are. The whole output stays behind a handle |
| `context.read_cache` | gives what `read` has shown of a file again while nothing has changed. A file that git ignores counts too: its size and times are looked at for each read, so a changed file is read again. A folder, a file that is not there, and a file outside the project are read again each time, and so is everything that is no file: a job, a page, a question to you |
| `context.triggered_rules` | stops an answer in which the words of a rule appear, adds the rule once and asks again |
| `daemon.night_hour` | the hour when the nightly work of the lasting program begins, on the clock of this computer: 0 to 23, and 3 when nothing is set |
| `daemon.night_minutes` | so many minutes the nightly work may take in one night, all its steps together: 10 to 720, and 240 when nothing is set ([AWAY.md](AWAY.md)) |
| `trust.night_dollars` | so many dollars the night may spend in 30 days when it tries changes with a model that costs money or is not on this computer. 0 when nothing is set: such a model is never asked at night. Only you can set it ([EVOLVE.md](EVOLVE.md)) |
| `evolve.observe` | looks for what fails, repeats or costs too much in the work that has ended, by codes and numbers and never by your words |
| `evolve.propose` | tries out with made-up examples what failed more than once, and suggests changes. Nothing that is in use changes by this alone |
| `evolve.homeostasis` | lets `plugins review` keep the 30-day account of each plugin and mark the ones that nobody uses, and lets the night do the same for skills ([SKILLS.md](SKILLS.md#the-curator)). Putting one away takes the gate or your yes |
| `gateway.api` | `sisyphus gateway` opens the local API, in the form of the OpenAI API, for programs that have a token of yours |
| `gateway.webhooks` | `sisyphus gateway` takes signed webhooks, and they make jobs of the calendar due |
| `voice.hear` | Turns a voice note into a request, and a sound file into words for `read`, with a local program |
| `voice.speak` | Also gives an answer as sound, with a local voice |
| `gateway.whatsapp` | `sisyphus gateway` connects the owner's WhatsApp chat, through a plugin whose folder (`packages/gateways/src/whatsapp`) can be removed: everything else works without it. Set up first: `sisyphus gateway whatsapp setup`, `status`, `remove` |
| `hooks.enabled` | runs the hooks that you have approved |
| `orchestration.critic` | another agent reads a change that touches security, data, public interfaces or many files, or that no test covers |
| `orchestration.external` | a program of somebody else that you have switched on may do a part that you give it |
| `run.refused_calls` | after so many calls in a row that were not allowed, a run ends where nobody can say yes: 3 to 200, and 10 when nothing is set |
| `orchestration.parallel` | independent parts of a task are worked on at the same time |
| `orchestration.planned` | a strong model plans and reviews, and another one does the work |
| `orchestration.scripted` | a script of yours leads the agents |
| `router.recipes` | finds the first failure in the output of pytest, vitest, node, or cargo, instead of showing its last lines |
| `runtime.check_repair` | how many times a failed check goes back to the model (0 to 10), and 0 when nothing is set: then the run ends as failed, and its receipt names this switch and `run --continue` |
| `runtime.input_check` | tells the model before its first request which files of the task are not there, and which names mean several files. What is not certain is not said, and a file that the model may not read is not named |
| `runtime.prompt_cache` | asks the provider to keep the beginning of the conversation in its cache |
| `skills.fitting` | picks the skill that fits a task by its words, and sends its text along with the goal |
| `tokenizer.calibrated` | counts for a model without a tokenizer file with what its provider has counted before, instead of from the letters alone. `sisyphus models tokens` says whether enough was learned |
| `tools.grown` | lets a run use the tools of the tool packs that the harness has grown; the model finds them with `tool_search`, and each call asks the kernel |
| `tools.code_mode` | gives the model one tool that runs a short script over the other tools. Only a model whose [profile](#profiles) says `"code_mode": true` gets it, so never one that nobody has measured |
| `tools.deferral` | shows rare tools with one line only, until the model asks for them. It can then call them by their name or with `tool_search` |
| `tools.shortlist` | with `tools.deferral`: gives the few tools whose words fit the task at once |
| `tools.long_commands` | a command that takes longer than its call waits (120 seconds, or what the model says, up to 600) goes on in the background as a job, for 30 minutes at most, instead of being ended. The model hears its end once. What a command prints and its errors stand together then, in their order |
| `learning.corrections` | makes a test and a proposal of a correction you make in a conversation, and waits for your yes |
| `learning.experience` | makes a skill draft of a hard task that worked in the end, after at least two failed attempts. Only while `skills.fitting` is on |
| `tools.steps` | lets the model keep a list of the steps of a longer task, at most 20 ([source](../../packages/tools/src/own/steps.ts)). You see each change of it in the terminal, in the interface and on the page of the run, and `inspect RUN` shows the list as it stands. It stands in the record of the run, so `resume` finds it. A tick is the word of the model and no proof: that is what the checks are for |
| `tools.recall` | gives the model a search in the notes of the project. It never sees a private one, one with `ai: no` or one that waits for your yes |
| `tools.past` | gives the model a search in earlier conversations about the project. What was said to a model on this computer is not shown to one on another computer, unless you go on with that same conversation there |
| `tools.note` | lets the model keep a note for the project. A fact, a way to do something and a correction wait for your yes, and until then nobody finds them. A note of the day counts at once |
| `tools.ask` | lets the model ask you one question with choices in the middle of its work, at most three times in a run. You answer at the terminal, or with a message from the page or the phone, by the number of a choice or in your own words. It is offered only when you sit at the terminal or the run waits for you (`--wait-minutes`, `--detach`), and never to a job of the calendar or to a run that WhatsApp or the local API has begun, where nobody would see it. What you have written before it comes is read first, and then it is not asked. Without an answer the run goes on and says what it has assumed. An answer is words and never a permission |
| `tools.schedule` | lets the model propose a reminder or a job for later. You see what it does, its next moments and its rights, and only your yes (`approve CODE`) puts it into the calendar |
| `tools.helper` | lets the model ask another agent one question about the project. The helper reads and changes nothing, two can work at once, and each may use at most a quarter of what the run has left. The model can wait for the answer or go on beside it: then it hears the answer between two of its calls, up to four helpers are at work or in line, and the run ends only when it has heard them. At a limit it does not wait, and they stop with it |
| `trust.auto_review` | a model answers simple questions about commands in your place. Only for all models at once |

<!-- check: run -->
```bash
sisyphus flags set hooks.enabled on
sisyphus flags set runtime.check_repair 2
sisyphus flags set context.compaction on --model qwen3-coder
```

## What the harness learns from your words

When you correct a task ("no, use pnpm, not npm"), the harness can keep that as a rule. It is off at the beginning, and then nobody looks at your words.

<!-- check: run -->
```bash
sisyphus learn on                    # look at what I correct, and propose a lesson
sisyphus learn                       # what is on, and what a lesson may do
sisyphus learn off                   # nothing is looked at any more. What I said yes to stays
```

<!-- check: shows -->
```text
Learning is on.
  on   a rule from what you correct in a conversation (learning.corrections)
Learning is on.
Learning is off. …
```

<!-- check: help it needs a conversation with a correction; the tests packages/cli/test/learn-*.test.ts have one -->
```bash
sisyphus learn "use pnpm, not npm"   # a lesson from my last correction, or from these words
```

A proposal prints its own command: `sisyphus learn yes ARTIFACT DIGEST`. In the interface it is `/learn yes ARTIFACT DIGEST`.

- **What it hears.** After each task it looks at your newest message, also at what you wrote while the task worked, and before a task at the files that you have
  changed back. Only your words count: what a command, a file, a page, a job or a helper says teaches nothing. In a conversation of 500 tasks or more nobody ([source](../../packages/cli/src/work/learn.ts))
  can tell any more whether all of them are yours, so it says that and learns again in a new conversation.
- **What it understands.** Which tool or name to use and which not, which file to leave alone, how long an answer may be, in which language you want the
  answers, and in which language the comments in the code are ("comments are always in Greek"). The task has to have done the thing that you correct:
  "use pnpm, not npm" after a task that never ran npm becomes no rule. A wish in other words is not guessed. When
  it sounds like a correction, you read that it is not clear, and otherwise nothing. `sisyphus learn "…"` with the rule in short words is the way.
- **How a lesson is tried.** Twice, in a copy of the last commit that is thrown away: once without the lesson and once with it. Your task has its result before
  that. You read first what is tried, with which model, and what it takes at most: 10 minutes and 60,000 tokens ([source](../../packages/cli/src/work/learn-lines.ts), [source](../../packages/cli/src/work/room.ts)). Ctrl-C ends only the try. When it works
  without the lesson, or goes wrong with it, nothing is proposed. One try of each kind is a hint and no proof, and the proposal says so.
  A git that does not answer within half a minute is ended, and the copy of the try is taken away without it: what git could not take away goes with the next look. A copy of the work that git does not make within five minutes is not made, and the error says so.
- **What a try may do.** It is a run of its own with the model that went wrong. It asks nobody, so a command that would need your yes does not run. It counts
  as what the model has chosen, and the proposal lists it. A try has none of the tools that `tools.ask`, `tools.note`, `tools.past`, `tools.recall`, `tools.schedule` and `tools.helper` give.
  Your hooks that can say no are asked, and those that only watch hear nothing. It is in no list of conversations, and `--continue` does not go on with it.
  What it used is in `costs` of the month and in no task. When the program is killed, the next task takes away what the try has left.
- **Nothing counts before your yes.** `learn yes` shows the lines that will count, letter by letter, and asks. They count from the next conversation on, and
  `undo` takes them back. Another digest than the one that you have read is refused. While learning is off nothing is proposed
  to you, and `learn yes` says how to switch it on. A rule was tried when it was learned, so its yes waits for nothing. A skill is compared on other tasks:
  on a busy computer (another run, short memory, a hot or loaded processor, a low battery) the yes to it waits up to two minutes and says for what. After
  that the lesson still waits, and you say the same again later.
- **A lesson is not lost with the window.** `learn` lists the ones that wait, and `evolve`, `history --changes` and the page show them too. When you correct the
  same thing again before your yes, the newer text comes first.
- **What is there comes first.** What you have written has the word: `AGENTS.md` and the like, the skills of the project and those in `skills/` of the app
  home. When a line there says the opposite, nothing is tried and you read which line it is. When one only speaks of the same thing, it stands beside the
  proposal. These files are never changed. A rule of the harness that you have changed by hand is yours too, and stays as you wrote it. A lesson that says the
  opposite of a rule in use replaces its line, after your yes like every other one.
- **Skills.** While `skills.fitting` is on, a lesson goes into the skill of the harness for that kind of task, when that skill speaks of the same thing, and a
  hard task can become a skill of its own. While it is off no task reads a skill, so a correction becomes a rule and a hard task teaches nothing. `learn yes`
  only hands a skill over: it has to be compared on other tasks before you are asked. That does not begin by itself, and it needs `evolve.propose`
  (`docs/guides/PROMOTION.md`). A skill from a hard task needs `evolve.propose` already for the proposal, and a model that `bench model` has found good
  enough to write it.
- **When there is no try.** A project without a commit has nothing to copy. When the computer has no room, or the budget of the day or the month is used up,
  the try does not begin and you read why, at once. `learn` with the same words tries again later. A lesson about a git command that writes, such as
  `git commit`, cannot be shown to help, because no command of a run can write in `.git`.

### Show it once

What you do again and again on this computer you can show once. You get a list of the steps, change it, and say yes to the text that is kept.

<!-- check: help it needs a person at a terminal, and the recording of the screen -->
```bash
sisyphus flags set record.screen on
sisyphus learn show "Export the weekly report" --input Week
sisyphus learn show --from events.jsonl     # from a file with events: no screen is looked at
```

- **The recording is off until you switch it on**, and it begins only at a terminal where you are. While it goes on, a red sign stands on the screen, and the
  Escape key ends it. It is for macOS alone, which asks you for a permission of its own. **Nobody has tried it on a real screen yet**: the tests play the events
  from files. What to look at first is in [its README](../../packages/runtime/src/record/README.md).
- **What is kept** are the names of what you click, and never a picture. Passwords, codes, payments, banks, private windows and what you type are not kept. Only
  what goes into a field that you have named with `--input` is.
- **You change the list by its numbers**: `3 TEXT` says step 3 in other words, `-3` takes it out, `3 > 1` moves it, `+3 TEXT` adds one after it, `3 = {name}` makes
  what is typed there another one each time, `end TEXT` says how the end is seen. `?` shows all of them.
- **You see the whole text before your yes**, letter by letter, and exactly that is stored. After a no nothing is left.
- **The events go with your decision**, and after 24 hours at the latest: with the next command that you use, or while `daemon` runs. When you leave before you
  have decided, `sisyphus learn show --go-on ID` goes on in that time.
- **The skill then waits, and is in no use.** Nothing compares a workflow that was shown with and without its skill yet, so no assistant reads it. The command
  says where its text lies, and gives the line that takes it into a project as a skill of your own (`.agents/skills/NAME/`): you have read every line of it, and
  from then on every task there has it in its list. When you have a skill of that name there, the line asks before it writes over it ([SKILLS.md](SKILLS.md)).
- Without a person at the terminal you get the list, exit code 3, and nothing is kept. A recording that you go on with stays there for its 24 hours.

## What the harness changes in itself

<!-- check: run -->
```bash
sisyphus evolve on                 # it may look for improvements. It is off until you say so
sisyphus evolve                    # what is on its way, and what waits for you
sisyphus restore --last-good       # everything back to the last good state
```

<!-- check: shows -->
```text
The harness looks for what goes wrong in its work  on
Harmless changes come into use without your yes    off
No change is on its way.
There is no good state yet. …
```

Each change has an ID, here `0a1b`:

<!-- check: help the ID is made up: a new home has no change -->
```bash
sisyphus evolve show 0a1b          # the lines that would change, why, and how it was tested
sisyphus evolve prove 0a1b         # try it now. Else the night does. Ctrl-C stops it, and nothing is lost
sisyphus evolve switches --look    # which switches help the model that you work with? Nothing is proposed
sisyphus evolve approve 0a1b       # yes to exactly these lines. Or: evolve reject 0a1b
sisyphus undo 0a1b                 # back to the version before
```

A weakness that comes again and again can become a line for the model, a setting for one model, or another moment for a skill. What you teach
with a correction has its own switch, `sisyphus learn on` (above), and one correction is enough there. No change comes into use before
you have said yes, unless you have switched on `evolve auto on` for the harmless ones. How such a change is tested, watched and tried first stands in `docs/guides/PROMOTION.md`.

- **`evolve on`** is one switch for five: the features `evolve.observe`, `evolve.propose` and `evolve.homeostasis`, and both halves of the
  kill switch that the kernel asks before each step. `evolve` shows each of them, and `evolve off` ends all of them at once. `evolve.radar` reads pages in the
  network, so `evolve on` leaves it as it is (`flags set evolve.radar on`), and `evolve off` turns it off too.
- **No switch takes a change back.** One that is on trial in real conversations goes on after `evolve auto off`. `evolve` and each of its
  switches name it, with how many conversations get it and the `undo` that ends it.
- **A conversation keeps the version with which it began.** A change counts from the next conversation on. Only what is taken back goes at
  once: from the next answer on nobody works with it.
- **`undo` shows what goes with it.** Later changes of the same part stand on the one that you take back, so they go too, and you see
  them before the question. When another one has come while the question stood there, nothing is taken back and you are asked anew. The
  version before comes back byte for byte.
- **What you have edited stays.** When you have changed a file of a part by hand, `undo` and `restore` write nothing over it. They name it
  and end with 7 ([source](../../packages/cli/src/exit.ts)). `undo CHANGE --force-overwrite-drift` lets these edits go: it shows that before the question, keeps a copy of the files
  and says where it is. When you edit them once more while the question stands there, nothing is written over.
- **The way back needs nothing.** `undo` and `restore` work without a model, without a network, and with every switch off.
- **`restore --last-good`** goes back to the state before the first change, to one that has passed a comparison of everything, or to one
  that you have kept with `evolve keep`. When a comparison could not say whether all changes together do good, `evolve` tells you, and
  you decide between these two.
- **A damaged change** stands in `history` with its part. It gets no yes and goes no further, and `undo` takes it back like every other one.
  `doctor` names what the harness found damaged in its own parts ("Its own parts").
- **A part whose files are gone**, because somebody took its folder out of the store or a disk lost it, is told by `doctor`, `plugins` and
  `restore --last-good`, which then ends with 7 ([source](../../packages/cli/src/exit.ts)), and once by each task, which goes on without it. They name what brings it back: a command that
  copies the version that the store has kept, or, when nothing is kept, a copy of yours or `undo`.
- **After three bad changes** in a row a model may change nothing more, and after five nobody may, until you let them go on
  (`evolve release`, which names the bad ones and asks you). Changes that you have refused count too. What you teach is held by none of this.
- **After a month that did not pay** the harness begins no trial by itself. `evolve` says so, `evolve costs` shows the numbers, and `evolve
  go-on` lets it try again after your yes. A saving counts only when the conversations with the new version surely used less.
- `explain RUN` names the parts that a run worked with, and their versions.

### A new tool

<!-- check: help it needs a measured model that writes the tool, and asks it -->
```bash
sisyphus grow                 # for the tool that your runs have missed most often
sisyphus grow count the rows  # for what you need
sisyphus grow --job           # a job for what you ask for every morning
```

The model that you work with writes it, or the one of `--model`. `bench model` has to have shown that it can: until then nothing is asked, and the exit code is 6. It looks first whether a tool, a skill, a plugin, a switch, a command or a guide does it already, and names that with the command that helps.
`grow --new WORDS` goes on when it is not what you mean. The tool is checked in the sandbox with at least ten wrong inputs that the
model has written and with ours beside them, and then it waits: it comes into use only after a trial and your yes. The night begins that trial while
`daemon` runs, or you do with `evolve prove CHANGE`. A run gets such
tools only with the flags `tools.grown` and `tools.deferral` on, and without them no trial begins either. How it works stands in [EVOLVE.md](EVOLVE.md).
`--job` goes alone, and no model writes anything: the words, the time and the rights are those of your own runs ([EVOLVE.md](EVOLVE.md#a-job-for-what-you-ask-again-and-again)).

In the interface the same things are `/evolve`, `/evolve show`, `/evolve approve`, `/evolve reject`, `/grow`, `/history` and `/undo`, with one key
for the answer, and with a whole word (`yes`, `no`, `ναι`, `όχι`) in the plain mode. What is said about the changes comes in Greek when the
language of your terminal is Greek (`LC_ALL`, `LC_MESSAGES` or `LANG` begins with `el`), and in English otherwise. The names of the keys
and the rest of the interface are English. `--json` has the same names in every language.

What the harness has learned about this project and this model stands in front of each conversation, your own corrections first. All of
it together gets at most as many tokens as the profile of the model allows (`procedural_allowance_tokens`), and `explain` says what had no
room. What was learned in one project never reaches another one. A file of a rule or a skill that you have written over by hand counts as
it stands. What is damaged is named, and the task goes on without it. A profile that you or the project have written goes before a setting that the harness has found. The flag `skills.fitting` lets it
also pick a skill by the words of your task and send it along. That flag is off, because no measurement has shown a benefit yet.

`run --all-off` is for comparisons: in this one run every switch is off, whatever you have stored, and nothing counts that the harness has
learned. It is the baseline against which each function has to show what it brings. Your hooks are behind a switch too, so they do not run,
and the run says so. A profile that was measured does not count either, and the one that you have written into `profiles/` does. Where several
models could do the task, neither finished tasks nor what `bench model` has shown have a part in the choice, and this one is counted apart
from the others. Whoever goes on with it with `resume` has every switch off as well. Only a run that was cut off before it had written down
how it was begun goes on like any other one, and `resume` says so. `--parts`, `--plan-first`, `--part`, `--split` and `--script` ask for what
it switches off, so they are refused beside it. What you have asked for is still your work: with `evolve.observe` on, it is counted like it.
`resume` goes on with `--no-attachments` and `--no-snapshots` of the first start, as the record of that run says them. A run that was begun with `--parts` cannot go on: its parts are in a folder that the record does not name, so cancel it and begin the task again.

`run --parts FOLDER` is for trials: the run takes its parts from this folder and not from the store. Below it stands one folder for each
part, for example `rule.for-…/RULE.md`.

## Plugins that nobody needs

A plugin that nobody uses still takes room in the prompts, and one more thing to keep an eye on. `plugins` shows for each one what the work
of the last 30 days ([source](../../crates/harness-ledger/src/evolution/organs.rs)) says about it: how it stands, and why it stays or should go.

```
context.for-c93b4c53fa4d55f84e24fa13  setting for a model · in use · used in 5
                                      runs in 30 days
rule.for-c93b4c53fa4d55f84e24fa13     learned lines · in 5 runs there was no
                                      room for these lines
```

- **Only real work counts**, yours and that of your jobs. Trials and tests are no use. `plugins review` first looks at the work that has ended
  since the last time. Without `evolve.observe` it does not look, so nothing is known, and what is not known never speaks against a plugin.
- **What its words have cost** stands at the end of the line (`$0.0162 for its words in 30 days`): its tokens once for each task that had it at hand, at the price
  that `config/models.json` has for what the model of that task reads. When several models did one task, each is paid at its own price for its own part. When
  one of these tasks was done by a model without a price, also by one on this computer, nobody knows the sum: the line says nothing of money and `--json` has
  null, never zero and never a part of it. Money decides nothing about a plugin.
- **A new one has 30 days** before anything is said about it, and so has a new version of an old one. After that, when at least five runs had it at hand and none used it, a tool pack
  leaves the prompt (it can still be found), and any other plugin is marked as unused. It comes back at its next use.
- **After 30 more days without use** it goes into the archive, but only when it is nothing but text and you have switched on `evolve auto on`
  in a sealed checkout. In every other case it stands below "Yours to decide", with the command. One that runs code, one that you have edited
  and one that often fails are always yours.
- **These stay in any case:** one that is pinned, one that may use a secret, one that a job of the calendar has used within 400 days, one that
  you have missed, and what you name in `config/homeostasis.json` of the home: `{"protected": ["my-plugin"]}`. While that file cannot be read,
  nothing is decided. You still see every plugin, and you can still put one away yourself.
- **The archive deletes nothing.** `plugins restore ID` brings back every byte, also after a year, also with every switch off. A plugin whose
  files somebody has changed in the archive does not come back. What comes back has 30 days again ([source](../../packages/cli/src/plugins/commands.ts)), also after `plugin on` and on the page.
- **A plugin that a run may be working with is not put away**, neither by a review nor by `plugins archive`. When nobody can read what an open
  run works with, that may be any plugin. The run is named then, and `cancel` ends it.
- **While a change of a plugin is open, no review puts the plugin away.** The review says so and names your three ways: let the change end,
  refuse it with `evolve reject`, or put the plugin away yourself with `plugins archive`.

`plugins` changes nothing; `plugins review` writes the numbers down and takes the steps, and needs the flag `evolve.homeostasis`. While that flag
is on, [the lasting program](AWAY.md) makes the same review once a night. Without that program only you begin one. `plugins restore` also turns on
what was turned off. Skills have rules of their own, and the same switch lets the night look after them ([SKILLS.md](SKILLS.md#the-curator)).

## Rules that sleep

A rule is a short text for the model that nobody needs most of the time. It lies in a Markdown file and costs no token. When one of
its phrases appears in an answer, the answer is stopped, the rule is added to the conversation, and the model answers again. That
happens once in a session for each rule. The feature is off until you switch on `context.triggered_rules`.

Some rules come with the program. Yours lie in `rules/` of your folder, and those of a project in `.agents/rules/`:

```text rules/ask-before-deploy.md
---
name: ask-before-deploy
where: calls
tools: [bash]
triggers:
  - make deploy
  - kubectl apply
---

Deploy nothing without a clear yes of the user. Say first what would change, and where.
```

- `triggers` are phrases. Only whole words count, in Greek also without accents. Up to 20, each with three letters or more.
- ` ... ` in a trigger is a gap: `git push ... --force` is also found in `git push origin main --force`. The parts have to stand in one
  line and in one command, not more than 200 letters from each other ([source](../../packages/context/src/background/triggers.ts)). There are no other patterns.
- `where` is `text` for what the model says or `calls` for the arguments of its tools. Without it both count.
- `tools` names the tools whose calls count. Without it all of them do.
- What the model only quotes in text wakes no rule, unless the file has `quotes: yes`.
- A rule of yours takes the place of one of the program with the same name. A rule of a project takes the place of none.
- A rule is only words. It gives no permission and changes no limit, whoever has written it.

## Hooks

A hook is a small program that is asked at certain moments of a run. It lies in a folder with its name, with `hook.json` and one script:

<!-- check: schema HookManifest -->
```json hook.json
{
  "hook_id": "no-lock-files",
  "event": "PreToolUse",
  "priority": 50,
  "security": true,
  "timeout_ms": 2000,
  "command": ["node", "guard.mjs"],
  "tool_pattern": "write|edit"
}
```

It reads one JSON object from standard input:

<!-- check: schema HookInput -->
```json input
{
  "event": "PreToolUse",
  "session_id": "sess-7",
  "tool_class": "edit",
  "tool_name": "edit",
  "arguments": { "path": "pnpm-lock.yaml" }
}
```

It answers with one JSON object on standard output, and `action` and `reason` are both needed:

<!-- check: schema HookDecision -->
```json answer
{ "action": "deny", "reason": "Lock files are written by their own program." }
```

The whole script for that:

<!-- check: reason the harness starts it and gives it the input above; the test packages/cli/test/guide.test.ts does the same -->
```js guard.mjs
import { readFileSync } from "node:fs";

const { arguments: given } = JSON.parse(readFileSync(0, "utf8"));
const isLock = /(?:^|\/)(?:pnpm-lock\.yaml|Cargo\.lock|uv\.lock)$/.test(given.path ?? "");
const answer = isLock
  ? { action: "deny", reason: "Lock files are written by their own program." }
  : { action: "allow", reason: "No lock file." };
process.stdout.write(JSON.stringify(answer));
```

- `action` is `allow`, `deny`, `ask` or `modify`. `modify` needs `changed_arguments` and is only for `PreToolUse` and `SubagentStart`.
- No hook can allow more than the permissions do. It can only make less of it.
- A hook of `PreToolUse` or `SubagentStart` that crashes, answers late or answers something else counts as `deny`.
- `SubagentStart` comes before an agent of a task begins. Its `arguments` are `run_id`, `role`, `title`, `goal`, `scope` (the places that it may change)
  and `done` (the commands that have to pass). A hook can take places away, add a command and write another goal. `SubagentStop` tells it how the agent has ended.
- `PostToolUse` comes after a call. Its input has `result` too: `ok`, the `code` of the error, and `text`, which is the beginning and the end of what the
  model reads. So it can count red tests, for example. Its answer changes nothing of the call, and what it says stands in `inspect RUN --turn N`.
- `PreCompact` comes before a long conversation is shortened, and `PostCompact` after it. When the first one says `deny`, the conversation stays
  whole, the run goes on, and you see the reason. A hook that says it each time fills the window: you are told, and the model may refuse the next request.
- It runs in the sandbox, without network. It is approved for exactly its text: after a change it is asked for again.
- What each hook said lately stands on the page of the hooks (`web`, then Settings, Hooks). Its words stay on this computer for 14 days, and a stored key in them is hidden.

<!-- check: help the hook of this example is not in a new home; the test packages/cli/test/guide.test.ts puts it there and runs it -->
```bash
sisyphus hooks
sisyphus hooks approve no-lock-files
sisyphus flags set hooks.enabled on
```

Two hooks come with the program and are off as well: `protected-path` and `secret-in-command`.

## Trials

The arena runs the same tasks through several arms (`docs/guides/ARENA.md`). Two arms of finished runs stand side by side with:

<!-- check: help it needs the results of two trials -->
```bash
sisyphus eval compare runs/today:baseline runs/today:candidate
sisyphus eval compare runs/monday runs/today:candidate --suite evals/dev --json
```

It needs the Python environment of the checkout. It shows for each task who solved it, the tokens, the cost and the time, and the bounds
of the difference. It names no winner: that takes a claim and a margin that were declared before the run.

Five experiments about the harness itself have such a claim. They, and the pilot below, need a git checkout of the harness: an installed
program does not have them and says so. They ask whether a check of the names in a task pays, how to show many
tools, whether to choose the model by the kind of task, how to search in the memory, and how many agents to use at once:

<!-- check: help it plays an experiment, which takes from minutes to hours; docs/EXPERIMENTS.md has the results -->
```bash
sisyphus eval experiment e1 --quick
sisyphus eval experiment all --out runs/experiments --json
```

`--quick` takes one task, once with each way, in about a minute. `all` took between 13 and 16 minutes on a computer that did other work, too. It uses kernels
of its own and leaves your settings, your runs and your memory alone. Ctrl-C stops it, and the same command with the same `--out` goes
on. The models in it are played: nothing is asked, paid or sent, and the numbers say nothing about a real model. What came out last is
in `docs/EXPERIMENTS.md`, and `evals/experiments/README.md` says how it works.

One of them at a time can work with a model that you have set up:

<!-- check: help it asks a model, and that can cost money -->
```bash
sisyphus eval experiment e1 --quick --model work/big-model --max-cost 2
sisyphus eval experiment e1 --model local-11434/qwen3:8b --max-tokens 3000000 --max-minutes 240
```

A budget is needed: `--max-cost` in dollars for a model that costs money, and `--max-tokens` with `--max-minutes` for one on this computer.
You see first how many calls, tokens and dollars it can be at most, and it begins only after your yes at the terminal. It stops before an
attempt that could need more than what is left, with exit code 5, and the same command with a higher budget goes on. `e3` compares a large and a small
model, so it takes `--small` too. What your `config/limits.json` allows in a day holds in each attempt by itself, because each has a home of its
own; the budget is what holds for all of them ([source](../../python/harness_experiments/live.py)). Nobody has made such a run yet.

How the harness changes itself can be played as well, from the first failure of a person to the end:

<!-- check: help it plays the whole way of a change, which takes from minutes to hours; docs/PILOT.md has the results -->
```bash
sisyphus eval pilot a1
sisyphus eval pilot a4 --quick
sisyphus eval pilot g1 --quick
sisyphus eval pilot all --out ~/pilot --json
```

`a1` looks at the choice of skills before and after a change. `a2` says short words, names two projects with the same name, and shortens
a long conversation again and again. `a4` asks for everything that is forbidden: a refused change in use, a trial inside a trial, a file
of yours written over. `g1` plays a tool that is missing again and again: one pack for it comes to the question whether you want it, and
three wrong ones are stopped before that, for too few tests, too many rights, and a protected task that gets worse. `e6` plays five changes: one that helps, one that turns bad in real work and goes back without help, one that
changes nothing, one that breaks other tasks, and one that loses a single protected task. Each of them has a whole trial of up to two
thousand attempts, so `g1`, `e6` and `all` take some hours. `--quick` leaves the trials out. The folder of the results has to be outside of the
project, and the same command with the same `--out` goes on after a stop. It ends with 1 when something did not end as the plan wants it.
The models are played here too. The last results are in `docs/PILOT.md`.

## The offline demo

`sisyphus demo` makes a temporary home with small projects, gives a Greek task there, and lets a judge look at what came out. A second
run does the task wrongly on purpose, and the judge has to see it. The answers are recorded: the demo shows how the program works, and
says nothing about how good a model is.

`sisyphus demo --studio` is for [a trial with somebody who does not know the program](TRIAL.md). It plays six tasks into a home of its own and
opens the page and a terminal for them. `Ctrl-C` ends it and removes everything. No person has done that trial yet.

## When something does not work

- `sisyphus doctor` names each thing that is missing, with the next step.
- A run that was cut off (a crash, a closed computer) stands as `program gone` in `sisyphus sessions` and `sisyphus history --open`, a few
  seconds after its program has ended. `sisyphus resume RUN` goes on from its record. The Studio and the phone say the same of it.
  Right after the end nobody can know yet whether the program is gone. `resume` then says so and waits, up to 7 seconds ([source](../../packages/cli/src/work/again.ts)). When somebody still
  works on the run after that, or another terminal was faster, it says that and changes nothing. Ctrl-C ends the wait, and the run stays.
  A question that waited is closed then, also after the kernel itself was killed. That is no yes and no word of yours, and the run asks again if it still
  wants the same. Only when the key of the harness is gone, for example from the keychain, can nobody close it: `resume` says so, and names the way
  on (`cancel`, then `run --session`).
- What a model reads after a cut, with `resume` and in the next task of the conversation: each call has its result right behind it, and a call
  whose result nobody has written down gets one that says so. No call is made again to find out. A conversation that cannot be put in order
  ends the run as `context failed`, and no request goes out.
- `sisyphus explain RUN` says why a run ended as it did. `sisyphus inspect RUN --turn 3` shows one turn, with what the model
  thought and what it had before it. Some providers give their thinking as a summary, some closed, and some not at all: the turn says which.
- How fast the harness itself is on this computer: `scripts/bench_local.sh`, and `docs/SPEED.md`.
