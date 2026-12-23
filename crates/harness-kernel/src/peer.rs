//! The user of the process at the other end of a socket. Only this user may talk to the kernel.

use nix::sys::socket::{getsockopt, sockopt};
use std::io;
use std::os::unix::net::UnixStream;

/// The user ID of the peer, read from the kernel of the socket. A socket whose peer cannot be read is refused.
pub fn peer_uid(stream: &UnixStream) -> io::Result<u32> {
    peer_uid_of(stream)
}

#[cfg(target_os = "linux")]
fn peer_uid_of(stream: &UnixStream) -> io::Result<u32> {
    getsockopt(stream, sockopt::PeerCredentials)
        .map(|credentials| credentials.uid())
        .map_err(io::Error::from)
}

#[cfg(any(target_os = "macos", target_os = "ios"))]
fn peer_uid_of(stream: &UnixStream) -> io::Result<u32> {
    getsockopt(stream, sockopt::LocalPeerCred)
        .map(|credentials| credentials.uid())
        .map_err(io::Error::from)
}

#[cfg(not(any(target_os = "linux", target_os = "macos", target_os = "ios")))]
fn peer_uid_of(_stream: &UnixStream) -> io::Result<u32> {
    Err(io::Error::other(
        "this platform has no peer credential check yet",
    ))
}
