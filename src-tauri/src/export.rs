//! Render transactions: only typed timeline values enter the filter compiler.
//! No source name, caption, or user path is interpolated in a filter expression.
use crate::color::{normalize_video, SDR_ARGS, TAG_SDR};
use crate::engine::{
    capture, command, decimal, extension, fingerprint, fraction, input, media_file, metadata,
    Fallible, T,
};
use crate::frames::{FramePipe, Port};
use serde::{Deserialize, Serialize};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::{BufRead, BufReader},
    path::{Path, PathBuf},
    process::Command,
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use uuid::Uuid;
mod ranges;
mod runs;
use ranges::CompositeRange;

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub path: PathBuf,
    pub fingerprint: String,
    pub kind: String,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Segment {
    pub source: usize,
    pub start: i64,
    pub duration: i64,
    pub source_in: i64,
    #[serde(default)]
    pub canvas_size: Option<[u32; 2]>,
    #[serde(default)]
    pub mix: Option<crate::mix::Mix>,
    #[serde(default)]
    pub tempo: Option<crate::audio::Tempo>,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Overlay {
    #[serde(flatten)]
    pub clip: Segment,
    pub x: i32,
    pub y: i32,
    pub width: u32,
    pub height: u32,
}
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plan {
    pub width: u32,
    pub height: u32,
    pub fps: i64,
    pub bitrate: u32,
    pub duration: i64,
    pub sources: Vec<Source>,
    pub video: Vec<Segment>,
    pub audio: Vec<Segment>,
    #[serde(default)]
    pub overlays: Vec<Overlay>,
    #[serde(default)]
    pub hardware: bool,
    #[serde(default)]
    pub composite: bool,
    #[serde(default)]
    pub composite_ranges: Vec<CompositeRange>,
    #[serde(default)]
    pub nv12: bool,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub phase: String,
    pub done: i64,
    pub total: i64,
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Report {
    pub frames: i64,
    pub composited_frames: i64,
    pub bytes: u64,
    pub seconds: f64,
    pub encoder: String,
}

#[derive(Clone)]
pub struct Job {
    pub cancel: Arc<AtomicBool>,
    pub stream: Option<Port>,
}
#[derive(Default)]
pub struct Jobs {
    pub running: Mutex<HashMap<String, Job>>,
    completed: Mutex<HashSet<PathBuf>>,
}
impl Jobs {
    pub fn stop_all(&self) {
        if let Ok(jobs) = self.running.lock() {
            for job in jobs.values() {
                job.cancel.store(true, Ordering::SeqCst);
            }
        }
    }
}
pub const CANCELLED: &str = "已取消导出";
// Internal instruction to the export adapter. A retry uses a new process and
// temporary file and repeats all source and target revision checks.
const RETRY_FULL: &str = "retry-full-composite";
const FRAME_TIMEOUT: &str = "等待合成帧超时，已取消并清理本次导出";
fn check(cancel: &AtomicBool) -> Fallible<()> {
    if cancel.load(Ordering::SeqCst) {
        Err(CANCELLED.into())
    } else {
        Ok(())
    }
}
pub struct Temp(pub PathBuf);
impl Drop for Temp {
    fn drop(&mut self) {
        let _ = fs::remove_file(&self.0);
    }
}
impl Temp {
    pub fn create(target: &Path, ext: &str) -> Fallible<Self> {
        Self::create_with(target, ext, &[])
    }
    fn create_with(target: &Path, ext: &str, data: &[u8]) -> Fallible<Self> {
        use std::io::Write;
        let path = target.with_file_name(format!(".frameferry-{}.{ext}", Uuid::new_v4()));
        let mut file = fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&path)
            .map_err(|_| "无法在目标目录写入，请检查权限并另选位置")?;
        let saved = Self(path);
        let written = file.write_all(data);
        drop(file);
        written.map_err(|_| "无法写入导出任务，请检查磁盘空间")?;
        Ok(saved)
    }
}
fn sec(t: i64) -> String {
    format!("{:.9}", t as f64 / T as f64)
}
fn until_frame(t: i64, fps: i64) -> i64 {
    (t * fps + T - 1) / T
}
fn until_sample(t: i64) -> i64 {
    (t + 2) / 5
}
impl Plan {
    pub fn frames(&self) -> i64 {
        until_frame(self.duration, self.fps)
    }
    fn validate(&self) -> Fallible<()> {
        if !(16..=4096).contains(&self.width)
            || !(16..=4096).contains(&self.height)
            || !self.width.is_multiple_of(2)
            || !self.height.is_multiple_of(2)
            || (self.nv12 && (!self.composite || !self.width.is_multiple_of(4)))
            || ![24, 25, 30, 60].contains(&self.fps)
            || !(300..=150000).contains(&self.bitrate)
            || !(1..=T * 360000).contains(&self.duration)
        {
            return Err("请检查分辨率、帧率、码率与导出区间".into());
        }
        if self.video.len() + self.audio.len() + self.overlays.len() > 20000 {
            return Err("片段超出当前处理上限，请分段导出".into());
        }
        self.validate_ranges()?;
        if self.overlays.len() > 32
            || self.overlays.iter().any(|o| {
                !(-16384..=16384).contains(&o.x)
                    || !(-16384..=16384).contains(&o.y)
                    || o.width < 2
                    || o.height < 2
                    || o.width > 4096
                    || o.height > 4096
                    || o.width % 2 != 0
                    || o.height % 2 != 0
                    || o.x % 2 != 0
                    || o.y % 2 != 0
            })
        {
            return Err("静态画中画尺寸或偏移无效".into());
        }
        for c in self
            .video
            .iter()
            .chain(self.audio.iter())
            .chain(self.overlays.iter().map(|o| &o.clip))
        {
            if c.source >= self.sources.len()
                || c.start < 0
                || c.start >= self.duration
                || c.duration < 1
                || c.duration > self.duration - c.start
                || !(0..=360000 * T).contains(&c.source_in)
            {
                return Err("导出片段超出有效范围".into());
            }
            if let Some(tempo) = &c.tempo {
                tempo.validate(c.duration)?
            }
            if let Some(mix) = &c.mix {
                mix.validate(c.duration)?
            }
        }
        Ok(())
    }
    fn validate_paths(
        &self,
        target: &Path,
        replace: bool,
        available: u64,
    ) -> Fallible<Vec<String>> {
        self.validate()?;
        if extension(target) != "mp4" || !target.is_absolute() {
            return Err("请选择完整的 MP4 保存位置".into());
        }
        let real_target = target
            .canonicalize()
            .unwrap_or_else(|_| target.to_path_buf());
        let pictures: HashSet<_> = self
            .video
            .iter()
            .chain(self.overlays.iter().map(|o| &o.clip))
            .map(|c| c.source)
            .collect();
        let mut matrices = vec![String::new(); self.sources.len()];
        for (index, source) in self.sources.iter().enumerate() {
            let path = media_file(&source.path)?;
            if path == real_target || same_file(&path, target) {
                return Err("输出不能覆盖源素材，请另存为".into());
            }
            let (_, modified, digest) = fingerprint(&path)?;
            if digest != source.fingerprint {
                return Err("素材在导出前已发生变化，请先重新链接".into());
            }
            if pictures.contains(&index) {
                matrices[index] = crate::engine::video_matrix(&path, modified, &digest)?;
            }
        }
        if target.exists() && !replace {
            return Err("文件已存在，请另存为或明确确认替换".into());
        }
        if target.is_symlink() || (target.exists() && !target.is_file()) {
            return Err("不能替换链接或文件夹，请另选名称".into());
        }
        let need = (((self.bitrate as u128 + 192) * 1000 * self.duration as u128) / (8 * T as u128))
            as u64;
        if available < need + need / 10 + 4_194_304 {
            return Err("目标空间不足，请释放空间、降低码率或更换磁盘".into());
        }
        Ok(matrices)
    }
}
fn same_file(a: &Path, b: &Path) -> bool {
    same_file::is_same_file(a, b).unwrap_or(false)
}

fn add_input(cmd: &mut Command, source: &Source, clip: &Segment, visual: bool, span: i64) {
    if visual && source.kind == "image" {
        cmd.args(["-loop", "1", "-framerate", "30"]);
    } else if clip.source_in > 0 {
        cmd.args(["-ss", &sec(clip.source_in)]);
    }
    let length = clip.tempo.as_ref().map_or(span, |t| t.input);
    cmd.args(["-threads", "2", "-t", &sec(length + T)]);
    input(cmd, &source.path);
}
fn black(filters: &mut Vec<String>, streams: &mut Vec<String>, plan: &Plan, count: i64) {
    if count <= 0 {
        return;
    }
    let label = format!("[gap{}]", streams.len());
    filters.push(format!("color=c=black:s={}x{}:r={},trim=end_frame={count},settb=1/{},setpts=N,format=yuv420p,{TAG_SDR}{label}",plan.width,plan.height,plan.fps,plan.fps));
    streams.push(label);
}
/// The exact same clip, gain, silence, lane and limiter graph feeds both
/// the final movie and timeline transcription.
fn audio_graph(
    cmd: &mut Command,
    filters: &mut Vec<String>,
    sources: &[Source],
    clips: &[Segment],
    fps: i64,
    samples: i64,
    mut input_index: usize,
) -> Fallible<()> {
    let mut audio = Vec::new();
    // Pack non-overlapping slices into lanes with streamed silence for gaps.
    // A separate adelay per clip would allocate one long ring buffer per cut.
    let mut ordered = runs::runs(clips, fps, false);
    ordered.sort_by_key(|run| run.first.start);
    let mut lanes: Vec<(i64, Vec<String>)> = Vec::new();
    for run in ordered {
        let c = run.first;
        let start = until_sample(c.start);
        let end = until_sample(c.start + run.duration);
        if end <= start {
            continue;
        }
        let i = lanes
            .iter()
            .position(|(last, _)| *last <= start)
            .unwrap_or_else(|| {
                lanes.push((0, Vec::new()));
                lanes.len() - 1
            });
        let (last, parts) = &mut lanes[i];
        if start > *last {
            let blank = format!("[silence{input_index}]");
            let gap = start - *last;
            filters.push(format!("anullsrc=r=48000:cl=stereo,atrim=end_sample={gap},aformat=sample_fmts=fltp,asetpts=N/SR/TB{blank}"));
            parts.push(blank);
        }
        add_input(cmd, &sources[c.source], c, false, run.input);
        let label = format!("[a{input_index}]");
        let len = end - start;
        let chain = if let Some(expr) = run.select {
            let span = until_sample(run.input);
            let block = until_sample(run.unit);
            let full = crate::audio::filters(None, span)?;
            format!("{full},apad=whole_len={span},asetnsamples=n={block}:p=0,aselect='{expr}',asetpts=N/SR/TB")
        } else {
            crate::audio::filters(c.tempo.as_ref(), len)?
        };
        let gain = match &c.mix {
            Some(mix) => mix.filter(c.duration)?,
            None => String::new(),
        };
        filters.push(format!("[{input_index}:a:0]{chain}{gain},apad=whole_len={len},atrim=end_sample={len},asetpts=N/SR/TB{label}"));
        parts.push(label);
        *last = end;
        input_index += 1;
    }
    for (i, (_, parts)) in lanes.into_iter().enumerate() {
        let lane = format!("[lane{i}]");
        filters.push(format!(
            "{}concat=n={}:v=0:a=1,asetpts=N/SR/TB{lane}",
            parts.join(""),
            parts.len()
        ));
        audio.push(lane);
    }
    if audio.is_empty() {
        filters.push(format!(
            "anullsrc=r=48000:cl=stereo,atrim=end_sample={samples}[outa]"
        ));
    } else {
        filters.push(format!("{}amix=inputs={}:normalize=0:dropout_transition=0,alimiter=limit=0.97:attack=5:release=60:level=false:latency=true,apad=whole_len={samples},atrim=end_sample={samples},asetpts=N/SR/TB[outa]",audio.join(""),audio.len()));
    }
    Ok(())
}

fn install_graph(cmd: &mut Command, filters: &[String], output: &Path) -> Fallible<Option<Temp>> {
    // Large, typed filter graphs may exceed a single platform argument.
    // Keep the exclusive temporary file alive only for this encoder attempt.
    let graph = filters.join(";");
    Ok(if graph.len() > 16 * 1024 {
        let file = Temp::create_with(output, "ffgraph", graph.as_bytes())?;
        cmd.arg("-/filter_complex").arg(&file.0);
        Some(file)
    } else {
        cmd.args(["-filter_complex", &graph]);
        None
    })
}

pub(crate) fn speech_pcm(
    sources: &[Source],
    clips: &[Segment],
    fps: i64,
    duration: i64,
    work: &Path,
    stop: &AtomicBool,
) -> Fallible<Vec<u8>> {
    let mut cmd = command("ffmpeg")?;
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-filter_complex_threads",
        "2",
    ]);
    let samples = until_sample(duration);
    let mut filters = Vec::new();
    audio_graph(&mut cmd, &mut filters, sources, clips, fps, samples, 0)?;
    let _script = install_graph(&mut cmd, &filters, &work.join("mix"))?;
    cmd.args([
        "-map",
        "[outa]",
        "-ar",
        "16000",
        "-ac",
        "1",
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]);
    crate::engine::capture_with_cancel(
        &mut cmd,
        (samples as u64 / 3 + 64) * 2,
        (duration / T) as u64 * 3 + 60,
        Some(stop),
    )
}

fn compile(
    cmd: &mut Command,
    p: &Plan,
    colors: &[String],
    output: &Path,
    encoder: &str,
) -> Fallible<Option<Temp>> {
    let mut filters = Vec::new();
    let mut streams = Vec::new();
    let mut input_index = 0;
    let mut previous = 0;
    let (width, height, fps, frames) = (p.width, p.height, p.fps, p.frames());
    cmd.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-filter_complex_threads",
        "4",
        "-y",
    ]);
    if p.composite {
        let (format, convert) = if p.nv12 {
            // An untagged YUV stream would trigger a second, incorrect
            // BT.601→RGB→BT.709 conversion when FFmpeg deinterleaves UV.
            cmd.args(SDR_ARGS);
            ("nv12", "")
        } else {
            ("rgba","vflip,scale=out_color_matrix=bt709:out_range=tv,setparams=color_primaries=bt709:color_trc=bt709,")
        };
        cmd.stdin(std::process::Stdio::piped()).args([
            "-f",
            "rawvideo",
            "-pixel_format",
            format,
            "-video_size",
            &format!("{width}x{height}"),
            "-framerate",
            &fps.to_string(),
            "-i",
            "pipe:0",
        ]);
        let dest = if p.mixed() { "[patches]" } else { "[outv]" };
        filters.push(format!(
            "[0:v:0]{convert}format=yuv420p,setsar=1,settb=1/{fps},setpts=N{dest}"
        ));
        input_index = 1;
    }
    if !p.composite || p.mixed() {
        let direct = if p.mixed() { "[direct]" } else { "[outv]" };
        for run in runs::runs(&p.video, fps, true) {
            let c = run.first;
            let start = until_frame(c.start, fps);
            let end = until_frame(c.start + run.duration, fps);
            if start < previous {
                return Err("发现重叠画面，请重新检查时间线".into());
            }
            let count = end - start;
            if count <= 0 {
                continue;
            }
            black(&mut filters, &mut streams, p, start - previous);
            add_input(cmd, &p.sources[c.source], c, true, run.input);
            let label = format!("[v{input_index}]");
            let fit = p.fit_picture(c, &colors[c.source]);
            let select = run
                .select
                .map(|expr| format!("select='{expr}',"))
                .unwrap_or_default();
            filters.push(format!(
            "[{input_index}:V:0]setpts=PTS-STARTPTS,fps={fps}:start_time=0:round=up,{select}{fit},tpad=stop_mode=clone:stop_duration=1,trim=end_frame={count},settb=1/{fps},setpts=N{label}"));
            streams.push(label);
            previous = end;
            input_index += 1;
        }
        black(&mut filters, &mut streams, p, frames - previous);
        let mut base = if p.overlays.is_empty() {
            direct.to_string()
        } else {
            "[base]".to_string()
        };
        filters.push(format!(
            "{}concat=n={}:v=1:a=0,settb=1/{fps},setpts=N{base}",
            streams.join(""),
            streams.len()
        ));
        // Exact, even-pixel placement only. Fractional motion and effects go through WebGL.
        for (n, overlay) in p.overlays.iter().enumerate() {
            let c = &overlay.clip;
            let start = until_frame(c.start, fps);
            let stop = until_frame(c.start + c.duration, fps);
            if stop <= start {
                return Err("画中画短于一帧，请调整输出帧率".into());
            }
            add_input(cmd, &p.sources[c.source], c, true, c.duration);
            let layer = format!("[picture{n}]");
            let dest = if n + 1 == p.overlays.len() {
                direct.to_string()
            } else {
                format!("[over{n}]")
            };
            let (w, h, x, y) = (overlay.width, overlay.height, overlay.x, overlay.y);
            let normalize = normalize_video(&colors[c.source]);
            let count = stop - start;
            filters.push(format!("[{input_index}:V:0]setpts=PTS-STARTPTS,fps={fps}:start_time=0:round=up,scale={w}:{h}:flags=bilinear:out_range=tv,setsar=1,format=yuv420p,{normalize},tpad=stop_mode=clone:stop_duration=1,trim=end_frame={count},settb=1/{fps},setpts=N+{start}{layer}"));
            filters.push(format!("{base}{layer}overlay=x={x}:y={y}:eof_action=pass:repeatlast=0:enable='between(n,{start},{})',settb=1/{fps},setpts=N{dest}",stop-1));
            base = dest;
            input_index += 1;
        }
        if p.mixed() {
            p.interleave(&mut filters);
        }
    }
    let samples = frames * 48000 / fps;
    audio_graph(
        cmd,
        &mut filters,
        &p.sources,
        &p.audio,
        fps,
        samples,
        input_index,
    )?;
    let script = install_graph(cmd, &filters, output)?;
    cmd.args([
        "-map",
        "[outv]",
        "-map",
        "[outa]",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-c:v",
        encoder,
    ]);
    if encoder == "libx264" {
        cmd.args(["-preset", "veryfast", "-threads", "6"]);
    } else {
        cmd.args(["-allow_sw", "0", "-realtime", "0"]);
    }
    cmd.args(SDR_ARGS);
    cmd.args([
        "-pix_fmt",
        "yuv420p",
        "-r",
        &fps.to_string(),
        "-fps_mode",
        "cfr",
        "-b:v",
        &format!("{}k", p.bitrate),
        "-c:a",
        "aac",
        "-ac",
        "2",
        "-ar",
        "48000",
        "-b:a",
        "192k",
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
    ])
    .arg(output);
    Ok(script)
}

pub fn run_progress(
    cmd: &mut Command,
    cancel: &AtomicBool,
    total: i64,
    report: &impl Fn(Progress),
    stream: Option<(&Port, &Plan)>,
) -> Fallible<()> {
    check(cancel)?;
    let mut child = cmd
        .spawn()
        .map_err(|_| "无法启动 FFmpeg，请检查工具路径与时间线复杂度")?;
    if let Some((port, _)) = stream {
        port.lock()
            .map_err(|_| "编码输入不可用")?
            .open(child.stdin.take().ok_or("无法连接合成器")?);
        report(Progress {
            phase: "compose".into(),
            done: 0,
            total,
        });
    }
    let stdout = child.stdout.take().ok_or("无法读取编码进度")?;
    let stderr = child.stderr.take().ok_or("无法读取编码状态")?;
    let (tx, rx) = std::sync::mpsc::channel();
    let out = thread::spawn(move || {
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            if let Some(value) = line
                .strip_prefix("out_time_us=")
                .and_then(|s| s.parse::<i64>().ok())
            {
                let _ = tx.send(value);
            }
        }
    });
    let err = thread::spawn(move || {
        let mut recent = String::new();
        for line in BufReader::new(stderr).lines().map_while(Result::ok) {
            if recent.len() > 16_384 {
                recent.clear();
            }
            recent.push_str(&line);
            recent.push('\n');
        }
        recent
    });
    let mixed = stream.is_some_and(|(_, p)| p.mixed());
    let mut expired = false;
    let mut last_output = Instant::now();
    let mut last_done = -1;
    let status = loop {
        // A sparse input can be idle or blocked on stdin while FFmpeg encodes
        // minutes of direct footage. Track the output clock across these gaps.
        if stream.is_some_and(|(port, _)| {
            if mixed {
                last_output.elapsed() > Duration::from_secs(100)
            } else {
                port.try_lock().is_ok_and(|pipe| pipe.expired())
            }
        }) {
            expired = true;
        }
        if expired || cancel.load(Ordering::SeqCst) {
            let _ = child.kill();
            let _ = child.wait();
            break None;
        }
        while let Ok(us) = rx.try_recv() {
            let done = (us.saturating_mul(T) / 1_000_000).clamp(0, total);
            if (stream.is_none() || mixed) && done > last_done {
                last_output = Instant::now();
                last_done = done;
                report(Progress {
                    phase: if mixed { "compose" } else { "encode" }.into(),
                    done,
                    total,
                });
            }
        }
        match child.try_wait() {
            Ok(Some(v)) => break Some(v),
            Ok(None) => thread::sleep(Duration::from_millis(25)),
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                break None;
            }
        }
    };
    let _ = out.join();
    let message = err.join().unwrap_or_default();
    check(cancel)?;
    if expired {
        if mixed {
            return Err(RETRY_FULL.into());
        }
        return Err(FRAME_TIMEOUT.into());
    }
    if !status.is_some_and(|v| v.success()) {
        #[cfg(test)]
        eprintln!("{message}");
        let text = if message.contains("No space left") {
            "磁盘空间不足，旧文件已保留"
        } else if message.contains("Unknown encoder") {
            "本机缺少所选编码器，尝试软件编码或更换 FFmpeg"
        } else if message.contains("Permission denied") {
            "无目标写入权限，请更换目录"
        } else if mixed {
            RETRY_FULL
        } else if message.contains("No such filter") {
            "FFmpeg 缺少所需的滤镜，请使用完整构建"
        } else if message.contains("Invalid data") || message.contains("decoding") {
            "素材解码失败，请检查或重新链接文件"
        } else {
            "FFmpeg 编码中断，请检查素材和编码设置后重试"
        };
        return Err(text.into());
    }
    Ok(())
}

pub fn validate_movie(path: &Path, plan: &Plan) -> Fallible<()> {
    let info = metadata(path)?;
    let streams = info["streams"].as_array().ok_or("成片缺少媒体流")?;
    let v = streams
        .iter()
        .find(|s| s["codec_type"] == "video")
        .ok_or("成片缺少视频")?;
    let a = streams
        .iter()
        .find(|s| s["codec_type"] == "audio")
        .ok_or("成片缺少音频")?;
    let len = plan.frames() as f64 / plan.fps as f64;
    if v["codec_name"] != "h264"
        || a["codec_name"] != "aac"
        || v["width"] != plan.width
        || v["height"] != plan.height
        || a["channels"] != 2
        || decimal(&a["sample_rate"]) != 48000.
        || (fraction(&v["avg_frame_rate"]) - plan.fps as f64).abs() > 0.001
        || decimal(&v["nb_frames"]) as i64 != plan.frames()
        || (decimal(&v["duration"]) - len).abs() > 1. / plan.fps as f64
        || (decimal(&a["duration"]) - len).abs() > 1. / plan.fps as f64 + 0.001
    {
        #[cfg(test)]
        eprintln!(
            "expected {len} s, {} frames. Found video {} / {} audio {}",
            plan.frames(),
            v["duration"],
            v["nb_frames"],
            a["duration"]
        );
        return Err("编码参数或帧数不符，未替换目标文件".into());
    }
    for time in [0., (len - 0.25).max(0.)] {
        let mut ff = command("ffmpeg")?;
        ff.args(["-v", "error", "-xerror", "-ss", &format!("{time:.8}")]);
        input(&mut ff, path);
        ff.args(["-t", "0.25", "-f", "null", "-"]);
        capture(&mut ff, 2048, 20)?;
    }
    Ok(())
}

// A replacement authorizes a particular existing file. The result of the
// confirmation cannot be used to overwrite something else put there later.
const TARGET_CHANGED: &str = "导出期间目标文件发生变化，已保留该文件。请另存为或重新确认";
fn output_revision(path: &Path) -> Fallible<Option<String>> {
    if extension(path) != "mp4" || !path.is_absolute() {
        return Err("请选择完整的 MP4 保存位置".into());
    }
    let meta = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        _ => return Err("无权限检查目标文件，请选择其他可写目录".into()),
    };
    if !meta.is_file() {
        return Err("不能替换链接或文件夹，请另选名称".into());
    }
    let changed = meta.modified().map_err(|_| "无法检查目标文件版本")?;
    #[cfg(unix)]
    let identity = {
        use std::os::unix::fs::MetadataExt;
        (meta.dev(), meta.ino(), meta.ctime(), meta.ctime_nsec())
    };
    #[cfg(not(unix))]
    let identity = meta.created().ok();
    Ok(Some(format!("{identity:?}-{}-{changed:?}", meta.len())))
}
fn inspect(path: &Path, protected: &[PathBuf]) -> Fallible<Option<String>> {
    if protected.len() > 50000 {
        return Err("素材数量超过工程上限".into());
    }
    let version = output_revision(path)?;
    if version.is_some() {
        let real = path
            .canonicalize()
            .map_err(|_| "无法核对导出目标，请另存为")?;
        for source in protected {
            if source == path
                || source == &real
                || same_file(source, path)
                || source.canonicalize().is_ok_and(|p| p == real)
            {
                return Err(
                    "输出不能覆盖源素材，包括未使用的素材和其他指向它们的路径，请另存为".into(),
                );
            }
        }
    }
    Ok(version)
}
fn check_target(path: &Path, expected: &str) -> Fallible<()> {
    if output_revision(path)?.as_deref() != Some(expected) {
        return Err(TARGET_CHANGED.into());
    }
    Ok(())
}
fn finish(temp: &Path, target: &Path, confirmed: Option<&str>) -> Fallible<()> {
    if let Some(expected) = confirmed {
        check_target(target, expected)?;
        fs::rename(temp, target).map_err(|_| "替换失败，原文件未改动，请另存为".into())
    } else {
        fs::hard_link(temp, target).map_err(|_| "文件已存在或磁盘不支持安全写入，请另选位置".into())
    }
}
fn render(
    p: &Plan,
    target: &Path,
    confirmed: Option<&str>,
    cancel: &AtomicBool,
    report: impl Fn(Progress),
    stream: Option<&Port>,
) -> Fallible<Report> {
    let now = Instant::now();
    check(cancel)?;
    report(Progress {
        phase: "check".into(),
        done: 0,
        total: p.duration,
    });
    let dir = target.parent().ok_or("未选择保存位置")?;
    let available =
        fs2::available_space(dir).map_err(|_| "无法检查磁盘空间，请确认目标文件夹存在")?;
    let colors = p.validate_paths(target, confirmed.is_some(), available)?;
    if let Some(expected) = confirmed {
        check_target(target, expected)?;
    }
    let temp = Temp::create(target, "mp4")?;
    let encode = |name: &str| -> Fallible<()> {
        let mut cmd = command("ffmpeg")?;
        let _script = compile(&mut cmd, p, &colors, &temp.0, name)?;
        run_progress(
            &mut cmd,
            cancel,
            p.duration,
            &report,
            stream.map(|port| (port, p)),
        )
    };
    let mut encoder = if p.hardware {
        "h264_videotoolbox"
    } else {
        "libx264"
    };
    if let Err(e) = encode(encoder) {
        if !p.hardware || p.composite || check(cancel).is_err() {
            return Err(e);
        }
        encoder = "libx264";
        report(Progress {
            phase: "fallback".into(),
            done: 0,
            total: p.duration,
        });
        encode(encoder)?;
    }
    check(cancel)?;
    let composited_frames = match stream {
        Some(pipe) => pipe.lock().map_err(|_| "编码输入不可用")?.delivered(),
        None => 0,
    };
    if composited_frames != p.pipe_frames() {
        if p.mixed() {
            return Err(RETRY_FULL.into());
        }
        return Err("合成画面数量不符，未替换目标文件".into());
    }
    report(Progress {
        phase: "verify".into(),
        done: p.duration,
        total: p.duration,
    });
    if let Err(error) = validate_movie(&temp.0, p) {
        check(cancel)?;
        return Err(if p.mixed() { RETRY_FULL.into() } else { error });
    }
    check(cancel)?;
    let bytes = temp.0.metadata().map_err(|_| "无法读取成片")?.len();
    finish(&temp.0, target, confirmed)?;
    Ok(Report {
        frames: p.frames(),
        composited_frames,
        bytes,
        seconds: now.elapsed().as_secs_f64(),
        encoder: encoder.into(),
    })
}
#[tauri::command]
pub async fn render_movie(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    job_id: String,
    plan: Plan,
    path: PathBuf,
    replace: Option<String>,
    progress: Channel<Progress>,
) -> Fallible<Report> {
    let launch = app.state::<crate::cli::Launch>();
    let automated = launch.0.is_some();
    if let Some(request) = &launch.0 {
        if request.output != path || replace.is_some() {
            return Err("命令行导出只允许写入指定的新文件".into());
        }
    }
    for source in &plan.sources {
        if !app.asset_protocol_scope().is_allowed(&source.path) {
            return Err("存在尚未授权或离线的素材".into());
        }
    }
    plan.validate()?;
    let stream = plan.composite.then(|| {
        FramePipe::new(
            plan.width,
            plan.height,
            plan.pipe_frames(),
            plan.nv12,
            automated && !plan.mixed(),
        )
    });
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut running = jobs.running.lock().map_err(|_| "导出队列忙")?;
        if !running.is_empty() {
            return Err("另一个导出任务正在运行".into());
        }
        running.insert(
            job_id.clone(),
            Job {
                cancel: cancel.clone(),
                stream: stream.clone(),
            },
        );
    }
    let target = path.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        let last = std::cell::Cell::new(-1i64);
        render(
            &plan,
            &target,
            replace.as_deref(),
            &cancel,
            |state| {
                if automated {
                    let step = (state.done * 20 / state.total.max(1)).min(20);
                    if step != last.get() || state.phase == "verify" {
                        last.set(step);
                        eprintln!("{} {}%", state.phase, step * 5);
                    }
                }
                let _ = progress.send(state);
            },
            stream.as_ref(),
        )
    })
    .await;
    jobs.running
        .lock()
        .map_err(|_| "导出队列错误")?
        .remove(&job_id);
    let completed = result.map_err(|_| "导出任务异常结束")?;
    // A stalled WebView may never acknowledge the last frame or complete
    // its JS finally block. The encoder has exited, the transaction has
    // dropped its temporary file and the job has been removed. Only this
    // terminal timeout ends a CLI run here. Retryable errors, partial
    // passes and the interactive editor still return to the caller.
    if automated && matches!(&completed, Err(message) if message == FRAME_TIMEOUT) {
        crate::cli::finish_export_request(app.clone(), launch, Some(FRAME_TIMEOUT.into()))?;
    }
    let report = completed?;
    jobs.completed
        .lock()
        .map_err(|_| "无法记录成片")?
        .insert(path);
    if automated {
        println!("{}", serde_json::json!(report));
    }
    Ok(report)
}
#[tauri::command]
pub fn cancel_job(jobs: State<'_, Jobs>, job_id: String) -> Fallible<()> {
    if let Some(cancel) = jobs.running.lock().map_err(|_| "导出队列忙")?.get(&job_id) {
        cancel.cancel.store(true, Ordering::SeqCst);
    }
    Ok(())
}
#[tauri::command]
pub async fn inspect_output(path: PathBuf, protected: Vec<PathBuf>) -> Fallible<Option<String>> {
    tauri::async_runtime::spawn_blocking(move || inspect(&path, &protected))
        .await
        .map_err(|_| "无法检查输出路径")?
}
#[tauri::command]
pub fn show_movie(jobs: State<'_, Jobs>, path: PathBuf, reveal: bool) -> Fallible<()> {
    if !jobs
        .completed
        .lock()
        .map_err(|_| "找不到导出记录")?
        .contains(&path)
        || !path.is_file()
        || extension(&path) != "mp4"
    {
        return Err("成片已移动或删除".into());
    }
    #[cfg(target_os = "macos")]
    let status = {
        let mut cmd = Command::new("/usr/bin/open");
        if reveal {
            cmd.arg("-R");
        }
        cmd.arg(&path).status()
    };
    #[cfg(target_os = "windows")]
    let status = {
        let mut cmd = Command::new("explorer.exe");
        if reveal {
            cmd.arg("/select,");
        }
        cmd.arg(&path).status()
    };
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    let status = Command::new("xdg-open")
        .arg(if reveal {
            path.parent().unwrap_or(&path)
        } else {
            &path
        })
        .status();
    if status.is_ok_and(|s| s.success()) {
        Ok(())
    } else {
        Err("无法在系统中打开成片".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture_plan() -> Plan {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures");
        let sources = ["A.mp4", "B.mp4"]
            .into_iter()
            .map(|file| {
                let path = dir.join(file).canonicalize().unwrap();
                Source {
                    fingerprint: fingerprint(&path).unwrap().2,
                    path,
                    kind: "video".into(),
                }
            })
            .collect();
        let clips = vec![
            Segment {
                canvas_size: None,
                mix: None,
                tempo: None,
                source: 0,
                start: 0,
                duration: 3 * T,
                source_in: T,
            },
            Segment {
                canvas_size: None,
                mix: None,
                tempo: None,
                source: 1,
                start: 3 * T,
                duration: 3 * T,
                source_in: 2 * T,
            },
        ];
        Plan {
            width: 640,
            height: 360,
            fps: 30,
            bitrate: 5000,
            duration: 6 * T,
            sources,
            overlays: vec![],
            video: clips.clone(),
            audio: clips,
            hardware: false,
            composite: false,
            composite_ranges: vec![],
            nv12: false,
        }
    }
    #[test]
    fn mixed_canvas_padding_preserves_odd_edges() {
        let mut p = fixture_plan();
        p.width = 360;
        p.height = 640;
        p.video[0].canvas_size = Some([360, 202]);
        assert!(p
            .fit_picture(&p.video[0], "bt470bg")
            .contains("force_original_aspect_ratio"));
        p.composite = true;
        p.composite_ranges = vec![CompositeRange {
            start_frame: 30,
            end_frame: 60,
        }];
        p.validate().unwrap();
        assert!(p
            .fit_picture(&p.video[0], "bt470bg")
            .contains("format=yuv444p,pad=360:640:0:219"));
        assert!(p
            .fit_picture(&p.video[0], "bt470bg")
            .ends_with(":format=yuv444p,format=yuv420p"));
        p.width = 1280;
        p.height = 720;
        p.video[0].canvas_size = Some([405, 720]);
        p.validate().unwrap();
        assert!(p
            .fit_picture(&p.video[0], "bt470bg")
            .contains("format=yuv444p,pad=1280:720:438:0"));
        for invalid in [[0, 720], [405, 719], [1281, 720], [405, 721]] {
            p.video[0].canvas_size = Some(invalid);
            assert!(p.validate().is_err());
        }
    }
    #[test]
    fn compact_ranges_must_be_ordered_and_bounded() {
        let mut p = fixture_plan();
        let range = |start_frame, end_frame| CompositeRange {
            start_frame,
            end_frame,
        };
        assert_eq!(p.pipe_frames(), 0);
        p.composite_ranges = vec![range(0, 1), range(88, 92), range(179, 180)];
        assert!(p.validate().is_err());
        p.composite = true;
        p.validate().unwrap();
        assert_eq!(p.frames(), 180);
        assert_eq!(p.pipe_frames(), 6);
        let mut filters = vec![];
        p.interleave(&mut filters);
        assert!(filters[0].contains("between(n,0,0)+between(n,88,91)+between(n,179,179)"));
        assert!(filters[1].contains("N+87*gte(N,1)+87*gte(N,5)"));
        for invalid in [
            vec![range(-1, 1)],
            vec![range(12, 12)],
            vec![range(184, 182)],
            vec![range(179, 181)],
            vec![range(9, 12), range(1, 4)],
            vec![range(1, 3), range(2, 4)],
            vec![range(1, 3), range(3, 4)],
            vec![range(0, 91)],
            (0..65).map(|n| range(2 * n, 2 * n + 1)).collect(),
        ] {
            p.composite_ranges = invalid;
            assert!(p.validate().is_err(), "{:?}", p.composite_ranges);
        }
        p.composite_ranges = vec![range(1, 91)];
        p.validate().unwrap();
        p.video.resize(33, p.video[0].clone());
        assert!(p.validate().is_err());
        p.composite_ranges.clear();
        assert!(p.validate().is_err());
        p.video.clear();
        p.validate().unwrap();
        assert_eq!(p.pipe_frames(), p.frames());
    }
    #[test]
    fn irregular_avc_aac_cuts_match_individual_inputs() {
        let dir = std::env::current_exe()
            .unwrap()
            .with_file_name(format!("cut-check-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let mut p = fixture_plan();
        let mut clip = p.video[0].clone();
        p.duration = 0;
        p.video.clear();
        for (first, last) in [
            (1, 3),
            (6, 10),
            (25, 33),
            (45, 51),
            (58, 65),
            (74, 77),
            (89, 94),
            (105, 110),
            (119, 125),
            (130, 138),
            (149, 159),
            (165, 180),
        ] {
            clip.start = p.duration;
            clip.source_in = first * T / 30;
            clip.duration = (last - first) * T / 30;
            p.video.push(clip.clone());
            p.duration += clip.duration;
        }
        p.audio = p.video.clone();
        let mut original = p.clone();
        original.sources.push(original.sources[0].clone());
        for clips in [&mut original.video, &mut original.audio] {
            for clip in clips.iter_mut().skip(1).step_by(2) {
                clip.source = 2;
            }
        }
        let joined = dir.join("joined.mp4");
        let separate = dir.join("separate.mp4");
        assert_eq!(runs::runs(&p.video, 30, true).len(), 1);
        assert_eq!(runs::runs(&original.video, 30, true).len(), 12);
        for (project, path) in [(&p, &joined), (&original, &separate)] {
            let report =
                render(project, path, None, &AtomicBool::new(false), |_| {}, None).unwrap();
            assert_eq!(report.frames, p.frames());
        }
        let decode = |path: &Path, args: &[&str]| {
            let mut cmd = command("ffmpeg").unwrap();
            cmd.args(["-nostdin", "-loglevel", "error"]);
            input(&mut cmd, path);
            cmd.args(args).arg("pipe:1");
            capture(&mut cmd, 4 * 1024 * 1024, 15).unwrap()
        };
        let picture = [
            "-an",
            "-vf",
            "scale=64:36:flags=area",
            "-pix_fmt",
            "rgb24",
            "-f",
            "rawvideo",
        ];
        let a = decode(&joined, &picture);
        let b = decode(&separate, &picture);
        assert_eq!(a.len(), p.frames() as usize * 64 * 36 * 3);
        assert_eq!(a.len(), b.len());
        for (a, b) in a.chunks(64 * 36 * 3).zip(b.chunks(64 * 36 * 3)) {
            let sum: usize = a.iter().zip(b).map(|(x, y)| x.abs_diff(*y) as usize).sum();
            assert!(sum < 2 * a.len(), "changed output frame");
        }
        let audio = ["-vn", "-ac", "1", "-ar", "48000", "-f", "s16le"];
        let a = decode(&joined, &audio);
        let b = decode(&separate, &audio);
        assert!(a.len() >= p.frames() as usize * 3200);
        assert_eq!(a.len(), b.len());
        for (i, (a, b)) in a.chunks(3200).zip(b.chunks(3200)).enumerate() {
            let diff: u64 = a
                .as_chunks::<2>()
                .0
                .iter()
                .zip(b.as_chunks::<2>().0)
                .map(|(x, y)| i16::from_le_bytes(*x).abs_diff(i16::from_le_bytes(*y)) as u64)
                .sum();
            assert!(
                diff * 2 < 100 * a.len() as u64,
                "audio frame {i} deviates by {diff}/1600"
            );
        }
        fs::remove_file(joined).unwrap();
        fs::remove_file(separate).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn real_encode_and_source_protection() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.build/test");
        fs::create_dir_all(&dir).unwrap();
        let dir = dir.join(format!("engine-cut-{}", Uuid::new_v4()));
        fs::create_dir(&dir).unwrap();
        let p = fixture_plan();
        assert!(p
            .validate_paths(&p.sources[0].path, true, u64::MAX)
            .unwrap_err()
            .contains("源素材"));
        let target = dir.join("cut.mp4");
        assert!(p
            .validate_paths(&target, true, 24)
            .unwrap_err()
            .contains("空间不足"));
        let r = render(&p, &target, None, &AtomicBool::new(false), |_| {}, None).unwrap();
        let encoded = output_revision(&target).unwrap().unwrap();
        assert_eq!(r.frames, 180);
        assert!(r.bytes > 10000);
        assert!(p.validate_paths(&target, false, u64::MAX).is_err());
        assert_eq!(
            render(&p, &target, None, &AtomicBool::new(true), |_| {}, None).unwrap_err(),
            CANCELLED
        );
        assert_eq!(output_revision(&target).unwrap(), Some(encoded));
        fs::remove_file(target).unwrap();
        fs::remove_dir(dir).unwrap();
    }
    #[test]
    fn identity_and_external_changes_are_protected() {
        let dir = std::env::temp_dir().join(Uuid::new_v4().to_string());
        fs::create_dir(&dir).unwrap();
        let a = dir.join("未用素材.mp4");
        let b = dir.join("新名称.mp4");
        let temp = dir.join("临时.mp4");
        fs::write(&a, b"raw").unwrap();
        fs::hard_link(&a, &b).unwrap();
        assert!(inspect(&b, std::slice::from_ref(&a))
            .unwrap_err()
            .contains("源素材"));
        fs::remove_file(&b).unwrap();
        assert!(inspect(&b, &[]).unwrap().is_none());
        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&a, &b).unwrap();
            assert!(inspect(&b, &[]).is_err());
            fs::remove_file(&b).unwrap();
        }
        fs::write(&b, b"before").unwrap();
        let allowed = inspect(&b, &[]).unwrap().unwrap();
        fs::write(&temp, b"export").unwrap();
        fs::write(&b, b"changed elsewhere").unwrap();
        assert_eq!(
            finish(&temp, &b, Some(&allowed)).unwrap_err(),
            TARGET_CHANGED
        );
        assert!(finish(&temp, &b, None).is_err());
        assert_eq!(fs::read(&b).unwrap(), b"changed elsewhere");
        let confirmed = inspect(&b, &[]).unwrap().unwrap();
        finish(&temp, &b, Some(&confirmed)).unwrap();
        assert_eq!(fs::read(&b).unwrap(), b"export");
        assert_eq!(fs::read(&a).unwrap(), b"raw");
        fs::remove_dir_all(dir).unwrap();
    }
}
