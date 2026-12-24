//! Only an output from which nothing is missing but colors is called whole. Who reads one that is not gets a handle to all of it, so
//! a text that a terminal would not show is never lost in silence.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

use harness_tokenizer::filters::{Filtered, Format, HIDDEN, filter};

const ROOM: usize = 7_000;

fn hidden(filtered: &Filtered) -> u64 {
    let found = filtered.left_out.iter().find(|left| left.what == HIDDEN);
    found.map_or(0, |left| left.count)
}

/// It is not called whole, so many texts of it are counted as hidden, and the numbers add up.
#[track_caller]
fn hides(filtered: &Filtered, texts: u64) {
    assert!(!filtered.is_whole, "{filtered:?}");
    assert_eq!(hidden(filtered), texts, "{filtered:?}");
    let out: u64 = filtered.left_out.iter().map(|left| left.count).sum();
    assert_eq!(filtered.shown + out, filtered.lines, "{filtered:?}");
}

/// A log of an import with these lines at its end.
fn import(end: &str) -> String {
    let steps: String = (0..100)
        .map(|at| {
            format!(
                "10:00:{:02} INFO step {at} of the import is done\n",
                at % 60
            )
        })
        .collect();
    format!("10:00:00 INFO start\n{steps}{end}\n10:01:02 INFO end\n")
}

#[test]
fn a_line_that_was_written_over_is_counted() {
    let text = import("10:01:01 ERROR η πληρωμή 17 γράφτηκε δύο φορές\r10:01:01 INFO all is well");
    let filtered = filter(&text, ROOM);
    assert!(filtered.text.contains("all is well\n"));
    hides(&filtered, 1);
    // What fits no longer is counted beside it.
    let filtered = filter(&text, 2_000);
    assert!(filtered.left_out.len() > 1, "{filtered:?}");
    hides(&filtered, 1);
}

#[test]
fn a_text_in_an_order_without_an_end_is_counted() {
    for start in ["\u{1b}]0;", "\u{1b}P", "\u{1b}_"] {
        for end in ["", "\u{1b}[0m", "\u{1b}[31m!\u{7}"] {
            let text = import(&format!(
                "{start}10:01:01 ERROR payment 17 was booked twice{end}"
            ));
            hides(&filter(&text, ROOM), 1);
        }
    }
    // It hides nothing that comes after it.
    let filtered = filter("\u{1b}]0;one\u{1b}[31mδύο\u{1b}[0m\nτρία\n", ROOM);
    assert_eq!(filtered.text, "δύο\nτρία\n");
    hides(&filtered, 1);
}

#[test]
fn colors_titles_and_links_are_no_hidden_text() {
    for order in [
        "\u{1b}[1;31m",
        "\u{1b}]0;a title\u{7}",
        "\u{1b}]8;;file:///a\u{1b}\\",
        "\u{1b}(B",
        "\u{7}",
        "  \r",
        "\u{1b}]\u{7}",
    ] {
        let filtered = filter(&format!("ένα\n{order}δύο\r\nτρία\n"), ROOM);
        assert_eq!(filtered.text, "ένα\nδύο\nτρία\n", "{order:?}");
        assert!(filtered.is_whole, "{order:?}: {filtered:?}");
    }
}

#[test]
fn a_file_with_the_line_ends_of_an_old_mac_keeps_its_lines() {
    let rows = |count: usize| {
        let rows: Vec<String> = (0..count).map(|at| format!("{at};όνομα {at};x")).collect();
        rows.join("\r")
    };
    let filtered = filter(&rows(5_000), ROOM);
    assert_eq!((filtered.format, filtered.lines), (Format::Text, 5_000));
    for part in ["0;όνομα 0;x\n", "\n4999;όνομα 4999;x", " left out."] {
        assert!(filtered.text.contains(part), "{part:?}: {}", filtered.text);
    }
    hides(&filtered, 0);
    let filtered = filter(&rows(20), ROOM);
    assert_eq!(filtered.text, rows(20).replace('\r', "\n"));
    assert!(filtered.is_whole);
    // An order without an end hides only its own line here too.
    let filtered = filter("a\r\u{1b}]b\rc", ROOM);
    assert_eq!(filtered.text, "a\n\nc");
    hides(&filtered, 1);
}

#[test]
fn an_output_without_any_letter_says_so() {
    for (text, count) in [
        ("\u{1}".repeat(60_000), 0),
        ("\u{1b}[H\u{1b}[2J".repeat(1_000), 0),
        (" \n".repeat(10_000), 0),
        ("\u{1b}]".to_owned() + &"x".repeat(60_000), 1),
    ] {
        let filtered = filter(&text, ROOM);
        assert!(
            filtered
                .text
                .contains(&format!("{} bytes left out", text.len())),
            "{filtered:?}"
        );
        hides(&filtered, count);
    }
    // Nothing is nothing, and empty lines that fit are what was there.
    for text in ["", "\n\n"] {
        let filtered = filter(text, ROOM);
        assert_eq!((filtered.text.as_str(), filtered.is_whole), (text, true));
    }
}

#[test]
fn signs_between_two_values_are_not_lost_in_silence() {
    for sign in ['\0', '\u{1}', '\u{1f}', '\u{85}'] {
        let filtered = filter(&format!("a.txt{sign}b.txt{sign}\n"), ROOM);
        assert_eq!(filtered.text, "a.txtb.txt\n");
        hides(&filtered, 0);
    }
}
