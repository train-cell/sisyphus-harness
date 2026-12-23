//! A line keeps its anchor while other lines change, and an old anchor never means another line (plan §7.5).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

use harness_edit::{Code, Edit, apply, digest, read};
use std::collections::HashSet;
use std::fmt::Write as _;

fn anchors(text: &str) -> Vec<String> {
    let lines = read(text.as_bytes(), 1, usize::MAX).unwrap().lines;
    lines.into_iter().map(|line| line.anchor).collect()
}

fn delete(text: &str, anchor: &str) -> Result<String, Code> {
    let edit = Edit::Delete {
        from: anchor.into(),
        to: None,
    };
    apply(text.as_bytes(), &digest(text.as_bytes()), &[edit])
        .map(|done| String::from_utf8(done.bytes).unwrap())
        .map_err(|error| error.code)
}

const CODE: &str = "def άθροισμα(α, β):\n    return α + β\n\n\ndef two():\n    pass\n\n\ndef three():\n    pass\n\n";

#[test]
fn every_line_has_an_anchor_of_its_own_and_it_names_this_line() {
    let names = anchors(CODE);
    assert_eq!(
        names.iter().collect::<HashSet<_>>().len(),
        names.len(),
        "{names:?}"
    );
    let lines: Vec<&str> = CODE.lines().collect();
    for (at, name) in names.iter().enumerate() {
        assert!(name.len() <= 10, "{name}");
        let mut left = lines.clone();
        left.remove(at);
        assert_eq!(
            delete(CODE, name).unwrap(),
            left.join("\n") + "\n",
            "{name}"
        );
    }
}

#[test]
fn an_anchor_stays_when_other_lines_change() {
    let before = anchors(CODE);
    let changed = CODE.replace("    return α + β", "    # νέο\n    return α - β");
    let after: HashSet<String> = anchors(&changed).into_iter().collect();
    let stay = |line: usize| assert!(after.contains(&before[line]), "line {line}: {before:?}");
    // The names of the functions stand there once, the two `pass` and the blank lines after them have the same neighbours.
    for line in [0, 4, 5, 6, 7, 8, 9, 10] {
        stay(line);
    }
    assert!(!after.contains(&before[1]));
}

#[test]
fn an_anchor_of_a_line_that_is_gone_or_doubled_is_refused() {
    let names = anchors(CODE);
    let gone = CODE.replace("def two", "def δύο");
    assert_eq!(delete(&gone, &names[4]), Err(Code::StaleAnchor));
    let doubled = format!("{CODE}def two():\n");
    assert_eq!(delete(&doubled, &names[4]), Err(Code::StaleAnchor));
    let edit = Edit::Delete {
        from: names[4].clone(),
        to: None,
    };
    let error = apply(doubled.as_bytes(), &digest(doubled.as_bytes()), &[edit]).unwrap_err();
    assert!(
        error.message.contains("(line 5)") && error.message.contains("(line 12)"),
        "{error}"
    );
}

/// `}` stands there again and again with the same neighbours. After an edit the third one is another one, so its old name is refused.
#[test]
fn the_name_of_an_occurrence_is_for_one_version_only() {
    let text = "a\n}\n}\n}\n}\nb\n";
    let names = anchors(text);
    assert!(
        names[2].contains(".2@") && names[3].contains(".3@"),
        "{names:?}"
    );
    assert_eq!(delete(text, &names[3]).unwrap(), "a\n}\n}\n}\nb\n");
    let more = "a\n}\n}\n}\n}\n}\nb\n";
    assert_eq!(delete(more, &names[3]), Err(Code::StaleAnchor));
}

#[test]
fn what_is_no_anchor_is_refused_as_that() {
    for wrong in [
        "",
        " ",
        "abc",
        "1",
        "ABCD",
        "abcd+",
        "abcd.x@1234",
        "abcd.0@1234",
        "abcd.1",
        "άβγδ",
        "abcd efgh",
        "ilou",
    ] {
        assert_eq!(delete(CODE, wrong), Err(Code::Invalid), "{wrong:?}");
    }
    assert_eq!(delete(CODE, "0000"), Err(Code::StaleAnchor));
    let names = anchors(CODE);
    assert!(delete(CODE, &format!(" {}\n", names[0])).is_ok());
}

#[test]
fn twenty_thousand_lines_have_different_names_soon() {
    let mut text = String::new();
    for line in 0..20_000 {
        match line % 4 {
            0 => writeln!(text, "fn f{line}() {{").unwrap(),
            1 => writeln!(text, "    κλήση({});", line % 97).unwrap(),
            2 => text.push_str("}\n"),
            _ => text.push('\n'),
        }
    }
    let begun = nix_time();
    let names = anchors(&text);
    let took = nix_time() - begun;
    println!("20,000 lines: {took:.3} s of processor time");
    assert_eq!(names.iter().collect::<HashSet<_>>().len(), 20_000);
    assert!(took < 3.0, "{took}");
    let most = names.iter().map(String::len).max();
    let all: usize = names.iter().map(String::len).sum();
    println!("{} letters for a line in the middle", all / names.len());
    assert!(
        most <= Some(16) && all / names.len() <= 10,
        "{most:?} {all}"
    );
}

/// The processor time of this thread, because other programs of the machine are not the fault of this code.
fn nix_time() -> f64 {
    let now = nix::time::clock_gettime(nix::time::ClockId::CLOCK_THREAD_CPUTIME_ID).unwrap();
    std::time::Duration::from(now).as_secs_f64()
}

/// A brace whose neighbours have changed is not known any more. Then its old anchor names no other brace instead.
#[test]
fn an_old_anchor_of_a_doubled_line_never_names_another_one() {
    let anchor = anchors("a\n}\nb\n}\nc\n")[1].clone();
    for number in 0..20_000 {
        let now = format!("new {number}\n}}\nother {number}\n}}\nc\n");
        let after = delete(&now, &anchor);
        assert!(after.is_err(), "{anchor} in {now:?}: {after:?}");
    }
}
