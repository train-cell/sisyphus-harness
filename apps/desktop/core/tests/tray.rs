use desktop_core::language::Language;
use desktop_core::session::CallError;
use desktop_core::tray::{
    Act, State, Switch, asks_first, came_to, goes_on, lines, question, read_away, read_switches,
};
use serde_json::json;

const LANGUAGES: [Language; 2] = [Language::En, Language::El];

#[test]
fn the_two_switches_are_read_from_the_answer_of_the_server() {
    let answer = json!({"growth_enabled": true, "evolution_enabled": false, "fault": null, "autopromote": {}});
    assert_eq!(read_switches(&answer), (Switch::On, Switch::Off));
    assert_eq!(
        read_away(&json!({"is_on": true, "until_utc": "2026-12-26T09:00:00Z"})),
        Switch::On
    );
    assert_eq!(read_away(&json!({"is_on": false})), Switch::Off);
}

#[test]
fn sixteen_hostile_answers_are_unknown_and_never_on() {
    let hostile = [
        json!(null),
        json!([]),
        json!("on"),
        json!(true),
        json!({}),
        json!({"growth_enabled": "true", "evolution_enabled": "true", "is_on": "true"}),
        json!({"growth_enabled": 1, "evolution_enabled": 1, "is_on": 1}),
        json!({"growth_enabled": null, "evolution_enabled": null, "is_on": null}),
        json!({"Growth_Enabled": true, "Evolution_Enabled": true, "Is_On": true}),
        json!({"growth_enabled ": true, "evolution_enabled ": true, "is_on ": true}),
        json!({"data": {"growth_enabled": true, "evolution_enabled": true, "is_on": true}}),
        json!([{"growth_enabled": true, "evolution_enabled": true, "is_on": true}]),
        json!({"growth_enabled": [true], "evolution_enabled": [true], "is_on": [true]}),
        json!({"growth_enabled": {"on": true}, "evolution_enabled": {"on": true}}),
        json!({"growth_enabled": "on", "evolution_enabled": "on", "is_on": "on"}),
        json!({"growth_enabled": true, "evolution_enabled": true, "fault": "not_json"}),
        json!({"growth_enabled": true, "evolution_enabled": false, "fault": "not_json"}),
        json!({"fault": "missing"}),
    ];
    for answer in hostile {
        assert_eq!(
            read_switches(&answer),
            (Switch::Unknown, Switch::Unknown),
            "{answer}"
        );
        assert_eq!(read_away(&answer), Switch::Unknown, "{answer}");
    }
}

#[test]
fn in_a_new_home_both_switches_are_off_and_not_unknown() {
    let answer = json!({"growth_enabled": false, "evolution_enabled": false, "fault": "missing"});
    assert_eq!(read_switches(&answer), (Switch::Off, Switch::Off));
}

#[test]
fn turning_something_on_asks_first_and_turning_it_off_goes_at_once() {
    for act in [
        Act::Growth(true),
        Act::Evolution(true),
        Act::Away(true),
        Act::Notify(true),
    ] {
        assert!(asks_first(act), "{act:?}");
        for language in LANGUAGES {
            assert!(!question(act, language).is_empty(), "{act:?}");
        }
    }
    for act in [
        Act::Growth(false),
        Act::Evolution(false),
        Act::Away(false),
        Act::Notify(false),
    ] {
        assert!(!asks_first(act), "{act:?}");
    }
}

/// The words that a person sees say on, off or unknown, and an unknown one offers no switch: nobody knows which way it would go.
#[test]
fn what_nobody_knows_is_called_unknown_and_cannot_be_switched_on() {
    for (language, unknown) in [(Language::En, "unknown"), (Language::El, "άγνωστο")] {
        let shown = lines(&State::UNKNOWN, false, language);
        for line in shown
            .iter()
            .filter(|line| line.act.is_some_and(|act| !matches!(act, Act::Notify(_))))
        {
            assert!(line.text.contains(unknown), "{line:?}");
            assert!(!line.is_on, "{line:?}");
            // What can always be done is to stop.
            assert!(
                matches!(
                    line.act,
                    Some(Act::Growth(false) | Act::Evolution(false) | Act::Away(false))
                ),
                "{line:?}"
            );
        }
    }
}

#[test]
fn a_known_state_offers_the_other_way() {
    let state = State {
        growth: Switch::On,
        evolution: Switch::Off,
        away: Switch::Off,
        questions: Some(2),
    };
    let shown = lines(&state, true, Language::En);
    let acts: Vec<Option<Act>> = shown.iter().map(|line| line.act).collect();
    assert_eq!(
        acts,
        [
            None,
            Some(Act::Growth(false)),
            Some(Act::Evolution(true)),
            Some(Act::Away(true)),
            Some(Act::Notify(false))
        ]
    );
    assert!(shown[0].text.contains('2'), "{:?}", shown[0]);
    assert!(shown[1].is_on && !shown[2].is_on && shown[4].is_on);
}

#[test]
fn no_question_and_an_unknown_number_are_two_different_lines() {
    for language in LANGUAGES {
        let none = lines(
            &State {
                questions: Some(0),
                ..State::UNKNOWN
            },
            false,
            language,
        );
        let unknown = lines(&State::UNKNOWN, false, language);
        assert_ne!(none[0].text, unknown[0].text);
    }
}

/// After a change without an answer the menu bar says that nobody knows, and never that it was not done.
#[test]
fn what_an_act_came_to_is_said_as_far_as_it_is_known() {
    for language in LANGUAGES {
        let refused = came_to(
            &CallError::Refused {
                status: 409,
                code: "ERR_X".to_string(),
            },
            language,
        );
        assert_eq!(came_to(&CallError::SignedOut, language), refused);
        let unknown = came_to(&CallError::Unreachable, language);
        assert_eq!(came_to(&CallError::Malformed, language), unknown);
        assert_ne!(refused, unknown);
        assert!(!refused.contains("ERR_X"));
    }
    assert!(came_to(&CallError::Unreachable, Language::En).starts_with("Nobody knows"));
    assert!(came_to(&CallError::Unreachable, Language::El).starts_with("Κανείς δεν ξέρει"));
}

#[test]
fn whoever_quits_hears_how_many_tasks_go_on_and_also_when_nobody_knows() {
    for language in LANGUAGES {
        assert_eq!(goes_on(Some(0), language), None);
        let said: Vec<String> = [Some(1), Some(3), None]
            .into_iter()
            .map(|count| goes_on(count, language).expect("words"))
            .collect();
        assert!(said[1].contains('3') && !said[0].contains('3'), "{said:?}");
        assert!(said[0] != said[2] && said[1] != said[2], "{said:?}");
        assert!(
            said.iter().all(|text| text.contains(" history")),
            "{said:?}"
        );
    }
    assert!(
        goes_on(None, Language::En)
            .expect("words")
            .starts_with("Nobody knows")
    );
}
