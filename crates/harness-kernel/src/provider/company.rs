//! `$APP_HOME/config/network.json`: the proxy that the network of a company wants, and the certificates with which such a network signs. Only
//! the owner writes it. Nothing of it comes from the environment, an address on this computer never goes through a proxy, and a file that is
//! wrong stops every request to another computer: nobody goes around a proxy that the owner has named.

use super::transport::{Http, certificates};
use crate::errors::KernelError;
use harness_guards::{Fault, Settings};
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

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
struct NetworkFile {
    /// `http://host:port`. A way through it is asked for with `CONNECT`, so it sees the host and nothing of what is said.
    #[serde(default)]
    proxy: Option<String>,
    /// A file with certificates (PEM), as a whole path or as a name in `config/`. They count beside those of the system.
    #[serde(default)]
    certificates: Option<String>,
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
    pub fn read(home: &Path) -> Result<Self, KernelError> {
        let file: NetworkFile = match Settings::new(home, NAME).read() {
            Ok(file) => file,
            Err(Fault::Missing) => return Ok(Self::default()),
            Err(fault) => return Err(invalid(fault.as_str())),
        };
        let proxy = file.proxy.as_deref().map(proxy_of).transpose()?;
        let roots = match file.certificates.as_deref() {
            Some(name) => roots_of(&home.join("config").join(name))?,
            None => Vec::new(),
        };
        Ok(Self { proxy, roots })
    }
}

/// The way to one address. What is on this computer is asked directly, and `network.json` is not even read for it.
pub fn way_to(name: &str, url: &str, home: &Path) -> Result<Http, KernelError> {
    if !url.starts_with("https://") {
        return Ok(Http::with_roots(name, &[]));
    }
    if is_near(url) {
        return Ok(Http::of_the_system(name)?);
    }
    Ok(Http::through(name, &Company::read(home)?)?)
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

/// The host and the port, and nothing else: a password in a file that programs read again and again is not kept.
fn proxy_of(address: &str) -> Result<Proxy, KernelError> {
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
    match port {
        Some(port) if is_name(host) || is_number(host) => Proxy::builder(ProxyProtocol::Http)
            .host(host)
            .port(port)
            // The name of the host goes to the proxy: in such a network nobody else knows the names of the world outside.
            .resolve_target(false)
            .build()
            .map_err(|_| wrong()),
        _ => Err(wrong()),
    }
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
