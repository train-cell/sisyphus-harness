# D19 · Trust: how the sandbox, the rules and the approvals are built

**Context.** Plan §6 and Appendix B say what must be refused. They name parts of Codex as a possible source for the sandbox and
leave open how a refusal is reached. These choices were made while M1.2 part A was built, each after a real test had failed
without it.

## Decision

- **The macOS profile begins with "deny everything".** What a command needs is opened by name. Rejected: open everything and close
  known places, because every place that nobody thought of would stay open. For a path the last matching line wins, so a test
  reads the finished profile and shows that no later line opens what the plan closes.
- **The profile, the `bwrap` arguments and the seccomp program are our own small code**, not a port of Codex and not `seccompiler`.
  The program for seccomp is one list of refused calls and thirty lines that write it, and every line is tested without Linux.
  `sandbox-exec` and `bwrap` themselves are programs of the system.
- **The sandbox holds the scope that was judged.** `Engine::sandbox_spec` makes the settings from the request and its final answer. So
  `make` or `python3 -c …` can change only what the scope of the run names, whatever the command text looks like. Build results go
  to a folder outside the project. A command whose rules all say `reads_only` gets no place to write in any mode. So a kernel that is killed during
  `ls` leaves no question whether something was changed.
- **Whoever only looks is not asked** (12-28). A first run with a real model was asked about `cat README*`, `wc -l src/*.py`, `sed -n '1,80p' a.py` and
  `python3 --version`, and where nobody sat it did without them. So a rule can say `patterns` (its words may be patterns for files), `most_words` and
  `{lines}`, and all of it only for an allowance; `patterns` only with `reads_only`, whose sandbox has no place to write. A pattern is looked at
  twice: its letters may not spell a name that nobody may read, whether such a file is there or not, and each file that it means now is judged by its
  own name, links too. What comes a moment later meets the sandbox. A pattern that a shell reads in another way than its letters say is a question:
  one that can mean `..` (`.?/x`, which `/bin/sh` finds in each folder), one with a sign behind quotes or a `\` (`"["a]*`), and one that finds a file
  with the name of an option. `--version` is not for `cargo`, `rustc` and `yarn`, because a file of the project can say which program answers. Not for `file`, `find`, `sort`, `git`: the name of a file can look like an option
  of theirs that writes. Rejected: braces, variables and `~` in a pattern (the shell does more with them than put in names), and an allowance for `jq`
  and `awk`, whose programs can show the environment or start others.
  The text of a pattern has to say what a shell does with it. A quote between brackets makes another pattern (`.en["x]"v]` is `.env` for a shell), so
  quotes beside a `[`, and `$'…'` beside any sign, are for a person. A range is what it says only between two digits, two small or two large letters:
  some shells sort `[a-Z]` like a dictionary, and for some `^` in brackets is a letter. A file whose name begins with `-` would be an option of the program,
  so a pattern that means one is a question. Only programs that no file of the project chooses say their version without one: `rustup` starts what
  `rust-toolchain.toml` names, yarn what `.yarnrc` names, and pnpm fetches what `package.json` names. What the sandbox would do if this judge were
  wrong: `.env`, the keys and everything outside of the project stay closed for reading, and there is no place to write and no network
  (seen on macOS: `what_a_judge_reads_wrongly_opens_nothing`).
- **The sandbox holds what the rules keep, and not only the judge.** `npm test` is allowed without a question, and its text says nothing about
  what it writes. So these are lines of the profile, whatever the command is: Ring 0, `.git`, hidden parts, what no rule lets anybody read
  (`Engine::unreadable`), and what no command may change (`Engine::unwritable`): the write patterns of every rule that says `deny` and of every rule
  with `ring_2b`. Such a file cannot be written, made, moved or removed, the folders above it cannot be moved, and what a kept link leads to is kept
  too. Only a command that was itself a question of Ring 2B, and got its yes from a person, may change the files of Ring 2B, and never those that a
  rule refuses. So that a person can be asked, a command that names such a file and does more than read it is a question of Ring 2B.
  On Linux `bwrap` binds the files and folders that are there read-only.
- **Only the judge holds the rest**, from the text of the command: a plain `ask` rule about a path, every rule about a command, which programs may
  start, and what a command reads from the history of git. A tool that the judge allowed can do these things without another question. An owner who
  wants a file closed for commands writes `deny`.
- **A folder that is moved carries its files past every line about names.** No profile sees that. So the kept names of the project and all data of
  git in it are listed before a command and after it. A new one gets the ending `.put-aside`, under which nothing reads it, and the run ends with
  `ERR_PATH_PROTECTED` and the names. A new link that shows a kept file becomes a small text file that says so, because a renamed link would still
  show it. The first list refuses a project with more than 2,000 folders above kept files, or with 2 million entries. The second list has no limit
  of entries. When it does not come to its end in 60 seconds, or a folder stays shut, or a name cannot be changed, the error says exactly that. What is
  covered and what is not is in [guards](guards.md).
- **Nothing that was there before a command gets another name.** Files are compared by their number on the disk, not by their spelling. Another
  command can run in the same project and exchange a folder for a link at any moment, so a name is changed in a folder that was opened step by
  step, and no step may be a link. Otherwise it could reach files outside the project. Nobody knows what was in a folder that was shut before the
  command. When it is open afterwards and shows a kept file, it is shut again and named, and nothing in it is touched.
- **`packages = true` in a path rule lets package managers work.** Below `node_modules` and `site-packages` a refusal or question of that rule does
  not hold for writing. `npm ci` unpacks packages that bring their own `.github`, `.npmrc` or a test key, and nothing of that runs by itself in
  the project around it. Reading keys there stays closed.
- **A program belongs to a run when it carries the marks of the profile of that run.** Process groups are not enough: a child can leave
  its group. The question goes to `sandbox_check` of macOS, a function without a public header, and it is one of two places in
  this crate with `unsafe` code. It is asked four times (canary, member, and both again), because a program that is just entering another sandbox
  answers the first question like a member. The file `member` lies beside the folder of the run, which can change its content and nothing
  else: a run could hide by removing the file that names it.
- **Nobody gets a signal because of what it may not do.** On 2026-12-23 at 16:24 a warden sent SIGKILL to the Terminal of the owner and to four
  programs of macOS. A test had failed and removed the folder of a run while the warden still looked. About a file that is not there
  `sandbox_check` answers "no" for everybody, so "may not write the canary, may write the member" was true for 344 of 602 free programs in the
  moment between the two files. Now a member has to pass every one of these, and each one alone would have saved the Terminal: it began after
  the run did; it is in a sandbox at all, which is a question without a file; it answers as above; and
  after that the folder and both files are still the ones that were made for the run (number of the file system, readable) and the asking
  program itself, which is free, may write both. Anything else is "unknown" and gets no signal. A look without a whole folder says so
  (`Look::Lost`): the kernel then ends the command that it started itself and reports `ERR_SANDBOX_TEARDOWN`, and the warden ends.
  Both begins are read from a clock that counts from the start of the machine (`mach_absolute_time`, `proc_pid_rusage`), and the file `held`
  keeps that of the run. By the clock on the wall an older program would look newer after the clock was set back. The signal carries the
  number that macOS gives to each process and to each program in it (`proc_signal_with_audittoken`, macOS 12), so it reaches the process
  that was asked or nobody, also when the process id already belongs to another one. For a process that is on its way out macOS answers `EPERM` and
  not `ESRCH`, about once in twenty kills. That counts as ended only when the system says so of the process that was asked; one that lives and
  cannot be stopped stays an error.
- **One keeper for each folder.** Whoever looks after a run in place of its kernel holds a lock on the file `held` until the folder is gone. So a
  warden and the next kernel never work on the same run, and nobody removes the folder while somebody else still looks. The kernel takes the
  same lock before it removes a folder. A new kernel does not touch the lock of a run that has no `ready` yet: its warden is just starting and
  would be refused. It does so only when the maker of the folder is gone for certain: that program holds a lock on the file `maker` as long as it
  lives, and the file is older than a minute. A folder with the same name and another number is not removed.
- **Whoever removes a folder can be killed in the middle of it.** So its names go in a fixed order, and after each one the next kernel can still go
  on: first `ready` and the pipe, because without them nobody looks for programs of this run any more; then `member`, because without it nobody
  looks like a member, while without `canary` everybody would; then the rest; `held` and `maker` at the very end. An empty folder with such a name
  goes too when it is private and older than a minute. Before, the system chose the order. Then sometimes only the file `held` was left, and that
  folder stayed until macOS cleared its temporary files.
- **What an older version had begun to remove goes too, when it says whose it is.** That version took `member` away first, after its last look, and
  the rest in any order. So a folder with a pipe and without `member` is over. It goes when it is private, its file `maker` is older than a day, and
  nobody holds `maker` or `held`. One without `maker` stays: it has no lock that could be asked, and in the first version a command could
  outlive its kernel. macOS clears what nobody has used for three days.
- **A command gets its three streams and no other open file of the kernel.** The sandbox judges a path when it is opened, so a file that is open
  already is open for the command too: a test read a key of the home that way. The kernel can have such files from the program that started it.
  And macOS makes a pipe first and closes it for children after that, so of many commands that began at the same moment one could get the pipe of
  another, which then waited 30 seconds for its end and was refused. So the new process closes everything else itself, between its copy and its
  program (`src/sandbox/streams.rs`), where it has one thread. The warden and the program of away mode do the same. This is the second place with
  `unsafe` code. It costs nothing that could be measured.
- **An empty list of members is a proof or it is nothing.** A program can fork and end without a pause, and then each process of a list has ended
  before it is asked; the system answers about such a one as if it were a stranger. So a look counts only when everybody in the list was
  still there when it was asked, and the list comes from the system in one step (`proc_listpids`). Two empty looks with `ps` missed such a program.
  One end is no reason to look again: that of a program that was a stranger in a look before. macOS starts no sandbox in a sandbox and lets nobody
  out of one, so a stranger leaves only strangers behind. Without this a busy machine (1,100 programs that start and end in a second) kept the end
  of a run without a proof for 2.2 seconds, and in one full check for more than 15, which is an error; with it, for 0.1. The command itself is no
  such stranger: it is free until it has entered its sandbox. And a look makes strangers only when the folder of the run stood still from its
  begin to its end (the moment of its last change, which a move sets and nobody can set back). Otherwise all of them are asked anew.
- **A command that hides what it runs is for a person.** An unknown launcher, a name made at run time or a text that another program
  reads as a command is judged as if it were Ring 3. The answer says how to write it plainly.
- **Each rule counts as if it were alone, and the strictest answer wins**: deny, then a question for a person, then a question, then an
  allowance that does not say `reads_only`, then one that does. The place of a rule says nothing. So a wide allowance of the user can
  take a command away from a run that only plans. That is the safe side, and `reads_only` in that rule gives it back. Rejected: one
  word of `reads_only` is enough, because then a rule could widen another one.
- **The highest cost of a request is a sum of numbers that somebody named, or the request is refused.** Text counts by its bytes, a
  picture by the number in the grant of the model, and the provider's own additions by fixed numbers with their source. A part of
  an unknown kind, a file, a recording or a film has no such number and does not go out.
- **Approvals: the crate owns the seal, the ledger owns the rows.** The seal covers every member of `ApprovalRecord`. A changed row is
  refused, named to the person, and does not block the others. The short code is made from the sealed content and only says which
  question is meant. `use` and `effect` are one step of the store.
- **The devices that may answer for the owner are part of the seal**, and so is who has answered (`harness-approval-v2`). The mark of such a
  device is itself a seal over its ID, name and token, so whoever can only write the ledger cannot give a device this right.
- **A yes needs a person.** Only an owner, a paired device or a paired channel can decide, each with its own grant. A worker, a cron job and
  the system cannot, also when they carry the right name.

## Consequences

- A tool that needs a new place fails inside the sandbox until the place is added by name. The error of the tool is the first sign.
- The seal cannot see that the store went back to an older, rightly sealed row. The ledger must never go back (its journal and its
  backups are the answer), and a restored backup should end every open approval. The same holds for the mark of a device.
- An approval ends by the clock on the wall. When a person sets that clock back, a question and an unused yes live longer by as much.
- A yes for `sh build.sh` is a yes for that text. The approval does not know what the file says when it runs. What it can do is held by the
  sandbox; whoever wants to bind the content puts the digest of the file into the payload.
- Apple may change `sandbox_check` or `sandbox-exec`. Then the test of the wall before each run fails, and nothing runs
  (`ERR_SANDBOX_UNAVAILABLE`). It never falls back to running without a sandbox.
- The highest cost rests on what providers document, and only 804 tokens for tools is a number of theirs. The cost that comes back with
  the answer must be compared with it, and a higher one is an error of the grant.
- A copy of a project has no link that leads out when a run begins. The run can make new ones, so whoever reads the copy afterwards from
  outside must not follow links.
- One command may name 8192 places with 65,536 names on the way to them, and be judged for ten seconds. Over that it is refused, with the advice to
  split it. The folders that its `cd` commands lead to may have 4096 bytes together; a longer way counts as unknown, and a person is asked.
- Each run on macOS has a second process beside it, the warden, which ends the run when the kernel is gone (see [guards](guards.md)).
- There is no limit for memory. Time, processor time, file size, open files, processes and output have one. macOS gives a normal
  program no way to limit the memory of a whole run; on Linux a cgroup could do it, and that is not built.
- On Linux a project without `.git` could get one from a sandboxed command, because `bwrap` cannot refuse a name that does not exist. It is put aside
  after the command like a new file of Ring 2B. Between the two something outside of the sandbox could read it.
- A program that is killed after it has made the folder of a run and before the first file in it (`maker`) leaves an empty folder. A later kernel
  removes it when it is a minute old and only its owner can change it. A file that carries a flag against every change (`chflags uchg`)
  stays with its folder, and every later kernel tries it again. Folders of versions before this file stay when something is in them: they do
  not say whose they are.
- A person or an editor that makes a kept file by hand in the same project while a command runs finds it put aside, and the run names it.
- Two things of a person can still get another name, and the run names both. A link that was there and showed nothing becomes a small text file with
  its target when a package behind it brings a kept file: an earlier command could have made that link. And a file `HEAD` is put aside when a command
  makes the folders `objects` and `refs` beside it.
- A command can change capital letters in the name of a kept file (`mv CLAUDE.md claude.md`), because macOS takes both for one name and lets it
  through. The file and its content stay, and it is still known as the one that was there. A program that looks only for `CLAUDE.md` in a list of
  names would miss it.
  When kernel and command are killed together, nobody looks for new names after that run.
- A command cannot make a folder `.github`, `.vscode`, `.cargo`, `.docker` or `.kube` in a project that has none, because such a folder can also
  arrive full. In one that is there it can make every file that is not kept. A command that names the kept file in it (`cp a .github/workflows/b.yml`)
  is a question of Ring 2B, and its yes opens the way too.
- In a worktree a command reads the shared git data beside the main checkout, and only what git reads for an answer: `HEAD`, `config`,
  `config.worktree`, `packed-refs`, `refs`, `reftable`, `objects`, `info`, `logs`, `shallow` and `worktrees`. The rest of that folder stays closed: a `.env`, a file
  with keys, the hooks, the data of submodules, and in a bare repository the other worktrees with their files. A link there opens nothing.
- Git does not work without its `config`, and people keep tokens in it. In the output of a command and of a job, in the answer of a grown
  part and in what a language server says, the password of an address, a long word before its `:` or `@`, the words of an `extraheader` or
  of an `Authorization:` in an alias, and the value of a setting or of a `name=value` named like a token or a password are taken out like a
  stored secret, also from the settings of a submodule. A word of fewer than eight letters, and one that a program changes first, is not
  found, and neither is one in a file that `include.path` names.
- An `include.path` in the shared settings that leads to a file which the sandbox keeps closed ends every git command of a worktree with
  `unable to access`. The sandbox opens no file because a setting names it.
- What git has in its history can be read by a command that prints it (`git log -p`), also a key that was committed once. The judge refuses such a
  file only when the command names it (`git show HEAD:id_rsa`).
- macOS lets every sandboxed program make shared memory, semaphores and message queues of System V, also when the profile refuses `ipc-sysv*`
  (tried on macOS 26). They outlive the run and are visible to all programs of the user, so two runs could talk to each other through them. The number of
  them is limited by the system, and `ipcs` lists them.

## How to undo it

Each part stands behind one function: `run_sandboxed`, `Engine::check`, `Approvals`. Another sandbox replaces `src/sandbox/seatbelt` or
`src/sandbox/bwrap.rs` and must pass `tests/sandbox.rs`, `tests/warden.rs` and `tests/scope.rs` as they are. A new form of the approval record
gets a new name in the seal. The old name stays readable: a question of the first form is one that nobody but the owner answers.
