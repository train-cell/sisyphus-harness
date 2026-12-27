//! The one way out of the sandbox of `ssh` (D71). The sandbox reaches one port of the loopback address. There the kernel stands and knows one
//! connection, which it has opened itself to the address of the place. So neither `ssh` nor a command nor a name server can choose another
//! computer later on.
//!
//! It carries one connection and ends with the kernel, whyever that ends. Then the other computer sees a closed line.

use super::bridge::{PAUSE, Stream, join};
use super::run::Stop;
use super::wall::unavailable;
use crate::error::{Code, Result, io_error};
use std::io::{Read, Write};
use std::net::{
    IpAddr, Ipv4Addr, Ipv6Addr, Shutdown, SocketAddr, TcpListener, TcpStream, ToSocketAddrs,
};
use std::num::NonZeroU16;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, mpsc};
use std::thread;
use std::time::{Duration, Instant};

/// The word that makes a program the carrier between `ssh` and the port after it (`carry_through`).
pub const WORD: &str = "place-way";
/// So long a name server, and after it the other computer, may take for their first answer.
const ANSWER: Duration = Duration::from_secs(10);
/// A name can have many addresses, and the person waits.
const MOST_ADDRESSES: usize = 4;

/// The addresses of a place, asked for once, in the order in which the name server has them.
///
/// A name can lead to this computer or into the network at home, where services trust whoever comes from nearby. So such an address is refused
/// unless the owner has written that the place is there, and one such address among others is enough.
pub fn addresses(host: &str, port: u16, is_nearby: bool, stop: &Stop) -> Result<Vec<SocketAddr>> {
    let (say, hear) = mpsc::channel();
    let name = host.to_owned();
    thread::spawn(move || {
        let found = (name.as_str(), port).to_socket_addrs();
        // intentionally ignored: whoever asked may have gone.
        let _ = say.send(found.map(Iterator::collect::<Vec<_>>));
    });
    let deadline = Instant::now() + ANSWER;
    let found = loop {
        match hear.recv_timeout(PAUSE) {
            Ok(found) => break found.unwrap_or_default(),
            Err(_) if stop.is_set() => {
                return Err(unavailable("the command was stopped before it began"));
            }
            Err(_) if Instant::now() < deadline => {}
            Err(_) => return Err(unavailable("no name server has answered")),
        }
    };
    allowed(host, &found, is_nearby)?;
    Ok(found)
}

/// All of them count: a name server that is not honest could put a near address behind a far one.
fn allowed(host: &str, found: &[SocketAddr], is_nearby: bool) -> Result<()> {
    if found.is_empty() {
        return Err(unavailable(&format!("nobody knows the computer {host}")));
    }
    for address in found {
        match reach(address.ip()) {
            Reach::Nowhere => {
                return Err(unavailable(&format!(
                    "{host} leads to an address of no computer"
                )));
            }
            Reach::Near if !is_nearby => {
                return Err(unavailable(&format!(
                    "{host} leads to {}, which is this computer or one nearby, and the entry of the place does not say so (is_nearby)",
                    address.ip()
                )));
            }
            Reach::Near | Reach::Far => {}
        }
    }
    Ok(())
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Reach {
    /// This computer, or one in a private network.
    Near,
    Far,
    /// Everybody, or nobody.
    Nowhere,
}

fn reach(address: IpAddr) -> Reach {
    match address {
        IpAddr::V4(address) => reach_v4(address),
        IpAddr::V6(address) => reach_v6(address),
    }
}

fn reach_v4(address: Ipv4Addr) -> Reach {
    let [first, second, ..] = address.octets();
    // 0.0.0.0/8 means this computer for some systems, and from 224 on come groups of computers and numbers that nobody has.
    if first == 0 || first >= 224 {
        return Reach::Nowhere;
    }
    // Between a provider and its customers (RFC 6598), where private networks of whole firms are too.
    let is_shared = first == 100 && (64..128).contains(&second);
    if address.is_loopback() || address.is_private() || address.is_link_local() || is_shared {
        return Reach::Near;
    }
    Reach::Far
}

fn reach_v6(address: Ipv6Addr) -> Reach {
    // The same address in other clothes: of version 4 inside version 6, in its two forms, and through a translator (RFC 6052).
    let parts = address.segments();
    let is_translated = parts[..6] == [0x64, 0xff9b, 0, 0, 0, 0];
    if address.is_loopback() {
        return Reach::Near;
    }
    if address.is_unspecified() || address.is_multicast() {
        return Reach::Nowhere;
    }
    if let Some(inner) = address.to_ipv4() {
        return reach_v4(inner);
    }
    if is_translated {
        let [.., a, b, c, d] = address.octets();
        return reach_v4(Ipv4Addr::new(a, b, c, d));
    }
    // fc00::/7 for private networks, fe80::/10 for one cable, and fec0::/10, the older form of the first. Then 64:ff9b:1::/48, a translator
    // that belongs to the network here (RFC 8215).
    let is_near = parts[0] & 0xfe00 == 0xfc00
        || parts[0] & 0xff80 == 0xfe80
        || parts[..3] == [0x64, 0xff9b, 1];
    if is_near { Reach::Near } else { Reach::Far }
}

/// An open connection to a place, and the port at which one program is let through to it. Dropped, it is closed.
#[derive(Debug)]
pub struct Relay {
    port: NonZeroU16,
    address: SocketAddr,
    is_over: Arc<AtomicBool>,
    there: TcpStream,
}

impl Relay {
    /// Connects first, to the first address that answers. A computer that does not answer is found before anything else happens. After a stop
    /// no further address is tried.
    pub fn open(addresses: &[SocketAddr], stop: &Stop) -> Result<Self> {
        let failed = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "the way to the place cannot be opened",
                &error,
            )
        };
        let (there, address) = connect(addresses, stop)?;
        let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).map_err(failed)?;
        listener.set_nonblocking(true).map_err(failed)?;
        let port = listener.local_addr().map_err(failed)?.port();
        let port = NonZeroU16::new(port).ok_or_else(|| unavailable("no port is free"))?;
        let relay = Self {
            port,
            address,
            is_over: Arc::new(AtomicBool::new(false)),
            there: there.try_clone().map_err(failed)?,
        };
        let is_over = Arc::clone(&relay.is_over);
        thread::spawn(move || {
            let here = loop {
                if is_over.load(Ordering::SeqCst) {
                    return;
                }
                match listener.accept() {
                    Ok((here, _)) => break here,
                    Err(_) => thread::sleep(PAUSE),
                }
            };
            // Nobody else comes through.
            drop(listener);
            if here.wait_for_data().is_ok() && there.wait_for_data().is_ok() {
                join(here, there);
            }
        });
        Ok(relay)
    }

    #[must_use]
    pub const fn port(&self) -> NonZeroU16 {
        self.port
    }

    /// The one address behind that port.
    #[must_use]
    pub const fn address(&self) -> SocketAddr {
        self.address
    }
}

impl Drop for Relay {
    fn drop(&mut self) {
        self.is_over.store(true, Ordering::SeqCst);
        // intentionally ignored: the other computer may have closed it already.
        let _ = self.there.shutdown(Shutdown::Both);
    }
}

fn connect(addresses: &[SocketAddr], stop: &Stop) -> Result<(TcpStream, SocketAddr)> {
    let mut last = unavailable("this place has no address");
    for address in addresses.iter().take(MOST_ADDRESSES) {
        match TcpStream::connect_timeout(address, ANSWER) {
            Ok(there) => return Ok((there, *address)),
            Err(error) => {
                let why = error.kind();
                last = unavailable(&format!("the computer at {address} does not answer: {why}"));
            }
        }
        if stop.is_set() {
            break;
        }
    }
    Err(last)
}

/// The work of the carrier, in its own process inside the sandbox: from its input to the port, and back. `ssh` starts it (`ProxyCommand`).
pub fn carry_through(port: u16) -> std::io::Result<()> {
    let mut from = TcpStream::connect((Ipv4Addr::LOCALHOST, port))?;
    let mut to = from.try_clone()?;
    thread::spawn(move || {
        // `ssh` has ended or has nothing more to say.
        // intentionally ignored: a broken line ends both ways, and `ssh` sees that itself.
        let _ = copy(&mut std::io::stdin().lock(), &mut to);
        // intentionally ignored: the way may be closed already.
        let _ = to.shutdown(Shutdown::Write);
    });
    copy(&mut from, &mut std::io::stdout().lock())
}

/// Passes on each piece at once: `ssh` waits for every answer.
fn copy(from: &mut impl Read, to: &mut impl Write) -> std::io::Result<()> {
    let mut room = [0; 16 * 1024];
    loop {
        match from.read(&mut room) {
            Ok(0) => return Ok(()),
            Ok(count) => {
                to.write_all(&room[..count])?;
                to.flush()?;
            }
            Err(error) if error.kind() == std::io::ErrorKind::Interrupted => {}
            Err(error) => return Err(error),
        }
    }
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;

    #[test]
    fn every_kind_of_address_is_told_apart() {
        let cases = [
            ("93.184.216.34", Reach::Far),
            ("2606:4700::1111", Reach::Far),
            ("127.0.0.1", Reach::Near),
            ("127.9.9.9", Reach::Near),
            ("10.1.2.3", Reach::Near),
            ("172.31.0.1", Reach::Near),
            ("172.32.0.1", Reach::Far),
            ("192.168.1.1", Reach::Near),
            ("169.254.169.254", Reach::Near),
            ("100.64.0.1", Reach::Near),
            ("100.128.0.1", Reach::Far),
            ("0.0.0.0", Reach::Nowhere),
            ("0.1.2.3", Reach::Nowhere),
            ("224.0.0.1", Reach::Nowhere),
            ("255.255.255.255", Reach::Nowhere),
            ("::1", Reach::Near),
            ("::", Reach::Nowhere),
            ("ff02::1", Reach::Nowhere),
            ("fe80::1", Reach::Near),
            ("fec0::1", Reach::Near),
            ("fd12:3456::1", Reach::Near),
            ("::ffff:127.0.0.1", Reach::Near),
            ("::ffff:10.0.0.1", Reach::Near),
            ("::ffff:93.184.216.34", Reach::Far),
            ("::7f00:1", Reach::Near),
            ("64:ff9b::7f00:1", Reach::Near),
            ("64:ff9b::a00:1", Reach::Near),
            ("64:ff9b::5db8:d822", Reach::Far),
            ("64:ff9b:1::7f00:1", Reach::Near),
        ];
        for (address, expected) in cases {
            assert_eq!(reach(address.parse().unwrap()), expected, "{address}");
        }
    }

    /// The answer of a name server is an answer for all of its addresses.
    #[test]
    fn one_address_that_does_not_count_is_enough() {
        let may = |addresses: &[&str], is_nearby| {
            let found = addresses.iter().map(|one| one.parse().unwrap());
            allowed("x", &found.collect::<Vec<SocketAddr>>(), is_nearby).is_ok()
        };
        let (far, near) = ("93.184.216.34:22", "192.168.1.1:22");
        let nowhere = "0.0.0.0:22";
        assert!(may(&[far], false) && may(&[far, near], true));
        assert!(!may(&[near], false) && !may(&[near, far], false) && !may(&[far, near], false));
        assert!(!may(&[], true) && !may(&[far, nowhere], true) && !may(&[nowhere, near], true));
    }

    /// The one line belongs to whoever comes first, and it ends with the command, also when that one would go on.
    #[test]
    fn one_program_is_let_through_and_only_for_as_long_as_the_command_runs() {
        let server = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).unwrap();
        let address = server.local_addr().unwrap();
        let relay = Relay::open(&[address], &Stop::default()).unwrap();
        let (mut there, _) = server.accept().unwrap();
        let port = (Ipv4Addr::LOCALHOST, relay.port().get());
        let mut first = TcpStream::connect(port).unwrap();
        for line in [&first, &there] {
            line.set_read_timeout(Some(Duration::from_secs(20)))
                .unwrap();
        }
        let mut said = [0; 3];
        first.write_all(b"one").unwrap();
        there.read_exact(&mut said).unwrap();
        assert_eq!(&said, b"one");
        // Nobody else comes through. A program that another test starts at this moment has a copy of the open port until it has begun. Only a
        // few calls: an open port that nobody answers takes about a hundred, and then it refuses the next one as a closed one does.
        let is_closed = (0..20).any(|_| {
            thread::sleep(Duration::from_millis(100));
            TcpStream::connect(port).is_err()
        });
        assert!(is_closed);
        drop(relay);
        assert_eq!(there.read(&mut said).unwrap(), 0);
        assert_eq!(first.read(&mut said).unwrap(), 0);
    }
}
