//! The warden that ends a run on macOS when the kernel is gone: what it holds, who can reach it, and when it ends. The kill of
//! a real kernel is in `crates/harness-kernel/tests/trust_warden.rs`.
//!
//! These tests send signals only to the warden and the commands that they started themselves, by their process ids.
#![cfg(target_os = "macos")]
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{probe_path, warden};
use harness_trust::sandbox::warden::{end_left_runs, watch};
use harness_trust::sandbox::{End, Outcome, Sandbox, SandboxSpec, Stop};
use harness_trust::{Code, Result};
use nix::fcntl::{FcntlArg, FdFlag, fcntl};
use nix::sys::signal::{Signal, kill};
use nix::sys::stat::Mode;
use nix::unistd::{Pid, mkfifo};
use std::collections::BTreeSet;
use std::fs;
use std::io::Write;
use std::os::unix::fs::{PermissionsExt, symlink};
use std::path::{Path, PathBuf};
use std::process::Command;
use std::thread;
use std::time::{Duration, Instant};

struct Place {
    _folder: tempfile::TempDir,
    project: PathBuf,
}

fn place() -> Place {
    let folder = tempfile::tempdir().unwrap();
    let project = folder.path().canonicalize().unwrap().join("έργο");
    fs::create_dir(&project).unwrap();
    Place {
        _folder: folder,
        project,
    }
}

impl Place {
    /// Runs a shell text that may write in the project and start the probe. It ends after 30 seconds at the latest.
    fn run(&self, text: &str) -> Result<Outcome> {
        let probe = probe_path();
        let argv = ["/bin/sh", "-c", text, "sh", probe.to_str().unwrap()];
        let mut spec = SandboxSpec::new(
            argv.iter().map(|word| (*word).to_owned()).collect(),
            &self.project,
        );
        spec.writable = vec![self.project.clone()];
        spec.tools = vec![probe_path()];
        spec.limits.wall = Duration::from_secs(30);
        spec.limits.grace = Duration::from_millis(300);
        Sandbox::of_this_machine(warden())?.run(&spec, &Stop::default())
    }

    /// The same, while this test looks at it. `look` gets the private folder of the run.
    fn run_and(&self, text: &str, look: impl FnOnce(&Path)) -> Result<Outcome> {
        thread::scope(|scope| {
            let running =
                scope.spawn(|| self.run(&format!("echo \"$HOME\" > .h; mv .h home\n{text}")));
            look(&self.private_folder());
            running.join().unwrap()
        })
    }

    /// The private folder, once the command has said where it is.
    fn private_folder(&self) -> PathBuf {
        let home = wait_for(|| fs::read_to_string(self.project.join("home")).ok());
        Path::new(home.trim())
            .ancestors()
            .nth(2)
            .unwrap()
            .to_path_buf()
    }

    fn says(&self, name: &str, text: &str) {
        let first = self.project.join(".said");
        fs::write(&first, text).unwrap();
        fs::rename(first, self.project.join(name)).unwrap();
    }
}

fn wait_for<T>(mut look: impl FnMut() -> Option<T>) -> T {
    let start = Instant::now();
    loop {
        if let Some(found) = look() {
            return found;
        }
        assert!(
            start.elapsed() < Duration::from_secs(120),
            "it does not come"
        );
        thread::sleep(Duration::from_millis(5));
    }
}

/// The processes with this text among their words.
fn with_words(text: &str) -> Vec<i32> {
    let done = Command::new("/bin/ps")
        .args(["-axo", "pid=,command="])
        .output()
        .unwrap();
    String::from_utf8_lossy(&done.stdout)
        .lines()
        .filter(|line| line.contains(text))
        .map(|line| line.split_whitespace().next().unwrap().parse().unwrap())
        .collect()
}

/// The warden of a run: the one process with its private folder as its last word.
fn warden_of(folder: &Path) -> i32 {
    let found = with_words(&format!("sandbox-warden {}", folder.display()));
    assert_eq!(found.len(), 1, "{found:?}");
    found[0]
}

/// Who has which file open, of all programs of this user.
fn open_files() -> Vec<(i32, PathBuf)> {
    let user = nix::unistd::getuid().to_string();
    let done = Command::new("/usr/sbin/lsof")
        .args(["-n", "-P", "-w", "-u", &user, "-F", "pn"])
        .output()
        .unwrap();
    let mut pid = 0;
    let mut found = Vec::new();
    for line in String::from_utf8_lossy(&done.stdout).lines() {
        match line.split_at(1) {
            ("p", number) => pid = number.parse().unwrap(),
            ("n", name) => found.push((pid, PathBuf::from(name))),
            _ => {}
        }
    }
    found
}

/// A child with the write end would keep the pipe open after the kernel, and the warden would wait for ever. So many commands
/// start at the same time, and each of them looks at all pipes that are open.
#[test]
fn only_the_kernel_and_the_warden_have_the_pipe() {
    let own = std::process::id().cast_signed();
    for _ in 0..3 {
        let places: Vec<Place> = (0..6).map(|_| place()).collect();
        thread::scope(|scope| {
            let running: Vec<_> = places
                .iter()
                .map(|place| {
                    scope.spawn(|| {
                        place.run("echo \"$HOME\" > .h; mv .h home; while [ ! -e end ]; do sleep 0.05; done")
                    })
                })
                .collect();
            let folders: Vec<PathBuf> = places.iter().map(Place::private_folder).collect();
            let files = open_files();
            let holders = |folder: &PathBuf| -> BTreeSet<i32> {
                let of_pipe = files
                    .iter()
                    .filter(|(_, file)| *file == folder.join("life"));
                of_pipe.map(|(pid, _)| *pid).collect()
            };
            let found: Vec<_> = folders
                .iter()
                .map(|folder| (holders(folder), warden_of(folder)))
                .collect();
            for place in &places {
                place.says("end", "");
            }
            for command in running {
                assert_eq!(command.join().unwrap().unwrap().end, End::Exited(0));
            }
            for (holders, warden) in found {
                assert_eq!(holders, BTreeSet::from([own, warden]));
            }
        });
    }
}

/// The warden lives as long as its command. With a copy of a pipe of another run it would keep that run waiting.
#[test]
fn the_warden_has_no_open_file_of_its_kernel() {
    let place = place();
    let path = place.project.join("open");
    let file = fs::File::create(&path).unwrap();
    fcntl(&file, FcntlArg::F_SETFD(FdFlag::empty())).unwrap();
    let outcome = place.run_and("while [ ! -e end ]; do sleep 0.05; done", |folder| {
        let warden = warden_of(folder);
        let holders = open_files().into_iter().filter(|(_, name)| *name == path);
        let holders: BTreeSet<i32> = holders.map(|(pid, _)| pid).collect();
        place.says("end", "");
        assert!(holders.contains(&std::process::id().cast_signed()));
        assert!(!holders.contains(&warden), "{holders:?} {warden}");
    });
    assert_eq!(outcome.unwrap().end, End::Exited(0));
}

#[test]
fn nothing_inside_reaches_the_warden() {
    let place = place();
    let text = "while [ ! -e warden ]; do sleep 0.02; done; pid=$(cat warden); top=${HOME%/in/home}
        \"$1\" signal \"$pid\"; kill -9 \"$pid\" 2>/dev/null; echo $?; kill -9 -- \"-$pid\" 2>/dev/null; echo $?
        \"$1\" write \"$top/life\"; \"$1\" read \"$top/life\"; \"$1\" write \"$top/ready\"; \"$1\" remove \"$top/life\"
        \"$1\" write \"$top/held\"; \"$1\" read \"$top/held\"; \"$1\" remove \"$top/held\"
        \"$1\" rename \"$top/in\" \"$top/other\"; \"$1\" arguments \"$pid\" sandbox-warden";
    let mut pid = 0;
    let outcome = place
        .run_and(text, |folder| {
            pid = warden_of(folder);
            place.says("warden", &pid.to_string());
        })
        .unwrap();
    let said = String::from_utf8_lossy(&outcome.stdout).into_owned();
    let refused = "refused\n";
    assert_eq!(
        said,
        format!("{refused}1\n1\n{}", refused.repeat(9)),
        "{outcome:?}"
    );
    assert_eq!(outcome.end, End::Exited(0));
}

/// The programs that hide end by themselves after 20 seconds. Later than this nobody can say who ended them.
const EARLY: Duration = Duration::from_secs(19);

/// A program that tries to be overlooked at the end of its run, in a session of its own. It says every moment that it is there,
/// and ends by itself after a while.
fn hides(before: &str, start: &str, body: &str) -> Place {
    let place = place();
    let mark = format!(
        "mark-hide-{}-{}",
        std::process::id(),
        body.len() + before.len() + start.len()
    );
    let perl = format!(
        "exit if fork; POSIX::setsid(); $SIG{{TERM}} = \"IGNORE\"; my $end = time + 20;
         sub here {{ exit if time > $end; open my $f, \">>\", \"alive\"; print $f \"x\"; close $f }} {body}"
    );
    let text = format!(
        "own=${{HOME%/home}}; {before}
         {start} /usr/bin/perl -MPOSIX -MTime::HiRes=sleep -e '{perl}' {mark} || touch refused
         for i in 1 2 3 4 5 6 7 8 9 10; do [ -e alive ] || sleep 0.1; done"
    );
    let since = Instant::now();
    let outcome = place.run(&text).unwrap();
    assert_eq!(outcome.end, End::Exited(0), "{outcome:?}");
    let size = || fs::metadata(place.project.join("alive")).map_or(0, |meta| meta.len());
    let at_the_end = size();
    thread::sleep(Duration::from_millis(400));
    assert!(since.elapsed() < EARLY, "too slow to say who ended it");
    assert_eq!(
        size(),
        at_the_end,
        "it is still there: {before} {start} {body}"
    );
    assert_eq!(
        with_words(&mark),
        Vec::<i32>::new(),
        "{before} {start} {body}"
    );
    assert!(
        at_the_end > 0 || place.project.join("refused").exists(),
        "it was never there: {outcome:?}"
    );
    place
}

const STAYS: &str = "while (1) { here(); sleep 0.02 }";

#[test]
fn a_run_that_takes_its_signs_away_is_still_found() {
    drop(hides(
        "rm -rf \"$own\"/sign \"$own\"/go \"$HOME\";",
        "",
        STAYS,
    ));
}

/// The file that says who belongs to a run is beside its folder, and the run can change its content and nothing else.
#[test]
fn a_run_cannot_take_the_file_away_that_names_it() {
    // `rm` and `mv` look at a file first and give up there. These calls go to the system without a look.
    let away = "top=${own%/in}; for path in \"$top/member\" \"$top\"; do /usr/bin/perl -e 'my $path = shift;
         print \"gone\" if unlink($path) or rmdir($path) or rename($path, \"moved\") or rename($path, \"$ENV{HOME}/moved\")
             or chmod(0, $path) or link($path, \"other\") or rename(\"notes\", $path)' \"$path\"; done > gone
         chflags uchg \"$top/member\" 2>/dev/null; echo x > \"$top/member\" && touch changed;";
    let place = hides(away, "", STAYS);
    assert_eq!(fs::read_to_string(place.project.join("gone")).unwrap(), "");
    // The test did speak of the right file.
    assert!(place.project.join("changed").exists());
}

#[test]
fn a_run_that_closes_its_folder_is_still_found() {
    drop(hides("chmod 000 \"$own\"/sign \"$own\";", "", STAYS));
}

/// The system starts no sandbox in a sandbox. With other rules a program would look like a stranger.
#[test]
fn a_second_sandbox_hides_nobody() {
    let other = "/usr/bin/sandbox-exec -p \"(version 1)(allow default)(deny file-write-mode)\"";
    drop(hides("", other, STAYS));
}

/// Each process of it lives for a moment only: when somebody asks about it, it has ended, and its child is there.
#[test]
fn a_program_that_changes_its_process_all_the_time_is_still_found() {
    drop(hides("", "", "while (1) { here(); exit if fork }"));
}

/// It stays one process and starts another program all the time. A signal is for one process with one program, so the one that was
/// asked is often gone, and the next look asks again.
#[test]
fn a_program_that_starts_itself_again_all_the_time_is_still_found() {
    let own = r#"open my $f, ">>", "alive"; print $f "x"; close $f; exit if time > $ARGV[1]; exec $^X, "-e", $ARGV[0], @ARGV"#;
    let body = format!(r#"my $own = q{{{own}}}; exec $^X, "-e", $own, $own, $end, $ARGV[0]"#);
    let place = hides("", "", &body);
    assert!(fs::metadata(place.project.join("alive")).unwrap().len() > 1);
}

/// The same as fast as the system can, alone and in a small crowd. Each letter in the file stands for a hundred processes, and the
/// command ends after a few hundred of each. It counts in its own process, because they leave no room for another one.
#[test]
fn the_fastest_change_of_processes_is_still_found() {
    for crowd in [1, 8] {
        let place = place();
        let enough = 3 * crowd;
        let text = format!(
            "for i in $(seq {crowd}); do \"$1\" hop 20 alive </dev/null >/dev/null 2>&1 & done; wait
             exec /usr/bin/perl -e 'select undef, undef, undef, 0.01 while (-s \"alive\" || 0) < {enough}'"
        );
        let start = Instant::now();
        let outcome = place.run(&text).unwrap();
        assert_eq!(outcome.end, End::Exited(0), "{outcome:?}");
        let size = || fs::metadata(place.project.join("alive")).unwrap().len();
        let at_the_end = size();
        assert!(outcome.left_behind > 0, "nobody was found: {outcome:?}");
        assert!(at_the_end >= enough, "{at_the_end}");
        thread::sleep(Duration::from_millis(400));
        assert!(start.elapsed() < EARLY, "too slow to say who ended it");
        assert_eq!(size(), at_the_end, "one of {crowd} is still there");
    }
}

#[test]
fn the_warden_ends_with_its_command_and_the_folder_is_gone() {
    let place = place();
    let mut seen = PathBuf::new();
    let outcome = place
        .run_and(
            "while [ ! -e end ]; do sleep 0.02; done; exit 3",
            |folder| {
                folder.clone_into(&mut seen);
                assert!(folder.join("ready").exists());
                // It has a group of its own, and nothing of the kernel or the command but the name of the folder.
                let pid = warden_of(folder).to_string();
                let about = |what: &str| {
                    let done = Command::new("/bin/ps")
                        .args(["eww", "-o", what, "-p", &pid])
                        .output();
                    String::from_utf8(done.unwrap().stdout)
                        .unwrap()
                        .trim()
                        .to_owned()
                };
                assert_eq!(about("pgid="), pid);
                let words = format!(
                    "{} sandbox-warden {}",
                    probe_path().display(),
                    folder.display()
                );
                assert_eq!(about("command="), words);
                place.says("end", "");
            },
        )
        .unwrap();
    assert_eq!(outcome.end, End::Exited(3));
    assert_eq!(with_words(seen.to_str().unwrap()), Vec::<i32>::new());
    assert!(!seen.exists());
}

/// The temporary files of a command lie in the folder too, and it can give them names that fill a whole path.
#[test]
fn no_name_that_a_command_gives_keeps_the_folder_there() {
    let place = place();
    let mut seen = PathBuf::new();
    let text = format!(
        "long={}; cd \"$HOME/..\" && /bin/mkdir $long && cd $long && : > $long && echo made",
        "α".repeat(255)
    );
    let outcome = place
        .run_and(&text, |folder| folder.clone_into(&mut seen))
        .unwrap();
    assert_eq!(outcome.end, End::Exited(0), "{outcome:?}");
    assert_eq!(outcome.stdout, b"made\n");
    assert!(!seen.exists(), "{:?}", fs::read_dir(seen.join("in")));
}

/// Without its warden a command would outlive the kernel, so it does not go on.
#[test]
fn a_command_does_not_go_on_without_its_warden() {
    let place = place();
    let mark = format!("mark-alone-{}", std::process::id());
    let mut seen = PathBuf::new();
    let text = format!("exec /usr/bin/perl -e '$SIG{{TERM}} = \"IGNORE\"; sleep 25' {mark}");
    let start = Instant::now();
    let error = place
        .run_and(&text, |folder| {
            folder.clone_into(&mut seen);
            // The warden is a child of this test.
            kill(Pid::from_raw(warden_of(folder)), Signal::SIGKILL).unwrap();
        })
        .unwrap_err();
    assert_eq!(error.code(), Code::SandboxTeardown, "{error}");
    assert!(start.elapsed() < Duration::from_secs(20));
    assert_eq!(with_words(&mark), Vec::<i32>::new());
    assert!(!seen.exists());
}

/// A folder as a kernel makes it.
fn private(top: &Path) -> PathBuf {
    let folder = top.canonicalize().unwrap().join("harness-box-test");
    fs::create_dir_all(folder.join("in")).unwrap();
    for name in ["in/sign", "in/go", "canary", "member"] {
        fs::write(folder.join(name), "x").unwrap();
    }
    // The moment at which the run began: later than every program here, so none can belong to it.
    fs::write(folder.join("held"), u64::MAX.to_string()).unwrap();
    mkfifo(&folder.join("life"), Mode::S_IRUSR | Mode::S_IWUSR).unwrap();
    folder
}

/// The kernel was killed before its warden came to the pipe.
#[test]
fn a_warden_that_comes_too_late_still_clears_up() {
    let top = tempfile::tempdir().unwrap();
    let folder = private(top.path());
    watch(&folder).unwrap();
    assert!(!folder.exists());
}

/// The kernel has said that nothing is left, and was killed before it could remove the folder.
#[test]
fn a_warden_removes_the_folder_also_after_the_last_word() {
    let top = tempfile::tempdir().unwrap();
    let folder = private(top.path());
    let mut life = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(folder.join("life"))
        .unwrap();
    life.write_all(b"d").unwrap();
    // The pipe is still open: the word alone is enough.
    watch(&folder).unwrap();
    assert!(!folder.exists());
}

/// Somebody killed a kernel and its wardens. The next kernel looks for such folders, and for no other ones.
#[test]
fn the_next_kernel_takes_only_the_folder_of_a_run_that_nobody_watches() {
    let top = tempfile::tempdir().unwrap();
    let real = top.path().canonicalize().unwrap();
    let named = |name: &str| {
        let folder = private(top.path()).join("ready");
        fs::write(&folder, "").unwrap();
        let place = real.join(name);
        fs::rename(folder.parent().unwrap(), &place).unwrap();
        place
    };
    let left = [named("harness-box-1"), named("harness-box-2")];
    let watched = named("harness-box-watched");
    let _kernel = fs::OpenOptions::new()
        .read(true)
        .write(true)
        .open(watched.join("life"))
        .unwrap();
    // Its kernel is about to open the pipe, and has no command yet.
    let new = named("harness-box-new");
    fs::remove_file(new.join("ready")).unwrap();
    let other = named("documents");
    let without = named("harness-box-without");
    fs::remove_file(without.join("life")).unwrap();
    let link = real.join("harness-box-link");
    symlink(&other, &link).unwrap();
    // Its warden still works. Two of them at once would take the folder away from each other, and without the folder nobody
    // knows who belongs to the run.
    let worked = named("harness-box-worked");
    let _warden = {
        let file = fs::File::open(worked.join("held")).unwrap();
        file.try_lock().unwrap();
        file
    };
    watch(&worked).unwrap_err();
    // Nobody knows when it began, so nobody can be judged.
    let timeless = named("harness-box-timeless");
    fs::write(timeless.join("held"), "").unwrap();
    // Without its two files nobody can be judged, so nobody is looked for.
    let damaged = named("harness-box-damaged");
    fs::remove_file(damaged.join("canary")).unwrap();
    end_left_runs(top.path());
    for folder in left {
        assert!(!folder.exists(), "{}", folder.display());
    }
    for folder in [
        watched, new, other, without, link, worked, damaged, timeless,
    ] {
        assert!(folder.join("in/sign").exists(), "{}", folder.display());
    }
    end_left_runs(&real.join("not there"));
}

/// A program that was killed while it began a run leaves a folder without a ready warden, and nobody else ever comes for it. The next
/// kernel does, when it is certain that this program is gone.
#[test]
fn the_next_kernel_removes_what_a_killed_program_had_just_begun() {
    let top = tempfile::tempdir().unwrap();
    let real = top.path().canonicalize().unwrap();
    let begun = |name: &str, seconds: u64| {
        let folder = private(top.path());
        let maker = fs::File::create(folder.join("maker")).unwrap();
        let then = std::time::SystemTime::now() - Duration::from_secs(seconds);
        maker.set_modified(then).unwrap();
        let place = real.join(name);
        fs::rename(folder, &place).unwrap();
        (place, maker)
    };
    let with_pipe = begun("harness-box-pipe", 100).0;
    // It was killed before it had made everything.
    let half = begun("harness-box-half", 100).0;
    for name in ["life", "held", "member", "canary", "in/go"] {
        fs::remove_file(half.join(name)).unwrap();
    }
    // A test was killed while it had moved the folder.
    let moved = begun("harness-box-x.moved", 100).0;
    let gone = [with_pipe, half, moved];

    let (alive, maker) = begun("harness-box-alive", 100);
    maker.try_lock().unwrap();
    // Its program may not have come to the lock yet.
    let young = begun("harness-box-young", 5).0;
    // Its warden has begun to clear up.
    let worked = begun("harness-box-worked", 100).0;
    let warden = fs::File::open(worked.join("held")).unwrap();
    warden.try_lock().unwrap();
    // The pipe of this one is gone, and somebody still holds the folder: a look without it would prove nothing.
    let looked = begun("harness-box-looked", 100).0;
    fs::remove_file(looked.join("life")).unwrap();
    let looking = fs::File::open(looked.join("held")).unwrap();
    looking.try_lock().unwrap();
    // Nobody can ask who holds this one.
    let unasked = begun("harness-box-unasked", 100).0;
    fs::remove_file(unasked.join("life")).unwrap();
    fs::set_permissions(unasked.join("held"), fs::Permissions::from_mode(0o000)).unwrap();
    // Nobody can say who made these: an older version, or somebody else.
    let (unsigned, _) = begun("harness-box-unsigned", 100);
    fs::remove_file(unsigned.join("maker")).unwrap();
    let (linked, _) = begun("harness-box-linked", 100);
    fs::rename(linked.join("maker"), linked.join("old")).unwrap();
    symlink(linked.join("old"), linked.join("maker")).unwrap();
    let other = begun("documents", 100).0;
    let link = real.join("harness-box-link");
    symlink(&other, &link).unwrap();
    // A program could have begun in it, and nobody can say which.
    let damaged = begun("harness-box-damaged", 100).0;
    fs::remove_file(damaged.join("canary")).unwrap();

    end_left_runs(top.path());
    for folder in gone {
        assert!(!folder.exists(), "{}", folder.display());
    }
    for folder in [
        alive, young, worked, looked, unasked, unsigned, linked, other, link, damaged,
    ] {
        assert!(folder.join("in/sign").exists(), "{}", folder.display());
    }
}

/// A kernel starts while another one begins a run. The warden of that run has to get hold of its folder at once. Each folder is
/// tried once: a program that another test starts has a copy of every open file for a moment, and with it the hold.
#[test]
fn a_new_kernel_does_not_disturb_a_warden_that_is_starting() {
    use std::sync::atomic::{AtomicBool, Ordering};
    let top = tempfile::tempdir().unwrap();
    let (is_over, looks) = (AtomicBool::new(false), top.path());
    // The other thread ends also when something here is not as it should be.
    struct Over<'a>(&'a AtomicBool);
    impl Drop for Over<'_> {
        fn drop(&mut self) {
            self.0.store(true, Ordering::SeqCst);
        }
    }
    let refused = thread::scope(|scope| {
        let _over = Over(&is_over);
        scope.spawn(|| {
            while !is_over.load(Ordering::SeqCst) {
                end_left_runs(looks);
            }
        });
        let mut refused = 0;
        for _ in 0..400 {
            let folder = private(looks);
            thread::sleep(Duration::from_micros(200));
            let held = fs::File::open(folder.join("held")).unwrap();
            refused += usize::from(held.try_lock().is_err());
            assert!(folder.join("in/sign").exists());
            fs::remove_dir_all(folder).unwrap();
        }
        refused
    });
    assert_eq!(refused, 0);
}

/// It removes a folder with everything in it, so it takes no other one.
#[test]
fn the_warden_takes_only_a_private_folder() {
    let top = tempfile::tempdir().unwrap();
    let real = private(top.path());
    let other = real.with_file_name("documents");
    fs::rename(&real, &other).unwrap();
    let link = real.with_file_name("harness-box-link");
    symlink(&other, &link).unwrap();
    let without = real.with_file_name("harness-box-without");
    fs::create_dir(&without).unwrap();
    fs::write(without.join("life"), "a file").unwrap();
    for wrong in [
        other.clone(),
        link,
        without.clone(),
        without.join("../documents"),
        real.with_file_name("harness-box-missing"),
        PathBuf::from("harness-box-relative"),
        PathBuf::from("/"),
    ] {
        let error = watch(&wrong).unwrap_err();
        assert_eq!(error.code(), Code::SandboxSpec, "{}", wrong.display());
    }
    assert!(other.join("in/sign").exists() && without.join("life").exists());
}
