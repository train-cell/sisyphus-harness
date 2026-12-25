//! The process at the other end of a socket: its user, because only this user may talk to the kernel, and whether it is still there.

use nix::errno::Errno;
use nix::sys::socket::{MsgFlags, getsockopt, recv, sockopt};
use std::io;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

/// Whether the peer has closed its end, for example because it was killed. This takes nothing out of the socket and does not
/// wait. A peer that has sent more than was read yet counts as there.
pub fn has_left(stream: &UnixStream) -> bool {
    let look = MsgFlags::MSG_PEEK | MsgFlags::MSG_DONTWAIT;
    match recv(stream.as_raw_fd(), &mut [0], look) {
        Ok(bytes) => bytes == 0,
        Err(error) => !matches!(error, Errno::EAGAIN | Errno::EINTR),
    }
}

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

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{Read, Write};

    #[test]
    fn a_peer_is_gone_when_it_closed_its_end_and_a_look_takes_nothing() {
        let (mut client, mut kernel) = UnixStream::pair().unwrap();
        assert!(!has_left(&kernel), "it only says nothing");
        client.write_all("ναι".as_bytes()).unwrap();
        assert!(!has_left(&kernel));
        drop(client);
        assert!(!has_left(&kernel), "what it said is not read yet");
        let mut text = String::new();
        kernel.read_to_string(&mut text).unwrap();
        assert_eq!(text, "ναι");
        assert!(has_left(&kernel));
    }
}
