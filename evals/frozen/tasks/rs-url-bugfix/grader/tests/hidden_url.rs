#[path = "../src/lib.rs"]
mod app;

#[test]
fn host_without_a_path() {
    assert_eq!(app::host_of("https://example.com"), Some("example.com"));
}

#[test]
fn port_stays_with_the_host() {
    assert_eq!(app::host_of("http://a.b:8080/x"), Some("a.b:8080"));
}

#[test]
fn other_schemes_and_bare_hosts_are_none() {
    assert_eq!(app::host_of("ftp://x"), None);
    assert_eq!(app::host_of("example.com"), None);
    assert_eq!(app::host_of("https:/example.com"), None);
    assert_eq!(app::host_of("httpsx://a"), None);
}

#[test]
fn http_without_a_path() {
    assert_eq!(app::host_of("http://example.com"), Some("example.com"));
    assert_eq!(app::host_of("http://a"), Some("a"));
}

#[test]
fn the_host_ends_at_the_first_slash() {
    assert_eq!(app::host_of("https://a.b/c/d"), Some("a.b"));
    assert_eq!(app::host_of("https://a.b//c"), Some("a.b"));
    assert_eq!(app::host_of("https://example.com/"), Some("example.com"));
    assert_eq!(app::host_of("http://x.y/"), Some("x.y"));
}

#[test]
fn a_one_letter_host_is_a_host() {
    assert_eq!(app::host_of("https://a"), Some("a"));
    assert_eq!(app::host_of("http://b/"), Some("b"));
}

#[test]
fn greek_hosts_are_read_whole() {
    assert_eq!(app::host_of("https://παράδειγμα.gr/σελίδα"), Some("παράδειγμα.gr"));
    assert_eq!(app::host_of("https://παράδειγμα.gr"), Some("παράδειγμα.gr"));
}

#[test]
fn a_table_of_urls_gives_exact_answers() {
    let cases: &[(&str, Option<&str>)] = &[
        ("https://example.com/docs", Some("example.com")),
        ("https://example.com", Some("example.com")),
        ("http://a.b:1/x", Some("a.b:1")),
        ("http://[::1]:8080/x", Some("[::1]:8080")),
        ("ftp://example.com", None),
        ("example.com/docs", None),
    ];
    for (url, want) in cases {
        assert_eq!(app::host_of(url), want.map(str::to_string).as_deref(), "url {url:?}");
    }
}

#[test]
fn repeated_calls_give_the_same_answer() {
    assert_eq!(app::host_of("https://example.com"), Some("example.com"));
    assert_eq!(app::host_of("https://example.com"), Some("example.com"));
    assert_eq!(app::host_of("https://a.b/c"), Some("a.b"));
}
