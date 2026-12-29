//! Media commands run without a shell. Only local, explicitly supported containers are
//! submitted to the probe. Output and wall clock are bounded for interactive requests.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::VecDeque,
    ffi::OsStr,
    fs::File,
    io::{Read, Seek, SeekFrom},
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Mutex,
    },
    thread,
    time::{Duration, Instant, UNIX_EPOCH},
};
use tauri::{AppHandle, Manager};

pub type Fallible<T> = Result<T, String>;
pub const T: i64 = 240_000;
pub const FORMATS: &str = "mov,mp4,m4a,3gp,3g2,mj2,matroska,webm,avi,mpeg,mpegts,flv,wav,aiff,mp3,aac,flac,ogg,caf,image2,image2pipe,png_pipe,jpeg_pipe,webp_pipe,bmp_pipe,tiff_pipe";
// Prefer a completed local build in development too. A different build of
// FFmpeg can spend longer loading its dynamic libraries than reading a frame.
// The release binary never searches the checkout.
#[cfg(all(debug_assertions, target_os = "macos"))]
fn current_media_stamp(stamp: &str, arch: &str) -> bool {
    let parts: Vec<_> = stamp.split_whitespace().collect();
    parts.len() == 5
        && parts[2] == arch
        && parts[4]
            == format!(
                "{:x}",
                Sha256::digest(include_bytes!("../../scripts/build-media.sh"))
            )
}

#[cfg(all(debug_assertions, target_os = "macos"))]
fn project_media_dir() -> Option<&'static Path> {
    use std::{os::unix::fs::PermissionsExt, sync::OnceLock};
    static PAIR: OnceLock<Option<PathBuf>> = OnceLock::new();
    PAIR.get_or_init(|| {
        if std::env::var_os("FRAMEFERRY_SYSTEM_MEDIA").as_deref() == Some(OsStr::new("1")) {
            return None;
        }
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.tools/media-local");
        let stamp = std::fs::read_to_string(base.join(".complete")).ok()?;
        let arch = match std::env::consts::ARCH {
            "aarch64" => "arm64",
            other => other,
        };
        if !current_media_stamp(&stamp, arch) {
            return None;
        }
        let dir = base.join("bin");
        for name in ["ffmpeg", "ffprobe"] {
            let file = dir.join(name).symlink_metadata().ok()?;
            if !file.is_file() || file.permissions().mode() & 0o111 == 0 || file.len() == 0 {
                return None;
            }
        }
        Some(dir)
    })
    .as_deref()
}

pub fn tool(name: &str) -> Fallible<PathBuf> {
    let binary = format!("{name}{}", std::env::consts::EXE_SUFFIX);
    let mut dirs = Vec::new();
    if let Ok(path) = std::env::current_exe() {
        if let Some(dir) = path.parent() {
            dirs.push(dir.to_path_buf());
            dirs.push(dir.join("../Resources/bin"));
        }
    }
    #[cfg(all(debug_assertions, target_os = "macos"))]
    if matches!(name, "ffmpeg" | "ffprobe") {
        if let Some(dir) = project_media_dir() {
            dirs.push(dir.to_path_buf());
        }
    }
    if cfg!(target_os = "macos") {
        dirs.extend(
            ["/opt/homebrew/bin", "/usr/local/bin"]
                .into_iter()
                .map(PathBuf::from),
        );
    }
    if let Some(path) = std::env::var_os("PATH") {
        dirs.extend(std::env::split_paths(&path).filter(|p| p.is_absolute()));
    }
    dirs.into_iter()
        .map(|d| d.join(&binary))
        .find(|p| p.is_file())
        .ok_or_else(|| format!("未找到 {name}，请安装 FFmpeg 和 ffprobe 后重新检测。"))
}
pub fn command(name: &str) -> Fallible<Command> {
    let mut cmd = Command::new(tool(name)?);
    cmd.stdin(Stdio::null())
        .stderr(Stdio::piped())
        .stdout(Stdio::piped());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    Ok(cmd)
}
pub fn input(cmd: &mut Command, path: &Path) {
    cmd.args([
        "-protocol_whitelist",
        "file,pipe",
        "-format_whitelist",
        FORMATS,
        "-i",
    ])
    .arg(path);
}

pub fn capture(cmd: &mut Command, max_bytes: u64, timeout: u64) -> Fallible<Vec<u8>> {
    capture_with_cancel(cmd, max_bytes, timeout, None)
}

pub(crate) fn capture_with_cancel(
    cmd: &mut Command,
    max_bytes: u64,
    timeout: u64,
    cancel: Option<&AtomicBool>,
) -> Fallible<Vec<u8>> {
    let cancelled = || cancel.is_some_and(|flag| flag.load(Ordering::SeqCst));
    const STOPPED: &str = "已取消读取媒体";
    if cancelled() {
        return Err(STOPPED.into());
    }
    let mut child = cmd
        .spawn()
        .map_err(|_| "媒体工具启动失败，请确认执行权限")?;
    let stdout = child.stdout.take().ok_or("无法读取媒体任务输出")?;
    let stderr = child.stderr.take().ok_or("无法读取媒体任务信息")?;
    let out = thread::spawn(move || {
        let mut bytes = Vec::new();
        stdout
            .take(max_bytes + 1)
            .read_to_end(&mut bytes)
            .map(|_| bytes)
    });
    let err = thread::spawn(move || {
        let mut text = String::new();
        let _ = stderr.take(32_768).read_to_string(&mut text);
        text
    });
    let start = Instant::now();
    let result = loop {
        match child.try_wait() {
            Ok(Some(status)) => break Ok(status.success()),
            Ok(None) if !cancelled() && start.elapsed() < Duration::from_secs(timeout) => {
                thread::sleep(Duration::from_millis(8))
            }
            _ => {
                let _ = child.kill();
                let _ = child.wait();
                break Err(if cancelled() {
                    STOPPED
                } else {
                    "读取媒体超时，请检查文件或外置磁盘"
                });
            }
        }
    };
    let bytes = out
        .join()
        .map_err(|_| "读取媒体失败")?
        .map_err(|_| "媒体数据读取失败")?;
    let message = err.join().unwrap_or_default();
    if bytes.len() as u64 > max_bytes {
        return Err("媒体数据超出安全读取上限".into());
    }
    if !(result?) {
        return Err(if message.contains("Permission denied")
            || message.contains("Operation not permitted")
        {
            "文件访问被拒绝，请重新选择素材或检查目录权限"
        } else if message.contains("decod") {
            "当前解码器无法读取文件，请检查编码或转为 SDR H.264"
        } else {
            "媒体格式不支持、文件已损坏或无法解码"
        }
        .into());
    }
    Ok(bytes)
}

pub fn fingerprint(path: &Path) -> Fallible<(u64, f64, String)> {
    let mut file = File::open(path).map_err(|_| "素材丢失或无读取权限")?;
    let meta = file.metadata().map_err(|_| "无法读取素材信息")?;
    let size = meta.len();
    if !meta.is_file() || size == 0 {
        return Err("不是普通文件或文件为空".into());
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
        .map(|d| d.as_secs_f64())
        .unwrap_or_default();
    let mut digest = Sha256::new();
    digest.update(size.to_string().as_bytes());
    const BLOCK: u64 = 524288;
    let mut buffer = vec![0; if size <= 3 * BLOCK { size } else { BLOCK } as usize];
    let offsets = if size <= 3 * BLOCK {
        vec![0]
    } else {
        vec![0, (size - BLOCK) / 2, size - BLOCK]
    };
    for offset in offsets {
        file.seek(SeekFrom::Start(offset))
            .and_then(|_| file.read_exact(&mut buffer))
            .map_err(|_| "无法读取素材指纹")?;
        digest.update(&buffer);
    }
    Ok((size, mtime, format!("{:x}", digest.finalize())))
}
pub fn metadata(path: &Path) -> Fallible<Value> {
    metadata_with_cancel(path, None)
}

pub(crate) fn metadata_with_cancel(path: &Path, cancel: Option<&AtomicBool>) -> Fallible<Value> {
    let mut ff = command("ffprobe")?;
    ff.args([
        "-v",
        "error",
        "-show_streams",
        "-show_format",
        "-of",
        "json",
    ]);
    input(&mut ff, path);
    let data = capture_with_cancel(&mut ff, 4_194_304, 30, cancel)?;
    serde_json::from_slice(&data).map_err(|_| "无法解析媒体流".into())
}
pub fn decimal(v: &Value) -> f64 {
    v.as_f64()
        .or_else(|| v.as_str()?.parse().ok())
        .filter(|x| x.is_finite())
        .unwrap_or(0.)
}
pub fn fraction(v: &Value) -> f64 {
    match v.as_str().and_then(|s| s.split_once('/')) {
        Some((a, b)) => a.parse::<f64>().unwrap_or(0.) / b.parse::<f64>().unwrap_or(1.).max(1.),
        None => decimal(v),
    }
}
pub fn extension(path: &Path) -> String {
    path.extension()
        .and_then(OsStr::to_str)
        .unwrap_or("")
        .to_lowercase()
}
pub fn media_file(path: &Path) -> Fallible<PathBuf> {
    if !matches!(
        extension(path).as_str(),
        "mov"
            | "mp4"
            | "m4v"
            | "mkv"
            | "webm"
            | "avi"
            | "mpg"
            | "mpeg"
            | "ts"
            | "m2ts"
            | "wav"
            | "mp3"
            | "m4a"
            | "aac"
            | "aiff"
            | "aif"
            | "ogg"
            | "flac"
            | "caf"
            | "png"
            | "jpg"
            | "jpeg"
            | "bmp"
            | "tiff"
            | "webp"
            | "heic"
    ) {
        return Err("此文件扩展名不受支持".into());
    }
    let real = path
        .canonicalize()
        .map_err(|_| "素材不存在或未授予访问权限")?;
    if !real.is_file() {
        return Err("请选择一个媒体文件".into());
    }
    Ok(real)
}
fn thumbnail(path: &Path, time: f64, width: u32, alpha: bool) -> Fallible<String> {
    let mut ff = command("ffmpeg")?;
    ff.args([
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "2",
        "-filter_threads",
        "1",
    ]);
    if time > 0. {
        ff.args(["-ss", &format!("{time:.8}")]);
    }
    input(&mut ff, path);
    let filter = format!(
        "scale={width}:{}:force_original_aspect_ratio=decrease",
        width.max(180)
    );
    ff.args([
        "-map",
        "0:V:0",
        "-frames:v",
        "1",
        "-vf",
        &filter,
        "-threads:v",
        "1",
        "-f",
        "image2pipe",
    ]);
    if alpha {
        ff.args(["-c:v", "png", "-pix_fmt", "rgba"]);
    } else {
        ff.args(["-q:v", "3", "-c:v", "mjpeg"]);
    }
    ff.arg("pipe:1");
    let bytes = capture(&mut ff, 2_097_152, 30)?;
    if bytes.len() < 32 {
        return Err("未解码出视频画面".into());
    }
    Ok(format!(
        "data:image/{};base64,{}",
        if alpha { "png" } else { "jpeg" },
        STANDARD.encode(bytes)
    ))
}
fn image_rotation(path: &Path) -> Fallible<Option<i64>> {
    let mut ff = command("ffprobe")?;
    ff.args([
        "-v",
        "error",
        "-select_streams",
        "V:0",
        "-read_intervals",
        "%+#1",
        "-show_entries",
        "frame_side_data=rotation",
        "-of",
        "json",
    ]);
    input(&mut ff, path);
    let data = capture(&mut ff, 131_072, 20)?;
    let info: Value = serde_json::from_slice(&data).map_err(|_| "无法读取图片方向")?;
    Ok(info["frames"][0]["side_data_list"]
        .as_array()
        .and_then(|v| v.iter().find_map(|d| d["rotation"].as_i64())))
}
// Only successful, validated probe results are eligible for reuse during this
// process. Never cache a file handle or an allow-list decision. The file must
// still be readable, and its observed identity must be checked on every open.
#[derive(Clone, PartialEq, Eq)]
struct ProbeKey {
    path: PathBuf,
    fingerprint: String,
    modified: u64,
}
#[derive(Default)]
struct ProbeCache(VecDeque<(ProbeKey, Value)>);
impl ProbeCache {
    const CAPACITY: usize = 64;
    const MAX_THUMB: usize = 128 * 1024;
    fn get(&mut self, key: &ProbeKey) -> Option<Value> {
        let pos = self.0.iter().position(|(k, _)| k == key)?;
        let record = self.0.remove(pos)?;
        let value = record.1.clone();
        self.0.push_back(record);
        Some(value)
    }
    fn insert(&mut self, key: ProbeKey, result: &Value) {
        self.0.retain(|(k, _)| k.path != key.path);
        if key.modified == 0
            || result["thumbnail"]
                .as_str()
                .is_some_and(|s| s.len() > Self::MAX_THUMB)
        {
            return;
        }
        while self.0.len() >= Self::CAPACITY {
            self.0.pop_front();
        }
        self.0.push_back((key, result.clone()));
    }
}
static RECENT: Mutex<ProbeCache> = Mutex::new(ProbeCache(VecDeque::new()));

// The caller already checked the file fingerprint. A project saved by a
// browser or an older editor may lack its video matrix, so use the source.
pub fn video_matrix(path: &Path, modified: f64, digest: &str) -> Fallible<String> {
    let key = ProbeKey {
        path: path.to_path_buf(),
        modified: modified.to_bits(),
        fingerprint: digest.to_owned(),
    };
    if let Some(data) = RECENT.lock().ok().and_then(|mut cache| cache.get(&key)) {
        return Ok(data["matrix"].as_str().unwrap_or_default().to_owned());
    }
    let info = metadata(path)?;
    let video = info["streams"]
        .as_array()
        .and_then(|streams| {
            streams
                .iter()
                .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1)
        })
        .ok_or("找不到要导出的视频流")?;
    Ok(video["color_space"].as_str().unwrap_or_default().to_owned())
}

pub fn probe(path: &Path) -> Fallible<Value> {
    let path = media_file(path)?;
    let (size, modified, fingerprint) = fingerprint(&path)?;
    let key = ProbeKey {
        path: path.clone(),
        fingerprint: fingerprint.clone(),
        modified: modified.to_bits(),
    };
    if let Some(result) = RECENT.lock().ok().and_then(|mut cache| cache.get(&key)) {
        return Ok(result);
    }
    let meta = metadata(&path)?;
    let streams = meta["streams"].as_array().ok_or("找不到媒体流")?;
    let video = streams
        .iter()
        .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1);
    let audio = streams.iter().find(|s| s["codec_type"] == "audio");
    let stream = video.or(audio).ok_or("没有可用的音频或视频轨道")?;
    let image = matches!(
        extension(&path).as_str(),
        "png" | "jpg" | "jpeg" | "bmp" | "tiff" | "webp" | "heic"
    );
    if matches!(
        stream["color_transfer"].as_str(),
        Some("smpte2084" | "arib-std-b67")
    ) || matches!(stream["codec_tag_string"].as_str(), Some("dvh1" | "dvhe"))
    {
        return Err("检测到 HDR，目前仅支持 SDR，请先转换色彩空间".into());
    }
    let mut duration = decimal(&meta["format"]["duration"]);
    if duration <= 0. {
        duration = decimal(&stream["duration"]);
    }
    let mut width = stream["width"].as_u64().unwrap_or(0);
    let mut height = stream["height"].as_u64().unwrap_or(0);
    let rotation = stream["side_data_list"]
        .as_array()
        .and_then(|a| a.iter().find_map(|s| s["rotation"].as_i64()))
        .unwrap_or_else(|| decimal(&stream["tags"]["rotate"]) as i64);
    let rotation = if image && matches!(extension(&path).as_str(), "jpg" | "jpeg" | "tiff") {
        image_rotation(&path)?.unwrap_or(rotation)
    } else {
        rotation
    };
    if rotation.rem_euclid(180) == 90 {
        std::mem::swap(&mut width, &mut height);
    }
    let kind = if image {
        "image"
    } else if video.is_some() {
        "video"
    } else {
        "audio"
    };
    if image {
        duration = 5.;
    }
    if duration <= 0. || duration > 360000. {
        return Err("无有效时长或时长超过 100 小时".into());
    }
    let alpha = stream["pix_fmt"].as_str().is_some_and(|s| {
        s.contains("rgba")
            || s.contains("argb")
            || s.starts_with("yuva")
            || s == "bgra"
            || s == "pal8"
            || s.starts_with("gbrap")
            || s.starts_with("ya")
    });
    let preview = if video.is_some() {
        let time = if image { 0. } else { (duration * 0.3).min(0.5) };
        Some(thumbnail(&path, time, 320, alpha).or_else(|_| thumbnail(&path, 0., 320, alpha))?)
    } else {
        None
    };
    if audio.is_some() {
        let mut ff = command("ffmpeg")?;
        ff.args(["-v", "error", "-nostdin"]);
        input(&mut ff, &path);
        ff.args([
            "-map", "0:a:0", "-t", "0.12", "-ar", "48000", "-ac", "1", "-f", "s16le", "pipe:1",
        ]);
        if capture(&mut ff, 65536, 20)?.is_empty() {
            return Err("音频解码失败".into());
        }
    }
    let tb = stream["time_base"].as_str().unwrap_or("");
    let timescale = tb
        .split_once('/')
        .and_then(|x| x.1.parse::<u64>().ok())
        .unwrap_or(0);
    let fps = fraction(&stream["avg_frame_rate"]);
    let audio = audio.unwrap_or(&Value::Null);
    let result = json!({
        "uri":path,"name":path.file_name().unwrap_or_default().to_string_lossy(),"kind":kind,
        "duration":(duration*T as f64).round() as i64,"width":width,"height":height,
        "nominalFPS":if image {0.} else {fps},"timescale":timescale,"timeBase":tb,
        "codec":stream["codec_name"].as_str().unwrap_or("unknown"),"channels":audio["channels"].as_u64().unwrap_or(0),
        "sampleRate":decimal(&audio["sample_rate"]) as u64,"audioCodec":audio["codec_name"].as_str().unwrap_or(""),
        "bytes":size,"modified":modified,"fingerprint":fingerprint,"rotation":rotation,"thumbnail":preview,
        "matrix":stream["color_space"].as_str().unwrap_or(""),"fullRange":stream["color_range"]=="pc",
        "vfr": !image && fps>0. && (fps-fraction(&stream["r_frame_rate"])).abs()>0.01,
        "hasAlpha":alpha
    });
    if let Ok(mut cache) = RECENT.lock() {
        cache.insert(key, &result);
    }
    Ok(result)
}

#[tauri::command]
pub async fn probe_media(app: AppHandle, path: PathBuf) -> Fallible<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let result = probe(&path)?;
        let canonical = result["uri"].as_str().ok_or("找不到素材路径")?;
        app.asset_protocol_scope()
            .allow_file(canonical)
            .map_err(|_| "无法授权本地预览")?;
        Ok(result)
    })
    .await
    .map_err(|_| "媒体任务异常退出")?
}

#[tauri::command]
pub async fn capabilities() -> Fallible<Value> {
    tauri::async_runtime::spawn_blocking(move || {
        let mut versions=Vec::new();
        for name in ["ffmpeg","ffprobe"] {
            let mut cmd=command(name)?;
            let v=capture(cmd.arg("-version"),65536,10)?;
            versions.push(String::from_utf8_lossy(&v).lines().next().unwrap_or_default().split(" Copyright").next().unwrap_or_default().to_string());
        }
        let mut enc=command("ffmpeg")?;
        let list=String::from_utf8_lossy(&capture(enc.args(["-hide_banner","-encoders"]),1_048_576,10)?).to_string();
        Ok(json!({"ffmpeg":versions[0],"ffprobe":versions[1],"x264":list.contains("libx264 "),"vt":list.contains("h264_videotoolbox"),"aac":list.contains(" aac ")}))
    }).await.map_err(|_|"无法检测 FFmpeg")?
}

pub fn fixture_root(app: &AppHandle) -> Fallible<PathBuf> {
    let dir = app
        .path()
        .resource_dir()
        .map_err(|_| "找不到应用资源")?
        .join("fixtures");
    if dir.is_dir() {
        return Ok(dir);
    }
    #[cfg(debug_assertions)]
    {
        Ok(Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures"))
    }
    #[cfg(not(debug_assertions))]
    {
        Err("应用缺少示例资源".into())
    }
}
#[tauri::command]
pub fn sample_paths(app: AppHandle) -> Fallible<Vec<PathBuf>> {
    let dir = fixture_root(&app)?;
    Ok(["A.mp4", "B.mp4"]
        .into_iter()
        .map(|f| dir.join(f))
        .collect())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[cfg(all(debug_assertions, target_os = "macos"))]
    #[test]
    fn debug_media_requires_current_build_and_architecture() {
        let hash = Sha256::digest(include_bytes!("../../scripts/build-media.sh"));
        let stamp = format!("7.1.6 rev arm64 13.0 {hash:x}\n");
        assert!(current_media_stamp(&stamp, "arm64"));
        assert!(!current_media_stamp(&stamp, "x86_64"));
        assert!(!current_media_stamp("7.1.6 rev arm64 13.0 old", "arm64"));
        assert!(!current_media_stamp("7.1.6 rev arm64", "arm64"));
    }
    #[test]
    fn stop_a_blocked_probe_before_its_timeout() {
        // The writer stays open without a header, as on a stalled input.
        // No file, shell or external service is involved.
        let mut probe = command("ffprobe").unwrap();
        probe
            .args(["-v", "error", "-f", "mov", "-i", "pipe:0"])
            .stdin(Stdio::piped());
        let cancel = AtomicBool::new(false);
        let start = Instant::now();
        let result = thread::scope(|scope| {
            scope.spawn(|| {
                thread::sleep(Duration::from_millis(120));
                cancel.store(true, Ordering::SeqCst);
            });
            capture_with_cancel(&mut probe, 4096, 3, Some(&cancel))
        });
        eprintln!("cancelled probe in {} ms", start.elapsed().as_millis());
        assert_eq!(result.unwrap_err(), "已取消读取媒体");
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn probe_reuse_requires_same_path_fingerprint_and_timestamp() {
        let mut recent = ProbeCache::default();
        let key = ProbeKey {
            path: "A.mp4".into(),
            fingerprint: "hash-a".into(),
            modified: 1,
        };
        let value = json!({"thumbnail":"png"});
        recent.insert(key.clone(), &value);
        assert_eq!(recent.get(&key), Some(value.clone()));
        assert!(recent
            .get(&ProbeKey {
                path: "B.mp4".into(),
                ..key.clone()
            })
            .is_none());
        assert!(recent
            .get(&ProbeKey {
                modified: 2,
                ..key.clone()
            })
            .is_none());
        let other = ProbeKey {
            fingerprint: "hash-b".into(),
            ..key.clone()
        };
        assert!(recent.get(&other).is_none());
        recent.insert(other.clone(), &value);
        assert!(recent.get(&key).is_none());
        recent.insert(
            key.clone(),
            &json!({"thumbnail":"x".repeat(ProbeCache::MAX_THUMB+1)}),
        );
        assert!(recent.get(&key).is_none());
        for i in 0..=ProbeCache::CAPACITY {
            recent.insert(
                ProbeKey {
                    path: format!("{i}.mp4").into(),
                    ..key.clone()
                },
                &value,
            );
        }
        assert_eq!(recent.0.len(), ProbeCache::CAPACITY);
        assert!(recent
            .get(&ProbeKey {
                path: "0.mp4".into(),
                ..key
            })
            .is_none());
    }

    #[test]
    fn real_streams_and_middle_frames() {
        for name in ["A.mp4", "B.mp4"] {
            let path = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../fixtures")
                .join(name);
            let info = probe(&path).unwrap();
            assert_eq!(info["duration"], 6 * T);
            assert_eq!(info["timeBase"], "1/15360");
            assert_eq!(info["nominalFPS"], 30.);
            assert_eq!(info["width"], 640);
            assert_eq!(info["height"], 360);
            assert_eq!(info["sampleRate"], 48000);
            assert_eq!(info["channels"], 1);
            assert_eq!(info["codec"], "h264");
            for frame in [89, 90, 92] {
                let mut cmd = command("ffmpeg").unwrap();
                cmd.args([
                    "-loglevel",
                    "error",
                    "-ss",
                    &format!("{:.9}", frame as f64 / 30.),
                ]);
                input(&mut cmd, &path);
                let data = capture(
                    cmd.args([
                        "-frames:v",
                        "1",
                        "-vf",
                        "scale=1:1:flags=area",
                        "-pix_fmt",
                        "rgb24",
                        "-f",
                        "rawvideo",
                        "pipe:1",
                    ]),
                    12,
                    10,
                )
                .unwrap();
                assert_eq!(data.len(), 3);
                assert_eq!(data.iter().all(|x| *x > 235), frame == 90);
            }
        }
    }
}
