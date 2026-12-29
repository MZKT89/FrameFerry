//! Shared admission for work which may wait behind the viewer. Exact pictures
//! and playback audio never wait for a permit. Do not hold the queue lock while
//! probing, decoding, reading media or waiting for a subprocess to exit.
use crate::engine::Fallible;
use std::{
    collections::VecDeque,
    sync::{
        atomic::{AtomicBool, Ordering},
        Condvar, LazyLock, Mutex,
    },
    time::{Duration, Instant},
};

const GAP: Duration = Duration::from_millis(40);
const FAIR: Duration = Duration::from_millis(300);
const POLL: Duration = Duration::from_millis(20);
pub(crate) static MEDIA: LazyLock<Budget> = LazyLock::new(Budget::default);

#[derive(Default)]
struct State {
    viewers: usize,
    last: Option<Instant>,
    active: usize,
    serial: u64,
    queue: VecDeque<u64>,
}

impl State {
    // Keep one background lane open even during continuous scrubbing. Give the
    // oldest waiter a turn in the second lane if a long proxy occupies the first.
    fn ready(&self, ticket: u64, since: Instant, now: Instant) -> bool {
        if self.queue.front() != Some(&ticket) || self.active >= 2 {
            return false;
        }
        self.active == 0
            || now.duration_since(since) >= FAIR
            || (self.viewers == 0 && self.last.is_none_or(|t| now.duration_since(t) >= GAP))
    }
}

#[derive(Default)]
pub(crate) struct Budget {
    state: Mutex<State>,
    changed: Condvar,
}

#[must_use]
pub(crate) struct Permit<'a> {
    budget: &'a Budget,
    viewer: bool,
}

impl Budget {
    pub(crate) fn viewer(&self) -> Permit<'_> {
        self.state.lock().unwrap_or_else(|e| e.into_inner()).viewers += 1;
        Permit {
            budget: self,
            viewer: true,
        }
    }

    pub(crate) fn background(&self, stop: Option<&AtomicBool>) -> Fallible<Permit<'_>> {
        let since = Instant::now();
        let mut s = self.state.lock().map_err(|_| "媒体队列不可用")?;
        let ticket = s.serial;
        s.serial = s.serial.wrapping_add(1);
        s.queue.push_back(ticket);
        loop {
            if stop.is_some_and(|flag| flag.load(Ordering::Acquire)) {
                s.queue.retain(|id| *id != ticket);
                self.changed.notify_all();
                return Err("已取消读取媒体".into());
            }
            if s.ready(ticket, since, Instant::now()) {
                s.queue.pop_front();
                s.active += 1;
                self.changed.notify_all();
                return Ok(Permit {
                    budget: self,
                    viewer: false,
                });
            }
            if stop.is_none() && (s.active >= 2 || s.queue.front() != Some(&ticket)) {
                s = self.changed.wait(s).map_err(|_| "媒体队列不可用")?;
            } else {
                let timeout = if stop.is_some() { POLL } else { GAP };
                s = self
                    .changed
                    .wait_timeout(s, timeout)
                    .map_err(|_| "媒体队列不可用")?
                    .0;
            }
        }
    }
}
impl Drop for Permit<'_> {
    fn drop(&mut self) {
        let mut s = self.budget.state.lock().unwrap_or_else(|e| e.into_inner());
        if self.viewer {
            s.viewers -= 1;
            if s.viewers == 0 {
                s.last = Some(Instant::now());
            }
        } else {
            s.active -= 1;
        }
        self.budget.changed.notify_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::thread;
    #[test]
    fn sustained_seeks_reserve_a_lane_but_never_starve_the_oldest() {
        let t = Instant::now();
        let mut s = State {
            viewers: 2,
            queue: VecDeque::from([5, 6]),
            ..Default::default()
        };
        assert!(s.ready(5, t, t));
        s.active = 1;
        assert!(!s.ready(5, t, t + GAP));
        assert!(s.ready(5, t, t + FAIR));
        assert!(!s.ready(6, t, t + FAIR));
        s.active = 2;
        assert!(!s.ready(5, t, t + FAIR));
        s.active = 1;
        s.viewers = 0;
        s.last = Some(t);
        assert!(!s.ready(5, t, t));
        assert!(s.ready(5, t, t + GAP));
    }
    #[test]
    fn cancel_while_full_unblocks_next_job_and_releases_all_permits() {
        let jobs = Budget::default();
        let first = jobs.background(None).unwrap();
        let second = jobs.background(None).unwrap();
        let stop = AtomicBool::new(false);
        thread::scope(|scope| {
            let waiter = scope.spawn(|| jobs.background(Some(&stop)).is_err());
            let start = Instant::now();
            while jobs.state.lock().unwrap().queue.is_empty() {
                assert!(start.elapsed() < Duration::from_secs(5));
                thread::yield_now();
            }
            let priority = jobs.viewer();
            stop.store(true, Ordering::Release);
            assert!(waiter.join().unwrap());
            drop(first);
            drop(second);
            let _next = jobs.background(None).unwrap();
            drop(priority);
        });
        let s = jobs.state.lock().unwrap();
        assert_eq!((s.active, s.viewers, s.queue.len()), (0, 0, 0));
    }
}
