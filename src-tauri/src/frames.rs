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
    sync::{atomic::Ordering, Arc, Mutex},
    time::{Duration, Instant},
};
use tauri::{
    ipc::{InvokeBody, Request},
    State,
};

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
    let bytes = bytes.clone();
    tauri::async_runtime::spawn_blocking(move || {
        stream
            .lock()
            .map_err(|_| "编码器输入异常")?
            .write(frame, &bytes)
    })
    .await
    .map_err(|_| "写入画面失败")?
}
