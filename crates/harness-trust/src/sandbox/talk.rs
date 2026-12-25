//! Both ways between a program in the sandbox and somebody who talks with it, for a program that answers questions until it is told to
//! end, like a language server. Nobody waits here for ever: whoever writes too much without being read is ended, and whoever asks for
//! an answer says how long.

use crate::redact::{Redactor, Stream};
use std::io::{Read, Write};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, PoisonError};
use std::thread;
use std::time::Duration;

/// Bytes that may wait in one direction.
const MOST_WAITING: usize = 16 << 20;

#[derive(Debug, Default)]
struct Ways {
    to_program: Vec<u8>,
    from_program: Vec<u8>,
    /// Takes the secrets out of what the program says, before anybody can ask for it.
    clean: Option<Stream>,
    /// Nobody sends anything more.
    is_closed: bool,
    /// The program reads and writes nothing more.
    has_ended: bool,
}

/// One conversation. Its copies are the same conversation.
#[derive(Debug, Clone, Default)]
pub struct Talk(Arc<(Mutex<Ways>, Condvar)>);

impl Talk {
    /// A conversation in which no secret is heard. The number of bytes stays, because a protocol counts them. A piece that could still
    /// become a secret waits for the next one.
    #[must_use]
    pub fn without_secrets(redactor: &Redactor) -> Self {
        let talk = Self::default();
        talk.ways().clean = Some(redactor.stream_of_same_length());
        talk
    }

    fn ways(&self) -> MutexGuard<'_, Ways> {
        self.0.0.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn change<T>(&self, change: impl FnOnce(&mut Ways) -> T) -> T {
        let done = change(&mut self.ways());
        self.0.1.notify_all();
        done
    }

    /// Gives bytes to the program. False when it has ended, or does not read what waits for it already.
    #[must_use]
    pub fn send(&self, bytes: &[u8]) -> bool {
        self.change(|ways| {
            let fits = ways.to_program.len() + bytes.len() <= MOST_WAITING;
            let is_sent = fits && !ways.is_closed && !ways.has_ended;
            if is_sent {
                ways.to_program.extend_from_slice(bytes);
            }
            is_sent
        })
    }

    /// What the program has said, at most `most` bytes of it. When there is nothing it waits up to `wait`. The second word says that
    /// nothing more will come.
    #[must_use]
    pub fn receive(&self, most: usize, wait: Duration) -> (Vec<u8>, bool) {
        let nothing = |ways: &mut Ways| ways.from_program.is_empty() && !ways.has_ended;
        let (mut ways, _) = self
            .0
            .1
            .wait_timeout_while(self.ways(), wait, nothing)
            .unwrap_or_else(PoisonError::into_inner);
        let count = most.min(ways.from_program.len());
        let bytes = ways.from_program.drain(..count).collect();
        (bytes, ways.has_ended && ways.from_program.is_empty())
    }

    /// Closes the input of the program. Many end by themselves then.
    pub fn close(&self) {
        self.change(|ways| ways.is_closed = true);
    }

    pub(super) fn end(&self) {
        self.change(|ways| {
            if let Some(clean) = ways.clean.take() {
                ways.from_program.extend(clean.finish());
            }
            ways.has_ended = true;
        });
    }

    /// Keeps what the program says. False when nobody has read far too much of it.
    pub(super) fn keep(&self, bytes: &[u8]) -> bool {
        self.change(|ways| {
            match &mut ways.clean {
                Some(clean) => ways.from_program.extend(clean.push(bytes)),
                None => ways.from_program.extend_from_slice(bytes),
            }
            ways.from_program.len() <= MOST_WAITING
        })
    }

    /// Carries what is sent to the input of the program until one of the two ends.
    pub(super) fn feed(&self, mut input: impl Write + Send + 'static) {
        let own = self.clone();
        thread::spawn(move || {
            loop {
                let nothing = |ways: &mut Ways| {
                    ways.to_program.is_empty() && !ways.is_closed && !ways.has_ended
                };
                let mut ways = own
                    .0
                    .1
                    .wait_while(own.ways(), nothing)
                    .unwrap_or_else(PoisonError::into_inner);
                let bytes = std::mem::take(&mut ways.to_program);
                let is_over = ways.has_ended;
                drop(ways);
                // A program that has closed its input is gone or wants nothing more, and its end says so.
                if is_over || bytes.is_empty() || input.write_all(&bytes).is_err() {
                    return;
                }
            }
        });
    }
}

/// Reads a stream to its end and forgets it, so that nobody who writes to it has to wait.
pub(super) fn drain(mut from: impl Read) {
    let mut buffer = [0; 16 * 1024];
    while let Ok(1..) = from.read(&mut buffer) {}
}

#[cfg(test)]
#[allow(clippy::unwrap_used, reason = "a test stops at the first surprise")]
mod tests {
    use super::*;
    use std::time::Instant;

    const LONG: Duration = Duration::from_secs(20);

    #[test]
    fn what_is_said_comes_in_pieces_and_the_end_comes_last() {
        let talk = Talk::default();
        assert!(talk.keep("καλημέρα".as_bytes()));
        assert_eq!(
            talk.receive(3, LONG),
            ("καλημέρα".as_bytes()[..3].to_vec(), false)
        );
        talk.end();
        assert_eq!(
            talk.receive(5, LONG),
            ("καλημέρα".as_bytes()[3..8].to_vec(), false)
        );
        assert_eq!(
            talk.receive(100, LONG),
            ("καλημέρα".as_bytes()[8..].to_vec(), true)
        );
        assert_eq!(talk.receive(100, LONG), (Vec::new(), true));
        assert!(!talk.send(b"x"), "nobody is there any more");
    }

    #[test]
    fn no_secret_is_heard_in_any_pieces_and_nothing_else_is_lost() {
        let own = ["sk-", "example-", "7f3a9c2e5b8d1046"].concat();
        let secret = crate::secrets::Secret::new(own.as_bytes().to_vec()).unwrap();
        let redactor = Redactor::new([&secret]);
        let said = format!("Content-Length: 40\r\n\r\n{{\"κλειδί\": \"{own}\"}} sk-exam");
        for size in [1, 2, 3, 7, 16, said.len()] {
            let talk = Talk::without_secrets(&redactor);
            let mut heard = Vec::new();
            for piece in said.as_bytes().chunks(size) {
                assert!(talk.keep(piece));
                heard.extend(talk.receive(100, Duration::ZERO).0);
            }
            let text = String::from_utf8(heard.clone()).unwrap();
            assert!(
                text.ends_with("\"} "),
                "the rest can still become one: {text}"
            );
            talk.end();
            let (rest, has_ended) = talk.receive(100, LONG);
            assert!(has_ended);
            heard.extend(rest);
            let wanted = said.replace(&own, &"*".repeat(own.len()));
            assert_eq!(
                String::from_utf8(heard).unwrap(),
                wanted,
                "in pieces of {size}"
            );
        }
    }

    #[test]
    fn whoever_waits_gets_the_answer_at_once_and_nothing_after_the_time() {
        let talk = Talk::default();
        let begin = Instant::now();
        assert_eq!(
            talk.receive(9, Duration::from_millis(30)),
            (Vec::new(), false)
        );
        assert!(begin.elapsed() >= Duration::from_millis(30));
        let other = talk.clone();
        let waiting = thread::spawn(move || other.receive(9, LONG));
        thread::sleep(Duration::from_millis(20));
        assert!(talk.keep(b"now"));
        assert_eq!(waiting.join().unwrap(), (b"now".to_vec(), false));
        assert!(begin.elapsed() < LONG);
    }

    #[test]
    fn neither_side_can_fill_the_memory() {
        let talk = Talk::default();
        let half = vec![0; MOST_WAITING / 2];
        assert!(talk.send(&half) && talk.send(&half) && !talk.send(b"x"));
        assert!(talk.keep(&half) && talk.keep(&half) && !talk.keep(b"x"));
    }

    #[test]
    fn the_input_is_closed_after_the_last_word() {
        struct Kept(Arc<Mutex<(Vec<u8>, bool)>>);
        impl Write for Kept {
            fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
                self.0.lock().unwrap().0.extend_from_slice(bytes);
                Ok(bytes.len())
            }
            fn flush(&mut self) -> std::io::Result<()> {
                Ok(())
            }
        }
        impl Drop for Kept {
            fn drop(&mut self) {
                self.0.lock().unwrap().1 = true;
            }
        }
        let seen = Arc::new(Mutex::new((Vec::new(), false)));
        let talk = Talk::default();
        talk.feed(Kept(Arc::clone(&seen)));
        assert!(talk.send(b"one ") && talk.send(b"two"));
        talk.close();
        assert!(!talk.send(b"three"));
        let begin = Instant::now();
        while !seen.lock().unwrap().1 && begin.elapsed() < LONG {
            thread::sleep(Duration::from_millis(1));
        }
        assert_eq!(*seen.lock().unwrap(), (b"one two".to_vec(), true));
    }
}
