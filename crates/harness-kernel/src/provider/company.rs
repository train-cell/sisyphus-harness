//! `$APP_HOME/config/network.json`: the proxy that the network of a company wants, and the certificates with which such a network signs. Only
//! the owner writes it. Nothing of it comes from the environment, an address on this computer never goes through a proxy, and a file that is
//! wrong stops every request to another computer: nobody goes around a proxy that the owner has named. A password is never in the file: it
//! stands under the name of a stored key (decision D165).

use super::transport::{Http, certificates};
use crate::errors::KernelError;
use crate::secret_place::SecretPlace;
use harness_guards::{Fault, Settings};
use harness_trust::secrets::{SecretName, SecretStatus, proxy_password};
use nix::unistd::getuid;
use serde::Deserialize;
use std::fs;
use std::net::{Ipv4Addr, Ipv6Addr};
use std::os::unix::fs::MetadataExt;
use std::path::Path;
use ureq::tls::Certificate;
use ureq::{Proxy, ProxyProtocol};

const NAME: &str = "network.json";
const MOST_CERTIFICATES: u64 = 1 << 20;
const LONGEST_USER: usize = 256;

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NetworkFile {
    /// `http://host:port`. A way through it is asked for with `CONNECT`, so it sees the host and nothing of what is said.
    #[serde(default)]
    proxy: Option<String>,
    /// A file with certificates (PEM), as a whole path or as a name in `config/`. They count beside those of the system.
    #[serde(default)]
    certificates: Option<String>,
    /// Who asks the proxy, and the name of the stored key that is their password.
    #[serde(default)]
    user: Option<String>,
    #[serde(default)]
    password_key: Option<String>,
    /// Who looks up the hosts of pages. Here the names of hosts always go to the proxy, so it changes nothing.
    #[serde(default)]
    #[expect(
        dead_code,
        reason = "it is only read to be known: another program uses it"
    )]
    names: Option<Names>,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Names {
    Proxy,
}

/// What a request to another computer needs here. Empty without the file.
#[derive(Debug, Default)]
pub struct Company {
    pub proxy: Option<Proxy>,
    pub roots: Vec<Certificate<'static>>,
}

fn invalid(why: &str) -> KernelError {
    let text = format!("config/{NAME} does not count, so nothing leaves this computer: {why}");
    KernelError::new(-32005, "ERR_SETTINGS_INVALID", text)
}

impl Company {
    pub fn read(home: &Path, secrets: &SecretPlace) -> Result<Self, KernelError> {
        let file: NetworkFile = match Settings::new(home, NAME).read() {
            Ok(file) => file,
            Err(Fault::Missing) => return Ok(Self::default()),
            Err(fault) => return Err(invalid(fault.as_str())),
        };
        let proxy = match (file.proxy.as_deref(), file.user, file.password_key) {
            (None, None, None) => None,
            (Some(address), None, None) => Some(proxy_of(address, None)?),
            (Some(address), Some(user), Some(key)) => {
                let key = SecretName::new(&key).map_err(|_| {
                    invalid("password_key is the NAME of a stored key, and never the key itself")
                })?;
                Some(with_password(address, &user, &key, secrets)?)
            }
            _ => return Err(invalid("user and password_key go together, with a proxy")),
        };
        let roots = match file.certificates.as_deref() {
            Some(name) => roots_of(&home.join("config").join(name))?,
            None => Vec::new(),
        };
        Ok(Self { proxy, roots })
    }
}

/// The way to one address. What is on this computer is asked directly, and `network.json` is not even read for it.
pub fn way_to(
    name: &str,
    url: &str,
    home: &Path,
    secrets: &SecretPlace,
) -> Result<Http, KernelError> {
    if !url.starts_with("https://") {
        return Ok(Http::with_roots(name, &[]));
    }
    if is_near(url) {
        return Ok(Http::of_the_system(name)?);
    }
    Ok(Http::through(name, &Company::read(home, secrets)?)?)
}

/// Whether an address names this computer, also by the one name that never means another one (RFC 6761).
pub(crate) fn is_near(url: &str) -> bool {
    let rest = url.split_once("://").map_or(url, |(_, rest)| rest);
    let host = rest.split('/').next().unwrap_or(rest);
    let (name, port) = host.rsplit_once(':').unwrap_or((host, ""));
    // The last part of an address in brackets is no port.
    let name = if port.ends_with(']') { host } else { name };
    let name = name.to_ascii_lowercase();
    name == "[::1]"
        || name == "localhost"
        || name.ends_with(".localhost")
        || name.parse().is_ok_and(|ip: Ipv4Addr| ip.is_loopback())
}

/// The errors do not repeat the name of the key: somebody can have written the key itself there.
fn with_password(
    address: &str,
    user: &str,
    key: &SecretName,
    secrets: &SecretPlace,
) -> Result<Proxy, KernelError> {
    let is_fit = !user.is_empty()
        && user.len() <= LONGEST_USER
        && !user.chars().any(|sign| sign == ':' || sign.is_control());
    if !is_fit {
        return Err(invalid("user is a name without a colon"));
    }
    let store = secrets.open_for(key)?;
    if store.status(key)? == SecretStatus::Missing {
        // Such a program can wait for a person, and here every request would ask it.
        return Err(invalid(if secrets.has_command(key)? {
            "password_key names a key that comes from a program, and the password of a proxy has to be stored"
        } else {
            "password_key names a key that is not stored"
        }));
    }
    proxy_password(store.as_ref(), key, |password| {
        proxy_of(address, Some((user, password)))
    })?
}

/// The host and the port, and nothing else: a password in a file that programs read again and again is not kept.
fn proxy_of(address: &str, person: Option<(&str, &str)>) -> Result<Proxy, KernelError> {
    let wrong = || invalid("proxy is http://HOST:PORT, without a user, a password or a path");
    let place = address.strip_prefix("http://").ok_or_else(wrong)?;
    let place = place.strip_suffix('/').unwrap_or(place);
    let (host, port) = place.rsplit_once(':').ok_or_else(wrong)?;
    let is_number = |text: &str| {
        let inner = text
            .strip_prefix('[')
            .and_then(|rest| rest.strip_suffix(']'));
        inner.is_some_and(|ip| ip.parse::<Ipv6Addr>().is_ok())
    };
    let is_name = |text: &str| {
        !text.is_empty()
            && text
                .chars()
                .all(|sign| sign.is_ascii_alphanumeric() || sign == '-' || sign == '.')
    };
    let port = port.parse::<u16>().ok().filter(|port| *port > 0);
    let Some(port) = port.filter(|_| is_name(host) || is_number(host)) else {
        return Err(wrong());
    };
    let way = Proxy::builder(ProxyProtocol::Http)
        .host(host)
        .port(port)
        // The name of the host goes to the proxy: in such a network nobody else knows the names of the world outside.
        .resolve_target(false);
    let way = match person {
        Some((user, password)) => way.username(user).password(password),
        None => way,
    };
    way.build().map_err(|_| wrong())
}

fn roots_of(path: &Path) -> Result<Vec<Certificate<'static>>, KernelError> {
    let found = fs::metadata(path).map_err(|_| invalid("the file of certificates is not there"))?;
    let is_of_the_owner = found.uid() == 0 || found.uid() == getuid().as_raw();
    if !found.is_file() || !is_of_the_owner || found.mode() & 0o022 != 0 {
        return Err(invalid("others can change the file of certificates"));
    }
    if found.len() > MOST_CERTIFICATES {
        return Err(invalid("the file of certificates is too large"));
    }
    let text = fs::read(path).map_err(|_| invalid("the file of certificates cannot be read"))?;
    let roots = certificates(&text);
    if roots.is_empty() {
        return Err(invalid("the file of certificates has none (PEM)"));
    }
    Ok(roots)
}
