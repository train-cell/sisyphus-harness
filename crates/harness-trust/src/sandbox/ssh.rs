//! A command on another computer: `ssh` behind the wall of the sandbox, with one way out (`relay`), and nothing of the project or of the person
//! in its reach (D71). The words come from `place::remote`, and what it says is judged by `courier`.

use super::courier::Courier;
use super::relay::{self, Relay};
use super::run::{Outcome, Prepared, Stop};
use super::wall::unavailable;
use super::{Limits, Sandbox, SandboxSpec};
use crate::error::{Code, Result, io_error};
use crate::place::remote::{self, KEY, KNOWN_HOSTS, Remote};
use harness_protocol::contracts_generated::place_generated::PlaceRemote;
use std::collections::BTreeMap;
use std::net::SocketAddr;
use tempfile::TempDir;
use zeroize::Zeroizing;

/// One command for another computer, as somebody has said yes to it.
#[derive(Debug, Clone, Copy)]
pub struct AskedRemote<'a> {
    pub place: &'a PlaceRemote,
    pub argv: &'a [String],
    /// Where it starts, below the folder of the place.
    pub folder: &'a str,
    /// The key of this place, as `ssh` reads it.
    pub key: &'a str,
    /// Variables of the owner. Only those that the place names go along.
    pub values: &'a BTreeMap<String, String>,
    pub limits: &'a Limits,
}

/// Such a command, when nothing here refuses it any more: the other computer has answered, and the wall holds. Nobody has said there who
/// this is, and nothing of the command has begun.
#[derive(Debug)]
pub struct PreparedRemote {
    prepared: Prepared,
    way: Option<Relay>,
    /// Where `ssh` stands. A killed kernel leaves it, and there is nothing in it.
    _empty: TempDir,
}

impl Sandbox {
    /// Everything that can refuse the command. With a stop that is there already nobody is asked, neither a name server nor the computer.
    pub fn prepare_remote(&self, asked: &AskedRemote<'_>, stop: &Stop) -> Result<PreparedRemote> {
        let place = asked.place;
        let failed = |error: std::io::Error| {
            io_error(
                Code::SandboxUnavailable,
                "there is no folder to start in",
                &error,
            )
        };
        let empty = tempfile::Builder::new()
            .prefix("empty-")
            .tempdir()
            .map_err(failed)?;
        let way = if stop.is_set() {
            None
        } else {
            let port = u16::try_from(place.port).map_err(|_| unavailable("this is no port"))?;
            let is_nearby = place.is_nearby.unwrap_or(false);
            let addresses = relay::addresses(&place.host, port, is_nearby, stop)?;
            Some(Relay::open(&addresses, stop)?)
        };
        let random: [u8; 16] = rand::random();
        let sign: String = random.iter().map(|byte| format!("{byte:02x}")).collect();
        let program = self.warden.program();
        let port = way.as_ref().map_or(1, |relay| relay.port().get());
        let words = remote::words(&Remote {
            place,
            argv: asked.argv,
            folder: asked.folder,
            seconds: asked.limits.wall.as_secs().max(1),
            sign: &sign,
            values: asked.values,
            way: &remote::way_of(program, relay::WORD, port),
        })?;
        let argv = std::iter::once(remote::PROGRAM.to_owned()).chain(words);
        let mut spec = SandboxSpec::new(argv.collect(), empty.path());
        // It runs itself once more as the carrier.
        spec.tools = vec![program.to_path_buf()];
        spec.proxy_port = way.as_ref().map(Relay::port);
        spec.limits = asked.limits.clone();
        spec.courier = Some(Courier {
            files: vec![
                (KEY, Zeroizing::new(asked.key.as_bytes().to_vec())),
                (
                    KNOWN_HOSTS,
                    Zeroizing::new(remote::known_host(place).into_bytes()),
                ),
            ],
            sign,
        });
        Ok(PreparedRemote {
            prepared: self.prepare(&spec, stop)?,
            way,
            _empty: empty,
        })
    }
}

impl PreparedRemote {
    /// The one address that this command can reach, as the name server has said it once.
    #[must_use]
    pub fn address(&self) -> Option<SocketAddr> {
        self.way.as_ref().map(Relay::address)
    }

    /// Runs the command. An outcome says that nothing of it is left in its group there, an error that nobody knows.
    /// `is_stopped` is asked again and again.
    pub fn run(self, mut is_stopped: impl FnMut() -> bool) -> Result<Outcome> {
        let outcome = self.prepared.run_until(&mut is_stopped);
        drop(self.way);
        outcome
    }
}
