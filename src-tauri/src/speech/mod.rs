//! On-device speech jobs. One inference process at a time. The media scheduler
//! grants time for each decode / inference, independently from editor playback.
pub mod models;
pub mod timeline;
mod worker;

use crate::engine::Fallible;
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use uuid::Uuid;

const CANCELLED: &str = "已取消字幕识别";
const BUSY: &str = "正在识别字幕，请先取消或等待完成";

fn check(stop: &AtomicBool) -> Fallible<()> {
    if stop.load(Ordering::Acquire) {
        Err(CANCELLED.into())
    } else {
        Ok(())
    }
}

#[derive(Default, Clone)]
pub struct Jobs(Arc<Mutex<Option<Active>>>);
struct Active {
    key: String,
    stop: Arc<AtomicBool>,
}

struct Job {
    jobs: Jobs,
    stop: Arc<AtomicBool>,
}
impl Jobs {
    fn start(&self, key: String) -> Fallible<Job> {
        if key.is_empty() || key.len() > 128 {
            return Err("识别任务标识无效".into());
        }
        let mut active = self.0.lock().map_err(|_| BUSY)?;
        if active.is_some() {
            return Err(BUSY.into());
        }
        let stop = Arc::new(AtomicBool::new(false));
        *active = Some(Active {
            key,
            stop: stop.clone(),
        });
        Ok(Job {
            jobs: self.clone(),
            stop,
        })
    }
    pub fn cancel(&self, key: Option<&str>) {
        if let Ok(active) = self.0.lock() {
            if let Some(job) = active
                .as_ref()
                .filter(|job| key.is_none_or(|k| job.key == k))
            {
                job.stop.store(true, Ordering::Release);
            }
        }
    }
}
impl Drop for Job {
    fn drop(&mut self) {
        if let Ok(mut active) = self.jobs.0.lock() {
            if active
                .as_ref()
                .is_some_and(|v| Arc::ptr_eq(&v.stop, &self.stop))
            {
                active.take();
            }
        }
    }
}

#[tauri::command]
pub fn cancel_speech(jobs: tauri::State<'_, Jobs>, job: String) {
    jobs.cancel(Some(&job));
}

struct Scratch(PathBuf);
impl Scratch {
    fn new(root: &Path) -> Fallible<Self> {
        let path = root.join(format!("speech-{}", Uuid::new_v4()));
        let mut builder = fs::DirBuilder::new();
        #[cfg(unix)]
        {
            use std::os::unix::fs::DirBuilderExt;
            builder.mode(0o700);
        }
        builder
            .create(&path)
            .map_err(|_| "无法创建识别工作目录，请检查磁盘空间与权限")?;
        Ok(Self(path))
    }
}
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

#[test]
fn cancel_only_the_requested_generation_and_wait_for_retirement() {
    let jobs = Jobs::default();
    let first = jobs.start("old".into()).unwrap();
    jobs.cancel(Some("other"));
    assert!(check(&first.stop).is_ok());
    jobs.cancel(Some("old"));
    assert_eq!(check(&first.stop).unwrap_err(), CANCELLED);
    assert!(jobs.start("new".into()).is_err());
    drop(first);
    let second = jobs.start("new".into()).unwrap();
    jobs.cancel(Some("old"));
    assert!(check(&second.stop).is_ok());
    jobs.cancel(None);
    assert!(check(&second.stop).is_err());
}
