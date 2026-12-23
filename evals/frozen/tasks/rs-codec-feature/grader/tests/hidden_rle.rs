#[path = "../src/lib.rs"]
mod app;

#[test]
fn decodes_runs() {
    assert_eq!(app::rle_decode("3a1b"), Some("aaab".to_string()));
}

#[test]
fn round_trips() {
    for text in ["hello  world", "aaaaa", "x", "", "ééé", "αα βγ", "😀😀x"] {
        assert_eq!(app::rle_decode(&app::rle_encode(text)), Some(text.to_string()));
    }
}

#[test]
fn malformed_input_is_none() {
    assert_eq!(app::rle_decode("3"), None);
    assert_eq!(app::rle_decode("a"), None);
    assert_eq!(app::rle_decode("3a1"), None);
    assert_eq!(app::rle_decode("12"), None);
    assert_eq!(app::rle_decode("x3"), None);
}

#[test]
fn counts_can_have_several_digits() {
    assert_eq!(app::rle_decode("12a"), Some("aaaaaaaaaaaa".to_string()));
    assert_eq!(app::rle_decode("10b2c"), Some("bbbbbbbbbbcc".to_string()));
    assert_eq!(app::rle_decode("100x").map(|text| text.len()), Some(100));
}

#[test]
fn a_count_of_zero_is_malformed() {
    assert_eq!(app::rle_decode("0a"), None);
    assert_eq!(app::rle_decode("3a0b"), None);
}

#[test]
fn a_count_too_large_for_a_number_is_none_and_not_a_panic() {
    assert_eq!(app::rle_decode("99999999999999999999999a"), None);
}

#[test]
fn greek_and_other_characters_count_as_one_each() {
    assert_eq!(app::rle_decode("2α1β"), Some("ααβ".to_string()));
    assert_eq!(app::rle_decode("3😀"), Some("😀😀😀".to_string()));
    assert_eq!(app::rle_decode("1é"), Some("é".to_string()));
}

#[test]
fn a_table_of_inputs_gives_exact_answers() {
    let cases: &[(&str, Option<&str>)] = &[
        ("", Some("")),
        ("1x", Some("x")),
        ("2y1z", Some("yyz")),
        ("3-", Some("---")),
        ("1 1", None),
        ("2ab", None),
        ("3a 1b", None),
    ];
    for (text, want) in cases {
        assert_eq!(app::rle_decode(text), want.map(str::to_string), "input {text:?}");
    }
}
