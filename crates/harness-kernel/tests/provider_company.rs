//! The network of a company (`config/network.json`): a proxy and the certificates of that network. The proxy, the provider and the certificates
//! are made by the test on this computer, and nothing outside is asked.
#![allow(clippy::expect_used, clippy::unwrap_used, clippy::panic)]

mod common;

use base64::Engine as _;
use base64::prelude::BASE64_STANDARD;
use common::provider::{Got, home_with, keep_key, question, read_request, reserve};
use common::tls::{Signer, provider};
use common::traces::{home_to, owner, preview, send, submitted_free, yes_to};
use common::work::{code_of, contract, ok, system, token_of, worker};
use common::{Client, start};
use harness_kernel::errors::KernelError;
use harness_kernel::provider::company::{Company, way_to};
use harness_kernel::provider::transport::{Http, Posted};
use harness_kernel::secret_place::{Kind, SecretPlace};
use harness_trust::secrets::{KeyCommand, Secret, SecretName};
use serde_json::{Value, json};
use std::fs::{self, Permissions};
use std::io::{Write, copy};
use std::net::{Shutdown, TcpListener, TcpStream};
use std::os::unix::fs::PermissionsExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::TempDir;

/// The app home of an owner, with this `network.json`.
fn home(file: Option<&str>) -> (TempDir, PathBuf) {
    let folder = tempfile::tempdir().unwrap();
    let config = folder.path().join("config");
    fs::create_dir(&config).unwrap();
    for path in [folder.path(), &config] {
        fs::set_permissions(path, Permissions::from_mode(0o700)).unwrap();
    }
    if let Some(text) = file {
        let place = config.join("network.json");
        fs::write(&place, text).unwrap();
        fs::set_permissions(&place, Permissions::from_mode(0o600)).unwrap();
    }
    (folder, config)
}

/// A proxy that opens every way to a port of this computer, whatever the name is. What it was asked for.
fn proxy(to: u16, answer: &'static str) -> (u16, Arc<Mutex<Vec<String>>>) {
    proxy_that(to, move |_| answer)
}

/// The same, and what it says depends on what it is asked.
fn proxy_that(
    to: u16,
    judge: impl Fn(&Got) -> &'static str + Send + 'static,
) -> (u16, Arc<Mutex<Vec<String>>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let heard = Arc::<Mutex<Vec<String>>>::default();
    let kept = Arc::clone(&heard);
    thread::spawn(move || {
        for mut client in listener.incoming().flatten() {
            let Some(asked) = read_request(&mut client) else {
                continue;
            };
            let answer = judge(&asked);
            kept.lock().unwrap().push(asked.line);
            client.write_all(answer.as_bytes()).unwrap();
            if !answer.contains(" 200 ") {
                continue;
            }
            let mut site = TcpStream::connect(("127.0.0.1", to)).unwrap();
            let (mut back, mut from) = (client.try_clone().unwrap(), site.try_clone().unwrap());
            thread::spawn(move || {
                // intentionally ignored: either side may go first
                let _ = copy(&mut from, &mut back);
                let _ = back.shutdown(Shutdown::Both);
            });
            // intentionally ignored: the same
            let _ = copy(&mut client, &mut site);
            let _ = site.shutdown(Shutdown::Write);
        }
    });
    (port, heard)
}

const OPEN: &str = "HTTP/1.1 200 Connection established\r\n\r\n";
const CLOSED: &str = "HTTP/1.1 403 Forbidden\r\ncontent-length: 0\r\n\r\n";
const WANTS: &str = "HTTP/1.1 407 Proxy Authentication Required\r\nproxy-authenticate: Basic realm=\"way\"\r\ncontent-length: 0\r\n\r\n";
const SITE: &str = "models.example";
const USER: &str = "OFFICE\\\u{3bc}\u{3b1}\u{3c1}\u{3af}\u{3b1}";

/// Made up here, with the signs that an address could not carry.
fn password() -> String {
    ["ka:l@o", "/%4", "\u{3ba}\u{3cd}\u{3bc}\u{3b1}?"].concat()
}

/// Opens the way for this person alone.
fn doorkeeper(asked: &Got) -> &'static str {
    let pair = BASE64_STANDARD.encode(format!("{USER}:{}", password()));
    let given = asked.header("proxy-authorization");
    if given == Some(&format!("Basic {pair}")) {
        OPEN
    } else {
        WANTS
    }
}

/// The settings of an owner whose proxy wants a password.
fn with_password(port: u16) -> Value {
    json!({"proxy": format!("http://127.0.0.1:{port}"), "user": USER, "password_key": "corp-proxy"})
}

/// The secrets of a kernel, with this one.
fn secrets(folder: &Path, name: &str, value: &str) -> SecretPlace {
    let place = SecretPlace::new(folder.join("secrets"), Kind::Memory, None);
    fs::create_dir(folder.join("secrets")).unwrap();
    let name = SecretName::new(name).unwrap();
    place
        .set(&name, Secret::new(value.as_bytes().to_vec()).unwrap())
        .unwrap();
    place
}

fn no_secrets(folder: &Path) -> SecretPlace {
    SecretPlace::new(folder.join("secrets"), Kind::Memory, None)
}

fn read(folder: &Path) -> Result<Company, KernelError> {
    Company::read(folder, &no_secrets(folder))
}

fn way(url: &str, folder: &Path) -> Result<Http, KernelError> {
    way_to("a-test", url, folder, &no_secrets(folder))
}

fn post(http: &Http, host: &str) -> Posted {
    let url = format!("https://{host}/v1/traces");
    http.post(&url, None, "{}", Duration::from_secs(20))
}

#[test]
fn a_request_goes_through_the_proxy_by_name_and_the_certificates_of_the_company_count() {
    let signer = Signer::new();
    let (site, said) = provider(signer.server(SITE, |_| {}));
    let (port, asked) = proxy(site, OPEN);
    let file =
        format!("{{\"proxy\":\"http://127.0.0.1:{port}\",\"certificates\":\"company.pem\"}}");
    let (folder, config) = home(Some(&file));
    fs::write(config.join("company.pem"), &signer.pem).unwrap();
    fs::set_permissions(config.join("company.pem"), Permissions::from_mode(0o644)).unwrap();

    let http = Http::through("a-test", &read(folder.path()).unwrap()).unwrap();
    assert!(matches!(post(&http, SITE), Posted::Answered(200, _)));
    assert_eq!(
        *asked.lock().unwrap(),
        [format!("CONNECT {SITE}:443 HTTP/1.1")]
    );
    assert_eq!(said.lock().unwrap().len(), 1);

    // The proxy sees no more than the host, and it cannot stand in the place of the provider: its word is not enough.
    let stranger = Signer::new();
    let (other, unheard) = provider(stranger.server(SITE, |_| {}));
    let (port, _) = proxy(other, OPEN);
    let file = format!("{{\"proxy\":\"http://127.0.0.1:{port}\"}}");
    let (folder, _config) = home(Some(&file));
    let http = Http::through("a-test", &read(folder.path()).unwrap()).unwrap();
    assert_eq!(post(&http, SITE), Posted::NotSent("certificate"));
    assert!(unheard.lock().unwrap().is_empty());
}

#[test]
fn a_proxy_that_says_no_gets_nothing_and_nobody_goes_around_it() {
    let (port, asked) = proxy(9, CLOSED);
    let (folder, _config) = home(Some(&format!("{{\"proxy\":\"http://127.0.0.1:{port}\"}}")));
    let url = format!("https://{SITE}");
    let http = way(&url, folder.path()).unwrap();
    assert_eq!(post(&http, SITE), Posted::NotSent("proxy"));
    assert_eq!(asked.lock().unwrap().len(), 1);
}

#[test]
fn a_proxy_that_wants_a_password_gets_the_stored_one_and_nobody_else_sees_it() {
    let signer = Signer::new();
    let (site, said) = provider(signer.server(SITE, |_| {}));
    let (port, asked) = proxy_that(site, doorkeeper);
    let mut file = with_password(port);
    file["certificates"] = json!("company.pem");
    let (folder, config) = home(Some(&file.to_string()));
    fs::write(config.join("company.pem"), &signer.pem).unwrap();
    fs::set_permissions(config.join("company.pem"), Permissions::from_mode(0o644)).unwrap();

    let place = secrets(folder.path(), "corp-proxy", &password());
    let company = Company::read(folder.path(), &place).unwrap();
    let http = Http::through("a-test", &company).unwrap();
    assert!(matches!(post(&http, SITE), Posted::Answered(200, _)));
    // The site hears nothing of it, and neither does whoever prints what this program holds.
    let heard = said.lock().unwrap().pop().unwrap();
    assert_eq!(heard.header("proxy-authorization"), None);
    let shown = format!("{company:?} {http:?}");
    let written = BASE64_STANDARD.encode(password());
    for piece in ["ka:l", "ka%3A", "l%40o", &written] {
        assert!(!shown.contains(piece), "{piece}: {shown}");
    }

    // Another password is not taken, and then nothing leaves.
    let (elsewhere, _config) = home(None);
    let other = secrets(elsewhere.path(), "corp-proxy", "not-this-one");
    let http = way_to("a-test", &format!("https://{SITE}"), folder.path(), &other).unwrap();
    assert_eq!(post(&http, SITE), Posted::NotSent("proxy"));
    assert_eq!(asked.lock().unwrap().len(), 2);
    assert!(said.lock().unwrap().is_empty());
}

#[test]
fn a_password_that_is_not_stored_stops_the_request_and_its_name_is_not_said() {
    let (port, asked) = proxy_that(9, doorkeeper);
    let (folder, _config) = home(Some(&with_password(port).to_string()));
    let url = format!("https://{SITE}");
    // Somebody can have written the password in the place of the name, so the text does not repeat it.
    let said = format!("{:?}", way(&url, folder.path()).unwrap_err());
    assert!(
        said.contains("password_key names a key that is not stored"),
        "{said}"
    );
    assert!(!said.contains("corp-proxy"), "{said}");

    // A key that a program prints is not asked for here: it could wait for a person before every request.
    let place = secrets(folder.path(), "another", "of-no-meaning");
    let name = SecretName::new("corp-proxy").unwrap();
    let words = vec!["/bin/echo".to_owned(), "from-a-program".to_owned()];
    let command = KeyCommand::new(words).unwrap();
    let printed = place.try_out(&name, &command).unwrap();
    place.set_command(&name, &command, printed).unwrap();
    let error = way_to("a-test", &url, folder.path(), &place).unwrap_err();
    assert!(
        format!("{error:?}").contains("comes from a program"),
        "{error:?}"
    );
    assert!(asked.lock().unwrap().is_empty());
}

#[test]
fn an_address_on_this_computer_never_goes_through_the_proxy() {
    let signer = Signer::new();
    let (site, _) = provider(signer.server("localhost", |_| {}));
    let (port, asked) = proxy(site, OPEN);
    let (folder, config) = home(Some(&format!("{{\"proxy\":\"http://127.0.0.1:{port}\"}}")));
    for host in ["localhost", "LOCALHOST", "127.0.0.1", "[::1]"] {
        for url in [
            format!("https://{host}:{site}/v1"),
            format!("http://{host}:{site}"),
        ] {
            let http = way(&url, folder.path()).unwrap();
            // Nobody has signed for this server, so a request comes as far as its certificate and no further.
            assert!(matches!(
                post(&http, &format!("{host}:{site}")),
                Posted::NotSent(_)
            ));
        }
    }
    assert!(asked.lock().unwrap().is_empty());
    // A name that only looks like it is another computer.
    for host in ["localhost.example", "127.0.0.1.example", "notlocalhost"] {
        let http = way(&format!("https://{host}/v1"), folder.path()).unwrap();
        assert!(matches!(post(&http, host), Posted::NotSent(_)));
    }
    assert_eq!(asked.lock().unwrap().len(), 3);
    // And a file that is wrong stops nothing that stays here.
    fs::write(config.join("network.json"), "{").unwrap();
    assert!(way("https://localhost/v1", folder.path()).is_ok());
    assert!(way("https://api.localhost/v1", folder.path()).is_ok());
    assert!(way("https://127.9.8.7/v1", folder.path()).is_ok());
    assert!(way("https://localhost.example/v1", folder.path()).is_err());
}

#[test]
fn without_the_file_there_is_no_proxy_and_no_certificate() {
    let (folder, _config) = home(None);
    let company = read(folder.path()).unwrap();
    assert!(company.proxy.is_none() && company.roots.is_empty());
}

#[test]
fn a_file_that_is_wrong_or_that_others_can_change_stops_every_request() {
    for (text, why) in [
        ("{", "JSON"),
        ("{\"proxy\":\"proxy.example:3128\"}", "http://HOST:PORT"),
        (
            "{\"proxy\":\"https://proxy.example:3128\"}",
            "http://HOST:PORT",
        ),
        ("{\"proxy\":\"http://proxy.example\"}", "http://HOST:PORT"),
        ("{\"proxy\":\"http://proxy.example:0\"}", "http://HOST:PORT"),
        (
            "{\"proxy\":\"http://WHOproxy.example:3128\"}",
            "without a user",
        ),
        (
            "{\"proxy\":\"http://proxy.example:3128/way\"}",
            "http://HOST:PORT",
        ),
        (
            "{\"proxies\":\"http://proxy.example:3128\"}",
            "network.json",
        ),
        ("{\"certificates\":\"no-such.pem\"}", "is not there"),
        ("{\"names\":\"nobody\"}", "network.json"),
        ("{\"user\":\"me\"}", "go together, with a proxy"),
        (
            "{\"proxy\":\"http://proxy.example:3128\",\"user\":\"me\"}",
            "go together, with a proxy",
        ),
        (
            "{\"user\":\"me\",\"password_key\":\"corp-proxy\"}",
            "go together, with a proxy",
        ),
        (
            "{\"proxy\":\"http://proxy.example:3128\",\"user\":\"WHO\",\"password_key\":\"corp-proxy\"}",
            "without a colon",
        ),
        (
            "{\"proxy\":\"http://proxy.example:3128\",\"user\":\"\",\"password_key\":\"corp-proxy\"}",
            "without a colon",
        ),
        (
            "{\"proxy\":\"http://proxy.example:3128\",\"user\":\"me\\nhush\",\"password_key\":\"corp-proxy\"}",
            "without a colon",
        ),
        (
            "{\"proxy\":\"http://proxy.example:3128\",\"user\":\"me\",\"password_key\":\"Tide hush!\"}",
            "the NAME of a stored key",
        ),
    ] {
        let text = text.replace("WHO", &["me", ":", "hush", "@"].concat());
        let (folder, _config) = home(Some(&text));
        let error = read(folder.path()).unwrap_err();
        let said = format!("{error:?}");
        assert!(said.contains("network.json"), "{text}: {said}");
        if why != "JSON" {
            assert!(said.contains(why), "{text}: {said}");
        }
        assert!(!said.contains("hush"), "{text}: {said}");
    }
    let (folder, config) = home(Some("{\"certificates\":\"company.pem\"}"));
    let place = config.join("company.pem");
    fs::write(&place, "no certificate").unwrap();
    fs::set_permissions(&place, Permissions::from_mode(0o600)).unwrap();
    let said = format!("{:?}", read(folder.path()).unwrap_err());
    assert!(said.contains("has none"), "{said}");
    fs::write(&place, Signer::new().pem).unwrap();
    fs::set_permissions(&place, Permissions::from_mode(0o666)).unwrap();
    let said = format!("{:?}", read(folder.path()).unwrap_err());
    assert!(said.contains("others can change"), "{said}");
    fs::set_permissions(config.join("network.json"), Permissions::from_mode(0o666)).unwrap();
    assert!(read(folder.path()).is_err());
}

/// The whole way: a run asks a provider elsewhere, and the kernel is the one that sends.
#[test]
fn the_question_of_a_run_goes_through_the_proxy_and_with_a_wrong_file_it_goes_nowhere() {
    const RUN: &str = "run-1";
    let (port, asked) = proxy(9, CLOSED);
    let home = home_with(&format!("https://{SITE}"));
    home.config(
        "network.json",
        &json!({"proxy": format!("http://127.0.0.1:{port}")}).to_string(),
    );
    let _kernel = start(&home);
    keep_key(&home);
    let mut system = system(&home);
    system.call(
        "ledger.session_create",
        json!({"session_id": "sess-7", "surface": "tui", "mode": "ask", "model_profile": "default", "project_id": "proj-alpha"}),
    );
    let mut wish = contract(RUN);
    wish["privacy"] = json!({"local_only": false, "allowed_providers": ["cloud"]});
    let token = token_of(&system.call(
        "run.submit",
        json!({"command_id": "submit-1", "contract": wish}),
    ));
    let mut worker = worker(&home, &token);
    let mut ask = || -> Value {
        let entry_id = reserve(&home, RUN, json!({}));
        worker.call(
            "provider.open_request",
            json!({"run_id": RUN, "entry_id": entry_id, "provider": "cloud", "path": "chat/completions", "body": question("Γεια")}),
        )
    };
    let begun = ok(ask());
    let deadline = Instant::now() + Duration::from_secs(20);
    while asked.lock().unwrap().is_empty() {
        assert!(
            Instant::now() < deadline,
            "the proxy was never asked: {begun}"
        );
        thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(
        *asked.lock().unwrap(),
        [format!("CONNECT {SITE}:443 HTTP/1.1")]
    );

    // This owner writes down that the proxy wants a password, and stores it afterwards.
    let (strict, let_in) = proxy_that(9, doorkeeper);
    home.config("network.json", &with_password(strict).to_string());
    let refused = ask();
    assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID", "{refused}");
    assert!(let_in.lock().unwrap().is_empty());
    let mut owner = Client::connect(&home.socket());
    owner.handshake(Some(&home.token("owner.token")));
    let wish = json!({"name": "corp-proxy", "value": password()});
    ok(owner.call("trust.secret_set", wish));
    ok(ask());
    let deadline = Instant::now() + Duration::from_secs(20);
    while let_in.lock().unwrap().is_empty() {
        assert!(
            Instant::now() < deadline,
            "the second proxy was never asked"
        );
        thread::sleep(Duration::from_millis(20));
    }

    // It is read again for each request, and nobody goes around a proxy because its line is wrong.
    home.config("network.json", "{\"proxy\":\"proxy.example\"}");
    let refused = ask();
    assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID", "{refused}");
    assert_eq!(asked.lock().unwrap().len(), 1);
}

/// The export of a trace has a call of its own to the way out.
#[test]
fn the_trace_of_a_run_goes_through_the_proxy_too_and_with_a_wrong_file_it_goes_nowhere() {
    let (port, asked) = proxy(9, CLOSED);
    let home = home_to(&format!("https://{SITE}/v1/traces"));
    home.config(
        "network.json",
        &json!({"proxy": format!("http://127.0.0.1:{port}")}).to_string(),
    );
    let _kernel = start(&home);
    submitted_free(&home);
    let mut owner = owner(&home);
    let said = ok(send(&mut owner, "export-1"));
    assert_eq!(
        (&said["outcome"], &said["reason"], &said["taken"]),
        (&json!("refused"), &json!("proxy"), &json!(0))
    );
    assert_eq!(
        *asked.lock().unwrap(),
        [format!("CONNECT {SITE}:443 HTTP/1.1")]
    );

    home.config("network.json", "{\"proxy\":\"proxy.example\"}");
    let seen = preview(&mut owner);
    let refused = owner.call("trace.export_run", yes_to(&seen, "export-2"));
    assert_eq!(code_of(&refused), "ERR_SETTINGS_INVALID", "{refused}");
    assert_eq!(asked.lock().unwrap().len(), 1);
}
