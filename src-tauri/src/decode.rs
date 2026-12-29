//! PTS-aware preview and export decoding. A bounded raw pipe is paired with
//! FFmpeg's post-filter timestamps. Neither playback speed nor VFR is inferred
//! from a container's average frame rate.
use crate::engine::{command, input, media_file, Fallible, T};
use std::{
    collections::{HashMap, VecDeque},
    io::{BufRead, BufReader, Read},
    path::{Path, PathBuf},
    process::Child,
    sync::{
        mpsc::{channel, sync_channel, Receiver, RecvTimeoutError},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};
use tauri::{ipc::Response, AppHandle, Manager, State};

struct Frame {
    pts: i64,
    data: Vec<u8>,
}
#[derive(Clone, Copy, PartialEq)]
enum Start {
    Preroll,
    Keyframe,
    Exact,
}

// Round down once to the microsecond accepted by -ss. An exact keyframe
// boundary must not force decoding the entire preceding GOP. The returned
// PTS is still verified before any picture may reach the viewer.
fn exact_seek_us(tick: i64) -> i64 {
    tick.max(0) * 1_000_000 / T
}

// More threads shorten long HD GOPs, but also retain more reference
// frames. Do not expand decoder queues for small previews, UHD or export.
fn decode_threads(start: Start, area: u32, cores: impl FnOnce() -> usize) -> &'static str {
    if start == Start::Exact && (1280 * 720..=1920 * 1080).contains(&area) && cores() >= 8 {
        "4"
    } else {
        "2"
    }
}

struct Decoder {
    child: Child,
    pixels: Receiver<Vec<u8>>,
    times: Receiver<i64>,
    next: Option<i64>,
    eof: bool,
    cache: VecDeque<Frame>,
    limit: usize,
}
impl Drop for Decoder {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}
impl Decoder {
    fn start(
        path: &Path,
        w: u32,
        h: u32,
        tick: i64,
        reverse: bool,
        start: Start,
    ) -> Fallible<Self> {
        let format = "rgba";
        let size = w as usize * h as usize * 4;
        let limit = if reverse {
            (48_000_000 / size).clamp(3, 32)
        } else {
            2
        };
        let origin = match start {
            Start::Keyframe | Start::Exact => tick,
            Start::Preroll => (tick - if reverse { T / 2 } else { T / 10 }).max(0),
        };
        let mut ff = command("ffmpeg")?;
        ff.args([
            "-nostdin",
            "-hide_banner",
            "-nostats",
            "-loglevel",
            "info",
            "-copyts",
            "-start_at_zero",
            "-threads",
            decode_threads(start, w * h, || {
                thread::available_parallelism().map_or(1, usize::from)
            }),
        ]);
        if start == Start::Exact && origin > 0 {
            ff.args(["-ss", &format!("{}us", exact_seek_us(origin))]);
        } else if origin > 0 {
            if start == Start::Keyframe {
                ff.arg("-noaccurate_seek");
            }
            ff.args(["-ss", &format!("{:.9}", origin as f64 / T as f64)]);
        }
        input(&mut ff, path);
        let filter = format!(
            "scale={w}:{h}:flags=bilinear,format={format},settb=expr=1/240000,showinfo=checksum=0"
        );
        ff.args([
            "-map",
            "0:V:0",
            "-an",
            "-sn",
            "-filter_threads",
            "1",
            "-vf",
            &filter,
            "-fps_mode",
            "passthrough",
            "-threads:v",
            "1",
            "-c:v",
            "rawvideo",
            "-pix_fmt",
            format,
        ]);
        // Bound FFmpeg's raw muxer as well as our receiving channel.
        // A paused RGBA reader would otherwise hold many full-size frames.
        ff.args(["-thread_queue_size", "1"]);
        ff.args(["-f", "rawvideo", "pipe:1"]);
        let (send, pixels) = sync_channel(1);
        let mut child = ff.spawn().map_err(|_| "无法启动视频解码进程")?;
        let mut output = child.stdout.take().ok_or("视频画面通道不可用")?;
        let info = child.stderr.take().ok_or("视频时间通道不可用")?;
        let (send_time, times) = channel();
        thread::spawn(move || loop {
            let mut buf = vec![0; size];
            if output.read_exact(&mut buf).is_err() || send.send(buf).is_err() {
                break;
            }
        });
        thread::spawn(move || {
            for line in BufReader::new(info).split(b'\n').map_while(Result::ok) {
                if !line.starts_with(b"[Parsed_showinfo_") {
                    continue;
                }
                let text = String::from_utf8_lossy(&line);
                let pts = text
                    .split_once(" pts:")
                    .and_then(|(_, v)| v.split_whitespace().next())
                    .and_then(|v| v.parse::<i64>().ok());
                if let Some(value) = pts {
                    if send_time.send(value).is_err() {
                        break;
                    }
                }
            }
        });
        Ok(Self {
            child,
            pixels,
            times,
            next: None,
            eof: false,
            cache: VecDeque::new(),
            limit,
        })
    }
    fn in_range(&self, tick: i64) -> bool {
        if let Some(first) = self.cache.front() {
            if first.pts > tick {
                return false;
            }
        }
        self.cache
            .back()
            .is_some_and(|f| self.eof || tick <= f.pts + T / 2)
    }
    fn read(&mut self, tick: i64) -> Fallible<&Frame> {
        while !self.eof {
            if self.next.is_none() {
                match self.times.recv_timeout(Duration::from_secs(15)) {
                    Ok(pts) => self.next = Some(pts),
                    Err(RecvTimeoutError::Disconnected) => {
                        self.eof = true;
                        let status = self.child.wait().map_err(|_| "解码进程终止")?;
                        if !status.success() {
                            return Err("视频解码失败，请检查素材或使用代理".into());
                        }
                        break;
                    }
                    Err(_) => return Err("视频读取超时，请检查磁盘与编码格式".into()),
                }
            }
            if self.next.is_some_and(|t| t > tick) && !self.cache.is_empty() {
                break;
            }
            let data = self
                .pixels
                .recv_timeout(Duration::from_secs(15))
                .map_err(|_| "视频画面数据不完整")?;
            let frame = Frame {
                pts: self.next.take().ok_or("缺少画面时间戳")?,
                data,
            };
            self.cache.push_back(frame);
            while self.cache.len() > self.limit {
                self.cache.pop_front();
            }
        }
        self.cache
            .iter()
            .rev()
            .find(|frame| frame.pts <= tick)
            .or(self.cache.front())
            .ok_or_else(|| "未能读取此处的视频画面".into())
    }
}
#[derive(Default)]
struct Stream {
    decoder: Option<Decoder>,
}
impl Stream {
    // Preview only. The caller's cadence is a hint, never evidence that
    // the media contains an exact sample here. Validate the post-filter PTS.
    fn prime_exact(&mut self, path: &Path, w: u32, h: u32, tick: i64) {
        if tick <= 0 || self.decoder.as_ref().is_some_and(|d| d.in_range(tick)) {
            return;
        }
        self.decoder.take();
        if let Ok(mut candidate) = Decoder::start(path, w, h, tick, false, Start::Exact) {
            if candidate.read(tick).is_ok_and(|frame| frame.pts == tick) {
                self.decoder = Some(candidate);
            }
        }
    }

    fn sample(
        &mut self,
        path: &Path,
        w: u32,
        h: u32,
        tick: i64,
        reverse: bool,
    ) -> Fallible<Vec<u8>> {
        if !self
            .decoder
            .as_ref()
            .is_some_and(|reader| reader.in_range(tick))
        {
            self.decoder.take();
            self.decoder = Some(Decoder::start(path, w, h, tick, reverse, Start::Preroll)?);
        }
        let result = self.decoder.as_mut().unwrap().read(tick);
        match result {
            Ok(frame) if frame.pts <= tick || tick == 0 => return Ok(frame.data.clone()),
            Ok(_) | Err(_) if tick > T / 10 => {
                // A long VFR hold (or a seek into the final frame) may start after
                // the requested PTS. Decode forward from the preceding keyframe.
                self.decoder.take();
                self.decoder = Some(Decoder::start(path, w, h, tick, reverse, Start::Keyframe)?);
            }
            Ok(frame) => return Ok(frame.data.clone()),
            Err(e) => {
                self.decoder.take();
                return Err(e);
            }
        }
        Ok(self.decoder.as_mut().unwrap().read(tick)?.data.clone())
    }
}
#[derive(Hash, Eq, PartialEq, Clone)]
struct Key {
    pool: String,
    slot: String,
    path: PathBuf,
    w: u32,
    h: u32,
    reverse: bool,
}
type SharedStream = Arc<Mutex<Stream>>;
#[derive(Default)]
pub struct Decoders(Mutex<HashMap<Key, (Instant, SharedStream)>>);
impl Decoders {
    pub fn close(&self, which: Option<&str>) {
        if let Ok(mut map) = self.0.lock() {
            map.retain(|k, _| which.is_some_and(|pool| k.pool != pool))
        }
    }
    fn acquire(&self, key: Key) -> Fallible<SharedStream> {
        let mut map = self.0.lock().map_err(|_| "解码队列不可用")?;
        if !map.contains_key(&key) && map.len() >= 5 {
            if let Some(oldest) = map.iter().min_by_key(|(_, v)| v.0).map(|(k, _)| k.clone()) {
                map.remove(&oldest);
            }
        }
        let (time, stream) = map
            .entry(key)
            .or_insert_with(|| (Instant::now(), Arc::default()));
        *time = Instant::now();
        Ok(stream.clone())
    }
}
#[derive(serde::Deserialize)]
pub struct FrameAt {
    pool: String,
    slot: String,
    path: PathBuf,
    tick: i64,
    width: u32,
    height: u32,
    reverse: bool,
    #[serde(default)]
    aligned: bool,
    #[serde(default)]
    interactive: bool,
}
#[tauri::command]
pub async fn decode_frame(
    app: AppHandle,
    decoders: State<'_, Decoders>,
    request: FrameAt,
) -> Fallible<Response> {
    let FrameAt {
        pool,
        slot,
        path,
        tick,
        width: w,
        height: h,
        reverse,
        aligned,
        interactive,
    } = request;
    if !(0..=360000 * T).contains(&tick)
        || !(1..=8192).contains(&w)
        || !(1..=8192).contains(&h)
        || w * h > 16_777_216
        || pool.len() > 128
        || slot.len() > 300
        || !app.asset_protocol_scope().is_allowed(&path)
    {
        return Err("无效的解码参数或未授权的视频".into());
    }
    let path = media_file(&path)?;
    let stream = decoders.acquire(Key {
        pool,
        slot,
        path: path.clone(),
        w,
        h,
        reverse,
    })?;
    tauri::async_runtime::spawn_blocking(move || {
        let _viewer = interactive.then(|| crate::schedule::MEDIA.viewer());
        let mut reader = stream.lock().map_err(|_| "视频请求冲突")?;
        if interactive && aligned && !reverse {
            reader.prime_exact(&path, w, h, tick);
        }
        reader.sample(&path, w, h, tick, reverse).map(Response::new)
    })
    .await
    .map_err(|_| "视频读取异常")?
}
#[tauri::command]
pub fn release_decoder(decoders: State<'_, Decoders>, pool: String) {
    decoders.close(Some(&pool))
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn interactive_seek_rounds_down_without_crossing_keyframes() {
        for seconds in [0, 1, 6, 359_999, 360_000] {
            let key = seconds * T;
            assert_eq!(exact_seek_us(key), seconds * 1_000_000);
            for delta in [1, 2, 7999, 8000, 8001] {
                let pts = key + delta;
                let us = exact_seek_us(pts);
                assert!(us * T <= pts * 1_000_000 && (us + 1) * T > pts * 1_000_000);
            }
        }
        assert_eq!(decode_threads(Start::Exact, 1920 * 1080, || 10), "4");
        assert_eq!(decode_threads(Start::Exact, 1920 * 1080, || 4), "2");
        for area in [640 * 360, 3840 * 2160] {
            assert_eq!(decode_threads(Start::Exact, area, || 10), "2");
        }
        for start in [Start::Preroll, Start::Keyframe] {
            assert_eq!(decode_threads(start, 1920 * 1080, || 10), "2");
        }
    }
    #[test]
    fn fast_preview_requires_an_exact_timestamp_and_matches_sequential_pixels() {
        let a = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/A.mp4");
        let mut original = Stream::default();
        let reference: Vec<_> = (0..180)
            .map(|n| original.sample(&a, 64, 36, n * 8000, false).unwrap())
            .collect();
        for frame in [1, 29, 30, 88, 89, 90, 91, 119, 167, 179] {
            let tick = frame * 8000;
            let mut preview = Stream::default();
            preview.prime_exact(&a, 64, 36, tick);
            assert!(preview.decoder.is_some(), "expected aligned sample {frame}");
            assert_eq!(
                preview.sample(&a, 64, 36, tick, false).unwrap(),
                reference[frame as usize]
            );
        }
        // A nominal frame rate cannot prove alignment. Exercise an
        // incorrect hint both between samples and inside the last hold.
        for frame in [0, 29, 89, 179] {
            let mut preview = Stream::default();
            let tick = frame * 8000 + 4000;
            preview.prime_exact(&a, 64, 36, tick);
            assert!(preview.decoder.is_none());
            assert_eq!(
                preview.sample(&a, 64, 36, tick, false).unwrap(),
                reference[frame as usize]
            );
        }
    }
    #[test]
    fn exact_pts_forward_random_and_reverse() {
        let a = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/A.mp4");
        for reverse in [true, false] {
            let mut stream = Stream::default();
            for n in [0, 1, 2, 3, 0, 179, 89, 90, 91, 92, 33, 32, 31, 30, 29, 0] {
                let bytes = stream.sample(&a, 64, 36, n * 8000, reverse).unwrap();
                let level = bytes.iter().map(|&v| v as usize).sum::<usize>() / bytes.len();
                assert_eq!(level > 220, n % 30 < 2, "n={n}, mean={level}");
            }
        }
    }
}

/// Fetch compressed samples for WKWebView VideoDecoder. The caller cannot read
/// files outside Tauri's media scope or issue unbounded mapping requests.
#[tauri::command]
pub async fn video_chunk(
    app: AppHandle,
    path: PathBuf,
    offset: u64,
    length: usize,
) -> Fallible<Response> {
    if !(1..=16_777_216).contains(&length)
        || !app.asset_protocol_scope().is_allowed(&path)
        || !matches!(
            crate::engine::extension(&path).as_str(),
            "mp4" | "mov" | "m4v"
        )
    {
        return Err("视频范围或本地授权无效".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        use std::io::{Seek, SeekFrom};
        let path = media_file(&path)?;
        let mut file = std::fs::File::open(path).map_err(|_| "视频已移动或无法访问")?;
        file.seek(SeekFrom::Start(offset))
            .map_err(|_| "无法读取此处视频")?;
        let mut bytes = vec![0; length];
        file.read_exact(&mut bytes).map_err(|_| "视频分块不完整")?;
        Ok(Response::new(bytes))
    })
    .await
    .map_err(|_| "读取视频分块失败")?
}
