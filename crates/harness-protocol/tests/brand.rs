//! The generated constants must say exactly what `brand.toml` says.

use harness_protocol::brand;

const SOURCE: &str = include_str!("../../../brand.toml");

fn value_of(key: &str) -> Option<&'static str> {
    SOURCE.lines().find_map(|line| {
        let (name, value) = line.split_once('=')?;
        (name.trim() == key).then(|| value.trim().trim_matches('"'))
    })
}

#[test]
fn constants_match_brand_toml() {
    assert_eq!(value_of("name"), Some(brand::NAME));
    assert_eq!(value_of("command"), Some(brand::COMMAND));
    assert_eq!(value_of("home_dir"), Some(brand::HOME_DIR));
    assert_eq!(value_of("bundle_id"), Some(brand::BUNDLE_ID));
    assert_eq!(value_of("reference_prefix"), Some(brand::REFERENCE_PREFIX));
}

#[test]
fn an_unknown_key_has_no_value() {
    assert_eq!(value_of("colour"), None);
}

#[test]
fn command_is_safe_to_type_in_a_shell() {
    assert!(
        brand::COMMAND
            .chars()
            .all(|c| c.is_ascii_lowercase() || c == '-')
    );
    assert!(brand::HOME_DIR.starts_with('.') && !brand::HOME_DIR.contains('/'));
}
