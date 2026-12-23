#[path = "../src/lib.rs"]
mod app;

#[test]
fn a_complete_number_is_valid() {
    assert!(app::is_valid_account("79927398713"));
    assert!(app::is_valid_account("4539 1488 0343 6467"));
    assert!(app::is_valid_account("4539148803436467"));
    assert!(app::is_valid_account("4111 1111 1111 1111"));
    assert!(app::is_valid_account("5555 5555 5555 4444"));
}

#[test]
fn a_wrong_last_digit_is_not_valid() {
    assert!(!app::is_valid_account("79927398710"));
    assert!(!app::is_valid_account("79927398714"));
    assert!(!app::is_valid_account("4539 1488 0343 6468"));
    assert!(!app::is_valid_account("4539 1488 0343 6466"));
}

#[test]
fn text_that_is_not_digits_is_not_valid() {
    assert!(!app::is_valid_account("abc"));
    assert!(!app::is_valid_account("79927398713a"));
    assert!(!app::is_valid_account("a79927398713"));
    assert!(!app::is_valid_account("4539-1488-0343-6467"));
    assert!(!app::is_valid_account("-79927398713"));
    assert_eq!(app::luhn_check_digit("12a"), None);
}

#[test]
fn greek_text_is_not_valid_and_never_panics() {
    assert!(!app::is_valid_account("Αβγ"));
    assert!(!app::is_valid_account("γ"));
    assert!(!app::is_valid_account("79927398713γ"));
}

#[test]
fn an_empty_text_is_not_valid() {
    assert!(!app::is_valid_account(""));
    assert!(!app::is_valid_account("   "));
}

#[test]
fn a_single_digit_is_not_valid() {
    assert!(!app::is_valid_account("7"));
}

#[test]
fn spaces_at_the_ends_are_allowed() {
    assert!(app::is_valid_account("  4539 1488 0343 6467 "));
    assert!(app::is_valid_account("79927398713 "));
}

#[test]
fn a_long_number_is_checked_in_full() {
    assert!(app::is_valid_account("4000001234567890124"));
    assert!(!app::is_valid_account("4000001234567890125"));
    assert!(app::is_valid_account("123456789012345678901234"));
    assert!(app::is_valid_account("98765432109876543214"));
}

#[test]
fn a_table_of_accounts_gives_exact_answers() {
    let cases: &[(&str, bool)] = &[
        ("79927398713", true),
        ("79927398710", false),
        ("4539 1488 0343 6467", true),
        ("4539 1488 0343 6466", false),
        ("1234567890123456785", true),
        ("1234567890123456786", false),
    ];
    for (text, want) in cases {
        assert_eq!(app::is_valid_account(text), *want, "input {text:?}");
    }
}

#[test]
fn check_digit_of_another_body() {
    assert_eq!(app::luhn_check_digit("453914880343646"), Some(7));
}

#[test]
fn repeated_checks_do_not_change_the_answer() {
    assert!(app::is_valid_account("79927398713"));
    assert!(!app::is_valid_account("79927398710"));
    assert!(app::is_valid_account("79927398713"));
}

#[test]
fn a_check_digit_of_nine_is_checked() {
    assert!(app::is_valid_account("59"));
    assert!(app::is_valid_account("5 9"));
    assert!(!app::is_valid_account("58"));
}

#[test]
fn a_tab_is_not_a_space() {
    assert!(!app::is_valid_account("79927398713\t"));
    assert!(!app::is_valid_account("7992\t7398713"));
}
