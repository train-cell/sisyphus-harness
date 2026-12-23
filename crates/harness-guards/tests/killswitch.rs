//! The kill switch: only a whole, private file that says `true` allows something (plan Appendix B, card M1.2).
#![allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]

mod common;

use common::{Home, mode};
use harness_guards::killswitch::{Change, KillSwitch, Part};
use harness_guards::{Code, Fault};
use std::fs;
use std::os::unix::fs::symlink;

const ON: &str = r#"{"evolution_enabled":true,"growth_enabled":true}"#;

fn both_off(switch: &KillSwitch, fault: Fault, what: &str) {
    let status = switch.status();
    assert!(!status.evolution_enabled, "{what}");
    assert!(!status.growth_enabled, "{what}");
    assert_eq!(status.fault, Some(fault), "{what}");
    assert_eq!(
        switch.allows(Part::Evolution).unwrap_err().code(),
        Code::EvolutionOff,
        "{what}"
    );
    assert_eq!(
        switch.allows(Part::Growth).unwrap_err().code(),
        Code::GrowthOff,
        "{what}"
    );
}

#[test]
fn a_new_home_has_both_switches_off() {
    let home = Home::new();
    both_off(&KillSwitch::of(home.path()), Fault::Missing, "no file");
}

#[test]
fn each_switch_is_read_for_itself() {
    let home = Home::new();
    let switch = KillSwitch::of(home.path());
    home.write(
        "killswitch.json",
        r#"{"evolution_enabled":true,"growth_enabled":false}"#,
    );
    assert!(switch.allows(Part::Evolution).is_ok());
    assert_eq!(
        switch.allows(Part::Growth).unwrap_err().code(),
        Code::GrowthOff
    );
    // Read again at each question: no copy of the old answer is left.
    home.write(
        "killswitch.json",
        r#"{"evolution_enabled":false,"growth_enabled":true}"#,
    );
    assert_eq!(
        switch.allows(Part::Evolution).unwrap_err().code(),
        Code::EvolutionOff
    );
    assert!(switch.allows(Part::Growth).is_ok());
    assert_eq!(switch.status().fault, None);
}

#[test]
fn a_damaged_file_means_off() {
    let texts: [(&str, &[u8], Fault); 17] = [
        ("empty", b"", Fault::NotJson),
        ("half", &ON.as_bytes()[..30], Fault::NotJson),
        ("no text", &[0xff, 0xfe, 0x00], Fault::NotJson),
        ("zeros", &[0; 48], Fault::NotJson),
        (
            "text after it",
            br#"{"evolution_enabled":true,"growth_enabled":true} x"#,
            Fault::NotJson,
        ),
        (
            "said twice",
            br#"{"evolution_enabled":false,"growth_enabled":true,"evolution_enabled":true}"#,
            Fault::NotJson,
        ),
        ("a list", b"[true,true]", Fault::WrongShape),
        ("null", b"null", Fault::WrongShape),
        ("yes", b"true", Fault::WrongShape),
        (
            "text for yes",
            br#"{"evolution_enabled":"true","growth_enabled":"true"}"#,
            Fault::WrongShape,
        ),
        (
            "number for yes",
            br#"{"evolution_enabled":1,"growth_enabled":1}"#,
            Fault::WrongShape,
        ),
        (
            "null for yes",
            br#"{"evolution_enabled":null,"growth_enabled":null}"#,
            Fault::WrongShape,
        ),
        // Whoever wrote one name wrong meant something that this program does not know.
        (
            "one is missing",
            br#"{"evolution_enabled":true}"#,
            Fault::WrongShape,
        ),
        (
            "one name is wrong",
            br#"{"evolution_enabled":true,"growth_enable":true}"#,
            Fault::WrongShape,
        ),
        (
            "one name too many",
            br#"{"evolution_enabled":true,"growth_enabled":true,"note":"x"}"#,
            Fault::WrongShape,
        ),
        (
            "Greek letters that look the same",
            "{\"\u{3b5}volution_enabled\":true,\"growth_enabled\":true}".as_bytes(),
            Fault::WrongShape,
        ),
        (
            "one inside",
            br#"{"evolution_enabled":{"evolution_enabled":true},"growth_enabled":true}"#,
            Fault::WrongShape,
        ),
    ];
    for (what, text, fault) in texts {
        let home = Home::new();
        home.write("killswitch.json", text);
        both_off(&KillSwitch::of(home.path()), fault, what);
    }
    let home = Home::new();
    let long = format!("{ON}{}", " ".repeat(100_000));
    home.write("killswitch.json", long);
    both_off(&KillSwitch::of(home.path()), Fault::TooLong, "too long");
}

#[test]
fn a_file_that_others_could_have_made_means_off() {
    for bits in [0o620, 0o602, 0o622, 0o666, 0o777] {
        let home = Home::new();
        let file = home.write("killswitch.json", ON);
        mode(&file, bits);
        both_off(
            &KillSwitch::of(home.path()),
            Fault::WritableByOthers,
            &format!("{bits:o}"),
        );
    }
    // Whoever may write in the folder may put another file in the place of this one.
    for folder in ["config", "."] {
        let home = Home::new();
        home.write("killswitch.json", ON);
        mode(&home.path().join(folder), 0o770);
        both_off(
            &KillSwitch::of(home.path()),
            Fault::WritableByOthers,
            folder,
        );
        mode(&home.path().join(folder), 0o700);
        assert!(KillSwitch::of(home.path()).allows(Part::Growth).is_ok());
    }
}

#[test]
fn a_file_that_cannot_be_read_means_off() {
    let home = Home::new();
    let file = home.write("killswitch.json", ON);
    mode(&file, 0o200);
    both_off(&KillSwitch::of(home.path()), Fault::Unreadable, "no right");

    let home = Home::new();
    home.write("killswitch.json", ON);
    mode(&home.path().join("config"), 0o000);
    both_off(
        &KillSwitch::of(home.path()),
        Fault::Unreadable,
        "closed folder",
    );
    mode(&home.path().join("config"), 0o700);
}

#[test]
fn a_link_means_off() {
    let home = Home::new();
    let real = home.write("real.json", ON);
    symlink(&real, home.config("killswitch.json")).unwrap();
    both_off(&KillSwitch::of(home.path()), Fault::Link, "a link");

    // The folder is a link: somebody else could own what it points to.
    let home = Home::new();
    let other = Home::new();
    other.write("killswitch.json", ON);
    fs::remove_dir(home.path().join("config")).unwrap();
    symlink(other.path().join("config"), home.path().join("config")).unwrap();
    both_off(&KillSwitch::of(home.path()), Fault::Link, "a linked folder");
}

/// A pipe would make the question wait for ever, a folder has no text.
#[test]
fn something_that_is_no_file_means_off_at_once() {
    let home = Home::new();
    fs::create_dir(home.config("killswitch.json")).unwrap();
    both_off(&KillSwitch::of(home.path()), Fault::NotAFile, "a folder");

    let home = Home::new();
    let pipe = home.config("killswitch.json");
    nix::unistd::mkfifo(&pipe, nix::sys::stat::Mode::S_IRWXU).unwrap();
    both_off(&KillSwitch::of(home.path()), Fault::NotAFile, "a pipe");
}

#[test]
fn a_change_of_one_switch_leaves_the_other() {
    let home = Home::new();
    let switch = KillSwitch::of(home.path());
    let on = |evolution, growth| Change {
        evolution_enabled: evolution,
        growth_enabled: growth,
    };
    // From nothing: what is not named is off, never on.
    let status = switch.set(&on(Some(true), None)).unwrap();
    assert!(status.evolution_enabled && !status.growth_enabled);
    let status = switch.set(&on(None, Some(true))).unwrap();
    assert!(status.evolution_enabled && status.growth_enabled);
    let status = switch.set(&on(Some(false), None)).unwrap();
    assert!(!status.evolution_enabled && status.growth_enabled);
    assert_eq!(status, switch.status());
    assert_eq!(
        switch.set(&on(None, None)).unwrap_err().code(),
        Code::InvalidInput
    );
    // The file is private and holds nothing else.
    let text = fs::read_to_string(home.config("killswitch.json")).unwrap();
    assert_eq!(text, r#"{"evolution_enabled":false,"growth_enabled":true}"#);
    let left: Vec<_> = fs::read_dir(home.path().join("config")).unwrap().collect();
    assert_eq!(left.len(), 1);
}

#[test]
fn switching_one_part_on_does_not_wake_up_the_other_in_a_damaged_file() {
    let home = Home::new();
    home.write(
        "killswitch.json",
        r#"{"evolution_enabled":true,"growth_enabled":true"#,
    );
    let switch = KillSwitch::of(home.path());
    let status = switch
        .set(&Change {
            evolution_enabled: None,
            growth_enabled: Some(true),
        })
        .unwrap();
    assert!(!status.evolution_enabled && status.growth_enabled);
}

/// A link is replaced, never written through: the file behind it belongs to somebody else.
#[test]
fn a_change_does_not_write_through_a_link() {
    let home = Home::new();
    let other = home.write("other.json", "keep");
    symlink(&other, home.config("killswitch.json")).unwrap();
    let switch = KillSwitch::of(home.path());
    let change = Change {
        evolution_enabled: Some(false),
        growth_enabled: Some(true),
    };
    assert!(switch.set(&change).unwrap().growth_enabled);
    assert_eq!(fs::read_to_string(&other).unwrap(), "keep");
}

/// A change that would not hold says so. It never answers "on" for a switch that reads as off.
#[test]
fn a_change_in_an_open_folder_is_refused_and_leaves_it_off() {
    let home = Home::new();
    mode(&home.path().join("config"), 0o777);
    let switch = KillSwitch::of(home.path());
    let change = |to| Change {
        evolution_enabled: Some(to),
        growth_enabled: None,
    };
    assert_eq!(
        switch.set(&change(true)).unwrap_err().code(),
        Code::SettingsInvalid
    );
    assert!(!home.config("killswitch.json").exists());
    // "Off" is what an open folder says anyway.
    assert!(!switch.set(&change(false)).unwrap().evolution_enabled);
}

/// Two callers switch one part each, many times. No change may take back what the other one did.
#[test]
fn two_changes_at_once_both_count() {
    for _ in 0..40 {
        let home = Home::new();
        home.write("killswitch.json", ON);
        let switch = KillSwitch::of(home.path());
        let off = |part| match part {
            Part::Evolution => Change {
                evolution_enabled: Some(false),
                growth_enabled: None,
            },
            Part::Growth => Change {
                evolution_enabled: None,
                growth_enabled: Some(false),
            },
        };
        std::thread::scope(|scope| {
            scope.spawn(|| switch.set(&off(Part::Evolution)).unwrap());
            scope.spawn(|| switch.set(&off(Part::Growth)).unwrap());
        });
        let status = switch.status();
        assert!(!status.evolution_enabled && !status.growth_enabled);
    }
}
