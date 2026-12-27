# Windows

**Windows is not supported, and nothing here has ever run on it.** What is here is a beginning: the part that would keep a command
locked in on Windows, and the pipe over which the programs would talk. It is written, its decisions are tested on macOS, and of the calls to
Windows only the types are checked. The kernel itself, the terminal interface and the page do not run there.

Use a Mac, or Linux, until this page says something else.

## What is there

| Part | What it does | How far it is checked |
|---|---|---|
| `crates/harness-trust/src/windows/names.rs` | Says what a path means on Windows, or refuses it: device names like `NUL.txt`, a second stream (`a.txt:b`), a dot at the end, short names (`PROGRA~1`), other computers | Tested on macOS, with a table of 84 paths |
| `crates/harness-trust/src/windows/pipe.rs` | Says who may talk with the kernel: programs of the same person, on this computer, not locked in, with usual rights and no fewer than the kernel has | Tested on macOS |
| `crates/harness-trust/src/windows/wall.rs` | Works out what a command may reach | Tested on macOS, with a made-up disk |
| `crates/harness-trust/src/windows/native/` | Calls Windows: the container, the rules on files, the job, the pipe | Types checked for Windows, on macOS. **Never built or run** |
| `.github/workflows/windows.yml` | Builds and tests all of this on a Windows computer of GitHub | **Never run** |

The secrets of the harness would go to the Credential Manager of Windows. That comes with the library that is used on macOS too, and
nobody has tried it.

## How a command is locked in

Each command gets an AppContainer of its own, the wall that Windows also puts around apps of its store. A program in it reaches a file only
when the file has a rule for this container, or one for every container, as the folder of Windows has. So the harness writes such rules
before the command starts, and takes them away after it:

- the project and the tool folders can be read,
- the private folder of the run, and the folder for results, can be filled,
- files that nobody may read, like `.env`, and every place with keys get no rule. The folder around them is opened piece by piece, because
  others have measured that Windows passes over a rule that refuses something to a container,
- another name of such a file (a hard link) gets none either. A rule belongs to the file, so it would open the file under all its names.

Everything else is closed without a rule. When a file that nobody may read is open for every container, as everything below
`C:\Program Files` is, the command does not start. The harness asks this about each closed file and folder itself, and not about what lies
deeper in a closed folder. Windows also makes a folder of its own for each container, below `AppData\Local\Packages`. The command can fill it,
and it goes with the container.

A file like `.env` that is made while a command runs is closed when it comes to lie beside another one of its kind, and open to this command
everywhere else in the project. The project itself, and each folder that is opened one by one, cannot be moved, renamed or deleted while the
command runs. A file that an editor saves in this time can be closed to the command when it lies beside a closed one, and a file that is moved
away keeps its rule. That one is for a container that nobody has after the run, so it opens nothing.

**One thing stays after a run.** By the pages of Microsoft, Windows works out anew what each file in a folder takes from it whenever a rule of
the folder changes. A file that was moved into the project and has kept the rules of its old folder loses them with that. So does a file with
a second name somewhere else, like those that pnpm links into a project.

The container has no right to use a network, and by the page of Microsoft it reaches none then. **Others have found a way past that** in 2021:
the firewall of Windows lets three programs of the system out (`dmcertinst.exe`, `omadmclient.exe`, `deviceenroller.exe`) and does not ask
whether they run in a container. A command can start other programs, so it could try this. Microsoft did not want to change it, and nobody has
looked here whether it is still so.

All processes of a command are in one job, with a limit for their number and for the time that each of them computes. The time that Windows
itself works for it is not in that limit. The job ends all of them with the command. It also keeps the command from the clipboard, from the
windows of other programs and from signing the person out. By the page of Microsoft such a job cannot lie inside of another one, so when the
harness itself was started in a job of another program, no command starts. The tests leave this part out there.

When the harness dies in the middle, its rules stay on the disk. They are for a container that nobody has any more, so they open nothing.
A note says where they are, and the next start takes them away. When it cannot, because a drive is locked or another program holds a file, no
command runs until it can. The private folder of such a run stays, with what the command has written there, and nothing takes it away.

## What is refused

What Windows cannot hold is refused with `ERR_SANDBOX_UNAVAILABLE`, and never run without the wall:

- **a command that changes the project.** A command could make a file that runs by itself later, like a setting of git, and Windows has no
  rule for the name of a file that is not there yet. On macOS and Linux the harness has other means for that.
- **a command with a network.** A container cannot reach the proxy that writes down what goes out.
- **a program that is no `.exe`.** For a `.bat` or `.cmd` Windows starts its shell, and that reads the words of the command once more.
- **a harness that was started as administrator.** Its rights go past the rules of files.

Three limits do not exist on Windows and are not held: the size of one file, the number of open files, and the time between asking a
command to end and ending it.

## What nobody knows yet

- Whether each call does what its page at Microsoft says. This is the first thing that the workflow shows.
- Whether the way past the missing network, from above, is still open.
- Whether a usual terminal starts programs in a job of its own. Then no command runs in it.
- Whether programs like Node, Python, git and cargo work inside of a container. Others have measured that the device `NUL` is closed there,
  so that Python starts no other program with it, and that Node waits for ever when it reads what another program writes.
- Whether Windows hands a rule down through a link in the project, like the ones in `node_modules`, to the files where it leads, or takes
  one back through a link that the command has made in the folder for results. Two tests ask for it.
- Whether the variables `TEMP`, `TMP` and `LOCALAPPDATA` lead into the private folder. By the page of Microsoft, Windows leads them into the
  folder that it makes for the container.
- Which programs read their words by rules of their own, like `cmd.exe`, or in the old code page of the computer. The harness gives every
  word letter by letter, but for the second kind Windows can make a `"` of a wide `＂`, and then one word becomes two.
- How long the rules take in a large project. Windows writes them on every single file in it, before each command and after it. If that is
  too slow, the container has to live as long as the project.

## Try it on Windows

By hand on GitHub: **Actions → windows → Run workflow**. It never begins by itself. In a private repository a minute of these computers
costs more than one on Linux, and it goes off what GitHub gives for a month.

On a Windows computer with Rust 1.100.1 ([what the public check takes](../../.github/workflows/windows.yml)) and the build tools of Visual Studio, in the folder of the project:

<!-- check: reason it runs on Windows, and the guides are checked on macOS -->
```bash
cargo test --locked -p harness-trust --lib
```

The tests of `native` start `cmd.exe`, `curl.exe` and `icacls.exe` in a scratch folder below `.cache`, and open one port of the
computer for itself. Outside of that folder they make only their containers, which Windows keeps below `AppData`, and take them away again.

## Go on from here

1. Let the workflow run, and repair what it shows.
2. A pipe that does two things at once (overlapped calls), because the kernel sends news while it answers.
3. The kernel: its socket, its files (`crates/harness-store`) and its path guard (`crates/harness-trust/src/paths`) are written for Unix.
4. Only then the command line, the page and the installer.

Why it is a container stands in [the decisions](../DECISIONS.md), number `D68`.

## Where this comes from

Read on 2026-12-26, and tried by nobody here:

- What a container may do: [Launch an AppContainer](https://learn.microsoft.com/en-us/windows/win32/secauthz/implementing-an-appcontainer).
- How rules go down to the files in a folder:
  [Automatic Propagation of Inheritable ACEs](https://learn.microsoft.com/en-us/windows/win32/secauthz/automatic-propagation-of-inheritable-aces).
- That a job which closes the screen lies in no other one: [Nested Jobs](https://learn.microsoft.com/en-us/windows/win32/procthread/nested-jobs).
- What the network of a container is, and the way past it:
  [Understanding Network Access in Windows AppContainers](https://projectzero.google/2021/08/understanding-network-access-windows-app.html).
- That a rule which refuses is passed over: [Sandy, internals](https://ahrvoje.github.io/sandy_cli/internals.html). No page of Microsoft
  says it.
- What programs meet in a container:
  [Agent tool chains inside AppContainer](https://techbytes.app/posts/how-to-make-agent-tool-chains-work-inside-appcontainer/), which tells
  what somebody else has measured, without the version of Windows.
