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
}
