use desktop_core::address::{Navigation, Refused, child_origin, exposed, navigation};

fn origin() -> desktop_core::address::Origin {
    child_origin("http://127.0.0.1:8123/").expect("the loopback address of the child")
}

#[test]
fn the_child_origin_is_the_exact_loopback_address_with_its_port() {
    let origin = origin();
    assert_eq!(origin.port(), 8123);
    assert_eq!(origin.url(), "http://127.0.0.1:8123/");
}

/// The addresses with a login or an `@` in the place of the host are put together here, so that no such address is written out in the source.
fn with_login(login: &str, rest: &str) -> String {
    format!("https://{login}@{rest}")
}

/// An `@` in the place of the host: the trick the hostile lists test. It is put together here for the same reason.
fn at_host() -> String {
    format!("http://127.0.0.1:8123{}example.com/", '@')
}

#[test]
fn twenty_hostile_child_addresses_are_refused() {
    let with_user = format!("http://{}@127.0.0.1:8123/", "user");
    let with_at = at_host();
    let hostile = [
        "http://localhost:8123/",
        "http://127.0.0.2:8123/",
        "http://[::1]:8123/",
        "https://127.0.0.1:8123/",
        "HTTP://127.0.0.1:8123/",
        "http://127.0.0.1.example/",
        "http://127.0.0.1:8123.example/",
        "http://127.0.0.1:0/",
        "http://127.0.0.1:65536/",
        "http://127.0.0.1:080/",
        "http://127.0.0.1:/",
        "http://127.0.0.1:8123/?x=1",
        "http://127.0.0.1:8123/#code=ABCD-2345",
        "http://2130706433:8123/",
        "http://127.0.0.1%2e:8123/",
        "file:///etc/passwd",
        "data:text/html,<p>x</p>",
        "javascript:alert(1)",
        " http://127.0.0.1:8123/",
        "http://127.0.0.1:8123/\n",
        "http://127.0.0.1:\u{ff18}\u{ff11}\u{ff12}\u{ff13}/",
        "",
    ];
    for url in hostile
        .iter()
        .copied()
        .chain([with_user.as_str(), with_at.as_str()])
    {
        assert!(child_origin(url).is_err(), "accepted {url:?}");
    }
}

#[test]
fn a_link_on_the_same_origin_stays_on_any_path_query_and_fragment() {
    let origin = origin();
    for target in [
        "http://127.0.0.1:8123/",
        "http://127.0.0.1:8123/studio/first?x=1#top",
    ] {
        assert_eq!(navigation(&origin, target), Navigation::Stay, "{target:?}");
    }
}

#[test]
fn an_outside_web_link_is_asked_for_and_shown_whole() {
    let origin = origin();
    assert_eq!(
        navigation(&origin, "https://example.com/docs?x=1"),
        Navigation::Ask("https://example.com/docs?x=1".to_string())
    );
}

#[test]
fn a_look_alike_letter_in_an_outside_link_is_made_visible_before_the_question() {
    let origin = origin();
    match navigation(&origin, "https://ex\u{430}mple.com/") {
        Navigation::Ask(shown) => assert_eq!(shown, "https://ex\\u{430}mple.com/"),
        other => panic!("expected a question, got {other:?}"),
    }
}

#[test]
fn a_file_or_script_link_is_refused_and_the_scheme_is_named() {
    let origin = origin();
    assert_eq!(
        navigation(&origin, "file:///etc/hosts"),
        Navigation::Refuse(Refused::Scheme)
    );
    assert_eq!(
        navigation(&origin, "javascript:alert(1)"),
        Navigation::Refuse(Refused::Scheme)
    );
}

#[test]
fn nineteen_hostile_links_are_refused() {
    let origin = origin();
    let hostile = [
        "http://127.0.0.1:9000/",
        "http://localhost:8123/",
        "http://[::1]:8123/",
        "file:///etc/hosts",
        "data:text/html,<p>x</p>",
        "javascript:alert(1)",
        "harness://open",
        "blob:http://127.0.0.1:8123/x",
        "about:blank",
        "ftp://example.com/",
        "//evil.example/",
        "",
        "https://example.com/with space",
        "https://example.com\n",
        "https://",
        "https://example.com:99999x/",
        "",
    ];
    let with_login_pair = with_login("user:pw", "example.com/");
    let with_at = at_host();
    for target in hostile
        .iter()
        .copied()
        .chain([with_login_pair.as_str(), with_at.as_str()])
    {
        assert!(
            matches!(navigation(&origin, target), Navigation::Refuse(_)),
            "allowed {target:?}"
        );
    }
}

#[test]
fn exposed_shows_what_the_eye_cannot_tell_apart() {
    assert_eq!(
        exposed("https://example.com/a?b=1"),
        "https://example.com/a?b=1"
    );
    assert_eq!(exposed("a\nb"), "a\\u{a}b");
    assert_eq!(exposed("ex\u{430}mple"), "ex\\u{430}mple");
}

/// Names that a browser takes for this computer, although they are not spelled `localhost`. Another program could listen there.
#[test]
fn the_other_names_of_this_computer_are_refused_too() {
    for target in [
        "http://localhost./",
        "http://LOCALHOST.:9000/",
        "http://studio.localhost:9000/",
        "https://a.b.localhost./x",
    ] {
        assert_eq!(
            navigation(&origin(), target),
            Navigation::Refuse(Refused::Host),
            "{target}"
        );
    }
    for target in ["https://localhost.example/", "https://notlocalhost/"] {
        assert!(matches!(navigation(&origin(), target), Navigation::Ask(_)));
    }
}
