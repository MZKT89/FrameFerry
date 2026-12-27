//! The WebGL compositor delivers one frame at a time, in order, directly into
//! FFmpeg's stdin. Each invocation resolves only after the pipe accepted it.
//! No TCP server, user paths in request headers or spool of uncompressed frames.
use crate::{
    engine::Fallible,
    export::{Jobs, CANCELLED},
};
use std::{
    io::Write,
    process::ChildStdin,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{Duration, Instant},
};
use tauri::{
    ipc::{InvokeBody, Request},
    State,
};
use tokio::runtime::{Handle, RuntimeFlavor};

pub type Port = Arc<Mutex<FramePipe>>;
pub struct FramePipe {
    input: Option<ChildStdin>,
    frames: i64,
    next: i64,
    size: usize,
    activity: Instant,
    progress: bool,
}
impl FramePipe {
    pub fn new(width: u32, height: u32, frames: i64, nv12: bool, progress: bool) -> Port {
        let pixels = width as usize * height as usize;
        let size = if nv12 { pixels * 3 / 2 } else { pixels * 4 };
        Arc::new(Mutex::new(Self {
            input: None,
            frames,
            next: 0,
            size,
            progress,
            activity: Instant::now(),
        }))
    }
    pub fn open(&mut self, input: ChildStdin) {
        self.input = Some(input);
        self.activity = Instant::now()
    }
    pub fn expired(&self) -> bool {
        self.input.is_some() && self.activity.elapsed() > Duration::from_secs(100)
    }
    pub fn delivered(&self) -> i64 {
        self.next
    }
    fn write(&mut self, frame: i64, bytes: &[u8]) -> Fallible<()> {
        if self.next != frame || frame >= self.frames || bytes.len() != self.size {
            return Err("合成画面的尺寸或顺序不符，导出已停止".into());
        }
        let stdin = self.input.as_mut().ok_or("编码器尚未就绪")?;
        stdin.write_all(bytes).map_err(|_| "编码器已停止接收画面")?;
        self.activity = Instant::now();
        self.next += 1;
        if self.progress && self.next * 20 / self.frames > frame * 20 / self.frames {
            eprintln!("compose {}%", (self.next * 100 / self.frames).min(99));
        }
        if self.next == self.frames {
            self.input.take();
        }
        Ok(())
    }
}
#[tauri::command]
pub async fn supply_frame(jobs: State<'_, Jobs>, request: Request<'_>) -> Fallible<()> {
    let value = |key: &str| {
        request
            .headers()
            .get(key)
            .and_then(|v| v.to_str().ok())
            .ok_or("合成请求不完整")
    };
    let id = value("x-job-id")?;
    let frame = value("x-frame-index")?
        .parse()
        .map_err(|_| "合成帧号无效")?;
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err("请使用二进制传入合成帧".into());
    };
    push(&jobs, id, frame, bytes).await
}

async fn push(jobs: &Jobs, id: &str, frame: i64, bytes: &[u8]) -> Fallible<()> {
    let job = jobs
        .running
        .lock()
        .map_err(|_| "编码队列不可用")?
        .get(id)
        .cloned()
        .ok_or("编码任务已结束")?;
    if job.cancel.load(Ordering::SeqCst) {
        return Err(CANCELLED.into());
    }
    let stream = job.stream.ok_or("此任务不接受外部画面")?;
    deliver(stream, job.cancel, frame, bytes).await
}

async fn deliver(stream: Port, cancel: Arc<AtomicBool>, frame: i64, bytes: &[u8]) -> Fallible<()> {
    let write = move |data: &[u8]| {
        let mut pipe = stream.lock().map_err(|_| "编码器输入异常")?;
        if cancel.load(Ordering::SeqCst) {
            return Err(CANCELLED.into());
        }
        pipe.write(frame, data)
    };
    // The async command owns the IPC request until the write finishes. Let
    // Tokio hand off other work while the pipe blocks, keeping the slice valid.
    if Handle::try_current().is_ok_and(|h| h.runtime_flavor() == RuntimeFlavor::MultiThread) {
        return tokio::task::block_in_place(|| write(bytes));
    }
    // A custom single-thread host cannot use block_in_place.
    let owned = bytes.to_vec();
    tauri::async_runtime::spawn_blocking(move || write(&owned))
        .await
        .map_err(|_| "写入画面失败")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn invalid_and_cancelled_frames_do_not_advance() {
        let port = FramePipe::new(2, 2, 2, true, false);
        let mut pipe = port.lock().unwrap();
        assert!(pipe.write(0, &[0; 5]).is_err());
        assert!(pipe.write(1, &[0; 6]).is_err());
        assert!(pipe.write(0, &[0; 6]).unwrap_err().contains("尚未就绪"));
        drop(pipe);
        let task = deliver(port.clone(), Arc::new(AtomicBool::new(true)), 0, &[0; 6]);
        assert_eq!(tauri::async_runtime::block_on(task).unwrap_err(), CANCELLED);
        assert_eq!(port.lock().unwrap().next, 0);
    }

    #[cfg(unix)]
    #[test]
    fn both_runtime_flavors_write_in_order_and_finish_at_eof() {
        use std::process::{Command, Stdio};
        use tokio::runtime::Builder;
        for runtime in [
            Builder::new_multi_thread()
                .worker_threads(1)
                .build()
                .unwrap(),
            Builder::new_current_thread().build().unwrap(),
        ] {
            let mut child = Command::new("cat")
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .spawn()
                .unwrap();
            let port = FramePipe::new(2, 2, 2, true, false);
            port.lock().unwrap().open(child.stdin.take().unwrap());
            let cancel = Arc::new(AtomicBool::new(false));
            runtime.block_on(async {
                for frame in [0, 1] {
                    deliver(port.clone(), cancel.clone(), frame, &[frame as u8; 6])
                        .await
                        .unwrap();
                }
                assert!(deliver(port.clone(), cancel, 2, &[2; 6]).await.is_err());
            });
            assert!(port.lock().unwrap().input.is_none());
            let out = child.wait_with_output().unwrap();
            assert!(out.status.success());
            assert_eq!(out.stdout, [[0; 6], [1; 6]].concat());
        }
    }
}
