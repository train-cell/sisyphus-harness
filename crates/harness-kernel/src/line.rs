//! Reads the lines of one connection with a size limit and a timeout that keeps the partial line (decision 0002:
//! at most 4 MiB per line). A timeout is not an error: the caller decides whether to wait or to stop.

use std::io::{self, BufRead, BufReader, Read};
use std::time::{Duration, Instant};

/// What one call to [`LineReader::next_line`] found.
#[derive(Debug, PartialEq, Eq)]
pub enum Next {
    /// One complete line, without its newline.
    Line(Vec<u8>),
    /// The line is longer than the limit. The rest of it is not read.
    TooLong,
    /// No line ended in time. Nothing is lost: the partial line is kept.
    Idle,
    /// The peer closed the connection.
    Closed,
}

/// The longest time that one call to [`LineReader::next_line`] goes on reading. A client that sends a byte now and
/// then never makes a read time out, and the caller still has its deadlines, its notifications and its stop flag.
const PATIENCE: Duration = Duration::from_millis(100);

/// The reader of one connection.
pub struct LineReader<R: Read> {
    inner: BufReader<R>,
    pending: Vec<u8>,
}

impl<R: Read> LineReader<R> {
    pub fn new(reader: R) -> Self {
        Self {
            inner: BufReader::with_capacity(64 * 1024, reader),
            pending: Vec::new(),
        }
    }

    /// Reads up to the next newline. `limit` is the largest line content, in bytes, without the newline.
    pub fn next_line(&mut self, limit: usize) -> io::Result<Next> {
        let started = Instant::now();
        loop {
            let buffered = match self.inner.fill_buf() {
                Ok(buffered) => buffered,
                Err(error) if is_timeout(&error) => return Ok(Next::Idle),
                Err(error) if error.kind() == io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            };
            if buffered.is_empty() {
                return Ok(Next::Closed);
            }
            if let Some(position) = buffered.iter().position(|byte| *byte == b'\n') {
                let content = &buffered[..position];
                if self.pending.len() + content.len() > limit {
                    self.pending.clear();
                    return Ok(Next::TooLong);
                }
                self.pending.extend_from_slice(content);
                self.inner.consume(position + 1);
                return Ok(Next::Line(std::mem::take(&mut self.pending)));
            }
            let taken = buffered.len();
            if self.pending.len() + taken > limit {
                self.pending.clear();
                return Ok(Next::TooLong);
            }
            self.pending.extend_from_slice(buffered);
            self.inner.consume(taken);
            if started.elapsed() >= PATIENCE {
                return Ok(Next::Idle);
            }
        }
    }
}

/// A socket with a read timeout reports it as `WouldBlock` on Unix and as `TimedOut` elsewhere.
fn is_timeout(error: &io::Error) -> bool {
    matches!(
        error.kind(),
        io::ErrorKind::WouldBlock | io::ErrorKind::TimedOut
    )
}

#[cfg(test)]
mod tests {
    use super::*;

    /// A client that sends a byte whenever it is asked and never ends its line.
    struct Trickle;

    impl Read for Trickle {
        fn read(&mut self, buffer: &mut [u8]) -> io::Result<usize> {
            std::thread::sleep(std::time::Duration::from_millis(1));
            buffer[0] = b'x';
            Ok(1)
        }
    }

    #[test]
    fn a_client_that_trickles_gives_the_caller_its_turn_and_loses_nothing() {
        let mut reader = LineReader::new(Trickle);
        assert_eq!(reader.next_line(1 << 20).unwrap(), Next::Idle);
        let kept = reader.pending.len();
        assert!(kept > 0, "the partial line is kept");
        assert_eq!(reader.next_line(1 << 20).unwrap(), Next::Idle);
        assert!(reader.pending.len() > kept, "and it grows");
    }
}
