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
    assert!(!app::is_valid_account("4539 1488 0343 6468"));
}

#[test]
fn text_that_is_not_digits_is_not_valid() {
    assert!(!app::is_valid_account("abc"));
    assert!(!app::is_valid_account(""));
    assert_eq!(app::luhn_check_digit("12a"), None);
}

#[test]
fn check_digit_of_another_body() {
    assert_eq!(app::luhn_check_digit("453914880343646"), Some(7));
}
