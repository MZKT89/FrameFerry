//! Local H.264 preview copies. Only files with a matching receipt, UUID, size,
//! and content fingerprint can be evicted. Originals are never cache paths.
use crate::{
    color::{normalize_video, SDR_ARGS},
    engine::{command, decimal, fingerprint, input, media_file, metadata, Fallible, T},
    export::{run_progress, Progress, Temp, CANCELLED},
    projects::{atomic_write, storage},
};
use serde::{Deserialize, Serialize};
use std::{
    fs,
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::{ipc::Channel, AppHandle, Manager, State};
use uuid::Uuid;

static CACHE: Mutex<()> = Mutex::new(());
const MIB: u64 = 1024 * 1024;
const EDITION: u32 = 1;

#[derive(Default)]
pub struct Proxies(Mutex<Option<(String, Arc<AtomicBool>)>>);
impl Proxies {
    pub fn cancel(&self, key: Option<&str>) {
        if let Ok(guard) = self.0.lock() {
            if let Some((id, stop)) = &*guard {
                if key.is_none() || key == Some(id.as_str()) {
                    stop.store(true, Ordering::SeqCst);
                }
            }
        }
    }
}
fn folder(app: &AppHandle) -> Fallible<PathBuf> {
    let root = storage(app)?.join("preview-v1");
    if root.is_symlink() {
        return Err("代理目录异常，请检查应用数据目录".into());
    }
    fs::create_dir_all(&root).map_err(|_| "无法创建代理目录")?;
    Ok(root)
}
#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    edition: u32,
    token: String,
    asset: String,
    edge: u32,
    width: u32,
    height: u32,
    bytes: u64,
    hash: String,
    access: u64,
    // Older caches used the same edition before every proxy was normalized
    // to limited-range BT.709. Missing metadata requires a one-time probe.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sdr709: Option<bool>,
}
fn compatible(stream: &serde_json::Value) -> bool {
    stream["codec_name"] == "h264"
        && stream["color_space"] == "bt709"
        && stream["color_range"] == "tv"
        && stream["color_primaries"] == "bt709"
        && stream["color_transfer"] == "bt709"
}
#[derive(Serialize)]
pub struct Preview {
    path: PathBuf,
    #[serde(flatten)]
    receipt: Receipt,
}
impl Receipt {
    fn path(&self, root: &Path) -> PathBuf {
        root.join(format!("{}.mp4", self.token))
    }
    fn info(&self, root: &Path) -> PathBuf {
        root.join(format!("{}.ffcache", self.token))
    }
    fn save(&self, root: &Path) -> Fallible<()> {
        let data = serde_json::to_vec(self).map_err(|_| "代理索引生成失败")?;
        atomic_write(&self.info(root), &data)
    }
    fn valid(&self, root: &Path) -> bool {
        let path = self.path(root);
        !path.is_symlink()
            && fingerprint(&path).is_ok_and(|(size, _, key)| size == self.bytes && key == self.hash)
    }
    fn activate(&mut self, root: &Path) -> Fallible<()> {
        let mut changed = false;
        if self.sdr709.is_none() {
            if let Ok(info) = metadata(&self.path(root)) {
                self.sdr709 = Some(compatible(&info["streams"][0]));
                changed = true;
            }
        }
        if self.sdr709 == Some(true) && now().saturating_sub(self.access) > 60000 {
            self.access = now();
            changed = true;
        }
        if changed {
            self.save(root)?;
        }
        Ok(())
    }
    fn remove(&self, root: &Path) -> Fallible<()> {
        if !self.valid(root) {
            return Err("代理已被外部修改，已跳过清理".into());
        }
        fs::remove_file(self.path(root)).map_err(|_| "代理正在使用或无权清理")?;
        fs::remove_file(self.info(root)).map_err(|_| "无法移除缓存索引".into())
    }
}
fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}
fn records(root: &Path) -> Fallible<Vec<Receipt>> {
    let mut entries = Vec::new();
    for entry in fs::read_dir(root)
        .map_err(|_| "无法打开代理目录")?
        .flatten()
    {
        let item = entry.path();
        if item.extension().and_then(|s| s.to_str()) != Some("ffcache")
            || item.is_symlink()
            || !item.metadata().is_ok_and(|m| m.is_file() && m.len() < 2048)
        {
            continue;
        }
        let Ok(bytes) = fs::read(&item) else { continue };
        let Ok(receipt) = serde_json::from_slice::<Receipt>(&bytes) else {
            continue;
        };
        if receipt.edition != EDITION
            || Uuid::parse_str(&receipt.token).is_err()
            || receipt.info(root) != item
        {
            continue;
        }
        if !receipt.path(root).exists() && !receipt.path(root).is_symlink() {
            // Receipts for proxies removed outside the app have no corresponding preview.
            continue;
        }
        if receipt.valid(root) {
            entries.push(receipt)
        }
    }
    entries.sort_by_key(|r| r.access);
    Ok(entries)
}
fn trim(root: &Path, mut entries: Vec<Receipt>, limit: u64) -> Fallible<Vec<Receipt>> {
    let mut bytes = entries.iter().map(|r| r.bytes).sum::<u64>();
    let mut count = 0;
    for record in &entries {
        if bytes <= limit {
            break;
        }
        record.remove(root)?;
        count += 1;
        bytes -= record.bytes;
    }
    entries.drain(..count);
    Ok(entries)
}
fn authorize(app: &AppHandle, folder: &Path, r: Receipt) -> Fallible<Preview> {
    let path = r.path(folder);
    // Keep stale entries in the budget and cleanup catalog, but never pass
    // an unverified color interpretation to the preview decoder.
    if r.sdr709 == Some(true) {
        app.asset_protocol_scope()
            .allow_file(&path)
            .map_err(|_| "代理文件无法授权")?;
    }
    Ok(Preview { path, receipt: r })
}
#[tauri::command]
pub async fn preview_catalog(
    app: AppHandle,
    limit: Option<u64>,
    active: Vec<String>,
) -> Fallible<Vec<Preview>> {
    let root = folder(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        let _lock = CACHE.lock().map_err(|_| "代理索引繁忙")?;
        let mut entries = records(&root)?;
        for r in &mut entries {
            if active.contains(&r.asset) && limit != Some(0) {
                r.activate(&root)?;
            }
        }
        if let Some(bytes) = limit {
            entries.sort_by_key(|r| r.access);
            entries = trim(&root, entries, bytes)?;
        }
        entries
            .into_iter()
            .map(|r| authorize(&app, &root, r))
            .collect()
    })
    .await
    .map_err(|_| "读取代理索引失败")?
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Request {
    path: PathBuf,
    asset: String,
    edge: u32,
    limit: u64,
}
fn render(
    root: &Path,
    request: Request,
    stop: &AtomicBool,
    progress: impl Fn(Progress),
) -> Fallible<Receipt> {
    let Request {
        path,
        asset,
        edge,
        limit,
    } = request;
    if ![360, 540, 720].contains(&edge) || !(64 * MIB..=65536 * MIB).contains(&limit) {
        return Err("请检查代理尺寸与预算".into());
    }
    let path = media_file(&path)?;
    if fingerprint(&path)?.2 != asset {
        return Err("原片已变化，请先重新链接".into());
    }
    let info = metadata(&path)?;
    let v = info["streams"]
        .as_array()
        .and_then(|list| {
            list.iter()
                .find(|s| s["codec_type"] == "video" && s["disposition"]["attached_pic"] != 1)
        })
        .ok_or("没有可代理的画面")?;
    let mut duration = decimal(&v["duration"]);
    if duration <= 0. {
        duration = decimal(&info["format"]["duration"])
    }
    if duration <= 0. || duration > 360000. {
        return Err("无法确定原片时长".into());
    }
    let total = (duration * T as f64).round() as i64;
    let maxrate = match edge {
        360 => 2400,
        540 => 3600,
        _ => 5400,
    };
    let estimate = (duration * maxrate as f64 * 125.) as u64 + 8 * MIB;
    if fs2::available_space(root).map_err(|_| "无法检查代理空间")? < estimate.min(limit) + 64 * MIB
    {
        return Err("磁盘剩余空间不足，请清理缓存后重试".into());
    }
    let temp = Temp::create(&root.join("preview"), "mp4")?;
    let mut ff = command("ffmpeg")?;
    ff.args([
        "-nostdin",
        "-hide_banner",
        "-loglevel",
        "error",
        "-nostats",
        "-progress",
        "pipe:1",
        "-y",
        "-threads",
        "3",
    ]);
    input(&mut ff, &path);
    let normalize = normalize_video(v["color_space"].as_str().unwrap_or_default());
    let filter=format!("scale=w='max(2,trunc(iw*min(1,min({edge}/min(iw,ih),1920/max(iw,ih)))/2)*2)':h='max(2,trunc(ih*min(1,min({edge}/min(iw,ih),1920/max(iw,ih)))/2)*2)':flags=bilinear:out_range=tv,setsar=1,format=yuv420p,{normalize}");
    ff.args([
        "-an",
        "-sn",
        "-map",
        "0:V:0",
        "-map_metadata",
        "-1",
        "-map_chapters",
        "-1",
        "-filter_threads",
        "2",
        "-vf",
        &filter,
        "-fps_mode",
        "passthrough",
        "-enc_time_base",
        "1:240000",
        "-video_track_timescale",
        "240000",
    ])
    .args(SDR_ARGS)
    .args([
        "-c:v",
        "libx264",
        "-preset",
        "veryfast",
        "-threads",
        "4",
        "-crf",
        "19",
        "-maxrate",
        &format!("{maxrate}k"),
        "-bufsize",
        &format!("{}k", maxrate * 2),
        "-bf",
        "0",
        "-g",
        "10",
        "-sc_threshold",
        "0",
        "-fs",
        &limit.to_string(),
        "-movflags",
        "+faststart",
        "-f",
        "mp4",
    ])
    .arg(&temp.0);
    progress(Progress {
        phase: "check".into(),
        done: 0,
        total,
    });
    run_progress(&mut ff, stop, total, &progress, None)?;
    let (bytes, _, hash) = fingerprint(&temp.0)?;
    if bytes >= limit {
        return Err("单个代理超出缓存预算，请调大预算或选择更小尺寸".into());
    }
    let check = metadata(&temp.0)?;
    let stream = &check["streams"][0];
    let width = stream["width"].as_u64().unwrap_or_default() as u32;
    let height = stream["height"].as_u64().unwrap_or_default() as u32;
    if stream["codec_name"] != "h264"
        || width == 0
        || height == 0
        || (decimal(&stream["duration"]) - duration).abs() > 0.2
        || (v["nb_frames"].is_string() && v["nb_frames"] != stream["nb_frames"])
    {
        return Err("代理的帧数或时间戳不完整，已保留原片预览".into());
    }
    if !compatible(stream) {
        return Err("代理色彩标记不完整，已保留原片预览".into());
    }
    if stop.load(Ordering::SeqCst) {
        return Err(CANCELLED.into());
    }
    if fingerprint(&path)?.2 != asset {
        return Err("原片在生成代理时发生变化，请重新链接".into());
    }
    let receipt = Receipt {
        edition: EDITION,
        sdr709: Some(true),
        token: Uuid::new_v4().to_string(),
        asset,
        edge,
        width,
        height,
        bytes,
        hash,
        access: now(),
    };
    let _lock = CACHE.lock().map_err(|_| "代理索引繁忙")?;
    let existing = records(root)?;
    let target = receipt.path(root);
    fs::hard_link(&temp.0, &target).map_err(|_| "无法完成代理写入")?;
    if let Err(e) = receipt.save(root) {
        let _ = fs::remove_file(&target);
        return Err(e);
    }
    let mut keep = Vec::new();
    for old in existing {
        if old.asset == receipt.asset && old.edge == edge {
            old.remove(root)?
        } else {
            keep.push(old)
        }
    }
    trim(root, keep, limit - bytes)?;
    progress(Progress {
        phase: "verify".into(),
        done: total,
        total,
    });
    Ok(receipt)
}
#[tauri::command]
pub async fn build_preview(
    app: AppHandle,
    jobs: State<'_, Proxies>,
    job_id: String,
    request: Request,
    progress: Channel<Progress>,
) -> Fallible<Preview> {
    if !app.asset_protocol_scope().is_allowed(&request.path) {
        return Err("原片未授权或已离线".into());
    }
    let root = folder(&app)?;
    let cancel = Arc::new(AtomicBool::new(false));
    {
        let mut guard = jobs.0.lock().map_err(|_| "代理队列不可用")?;
        if guard.is_some() {
            return Err("已有代理正在生成，请稍后再试".into());
        }
        *guard = Some((job_id, cancel.clone()));
    }
    let task_root = root.clone();
    let outcome = tauri::async_runtime::spawn_blocking(move || {
        let _slot = crate::schedule::MEDIA.background(Some(&cancel))?;
        render(&task_root, request, &cancel, |s| {
            let _ = progress.send(s);
        })
    })
    .await;
    if let Ok(mut guard) = jobs.0.lock() {
        guard.take();
    }
    authorize(&app, &root, outcome.map_err(|_| "代理任务异常结束")??)
}
#[tauri::command]
pub fn cancel_preview(jobs: State<'_, Proxies>, job_id: String) {
    jobs.cancel(Some(&job_id))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn proxy_metadata_budget_and_cleanup() {
        let current = Path::new(env!("CARGO_MANIFEST_DIR"));
        let path = current.join("../fixtures/A.mp4").canonicalize().unwrap();
        let dir = current
            .join("../.build/test")
            .join(Uuid::new_v4().to_string());
        fs::create_dir_all(&dir).unwrap();
        let request = |edge| Request {
            path: path.clone(),
            asset: fingerprint(&path).unwrap().2,
            edge,
            limit: 256 * MIB,
        };
        let mut reports = Vec::new();
        let seen = Mutex::new(&mut reports);
        let first = render(&dir, request(360), &AtomicBool::new(false), |p| {
            seen.lock().unwrap().push(p.phase)
        })
        .unwrap();
        assert_eq!((first.width, first.height), (640, 360));
        assert_eq!(first.sdr709, Some(true));
        // Reopen a receipt written before the color contract was recorded.
        // A properly tagged existing proxy must not be regenerated.
        let mut legacy = first.clone();
        legacy.sdr709 = None;
        legacy.save(&dir).unwrap();
        let mut existing = records(&dir).unwrap().pop().unwrap();
        assert_eq!(existing.sdr709, None);
        existing.activate(&dir).unwrap();
        assert_eq!(existing.sdr709, Some(true));
        assert_eq!(records(&dir).unwrap()[0].sdr709, Some(true));
        assert!(first.valid(&dir));
        // A legacy untagged copy remains accounted for, but is unusable
        // for display. Never change or remove the input while checking it.
        legacy.token = Uuid::new_v4().to_string();
        fs::copy(&path, legacy.path(&dir)).unwrap();
        (legacy.bytes, _, legacy.hash) = fingerprint(&legacy.path(&dir)).unwrap();
        legacy.save(&dir).unwrap();
        legacy.activate(&dir).unwrap();
        assert_eq!(legacy.sdr709, Some(false));
        assert!(legacy.valid(&dir));
        assert!(records(&dir)
            .unwrap()
            .iter()
            .any(|r| r.sdr709 == Some(false)));
        legacy.remove(&dir).unwrap();
        assert_eq!(fingerprint(&path).unwrap().2, first.asset);
        assert!(reports.iter().any(|s| s == "verify"));
        assert_eq!(
            metadata(&first.path(&dir)).unwrap()["streams"][0]["nb_frames"],
            "180"
        );
        let second = render(&dir, request(540), &AtomicBool::new(false), |_| {}).unwrap();
        assert_eq!(records(&dir).unwrap().len(), 2);
        let left = trim(&dir, records(&dir).unwrap(), second.bytes).unwrap();
        assert_eq!(left.len(), 1);
        assert!(!first.path(&dir).exists());
        let changed = second.path(&dir);
        fs::write(&changed, b"externally changed").unwrap();
        let unknown = dir.join("other.mp4");
        fs::write(&unknown, b"unregistered file").unwrap();
        assert!(second.remove(&dir).is_err());
        assert!(trim(&dir, records(&dir).unwrap(), 0).unwrap().is_empty());
        assert_eq!(fs::read(&changed).unwrap(), b"externally changed");
        assert_eq!(fs::read(&unknown).unwrap(), b"unregistered file");
        assert!(render(&dir, request(720), &AtomicBool::new(true), |_| {}).is_err());
        fs::remove_dir_all(&dir).unwrap();
    }
}
