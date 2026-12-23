#[path = "../src/lib.rs"]
mod app;

#[test]
fn kilobytes_and_megabytes_are_binary() {
    assert_eq!(app::to_bytes("2KB"), Some(2048));
    assert_eq!(app::to_bytes("3KB"), Some(3072));
    assert_eq!(app::to_bytes("1MB"), Some(1_048_576));
}

#[test]
fn bad_input_is_none() {
    assert_eq!(app::to_bytes("5GB"), None);
    assert_eq!(app::to_bytes("xKB"), None);
    assert_eq!(app::to_bytes("3"), None);
    assert_eq!(app::to_bytes("KB"), None);
}

#[test]
fn bytes_stay_as_they_are() {
    assert_eq!(app::to_bytes("512B"), Some(512));
    assert_eq!(app::to_bytes("0B"), Some(0));
    assert_eq!(app::to_bytes("7B"), Some(7));
}

#[test]
fn small_letters_are_not_units() {
    assert_eq!(app::to_bytes("2kb"), None);
    assert_eq!(app::to_bytes("2mb"), None);
    assert_eq!(app::to_bytes("2b"), None);
    assert_eq!(app::to_bytes("2Kb"), None);
    assert_eq!(app::to_bytes("2kB"), None);
}

#[test]
fn decimals_and_spaces_are_none() {
    assert_eq!(app::to_bytes("1.5KB"), None);
    assert_eq!(app::to_bytes("2 KB"), None);
    assert_eq!(app::to_bytes(" 2KB"), None);
    assert_eq!(app::to_bytes("2KB "), None);
}

#[test]
fn zero_is_zero() {
    assert_eq!(app::to_bytes("0KB"), Some(0));
    assert_eq!(app::to_bytes("0MB"), Some(0));
}

#[test]
fn a_size_that_fits_in_u64_is_exact() {
    assert_eq!(app::to_bytes("18014398509481983KB"), Some(18_446_744_073_709_550_592));
    assert_eq!(app::to_bytes("17592186044415MB"), Some(18_446_744_073_708_503_040));
    assert_eq!(app::to_bytes("18446744073709551615B"), Some(u64::MAX));
}

#[test]
fn a_size_too_big_for_u64_is_none() {
    assert_eq!(app::to_bytes("18014398509481984KB"), None);
    assert_eq!(app::to_bytes("17592186044416MB"), None);
    assert_eq!(app::to_bytes("18446744073709551616B"), None);
}

#[test]
fn greek_look_alikes_are_none_and_never_panic() {
    assert_eq!(app::to_bytes("2ΚΒ"), None);
    assert_eq!(app::to_bytes("2Κ"), None);
    assert_eq!(app::to_bytes("δύο KB"), None);
    assert_eq!(app::to_bytes("2ΜΒ"), None);
    assert_eq!(app::to_bytes("Κ"), None);
}

#[test]
fn a_table_of_sizes_gives_exact_answers() {
    let cases: &[(&str, u64)] = &[
        ("1B", 1),
        ("1KB", 1024),
        ("10KB", 10_240),
        ("1MB", 1_048_576),
        ("2MB", 2_097_152),
        ("7B", 7),
        ("100KB", 102_400),
        ("0B", 0),
    ];
    for (text, want) in cases {
        assert_eq!(app::to_bytes(text), Some(*want), "input {text:?}");
    }
}

#[test]
fn repeated_calls_do_not_change_the_answer() {
    assert_eq!(app::to_bytes("2KB"), Some(2048));
    assert_eq!(app::to_bytes("2KB"), Some(2048));
    assert_eq!(app::to_bytes("512B"), Some(512));
}

#[test]
fn units_other_than_b_kb_and_mb_stay_none() {
    assert_eq!(app::to_bytes("1TB"), None);
    assert_eq!(app::to_bytes("1GB"), None);
}
