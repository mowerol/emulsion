// SPDX-License-Identifier: GPL-3.0-or-later
//! Limits how many RAW decodes run at once.
//!
//! Every decode brings its own team of 4 to 8 OpenMP threads, and a decode for a photo the person
//! has already left still runs to its end. Stepping through photos could stack up 20 of them: about
//! 96 threads on 8 cores, all queuing for locks inside LibRaw (`copy_bayer` takes one per sensor
//! row) that are handed over strictly in turn. When the next thread in turn isn't running, every
//! other one spins, worst when macOS gives the app only background priority: the photo stayed on
//! "Loading preview" for minutes, also after reloading the page (2026-12-28).
//!
//! Waiting decodes are served newest first, so the photo on screen goes before the ones left behind.
//!
//! Hold a pass only around a call into LibRaw, on a thread that isn't one of Rayon's: a decode can
//! wait for Rayon's workers (hotpixels.rs), which must not be waiting here.

use std::sync::{Condvar, Mutex, MutexGuard, PoisonError};

/// Two: the preview on screen can start beside a full-size decode that is still finishing.
const DECODES_AT_ONCE: usize = 2;

static DECODES: Gate = Gate::new(DECODES_AT_ONCE);

/// Wait for a turn to decode. The turn ends when the pass is dropped.
pub(crate) fn enter() -> Pass<'static> {
    DECODES.enter()
}

struct Gate {
    limit: usize,
    state: Mutex<State>,
    changed: Condvar,
}

struct State {
    running: usize,
    next: u64,
    /// Oldest first.
    waiting: Vec<u64>,
}

pub(crate) struct Pass<'a>(&'a Gate);

impl Gate {
    const fn new(limit: usize) -> Self {
        Gate { limit, state: Mutex::new(State { running: 0, next: 0, waiting: Vec::new() }), changed: Condvar::new() }
    }

    fn lock(&self) -> MutexGuard<'_, State> {
        self.state.lock().unwrap_or_else(PoisonError::into_inner)
    }

    fn enter(&self) -> Pass<'_> {
        let mut state = self.lock();
        let turn = state.next;
        state.next += 1;
        state.waiting.push(turn);
        while state.running >= self.limit || state.waiting.last() != Some(&turn) {
            state = self.changed.wait(state).unwrap_or_else(PoisonError::into_inner);
        }
        state.waiting.pop();
        state.running += 1;
        // Another place may still be free for the next one waiting.
        self.changed.notify_all();
        Pass(self)
    }
}

impl Drop for Pass<'_> {
    fn drop(&mut self) {
        self.0.lock().running -= 1;
        self.0.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::time::Duration;

    fn until_waiting(gate: &Gate, n: usize) {
        while gate.lock().waiting.len() != n {
            std::thread::sleep(Duration::from_millis(1));
        }
    }

    #[test]
    fn runs_no_more_than_the_limit_and_finishes_all() {
        let gate = Gate::new(2);
        let (running, most, done) = (AtomicUsize::new(0), AtomicUsize::new(0), AtomicUsize::new(0));
        std::thread::scope(|s| {
            for _ in 0..20 {
                s.spawn(|| {
                    let _pass = gate.enter();
                    most.fetch_max(running.fetch_add(1, Ordering::SeqCst) + 1, Ordering::SeqCst);
                    std::thread::sleep(Duration::from_millis(2));
                    running.fetch_sub(1, Ordering::SeqCst);
                    done.fetch_add(1, Ordering::SeqCst);
                });
            }
        });
        assert_eq!(done.load(Ordering::SeqCst), 20);
        assert_eq!(most.load(Ordering::SeqCst), 2);
        assert_eq!(gate.lock().running, 0);
    }

    #[test]
    fn serves_the_newest_first() {
        let gate = Gate::new(1);
        let order = Mutex::new(Vec::new());
        std::thread::scope(|s| {
            let first = gate.enter();
            for photo in 0..4 {
                let (gate, order) = (&gate, &order);
                s.spawn(move || {
                    let _pass = gate.enter();
                    order.lock().unwrap().push(photo);
                });
                until_waiting(gate, photo + 1);
            }
            drop(first);
        });
        assert_eq!(*order.lock().unwrap(), [3, 2, 1, 0]);
    }

    #[test]
    fn a_panicking_decode_gives_its_turn_back() {
        let gate = Gate::new(1);
        std::thread::scope(|s| {
            let failed = s.spawn(|| {
                let _pass = gate.enter();
                panic!("expected by this test");
            });
            assert!(failed.join().is_err());
        });
        drop(gate.enter());
    }
}
