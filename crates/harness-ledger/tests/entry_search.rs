//! The search over past conversations (plan §9.1 "Session search", H7).
#![allow(clippy::unwrap_used)] // An integration test fails by unwrap; the lint targets library code.

mod common;

use common::talks::{begin, conversation, ids, no_text, question, say};
use common::{START_MS, fresh, fresh_clocked};
use harness_ledger::clock::utc_text;
use harness_ledger::entry_search::{self, EntryPage, EntrySearch, Scope, search};
use harness_ledger::question::{Word, words};
use harness_ledger::runs::{self, SubmitRun};
use harness_ledger::{Ledger, sessions};
use harness_protocol::contracts_generated::memory_generated::SessionRole;
use harness_protocol::contracts_generated::run_generated::{Surface, TerminalState};
use serde_json::{Value, json};

const ONE: Scope<'_> = Scope::Project("project-one");

fn ask(ledger: &Ledger, scope: Scope<'_>, query: &str) -> EntryPage {
    search(ledger, &question(scope, query, &words(query)), no_text).unwrap()
}

#[test]
fn a_past_turn_is_found_in_greek_and_english_with_its_exact_place() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    say(&ledger, "session-one", 1, "user", "Γιατί πέφτει η σύνδεση;");
    let greek = "Η θύρα του διακομιστή είναι 8642, νομίζω.";
    let english = "The gateway restarts after a timeout.";
    let answer = say(&ledger, "session-one", 1, "assistant", greek);
    let later = say(&ledger, "session-one", 7, "assistant", english);
    let text = |project: &str, digest: &str| {
        assert_eq!(project, "project-one");
        [(&answer, greek), (&later, english)]
            .iter()
            .find(|(entry, _)| entry.content_sha256 == digest)
            .map(|(_, text)| (*text).to_owned())
    };
    for (query, entry, body, word) in [
        ("θυρα διακομιστη", &answer, greek, "θύρα"),
        ("ΘΎΡΑ 8642", &answer, greek, "8642"),
        ("gateway timeout", &later, english, "gateway"),
    ] {
        let page = search(&ledger, &question(ONE, query, &words(query)), text).unwrap();
        assert_eq!(page.items.len(), 1, "{query}");
        let hit = &page.items[0];
        assert_eq!(hit.entry_id, entry.entry_id);
        assert_eq!(hit.session_id, "session-one");
        assert_eq!(hit.project_id, "project-one");
        assert_eq!(hit.git_branch.as_deref(), Some("main"));
        assert_eq!(hit.turn_index, entry.turn_index);
        assert_eq!(hit.role, "assistant");
        assert_eq!(hit.created_at, entry.created_at);
        assert!(hit.also_in.is_empty());
        assert!(hit.score.reason.starts_with("the words"), "{:?}", hit.score);
        let cut: String = body
            .chars()
            .skip(hit.start)
            .take(hit.end - hit.start)
            .collect();
        assert!(cut.contains(word), "the place holds the word: {cut}");
        assert!(hit.passage.contains(&cut), "the passage is the original");
    }
}

#[test]
fn the_words_as_typed_come_first_then_other_accents_then_other_forms_then_a_part() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let part = say(&ledger, "session-one", 1, "user", "ποτέ άλλοτε");
    let form = say(&ledger, "session-one", 2, "user", "πότε κλείνουν οι θύρες");
    let accent = say(&ledger, "session-one", 3, "user", "ποτέ δεν κλείνει η θύρα");
    let typed = say(&ledger, "session-one", 4, "user", "πότε ανοίγει η θύρα");
    let words = [
        Word {
            text: "ποτε".into(),
            ..Word::default()
        },
        Word {
            text: "θυρα".into(),
            others: vec!["θυρεσ".into()],
            is_filler: false,
        },
    ];
    let page = search(&ledger, &question(ONE, "πότε θύρα", &words), no_text).unwrap();
    assert_eq!(
        ids(&page),
        [&typed.entry_id, &accent.entry_id, &form.entry_id].map(Clone::clone)
    );
    let scores: Vec<f64> = page.items.iter().map(|hit| hit.score.fused).collect();
    assert!(
        scores.windows(2).all(|pair| pair[0] > pair[1]),
        "{scores:?}"
    );
    assert_eq!(page.items[0].score.reason, "the words as they were typed");

    let alone = search(
        &ledger,
        &question(
            ONE,
            "ποτέ άλλος",
            &harness_ledger::question::words("ποτέ άλλος"),
        ),
        no_text,
    )
    .unwrap();
    assert!(
        ids(&alone).contains(&part.entry_id),
        "a part is enough when nothing has it all"
    );
    assert_eq!(alone.items[0].score.reason, "1 of the 2 words");
}

#[test]
fn a_reason_shows_the_other_form_as_it_was_written() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    say(&ledger, "session-one", 1, "user", "Κλείσε τις Θύρες.");
    let words = [Word {
        text: "θυρα".into(),
        others: vec!["θυρεσ".into()],
        is_filler: false,
    }];
    let text = |_: &str, _: &str| Some("Κλείσε τις Θύρες.".to_owned());
    let page = search(&ledger, &question(ONE, "θύρα", &words), text).unwrap();
    assert_eq!(
        page.items[0].score.reason,
        "other forms of the words: Θύρες"
    );
    assert_eq!(page.items[0].passage, "Κλείσε τις Θύρες.");
}

#[test]
fn a_quote_that_is_spread_over_two_entries_leads_to_both() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let first = say(
        &ledger,
        "session-one",
        1,
        "assistant",
        "Βάλε πρώτα το κλειδί",
    );
    let second = say(
        &ledger,
        "session-one",
        1,
        "assistant",
        "και μετά άνοιξε την πόρτα",
    );
    say(&ledger, "session-one", 2, "user", "Εντάξει, ευχαριστώ");
    let page = ask(&ledger, ONE, "βάλε κλειδί άνοιξε πόρτα");
    let mut found = ids(&page);
    found.sort();
    let mut both = [first.entry_id, second.entry_id];
    both.sort();
    assert_eq!(found, both);
}

#[test]
fn a_turn_that_two_forks_took_along_is_one_hit_that_names_them() {
    let (_home, ledger, clock) = fresh_clocked();
    begin(&ledger, "session-one", "project-one");
    let said = say(&ledger, "session-one", 1, "user", "Το μυστικό σχέδιο");
    clock.advance(5_000);
    say(&ledger, "session-one", 2, "user", "κάτι άλλο");
    sessions::fork(&ledger, "session-one", 1, Some("session-b".into())).unwrap();
    sessions::fork(&ledger, "session-b", 1, Some("session-a".into())).unwrap();

    let page = ask(&ledger, ONE, "σχέδιο");
    assert_eq!(
        ids(&page),
        std::slice::from_ref(&said.entry_id),
        "the first one is the hit"
    );
    let copies: Vec<&str> = page.items[0]
        .also_in
        .iter()
        .map(|copy| copy.session_id.as_str())
        .collect();
    assert_eq!(copies, ["session-b", "session-a"], "the oldest first");

    let query = "σχέδιο";
    let words = words(query);
    let asked = EntrySearch {
        session_id: Some("session-a"),
        ..question(ONE, query, &words)
    };
    let inside = search(&ledger, &asked, no_text).unwrap();
    assert_eq!(inside.items.len(), 1);
    assert_eq!(inside.items[0].session_id, "session-a");
    assert_eq!(inside.items[0].entry_id, page.items[0].also_in[1].entry_id);
    assert!(
        inside.items[0].also_in.is_empty(),
        "only what was asked for"
    );

    // The same words said again are another moment, not a copy.
    clock.advance(5_000);
    let again = say(&ledger, "session-one", 3, "user", "Το μυστικό σχέδιο");
    let page = ask(&ledger, ONE, "σχέδιο");
    assert_eq!(
        ids(&page),
        [again.entry_id, said.entry_id],
        "the newest first"
    );
}

#[test]
fn the_same_words_of_two_speakers_in_one_moment_are_two_hits() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let asked = say(&ledger, "session-one", 1, "user", "το ίδιο σχέδιο");
    let answered = say(&ledger, "session-one", 1, "assistant", "το ίδιο σχέδιο");
    assert_eq!(asked.created_at, answered.created_at, "one moment");
    let page = ask(&ledger, ONE, "σχέδιο");
    let mut found = ids(&page);
    let mut both = [asked.entry_id, answered.entry_id];
    found.sort_unstable();
    both.sort_unstable();
    assert_eq!(found, both);
    assert!(page.items.iter().all(|hit| hit.also_in.is_empty()));
}

#[test]
fn a_turn_in_very_many_forks_names_the_first_sixteen() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    say(&ledger, "session-one", 1, "user", "κοινό σημείο");
    for number in 0..20 {
        let name = format!("session-f{number}");
        sessions::fork(&ledger, "session-one", 1, Some(name)).unwrap();
    }
    let page = ask(&ledger, ONE, "σημείο");
    let copies: Vec<&str> = page.items[0]
        .also_in
        .iter()
        .map(|copy| copy.session_id.as_str())
        .collect();
    let expected: Vec<String> = (0..16).map(|number| format!("session-f{number}")).collect();
    assert_eq!(copies, expected);
}

#[test]
fn another_project_stays_hidden_without_a_hint() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    begin(&ledger, "session-two", "project-two");
    sessions::create(&ledger, &conversation("session-chat", None)).unwrap();
    let sentence = "Ο κωδικός του Σίσυφου";
    let own = say(&ledger, "session-one", 1, "user", sentence);
    let foreign = say(&ledger, "session-two", 1, "user", sentence);
    let home = say(&ledger, "session-chat", 1, "user", sentence);

    // All three were said in the same moment, as a fork would have them. Still nothing names the others.
    let page = ask(&ledger, ONE, "σίσυφου");
    assert_eq!(ids(&page), std::slice::from_ref(&own.entry_id));
    assert!(page.items[0].also_in.is_empty());
    assert_eq!(page.next_cursor, None);
    let page = ask(&ledger, Scope::Project(entry_search::HOME), "σίσυφου");
    assert_eq!(ids(&page), std::slice::from_ref(&home.entry_id));
    assert_eq!(page.items[0].project_id, "home");

    // The conversation of another project gives nothing, as one that does not exist.
    let query = "σίσυφου";
    let words = words(query);
    for session in ["session-two", "no-such-session"] {
        let asked = EntrySearch {
            session_id: Some(session),
            ..question(ONE, query, &words)
        };
        let page = search(&ledger, &asked, no_text).unwrap();
        assert_eq!((page.items.len(), page.next_cursor), (0, None));
    }

    let mut all = ids(&ask(&ledger, Scope::Everything, "σίσυφου"));
    all.sort();
    let mut expected = [own.entry_id, foreign.entry_id, home.entry_id];
    expected.sort();
    assert_eq!(all, expected);
}

#[test]
fn the_trials_of_the_harness_are_no_conversations() {
    let (_home, ledger) = fresh();
    let mut trial = conversation("session-trial", Some("project-one"));
    trial.surface = Surface::Eval;
    sessions::create(&ledger, &trial).unwrap();
    say(&ledger, "session-trial", 1, "user", "Λύσε την άσκηση");
    for scope in [ONE, Scope::Everything] {
        assert!(ask(&ledger, scope, "άσκηση").items.is_empty());
    }
}

#[test]
fn each_filter_leaves_only_what_it_names() {
    let (_home, ledger, clock) = fresh_clocked();
    begin(&ledger, "session-one", "project-one");
    let mut other = conversation("session-dev", Some("project-one"));
    other.git_branch = Some("dev".into());
    sessions::create(&ledger, &other).unwrap();
    let user = say(&ledger, "session-one", 1, "user", "διόρθωσε το τεστ");
    clock.advance(60_000);
    let tool = say(&ledger, "session-one", 1, "tool", "το τεστ απέτυχε");
    clock.advance(60_000);
    let dev = say(&ledger, "session-dev", 1, "assistant", "το τεστ πέρασε");

    let query = "τεστ";
    let words = words(query);
    let base = question(ONE, query, &words);
    let get = |asked: EntrySearch<'_>| {
        let mut found = ids(&search(&ledger, &asked, no_text).unwrap());
        found.sort();
        found
    };
    let set = |entries: &[&harness_ledger::entries::EntryRecord]| {
        let mut ids: Vec<String> = entries.iter().map(|entry| entry.entry_id.clone()).collect();
        ids.sort();
        ids
    };
    assert_eq!(get(base), set(&[&user, &tool, &dev]));
    let roles = [SessionRole::User];
    assert_eq!(
        get(EntrySearch {
            roles: &roles,
            ..base
        }),
        set(&[&user])
    );
    let roles = [SessionRole::Tool, SessionRole::Assistant];
    assert_eq!(
        get(EntrySearch {
            roles: &roles,
            ..base
        }),
        set(&[&tool, &dev])
    );
    assert_eq!(
        get(EntrySearch {
            git_branch: Some("dev"),
            ..base
        }),
        set(&[&dev])
    );
    let second = utc_text(START_MS + 60_000);
    assert_eq!(
        get(EntrySearch {
            since: Some(&second),
            ..base
        }),
        set(&[&tool, &dev])
    );
    assert_eq!(
        get(EntrySearch {
            until: Some(&second),
            ..base
        }),
        set(&[&user])
    );
    let third = utc_text(START_MS + 120_000);
    let between = EntrySearch {
        since: Some(&second),
        until: Some(&third),
        ..base
    };
    assert_eq!(get(between), set(&[&tool]));
    assert_eq!(
        get(EntrySearch {
            since: Some("2026-12-23T18:01:00Z"),
            until: Some("2026-12-23T18:01:00.0001Z"),
            ..base
        }),
        set(&[]),
        "the end is cut to the millisecond as the start is"
    );
    assert_eq!(
        get(EntrySearch {
            since: Some("2026-12-23T18:01:00Z"),
            until: Some("2026-12-23T18:01:01Z"),
            ..base
        }),
        set(&[&tool]),
        "a moment without a fraction is the start of its second"
    );
    assert_eq!(
        get(EntrySearch {
            outcome: Some(TerminalState::Failed),
            ..base
        }),
        set(&[])
    );
}

#[test]
fn an_outcome_names_the_conversations_with_a_run_that_ended_so() {
    let (_home, ledger) = common::runs::setup();
    common::runs::submit_goal(&ledger, "command-one", "Πέρασε το τεστ").unwrap();
    common::runs::to_verifying(&ledger);
    let said = say(&ledger, common::runs::SESSION, 1, "user", "το τεστ");
    let query = "τεστ";
    let words = words(query);
    let base = question(Scope::Everything, query, &words);
    let ended = |outcome| {
        let asked = EntrySearch {
            outcome: Some(outcome),
            ..base
        };
        ids(&search(&ledger, &asked, no_text).unwrap())
    };
    assert!(ended(TerminalState::Succeeded).is_empty(), "it still works");
    let receipt = common::receipt(common::runs::RUN, "succeeded", None, &[("tests", "passed")]);
    common::runs::finish_with(&ledger, "command-two", receipt).unwrap();
    assert_eq!(ended(TerminalState::Succeeded), [said.entry_id]);
    assert!(ended(TerminalState::Failed).is_empty());
}

#[test]
fn pages_follow_each_other_without_a_gap_or_a_repeat() {
    let (_home, ledger, clock) = fresh_clocked();
    begin(&ledger, "session-one", "project-one");
    for turn in 0..23 {
        clock.advance(1_000);
        say(&ledger, "session-one", turn, "user", "η ίδια λέξη");
    }
    let query = "λέξη";
    let words = words(query);
    let mut cursor: Option<String> = None;
    let mut seen: Vec<i64> = Vec::new();
    let mut pages = 0;
    loop {
        let asked = EntrySearch {
            limit: 5,
            cursor: cursor.as_deref(),
            ..question(ONE, query, &words)
        };
        let page = search(&ledger, &asked, no_text).unwrap();
        assert!(page.items.len() <= 5);
        seen.extend(page.items.iter().map(|hit| hit.turn_index));
        pages += 1;
        cursor = page.next_cursor;
        if pages == 2 {
            // Something new is said while a person reads the pages. It comes before all of them and moves nothing.
            clock.advance(1_000);
            say(&ledger, "session-one", 99, "user", "η ίδια λέξη");
        }
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(pages, 5);
    let exactly = EntrySearch {
        limit: 24,
        ..question(ONE, query, &words)
    };
    let page = search(&ledger, &exactly, no_text).unwrap();
    assert_eq!(
        (page.items.len(), page.next_cursor),
        (24, None),
        "nothing follows a page that has all"
    );
    assert_eq!(seen, (0..23).rev().collect::<Vec<i64>>());
}

#[test]
fn a_page_of_other_forms_goes_on_where_the_words_ended() {
    let (_home, ledger, clock) = fresh_clocked();
    begin(&ledger, "session-one", "project-one");
    for turn in 0..6 {
        clock.advance(1_000);
        let body = if turn % 2 == 0 {
            "η θύρα"
        } else {
            "οι θύρες"
        };
        say(&ledger, "session-one", turn, "user", body);
    }
    let words = [Word {
        text: "θυρα".into(),
        others: vec!["θυρεσ".into()],
        is_filler: false,
    }];
    let mut seen = Vec::new();
    let mut cursor: Option<String> = None;
    loop {
        let asked = EntrySearch {
            limit: 2,
            cursor: cursor.as_deref(),
            ..question(ONE, "θύρα", &words)
        };
        let page = search(&ledger, &asked, no_text).unwrap();
        seen.extend(page.items.iter().map(|hit| hit.turn_index));
        cursor = page.next_cursor;
        if cursor.is_none() {
            break;
        }
    }
    assert_eq!(seen, [4, 2, 0, 5, 3, 1]);
}

#[test]
fn a_question_without_words_or_with_a_wrong_part_is_refused() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    say(&ledger, "session-one", 1, "user", "not near or and");
    let some = words("λέξη");
    let base = question(ONE, "λέξη", &some);
    let cases = [
        ("/query", question(ONE, "   ", &[])),
        ("/query", question(ONE, " \"*\" ( ) ", &[])),
        ("/limit", EntrySearch { limit: 0, ..base }),
        ("/limit", EntrySearch { limit: 51, ..base }),
        (
            "/cursor",
            EntrySearch {
                cursor: Some("x"),
                ..base
            },
        ),
        (
            "/cursor",
            EntrySearch {
                cursor: Some("-1:entry"),
                ..base
            },
        ),
        (
            "/cursor",
            EntrySearch {
                cursor: Some("99999999:entry"),
                ..base
            },
        ),
        (
            "/since",
            EntrySearch {
                since: Some("χθες"),
                ..base
            },
        ),
        (
            "/until",
            EntrySearch {
                until: Some("2026-12-23T18:00:00+02:00"),
                ..base
            },
        ),
    ];
    for (path, asked) in cases {
        let error = search(&ledger, &asked, no_text).unwrap_err();
        assert_eq!(error.code(), "ERR_CONTRACT_RULE", "{path}");
        assert!(error.to_string().contains(path), "{path}: {error}");
    }
    // The signs and words of the index language are plain text.
    for query in ["NOT near", "\"or\" AND*", "body: near", "near(not and, 2)"] {
        let page = search(&ledger, &question(ONE, query, &words(query)), no_text).unwrap();
        assert!(page.items.len() <= 1, "{query}");
    }
    assert_eq!(ask(&ledger, ONE, "NOT near").items.len(), 1);
}

#[test]
fn one_entry_is_read_with_its_place_only_inside_its_project() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let said = say(&ledger, "session-one", 3, "tool", "αποτέλεσμα");
    let place = entry_search::place(&ledger, ONE, &said.entry_id, false).unwrap();
    assert_eq!(place.entry_id, said.entry_id);
    assert_eq!(place.session_id, "session-one");
    assert_eq!(place.project_id, "project-one");
    assert_eq!((place.turn_index, place.role.as_str()), (3, "tool"));
    assert_eq!(place.content_sha256, said.content_sha256);
    assert!(entry_search::place(&ledger, Scope::Everything, &said.entry_id, false).is_ok());

    let foreign = entry_search::place(
        &ledger,
        Scope::Project("project-two"),
        &said.entry_id,
        false,
    );
    let missing = entry_search::place(&ledger, Scope::Project("project-two"), "entry-none", false);
    let text = |found: harness_ledger::Result<_>| {
        found
            .map(|_: entry_search::EntryPlace| ())
            .unwrap_err()
            .to_string()
    };
    assert_eq!(
        text(foreign).replace(&said.entry_id, "X"),
        text(missing).replace("entry-none", "X"),
        "a foreign entry is as unknown as none"
    );
}

#[test]
fn an_entry_of_another_project_inside_a_conversation_keeps_its_own_project() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let entry = harness_ledger::entries::NewEntry {
        entry_id: None,
        session_id: "session-one".into(),
        parent_entry_id: None,
        turn_index: 1,
        role: "tool".into(),
        body: "ξένο κείμενο".into(),
        project_id: Some("project-two".into()),
    };
    let said = harness_ledger::entries::append(&ledger, &entry).unwrap();
    assert!(ask(&ledger, ONE, "ξένο").items.is_empty());
    assert_eq!(
        ask(&ledger, Scope::Project("project-two"), "ξένο")
            .items
            .len(),
        1
    );
    assert!(entry_search::place(&ledger, ONE, &said.entry_id, false).is_err());
}

#[test]
fn a_file_whose_rows_were_numbered_anew_still_forks_and_reads_right() {
    let (home, ledger) = fresh();
    begin(&ledger, "session-one", "project-one");
    let first = say(&ledger, "session-one", 1, "user", "πρώτη λέξη");
    say(&ledger, "session-one", 2, "user", "δεύτερη λέξη");
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    raw.execute("UPDATE session_entries SET rowid = rowid + 1000", [])
        .unwrap();
    let place = entry_search::place(&ledger, ONE, &first.entry_id, false).unwrap();
    assert_eq!(place.project_id, "project-one");
    sessions::fork(&ledger, "session-one", 1, Some("session-fork".into())).unwrap();
    assert_eq!(
        common::talks::find(&ledger, "session-fork", "πρώτη").len(),
        1
    );
    assert!(common::talks::find(&ledger, "session-fork", "δεύτερη").is_empty());
}

/// A run in a conversation of its own, as it stands after its first events. `local_only` is its contract, `setup` what it said of itself.
fn talk(ledger: &Ledger, name: &str, local_only: bool, setup: Option<Value>) -> String {
    let session = format!("session-{name}");
    let run = format!("run-{name}");
    begin(ledger, &session, "project-one");
    work(ledger, &run, &session, local_only, setup);
    say(ledger, &session, 1, "assistant", &format!("κωδικός {name}")).entry_id
}

fn work(ledger: &Ledger, run: &str, session: &str, local_only: bool, setup: Option<Value>) {
    let mut contract = common::contract(run, session, "κάτι", &[("tests", true)]);
    contract.privacy.local_only = local_only;
    let request = SubmitRun {
        key: common::runs::key(&format!("submit-{run}")),
        contract,
        parent_run_id: None,
    };
    runs::submit(ledger, request).unwrap();
    for payload in [Some(json!({"phase": "accepted"})), setup]
        .into_iter()
        .flatten()
    {
        tell(ledger, run, payload);
    }
}

/// One more event of a run.
fn tell(ledger: &Ledger, run: &str, payload: Value) {
    let mut event = common::runs::event(0, None, None, vec![]);
    event.run_id = run.into();
    event.draft.payload = payload;
    runs::append_event(ledger, &event).unwrap();
}

fn set_up(is_local: bool) -> Option<Value> {
    Some(json!({"phase": "setup", "is_local": is_local}))
}

/// What may leave this computer is found, and what stays is as unknown as what was never said.
#[test]
fn a_conversation_that_stays_on_this_computer_is_left_out_when_the_words_are_to_leave() {
    let (home, ledger) = fresh();
    let away = talk(&ledger, "away", false, set_up(false));
    let told_nobody = talk(&ledger, "waits", false, None);
    let stays = [
        talk(&ledger, "local", true, set_up(true)),
        // Its contract is all that says it: it ended before it had asked a model.
        talk(&ledger, "promised", true, None),
        talk(&ledger, "torn", false, set_up(false)),
        // A program of somebody else was allowed, and the model of the task still worked here.
        talk(&ledger, "mixed", false, set_up(true)),
        talk(&ledger, "unsaid", false, Some(json!({"phase": "setup"}))),
        // It has asked a model, and no event says where that one is.
        talk(
            &ledger,
            "asked",
            false,
            Some(json!({"phase": "request", "turn": 1})),
        ),
        // It says where its model is only after it has asked one, so nobody knows which one answered first.
        talk(
            &ledger,
            "late",
            false,
            Some(json!({"phase": "request", "turn": 1})),
        ),
        talk(&ledger, "forgotten", false, set_up(false)),
        talk(&ledger, "damaged", false, set_up(false)),
        talk(&ledger, "gap", false, set_up(false)),
        // It has left once. One run in it did not.
        talk(&ledger, "both", false, set_up(false)),
        {
            begin(&ledger, "session-empty", "project-one");
            say(&ledger, "session-empty", 1, "user", "κωδικός χωρίς δουλειά").entry_id
        },
    ];
    work(&ledger, "run-later", "session-both", true, set_up(true));
    tell(&ledger, "run-gap", json!({"phase": "answer"}));
    tell(&ledger, "run-late", set_up(false).unwrap());
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    for damage in [
        "DELETE FROM stream_events WHERE run_id = 'run-forgotten' AND run_seq = 1",
        "DELETE FROM stream_events WHERE run_id = 'run-gap' AND run_seq = 2",
        "UPDATE stream_events SET payload_json = '{' WHERE run_id = 'run-damaged' AND run_seq = 2",
        "UPDATE runs SET contract_json = '{' WHERE run_id = 'run-torn'",
    ] {
        assert_eq!(raw.execute(damage, []).unwrap(), 1);
    }
    let query = "κωδικός";
    let words = words(query);
    let base = EntrySearch {
        limit: 50,
        ..question(ONE, query, &words)
    };
    let found = |asked: EntrySearch<'_>| {
        let mut ids = ids(&search(&ledger, &asked, no_text).unwrap());
        ids.sort();
        ids
    };
    let mut expected = vec![away.clone(), told_nobody.clone()];
    expected.sort();
    assert_eq!(
        found(EntrySearch {
            may_leave: true,
            ..base
        }),
        expected
    );
    assert_eq!(found(base).len(), 14, "without the wish nothing is hidden");
    for entry in [&away, &told_nobody] {
        assert!(entry_search::place(&ledger, ONE, entry, true).is_ok());
    }
    for entry in &stays {
        assert!(entry_search::place(&ledger, ONE, entry, false).is_ok());
        let hidden = entry_search::place(&ledger, ONE, entry, true).unwrap_err();
        let missing = entry_search::place(&ledger, ONE, "entry-none", true).unwrap_err();
        assert_eq!(
            hidden.to_string().replace(entry, "X"),
            missing.to_string().replace("entry-none", "X")
        );
    }
}

/// Whoever goes on with a run can do it with a model on this computer, long after its beginning. A program says at each beginning where its
/// model is.
#[test]
fn a_run_that_goes_on_with_a_model_on_this_computer_stays_here() {
    let (_home, ledger) = fresh();
    let away = talk(&ledger, "away", false, set_up(false));
    let taken = talk(&ledger, "taken", false, set_up(false));
    for run in ["run-away", "run-taken"] {
        for _ in 0..30 {
            tell(&ledger, run, json!({"phase": "input"}));
        }
    }
    tell(&ledger, "run-away", set_up(false).unwrap());
    tell(&ledger, "run-taken", set_up(true).unwrap());
    let found = leaving(&ledger, "κωδικός");
    assert_eq!(found, [away], "{taken} was said by a model here");
    assert!(entry_search::place(&ledger, ONE, &taken, true).is_err());
}

/// The words of a model are there and no event of their run says that one was asked, so nobody can tell where it is. What the person said in a
/// run that never came to its model tells nothing about one.
#[test]
fn an_answer_whose_run_never_said_where_its_model_is_stays_here() {
    let (home, ledger) = fresh();
    let raw = rusqlite::Connection::open(home.ledger_path()).unwrap();
    let mut entries = Vec::new();
    for (name, role) in [("answered", "assistant"), ("waits", "user")] {
        let (run, session) = (format!("run-{name}"), format!("session-{name}"));
        begin(&ledger, &session, "project-one");
        work(&ledger, &run, &session, false, None);
        let entry = say(&ledger, &session, 1, role, "ο κωδικός of the door").entry_id;
        let wrote = "UPDATE session_entries SET run_id = ?1 WHERE entry_id = ?2";
        assert_eq!(raw.execute(wrote, [&run, &entry]).unwrap(), 1);
        entries.push(entry);
    }
    assert_eq!(leaving(&ledger, "κωδικός"), entries[1..]);
    assert!(entry_search::place(&ledger, ONE, &entries[0], true).is_err());
}

/// A fork takes along what was said before it. The model of the fork is somewhere else, and the words are still those of this computer.
#[test]
fn a_fork_of_a_conversation_that_stays_here_stays_here_too() {
    let (_home, ledger) = fresh();
    talk(&ledger, "local", true, set_up(true));
    talk(&ledger, "away", false, set_up(false));
    let mut copies = Vec::new();
    for (from, to) in [("local", "one"), ("one", "two"), ("away", "three")] {
        let (from, to) = (format!("session-{from}"), format!("session-{to}"));
        sessions::fork(&ledger, &from, 1, Some(to.clone())).unwrap();
        work(&ledger, &format!("run-of-{to}"), &to, false, set_up(false));
        copies.extend(common::talks::find(&ledger, &to, "κωδικός"));
    }
    assert_eq!(copies.len(), 3);
    let seen = |entry: &String| entry_search::place(&ledger, ONE, entry, true).is_ok();
    assert_eq!(
        copies.iter().map(seen).collect::<Vec<_>>(),
        [false, false, true]
    );
    assert!(leaving(&ledger, "local").is_empty());
    assert_eq!(leaving(&ledger, "away").len(), 1);
}

/// What may go to a model on another computer.
fn leaving(ledger: &Ledger, query: &str) -> Vec<String> {
    let words = words(query);
    let asked = EntrySearch {
        may_leave: true,
        ..question(ONE, query, &words)
    };
    ids(&search(ledger, &asked, no_text).unwrap())
}

/// The search goes on to fewer words only when it has found nothing. A place that is left out must not stop it, or the answer would tell
/// that there is one.
#[test]
fn what_is_left_out_changes_nothing_about_the_rest() {
    let (_home, ledger) = fresh();
    begin(&ledger, "session-old", "project-one");
    let harbour = say(
        &ledger,
        "session-old",
        1,
        "assistant",
        "the release branch is harbour",
    );
    begin(&ledger, "session-now", "project-one");
    let query = "release branch name";
    let own = say(&ledger, "session-now", 1, "user", query);
    let words = words(query);
    let base = question(ONE, query, &words);
    let first = search(&ledger, &base, no_text).unwrap();
    assert_eq!(ids(&first), [own.entry_id], "all words come first");
    let asked = EntrySearch {
        except_session: Some("session-now"),
        ..base
    };
    let other = search(&ledger, &asked, no_text).unwrap();
    assert_eq!(ids(&other), [harbour.entry_id]);
}
