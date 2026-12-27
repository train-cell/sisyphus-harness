//! What a run prints, up to its limit.

use super::super::talk::{self, Talk};
use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// So many of the last bytes are kept of a program that goes on after the limit.
const LAST_WORDS: usize = 4096;

/// The output of a run, up to its limit.
#[derive(Debug)]
pub(in super::super) struct Captured {
    streams: Mutex<[Vec<u8>; 2]>,
    limit: usize,
    /// What comes after the limit is still taken, and forgotten but for the last bytes of each stream.
    is_emptied: bool,
    tails: Mutex<[Vec<u8>; 2]>,
    /// How many bytes came, also after the limit.
    count: AtomicU64,
    is_over: AtomicBool,
    readers: AtomicUsize,
}

impl Captured {
    pub(in super::super) fn up_to(limit: usize) -> Self {
        Self {
            streams: Mutex::default(),
            limit,
            is_emptied: false,
            tails: Mutex::default(),
            count: AtomicU64::new(0),
            is_over: AtomicBool::new(false),
            readers: AtomicUsize::new(0),
        }
    }

    /// For a program that has to go on after the limit. `ssh` says how the command on the other side has ended only when somebody takes all
    /// that comes before that.
    pub(in super::super) const fn emptied(mut self, is_emptied: bool) -> Self {
        self.is_emptied = is_emptied;
        self
    }

    /// True when more came than fits.
    pub(in super::super) fn is_over(&self) -> bool {
        self.is_over.load(Ordering::SeqCst)
    }

    /// So many bytes have come until now.
    pub(in super::super) fn count(&self) -> u64 {
        self.count.load(Ordering::SeqCst)
    }

    /// Keeps what fits. False when the limit is reached.
    pub(in super::super) fn add(&self, stream: usize, bytes: &[u8]) -> bool {
        self.count.fetch_add(bytes.len() as u64, Ordering::SeqCst);
        let mut streams = self.streams.lock().unwrap_or_else(PoisonError::into_inner);
        let used = streams[0].len() + streams[1].len();
        let fits = bytes.len().min(self.limit.saturating_sub(used));
        streams[stream].extend_from_slice(&bytes[..fits]);
        if fits < bytes.len() {
            self.is_over.store(true, Ordering::SeqCst);
        }
        fits == bytes.len()
    }

    /// What one stream holds after its first `skip` bytes, as it is now. Nothing else is copied.
    pub(in super::super) fn stream_from(&self, stream: usize, skip: usize) -> Vec<u8> {
        let streams = self.streams.lock().unwrap_or_else(PoisonError::into_inner);
        streams[stream].get(skip..).unwrap_or_default().to_vec()
    }

    /// The last bytes of one stream (`LAST_WORDS`), also when they came after the limit. Only an `emptied` one has them.
    pub(in super::super) fn last(&self, stream: usize) -> Vec<u8> {
        self.tails.lock().unwrap_or_else(PoisonError::into_inner)[stream].clone()
    }

    fn keep_last(&self, stream: usize, bytes: &[u8]) {
        let mut tails = self.tails.lock().unwrap_or_else(PoisonError::into_inner);
        let tail = &mut tails[stream];
        tail.extend_from_slice(bytes);
        let old = tail.len().saturating_sub(LAST_WORDS);
        tail.drain(..old);
    }

    pub(in super::super) fn copy(&self) -> [Vec<u8>; 2] {
        self.streams
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(in super::super) fn read(
        self: &Arc<Self>,
        stream: usize,
        mut from: impl Read + Send + 'static,
    ) {
        let own = Arc::clone(self);
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            // A failed read ends like a closed stream: there is nobody left to write.
            while let Ok(count @ 1..) = from.read(&mut buffer) {
                let fits = own.add(stream, &buffer[..count]);
                if own.is_emptied {
                    own.keep_last(stream, &buffer[..count]);
                } else if !fits {
                    break;
                }
            }
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Reads the output of a program that somebody talks with. Its words go to them and are not kept here.
    pub(in super::super) fn pass_on(
        self: &Arc<Self>,
        talk: &Talk,
        mut from: impl Read + Send + 'static,
    ) {
        let (own, talk) = (Arc::clone(self), talk.clone());
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            while let Ok(count @ 1..) = from.read(&mut buffer) {
                if !talk.keep(&buffer[..count]) {
                    own.is_over.store(true, Ordering::SeqCst);
                    break;
                }
            }
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Keeps the first part of the complaints of such a program. It may run for hours, so the rest is forgotten.
    pub(in super::super) fn read_first(
        self: &Arc<Self>,
        stream: usize,
        mut from: impl Read + Send + 'static,
    ) {
        let own = Arc::clone(self);
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut first = Vec::new();
            let room = u64::try_from(own.limit).unwrap_or(u64::MAX);
            // intentionally ignored: a failed read ends like a closed stream.
            let _ = from.by_ref().take(room).read_to_end(&mut first);
            own.add(stream, &first);
            talk::drain(from);
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Waits until both streams have ended. Every process of the run is gone by now, so what is left in the pipes is read
    /// at once. Another program that was started at the same moment can hold a copy of a pipe, and nobody waits for that.
    pub(in super::super) fn finish(&self) -> [Vec<u8>; 2] {
        let start = Instant::now();
        while self.readers.load(Ordering::SeqCst) > 0 && start.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(1));
        }
        self.copy()
    }
}
