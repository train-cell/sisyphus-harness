//! What a run prints, up to its limit.

use std::io::Read;
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering};
use std::sync::{Arc, Mutex, PoisonError};
use std::thread;
use std::time::{Duration, Instant};

/// The output of a run, up to its limit.
#[derive(Debug)]
pub(super) struct Captured {
    streams: Mutex<[Vec<u8>; 2]>,
    limit: usize,
    is_over: AtomicBool,
    readers: AtomicUsize,
}

impl Captured {
    pub(super) fn up_to(limit: usize) -> Self {
        Self {
            streams: Mutex::default(),
            limit,
            is_over: AtomicBool::new(false),
            readers: AtomicUsize::new(0),
        }
    }

    /// True when more came than fits.
    pub(super) fn is_over(&self) -> bool {
        self.is_over.load(Ordering::SeqCst)
    }

    /// Keeps what fits. False when the limit is reached.
    pub(super) fn add(&self, stream: usize, bytes: &[u8]) -> bool {
        let mut streams = self.streams.lock().unwrap_or_else(PoisonError::into_inner);
        let used = streams[0].len() + streams[1].len();
        let fits = bytes.len().min(self.limit.saturating_sub(used));
        streams[stream].extend_from_slice(&bytes[..fits]);
        if fits < bytes.len() {
            self.is_over.store(true, Ordering::SeqCst);
        }
        fits == bytes.len()
    }

    pub(super) fn copy(&self) -> [Vec<u8>; 2] {
        self.streams
            .lock()
            .unwrap_or_else(PoisonError::into_inner)
            .clone()
    }

    pub(super) fn read(self: &Arc<Self>, stream: usize, mut from: impl Read + Send + 'static) {
        let own = Arc::clone(self);
        own.readers.fetch_add(1, Ordering::SeqCst);
        thread::spawn(move || {
            let mut buffer = [0; 16 * 1024];
            // A failed read ends like a closed stream: there is nobody left to write.
            while let Ok(count @ 1..) = from.read(&mut buffer) {
                if !own.add(stream, &buffer[..count]) {
                    break;
                }
            }
            own.readers.fetch_sub(1, Ordering::SeqCst);
        });
    }

    /// Waits until both streams have ended. Every process of the run is gone by now, so what is left in the pipes is read
    /// at once. Another program that was started at the same moment can hold a copy of a pipe, and nobody waits for that.
    pub(super) fn finish(&self) -> [Vec<u8>; 2] {
        let start = Instant::now();
        while self.readers.load(Ordering::SeqCst) > 0 && start.elapsed() < Duration::from_secs(2) {
            thread::sleep(Duration::from_millis(1));
        }
        self.copy()
    }
}
