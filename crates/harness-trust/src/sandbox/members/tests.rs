use super::*;
#[cfg(target_os = "macos")]
use std::process::{Child, Command};

/// A program of a test. It ends with the test, also when the test fails in the middle.
#[cfg(target_os = "macos")]
struct Own(Child);

#[cfg(target_os = "macos")]
impl Own {
    fn start(program: &str, words: &[&str]) -> Self {
        Self(Command::new(program).args(words).spawn().unwrap())
    }

    fn pid(&self) -> Pid {
        Pid::from_raw(self.0.id().cast_signed())
    }

    fn end(&mut self) {
        // intentionally ignored: it may have ended already.
        let _ = self.0.kill();
        // intentionally ignored: the same.
        let _ = self.0.wait();
    }
}

#[cfg(target_os = "macos")]
impl Drop for Own {
    fn drop(&mut self) {
        self.end();
    }
}

#[test]
fn this_program_runs_and_belongs_to_no_run() {
    let folder = PrivateFolder::new().unwrap();
    assert!(of_user().unwrap().contains(&Pid::this()));
    assert!(!is_member(Pid::this(), &folder));
    assert!(!is_member(Pid::from_raw(1), &folder));
    let mut looks = Looks::new(&folder);
    let last =
        std::iter::repeat_with(|| looks.look(None).unwrap()).find(|look| *look != Look::Unsure);
    assert_eq!(last, Some(Look::Nobody));
}

/// The system answers about an ended process as if it were in another sandbox. It must not count as one that was asked.
#[cfg(target_os = "macos")]
#[test]
fn a_look_at_an_ended_process_proves_nothing() {
    let folder = PrivateFolder::new().unwrap();
    let mut ended = Command::new("/usr/bin/true").spawn().unwrap();
    let pid = Pid::from_raw(ended.id().cast_signed());
    while getpgid(Some(pid)).is_ok() {
        std::thread::yield_now();
    }
    // It is still in the list, because nobody has collected it.
    assert!(of_user().unwrap().contains(&pid));
    assert_eq!(member(pid, &folder), Member::Ended);
    let mut looks = Looks::new(&folder);
    assert_eq!(looks.look(None).unwrap(), Look::Unsure);
    assert!(looks.ended.contains(&pid));
    // From the second look on it is known, and does not hold up the answer.
    let last =
        std::iter::repeat_with(|| looks.look(None).unwrap()).find(|look| *look != Look::Unsure);
    assert_eq!(last, Some(Look::Nobody));
    ended.wait().unwrap();
    assert_eq!(member(pid, &folder), Member::Ended);
    assert!(!of_user().unwrap().contains(&pid));
}

/// One of the lists that a look gets in these tests: with a single process in it, or with nobody.
#[cfg(target_os = "macos")]
fn only(pid: Pid) -> impl Fn() -> Result<Vec<Pid>> {
    move || Ok(vec![pid])
}

/// Ends an own child and waits until the system knows it. It stays in the list, because nobody collects it.
#[cfg(target_os = "macos")]
fn ends(child: &Own) {
    nix::sys::signal::kill(child.pid(), Signal::SIGKILL).unwrap();
    while getpgid(Some(child.pid())).is_ok() {
        std::thread::yield_now();
    }
}

/// On a busy machine some program of the person ends during every look. It was a stranger, so it has left nobody of the run behind.
#[cfg(target_os = "macos")]
#[test]
fn the_end_of_a_stranger_does_not_hold_up_the_answer() {
    let folder = PrivateFolder::new().unwrap();
    let free = Own::start("/bin/sleep", &["20"]);
    let mut looks = Looks::new(&folder);
    let list = only(free.pid());
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
    ends(&free);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);

    // The same number, but it was not in every list since: this one could be another process.
    let free = Own::start("/bin/sleep", &["20"]);
    let list = only(free.pid());
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
    assert_eq!(looks.look_at(|| Ok(vec![]), None).unwrap(), Look::Nobody);
    ends(&free);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Unsure);
}

/// The command is free until it has entered its sandbox. Then it can start others and end, before it is asked again.
#[cfg(target_os = "macos")]
#[test]
fn the_end_of_the_command_is_looked_at_again_although_it_was_free_before() {
    let folder = PrivateFolder::new().unwrap();
    let command = Own::start("/bin/sleep", &["20"]);
    let mut looks = Looks::with_command(&folder, command.pid());
    let list = only(command.pid());
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
    ends(&command);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Unsure);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
}

/// One of the run was never a stranger, whoever asked how often.
#[cfg(target_os = "macos")]
#[test]
fn the_end_of_a_member_is_looked_at_again() {
    let folder = PrivateFolder::new().unwrap();
    let mut one = of_the_run(&folder);
    wait_for(&mut one, &folder);
    let mut looks = Looks::new(&folder);
    let list = only(one.pid());
    // A number that a stranger had before: what the process is now counts.
    looks.strangers.insert(one.pid());
    looks.before.insert(one.pid());
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Found(1));
    ends(&one);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Unsure);
    assert_eq!(looks.look_at(&list, None).unwrap(), Look::Nobody);
}

/// Where a test moves the folder of a run. It goes also when the test fails before it has brought it back.
struct Away(std::path::PathBuf);

impl Away {
    fn of(folder: &PrivateFolder) -> Self {
        Self(folder.top().with_extension("moved"))
    }
}

impl Drop for Away {
    fn drop(&mut self) {
        // intentionally ignored: mostly nothing is there.
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

/// Somebody outside moves the folder of the run away and back during a look. Meanwhile a program of the run looks like a stranger, and
/// both ends of the look see nothing of it. Nobody may say then that none is left, or that this one is a stranger from now on.
#[cfg(target_os = "macos")]
#[test]
fn an_answer_without_the_folder_makes_no_stranger() {
    let folder = PrivateFolder::new().unwrap();
    let mut one = of_the_run(&folder);
    wait_for(&mut one, &folder);
    let gone = Own::start("/usr/bin/true", &[]);
    while getpgid(Some(gone.pid())).is_ok() {
        std::thread::yield_now();
    }
    let place = folder.top().to_path_buf();
    let moved = Away::of(&folder);
    let away = &moved.0;
    for all in [vec![one.pid()], vec![one.pid(), gone.pid()]] {
        let mut looks = Looks::new(&folder);
        let list = || Ok(all.clone());
        let answer = looks.look_by(
            list,
            |pid| {
                std::fs::rename(&place, away).unwrap();
                let answer = member(pid, &folder);
                std::fs::rename(away, &place).unwrap();
                answer
            },
            None,
        );
        assert_eq!(answer.unwrap(), Look::Unsure);
        assert!(looks.strangers.is_empty());
        let answer = looks.look_at(list, None).unwrap();
        assert!(matches!(answer, Look::Found(1)), "{answer:?}");
    }
    // And whoever was a stranger is asked anew after a look that found no folder.
    let free = Own::start("/bin/sleep", &["20"]);
    let mut looks = Looks::new(&folder);
    assert_eq!(looks.look_at(only(free.pid()), None).unwrap(), Look::Nobody);
    assert!(looks.strangers.contains(&free.pid()));
    std::fs::rename(&place, away).unwrap();
    assert_eq!(looks.look_at(only(free.pid()), None).unwrap(), Look::Lost);
    std::fs::rename(away, &place).unwrap();
    assert!(looks.strangers.is_empty());
    assert_eq!(looks.look_at(only(free.pid()), None).unwrap(), Look::Nobody);
}

/// Every member gets a signal at the end of a run, so a stranger that is taken for one would be killed. This test only
/// asks and sends nothing.
#[cfg(target_os = "macos")]
#[test]
fn a_program_that_enters_another_sandbox_is_never_a_member() {
    let folder = PrivateFolder::new().unwrap();
    let canary = folder.canary().canonicalize().unwrap();
    let place = canary.parent().unwrap().to_str().unwrap();
    let profile = format!("(version 1)(allow default)(deny file-write* (subpath \"{place}\"))");
    let mut asked = 0;
    let mut taken = 0;
    for _ in 0..300 {
        let mut stranger = Command::new("/usr/bin/sandbox-exec")
            .args(["-p", &profile, "/usr/bin/true"])
            .spawn()
            .unwrap();
        let pid = Pid::from_raw(stranger.id().cast_signed());
        while stranger.try_wait().unwrap().is_none() {
            taken += usize::from(is_member(pid, &folder));
            asked += 1;
        }
    }
    assert!(asked > 300, "{asked}");
    assert_eq!(
        taken, 0,
        "a stranger was taken for a member, in {asked} questions"
    );
}

#[test]
fn a_table_of_mounts_names_the_folder_of_its_run() {
    let table = "36 35 98:0 / / ro - ext4 /dev/root ro\n40 36 98:0 /x /tmp/harness-box-a/in rw,nosuid - ext4 /dev/root rw\n";
    assert!(has_mount(
        table,
        std::path::Path::new("/tmp/harness-box-a/in")
    ));
    assert!(!has_mount(
        table,
        std::path::Path::new("/tmp/harness-box-a")
    ));
    assert!(!has_mount("", std::path::Path::new("/tmp")));
}

/// Everybody of this user that a look would send a signal to. This only asks.
#[cfg(target_os = "macos")]
fn taken(folder: &PrivateFolder) -> Vec<Pid> {
    let all = of_user().unwrap();
    assert!(all.len() > 3, "{all:?}");
    all.into_iter()
        .filter(|pid| is_member(*pid, folder))
        .collect()
}

/// Everybody who may write the one file and not the other, which was once enough to be killed.
#[cfg(target_os = "macos")]
fn looks_like_a_member(folder: &PrivateFolder) -> usize {
    let may_write = |pid: Pid, file: &std::path::Path| system::may_write(pid, file);
    let all = of_user().unwrap().into_iter();
    all.filter(|pid| {
        may_write(*pid, &folder.canary()) == Some(false)
            && may_write(*pid, &folder.member()) == Some(true)
    })
    .count()
}

/// Once this killed the Terminal of the person: the folder of a run was being removed, its canary was gone, and about a file that
/// is not there the system says "no" for everybody. This test asks about every program of the user and sends nothing.
#[cfg(target_os = "macos")]
#[test]
fn a_folder_that_is_not_whole_makes_nobody_a_member() {
    use std::fs::{self, Permissions};
    use std::os::unix::fs::PermissionsExt;
    type Damage = fn(&PrivateFolder);
    let cases: [(&str, Damage); 10] = [
        ("canary gone", |f| fs::remove_file(f.canary()).unwrap()),
        ("member gone", |f| fs::remove_file(f.member()).unwrap()),
        ("both gone", |f| {
            fs::remove_file(f.canary()).unwrap();
            fs::remove_file(f.member()).unwrap();
        }),
        ("folder gone", |f| fs::remove_dir_all(f.top()).unwrap()),
        ("folder moved", |f| {
            fs::rename(f.top(), f.top().with_extension("moved")).unwrap();
        }),
        ("another canary", |f| {
            fs::rename(f.canary(), f.top().join("old")).unwrap();
            fs::write(f.canary(), "outside").unwrap();
        }),
        ("another member", |f| {
            fs::rename(f.member(), f.top().join("old")).unwrap();
            fs::write(f.member(), "").unwrap();
        }),
        ("a link as canary", |f| {
            fs::rename(f.canary(), f.top().join("old")).unwrap();
            std::os::unix::fs::symlink("/etc/hosts", f.canary()).unwrap();
        }),
        ("canary unreadable", |f| {
            fs::set_permissions(f.canary(), Permissions::from_mode(0o0)).unwrap();
        }),
        ("folder shut", |f| {
            fs::set_permissions(f.top(), Permissions::from_mode(0o0)).unwrap();
        }),
    ];
    let mut trapped = 0;
    for (what, damage) in cases {
        let folder = PrivateFolder::new().unwrap();
        let _away = Away::of(&folder);
        assert_eq!(taken(&folder), [], "{what}, before");
        let mut looks = Looks::new(&folder);
        damage(&folder);
        trapped += looks_like_a_member(&folder);
        assert_eq!(taken(&folder), [], "{what}");
        assert_eq!(looks.look(None).unwrap(), Look::Lost, "{what}");
        assert_eq!(
            Looks::new(&folder).look(None).unwrap(),
            Look::Lost,
            "{what}"
        );
        // What was shut is this test's to open.
        if folder.top().exists() {
            fs::set_permissions(folder.top(), Permissions::from_mode(0o700)).unwrap();
        }
    }
    println!("{trapped} programs would have been taken for members by the two answers alone");
    assert!(
        trapped > 0,
        "the trap is not there any more, so this proves nothing"
    );
}

/// Somebody removes the folder at any moment of a look, in any order of its files.
#[cfg(target_os = "macos")]
#[test]
fn a_folder_that_goes_away_during_a_look_makes_nobody_a_member() {
    use std::time::Duration;
    let mut looked = 0;
    for round in 0..150_u64 {
        let folder = PrivateFolder::new().unwrap();
        let _away = Away::of(&folder);
        std::thread::scope(|scope| {
            let place = folder.top();
            scope.spawn(move || {
                std::thread::sleep(Duration::from_micros(round * 37 % 4000));
                match round % 3 {
                    0 => std::fs::remove_dir_all(place).unwrap(),
                    1 => {
                        std::fs::remove_file(place.join("canary")).unwrap();
                        std::thread::sleep(Duration::from_millis(2));
                        std::fs::remove_dir_all(place).unwrap();
                    }
                    _ => std::fs::rename(place, place.with_extension("moved")).unwrap(),
                }
            });
            let mut looks = Looks::new(&folder);
            loop {
                looked += 1;
                match looks.look(None).unwrap() {
                    Look::Found(count) => panic!("round {round}: {count} programs were taken"),
                    Look::Lost => break,
                    Look::Nobody | Look::Unsure => {}
                }
            }
        });
    }
    println!("{looked} looks");
}

/// What the system has to say about a program that no sandbox of ours holds. Behind the wall of `scripts/no-network.sh` this program and
/// every one that it starts are in the sandbox of that wall. Everywhere else they are free.
#[cfg(target_os = "macos")]
fn behind_a_wall() -> Option<bool> {
    Some(std::env::var("HARNESS_NO_NETWORK").is_ok_and(|value| value == "1"))
}

/// What the system says about this program itself, which runs, is in no sandbox of ours, and began before every folder that it makes.
#[cfg(target_os = "macos")]
#[test]
fn the_system_says_when_a_program_began_and_whether_it_is_free() {
    let folder = PrivateFolder::new().unwrap();
    let own = system::began(Pid::this()).unwrap();
    assert!(own < folder.since(), "{own} {}", folder.since());
    assert_eq!(system::is_in_a_sandbox(Pid::this()), behind_a_wall());
    let mut child = Own::start("/bin/sleep", &["20"]);
    let pid = child.pid();
    let theirs = system::began(pid).unwrap();
    assert!(
        theirs > folder.since() && theirs < now().unwrap(),
        "{theirs} {}",
        folder.since()
    );
    assert_eq!(system::is_in_a_sandbox(pid), behind_a_wall());
    child.end();
    assert_eq!(system::began(pid), None);
}

/// The answers about a program of a run that began at 100.
#[cfg(target_os = "macos")]
const OF_A_MEMBER: Answers = Answers {
    is_this_program: false,
    may_write_canary: Some(false),
    may_write_member: Some(true),
    has_ended: false,
    version: Some(7),
    may_write_canary_later: Some(false),
    may_write_member_later: Some(true),
    is_in_a_sandbox: Some(true),
    began: Some(100),
    can_tell_apart: true,
};

/// Whoever is a member gets SIGKILL. So each answer alone has to keep a program safe: when only this one is another, or is
/// missing, nobody is a member.
#[cfg(target_os = "macos")]
#[test]
fn one_false_answer_is_enough_to_be_no_member() {
    let all = OF_A_MEMBER;
    assert_eq!(judge(&all, 100), Member::Yes(7));
    assert_eq!(judge(&all, 101), Member::Unknown);
    let later = Answers {
        began: Some(101),
        // Nobody asks an ended process this, and it changes nothing.
        has_ended: true,
        ..all
    };
    assert_eq!(judge(&later, 100), Member::Yes(7));
    #[rustfmt::skip]
    let cases = [
        ("this program", Answers { is_this_program: true, ..all }, Member::Unknown),
        ("canary open", Answers { may_write_canary: Some(true), ..all }, Member::No),
        ("canary unknown", Answers { may_write_canary: None, ..all }, Member::Unknown),
        ("member closed", Answers { may_write_member: Some(false), ..all }, Member::No),
        ("ended", Answers { may_write_member: Some(false), has_ended: true, ..all }, Member::Ended),
        ("member unknown", Answers { may_write_member: None, ..all }, Member::Unknown),
        ("no number", Answers { version: None, ..all }, Member::Unknown),
        ("canary open later", Answers { may_write_canary_later: Some(true), ..all }, Member::Unknown),
        ("canary unknown later", Answers { may_write_canary_later: None, ..all }, Member::Unknown),
        ("member closed later", Answers { may_write_member_later: Some(false), ..all }, Member::Unknown),
        ("member unknown later", Answers { may_write_member_later: None, ..all }, Member::Unknown),
        ("free", Answers { is_in_a_sandbox: Some(false), ..all }, Member::Unknown),
        ("sandbox unknown", Answers { is_in_a_sandbox: None, ..all }, Member::Unknown),
        ("older", Answers { began: Some(99), ..all }, Member::Unknown),
        ("began unknown", Answers { began: None, ..all }, Member::Unknown),
        ("files gone", Answers { can_tell_apart: false, ..all }, Member::Unknown),
        ("nothing asked", Answers::default(), Member::Unknown),
    ];
    for (what, answers, is) in cases {
        assert_eq!(judge(&answers, 100), is, "{what}");
    }
}

/// The answers come from the right questions: each one of a real program of a run, and each one of a free program.
#[cfg(target_os = "macos")]
#[test]
fn every_answer_is_about_the_process_and_the_files() {
    let folder = PrivateFolder::new().unwrap();
    let mut inside = of_the_run(&folder);
    let pid = inside.pid();
    wait_for(&mut inside, &folder);
    // The program that makes the sandbox becomes `sleep` at some moment, and has another number then.
    let (version, answers) = loop {
        let version = system::version(pid);
        let answers = ask(pid, &folder, system::may_write);
        if system::version(pid) == version {
            break (version, answers);
        }
    };
    let expected = Answers {
        version,
        began: system::began(pid),
        ..OF_A_MEMBER
    };
    assert_eq!(answers, expected);
    assert!(answers.version.is_some() && answers.began.is_some());
    let mut free = Own::start("/bin/sleep", &["20"]);
    let of_a_free_one = Answers {
        may_write_canary: Some(true),
        ..Answers::default()
    };
    assert_eq!(ask(free.pid(), &folder, system::may_write), of_a_free_one);
    let of_this = Answers {
        is_this_program: true,
        ..of_a_free_one
    };
    assert_eq!(ask(Pid::this(), &folder, system::may_write), of_this);
    // The process id went to a free program after the first two questions.
    let asked = std::cell::RefCell::new(Vec::new());
    let changed = |_: Pid, file: &std::path::Path| {
        let mut asked = asked.borrow_mut();
        asked.push(file.to_path_buf());
        Some(asked.len() > 1)
    };
    let later = ask(free.pid(), &folder, changed);
    let files = [folder.canary(), folder.member()];
    assert_eq!(asked.take(), [files.clone(), files].concat());
    assert_eq!(
        (later.may_write_canary_later, later.may_write_member_later),
        (Some(true), Some(true))
    );
    assert_eq!(later.is_in_a_sandbox, behind_a_wall());
    assert_eq!(judge(&later, 0), Member::Unknown);
    free.end();
    let of_an_ended_one = Answers {
        may_write_canary: Some(false),
        may_write_member: Some(false),
        has_ended: true,
        ..Answers::default()
    };
    assert_eq!(ask(free.pid(), &folder, system::may_write), of_an_ended_one);
    // The files are asked about last, so nobody is a member of a folder that went away during the questions.
    std::fs::rename(folder.member(), folder.top().join("old")).unwrap();
    std::fs::write(folder.member(), "").unwrap();
    let later = ask(pid, &folder, system::may_write);
    assert_eq!(
        (later.may_write_member, later.can_tell_apart),
        (Some(true), false)
    );
}

/// Without its files a run has no program that anybody could name, and nobody may say that none is left.
#[cfg(target_os = "macos")]
#[test]
fn a_folder_that_goes_while_the_list_is_made_ends_the_look_without_an_answer() {
    let folder = PrivateFolder::new().unwrap();
    let mut free = Own::start("/bin/sleep", &["20"]);
    let mut looks = Looks::new(&folder);
    // It is no member, so this look finds nobody for sure.
    let list = || Ok(vec![free.pid()]);
    assert_eq!(looks.look_at(list, None).unwrap(), Look::Nobody);
    let list = || {
        std::fs::remove_file(folder.member()).unwrap();
        Ok(vec![free.pid()])
    };
    assert_eq!(looks.look_at(list, None).unwrap(), Look::Lost);
    free.end();
}

/// A program behind a profile like that of a run. It would end by itself after twenty seconds.
#[cfg(target_os = "macos")]
fn of_the_run(folder: &PrivateFolder) -> Own {
    let place = folder.top().to_str().unwrap();
    let profile = format!(
        "(version 1)(allow default)(deny file-write* (subpath \"{place}\"))\
         (allow file-write-data (literal \"{place}/member\"))"
    );
    Own::start(
        "/usr/bin/sandbox-exec",
        &["-p", &profile, "/bin/sleep", "20"],
    )
}

#[cfg(target_os = "macos")]
fn wait_for(child: &mut Own, folder: &PrivateFolder) {
    while !is_member(child.pid(), folder) {
        assert_eq!(child.0.try_wait().unwrap(), None);
        std::thread::yield_now();
    }
}

/// A real program of a run is known, and stays unknown when only one of the proofs is missing. It would end by itself after
/// twenty seconds, and this test stops only this one, its own child.
#[cfg(target_os = "macos")]
#[test]
fn every_proof_alone_keeps_a_program_safe() {
    let mut folder = PrivateFolder::new().unwrap();
    let mut child = of_the_run(&folder);
    let pid = child.pid();
    wait_for(&mut child, &folder);
    assert_eq!(taken(&folder), [pid]);
    assert_eq!(Looks::new(&folder).look(None).unwrap(), Look::Found(1));
    let (since, began) = (folder.since(), system::began(pid).unwrap());
    // It began before the run did: whatever it may write, it is not of this run.
    folder.made_at(began + 1);
    assert_eq!(member(pid, &folder), Member::Unknown);
    // Somebody whom nobody can judge is there, so no look says that nobody is. One look alone can be unsure for another reason.
    let mut looks = Looks::new(&folder);
    for _ in 0..30 {
        assert_eq!(looks.look(None).unwrap(), Look::Unsure);
    }
    folder.made_at(began);
    assert!(is_member(pid, &folder));
    folder.made_at(since);
    std::fs::remove_file(folder.canary()).unwrap();
    assert_eq!(member(pid, &folder), Member::Unknown);
    assert_eq!(Looks::new(&folder).look(None).unwrap(), Look::Lost);
}

/// Between the question and the signal a process can end, and another one can get its id. This test cannot wait for that, but a
/// process that starts another program is a new one in the same way. It signals only its own child.
#[cfg(target_os = "macos")]
#[test]
fn a_signal_reaches_only_the_process_that_was_asked() {
    use std::io::Write;
    use std::process::Stdio;
    let mut child = Own(Command::new("/bin/sh")
        .args(["-c", "read x; exec /bin/sleep 20"])
        .stdin(Stdio::piped())
        .spawn()
        .unwrap());
    let pid = child.pid();
    let asked = system::version(pid).unwrap();
    let began = system::began(pid);
    child.0.stdin.take().unwrap().write_all(b"go\n").unwrap();
    while system::version(pid) == Some(asked) {
        std::thread::yield_now();
    }
    let gone = Err(Errno::ESRCH);
    assert_eq!(system::signal(pid, asked, Signal::SIGKILL), gone);
    std::thread::sleep(std::time::Duration::from_millis(100));
    assert_eq!(child.0.try_wait().unwrap(), None);
    assert_eq!(system::began(pid), began, "a new program is no new process");
    // `sh` may still have been starting its last program when the number was read, so it is read until it stays.
    let mut version = system::version(pid).unwrap();
    while system::signal(pid, version, Signal::SIGKILL) == gone {
        version = system::version(pid).unwrap();
    }
    child.0.wait().unwrap();
    assert_eq!(system::signal(pid, version, Signal::SIGKILL), gone);
    assert_eq!(system::version(pid), None);
}

/// The system answers EPERM and not ESRCH about a process that is on its way out. That is no process that cannot be stopped, and once it
/// ended a run with an error. Each round signals only its own child.
#[cfg(target_os = "macos")]
#[test]
fn a_process_that_is_just_ending_is_no_error() {
    let mut refused = 0;
    for _ in 0..300 {
        let mut child = Own::start("/bin/sleep", &["20"]);
        let pid = child.pid();
        let asked = system::version(pid).unwrap();
        assert!(!is_gone(pid, asked), "it lives");
        nix::sys::signal::kill(pid, Signal::SIGKILL).unwrap();
        let mut was_refused = false;
        loop {
            let answer = system::signal(pid, asked, Signal::SIGKILL);
            was_refused |= answer == Err(Errno::EPERM);
            send(Some(Signal::SIGKILL), |_| answer, || is_gone(pid, asked)).unwrap();
            if answer == Err(Errno::ESRCH) {
                break;
            }
        }
        refused += usize::from(was_refused);
        // It has ended, and nobody has collected it. Then it is collected.
        assert!(is_gone(pid, asked));
        child.end();
        assert!(is_gone(pid, asked));
    }
    println!("EPERM about {refused} of 300");
}

/// Whoever lives and cannot be stopped is an error, whatever the system says about it.
#[test]
fn a_process_that_lives_and_gets_no_signal_is_an_error() {
    let answer = |errno, is_gone: bool| send(Some(Signal::SIGKILL), |_| Err(errno), || is_gone);
    assert_eq!(
        answer(Errno::EPERM, false).unwrap_err().code(),
        Code::SandboxTeardown
    );
    answer(Errno::EPERM, true).unwrap();
    answer(Errno::ESRCH, false).unwrap();
    // Any other answer is one that nobody expects.
    answer(Errno::EINVAL, true).unwrap_err();
}

/// While somebody else looks after a run, its folder stays, whoever made it.
#[test]
fn a_folder_goes_only_when_nobody_else_holds_it() {
    let folder = PrivateFolder::new().unwrap();
    let top = folder.top().to_path_buf();
    let looks = std::fs::File::open(top.join("held")).unwrap();
    looks.try_lock().unwrap();
    drop(folder);
    assert!(top.join("member").exists() && top.join("in/sign").exists());
    drop(looks);
    std::fs::remove_dir_all(&top).unwrap();
    let folder = PrivateFolder::new().unwrap();
    let top = folder.top().to_path_buf();
    drop(folder);
    assert!(!top.exists());
}

#[test]
fn a_line_of_linux_says_when_a_process_began() {
    let numbers: Vec<String> = (3..=52)
        .map(|field: u32| (field * 10).to_string())
        .collect();
    let line = format!("4711 (a) b (c 22) {}\n", numbers.join(" "));
    assert_eq!(began(&line), Some(220));
    for broken in ["", "4711 (sh) S 1 2", "4711 sh S"] {
        assert_eq!(began(broken), None, "{broken}");
    }
}
