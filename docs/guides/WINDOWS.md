# Windows

**Windows is not supported, and nothing here has ever run on it.** What is here is a beginning: the part that would keep a command
locked in on Windows, and the pipe over which the programs would talk. It is written, its decisions are tested on macOS, and the calls to
Windows are only known to compile. The kernel itself, the terminal interface and the page do not run there.

Use a Mac, or Linux, until this page says something else.

## What is there

| Part | What it does | How far it is checked |
|---|---|---|
| `crates/harness-trust/src/windows/names.rs` | Says what a path means on Windows, or refuses it: device names like `NUL.txt`, a second stream (`a.txt:b`), a dot at the end, short names (`PROGRA~1`), other computers | Tested on macOS, with a table of 82 paths |
| `crates/harness-trust/src/windows/pipe.rs` | Says who may talk with the kernel: programs of the same person, on this computer, not locked in, with usual rights and no fewer than the kernel has | Tested on macOS |
| `crates/harness-trust/src/windows/wall.rs` | Works out what a command may reach | Tested on macOS, with a made-up disk |
| `crates/harness-trust/src/windows/native/` | Calls Windows: the container, the rules on files, the job, the pipe | Compiled for Windows, on macOS. **Never run** |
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

Everything else is closed without a rule. When somebody has opened a file that nobody may read for every container, as everything below
`C:\Program Files` is, the command does not start. The harness asks this about each closed file and folder itself, and not about what lies
deeper in a closed folder. A file like `.env` that is made while a command runs is closed when it comes to lie beside
another one of its kind, and open to this command everywhere else in the project. An opened folder cannot be moved, renamed or deleted
while the command runs. A file that an editor saves in this time can be closed to the command when it lies beside a closed one.

There is no network at all. All processes of a command are in one job, with a limit for their number and for their time, and the job ends
all of them with the command. It also keeps the command from the clipboard, from the windows of other programs and from signing the person
out. By the page of Microsoft such a job cannot lie inside of another one, so when the harness itself was started in a job of another
program, no command starts. The tests leave this part out there.

When the harness dies in the middle, its rules stay on the disk. They are for a container that nobody has any more, so they open nothing.
A note says where they are, and the next start takes them away. A file that was moved in between keeps its one.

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
- Whether programs like Node, git and cargo work inside of a container. Others report that git does not start in one, because the device
  `NUL` is closed to it.
- Whether Windows hands a rule down through a link in the project, like the ones in `node_modules`, to the files where it leads. A test
  asks for it.
- How long the rules take in a large project. Windows writes them on every single file in it, before each command and after it. If that is
  too slow, the container has to live as long as the project.

## Try it on Windows

By hand on GitHub: **Actions → windows → Run workflow**. It never begins by itself. In a private repository the time of these computers
counts twice against the free minutes of a month.

On a Windows computer with Rust 1.100.1 and the build tools of Visual Studio, in the folder of the project:

```text
cargo test --locked -p harness-trust --lib
```

The tests of `native` start `cmd.exe`, `curl.exe` and `icacls.exe` in a scratch folder below `.cache`, and open one port of the
computer for itself. They change nothing outside of that folder.

## Go on from here

1. Let the workflow run, and repair what it shows.
2. A pipe that does two things at once (overlapped calls), because the kernel sends news while it answers.
3. The kernel: its socket, its files (`crates/harness-store`) and its path guard (`crates/harness-trust/src/paths`) are written for Unix.
4. Only then the command line, the page and the installer.

The decision about the container is D68 in `docs/DECISIONS.md`.
