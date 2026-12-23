#[path = "../src/lib.rs"]
mod app;

#[test]
fn check_digit_of_a_known_body() {
    assert_eq!(app::luhn_check_digit("7992739871"), Some(3));
}
