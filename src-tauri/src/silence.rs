//! Non-destructive rough cut analysis. Decode only the requested source range.
//! One byte per 10 ms leaves this process, irrespective of the channel count.
use crate::{
    engine::{
        capture_with_cancel, command, fingerprint, input, media_file, metadata_with_cancel,
        Fallible, T,
    },
    schedule::MEDIA,
};
use std::{
    path::{Path, PathBuf},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
};
use tauri::{
    ipc::{Channel, Response},
    AppHandle, Manager, State,
};

const BIN: i64 = T / 100;
const MAX_CHANNELS: usize = 16;
const MISSING: u8 = 255;
const CHANGED: &str = "原片已发生变化，请重新链接并分析";
const STOPPED: &str = "已取消静音分析";

#[derive(serde::Deserialize)]
pub struct Request {
    path: PathBuf,
    key: String,
    revision: String,
    start: i64,
    duration: i64,
}

fn revision(path: &Path, key: &str) -> Fallible<String> {
    let (_, time, digest) = fingerprint(&media_file(path)?)?;
    if digest != key {
        return Err(CHANGED.into());
    }
    Ok(time.to_bits().to_string())
}

#[tauri::command]
pub async fn check_audio_source(app: AppHandle, path: PathBuf, key: String) -> Fallible<String> {
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("原片未授权或已离线".into());
    }
    tauri::async_runtime::spawn_blocking(move || revision(&path, &key))
        .await
        .map_err(|_| "无法核对原片")?
}

fn check(stop: &AtomicBool) -> Fallible<()> {
    if stop.load(Ordering::Acquire) {
        Err(STOPPED.into())
    } else {
        Ok(())
    }
}

// Preserve opposite-phase and single-sided speech. Round the loudest RMS up
// to the next half dB. A missing sample must never authorize removal.
fn level(pcm: &[u8], channels: usize) -> u8 {
    let mut power = [0u64; MAX_CHANNELS];
    for frame in pcm.chunks_exact(2 * channels) {
        for (sum, pair) in power.iter_mut().zip(frame.as_chunks::<2>().0) {
            let x = i16::from_le_bytes(*pair) as i64;
            *sum += (x * x) as u64;
        }
    }
    let peak = *power.iter().max().unwrap();
    if peak == 0 {
        return 0;
    }
    let count = pcm.len() / (2 * channels);
    let mean = peak as f64 / (count as f64 * 32768.0 * 32768.0);
    (240.0 + 20.0 * mean.log10()).ceil().clamp(1., 240.) as u8
}

fn read(
    path: &Path,
    start: i64,
    span: i64,
    channels: usize,
    stop: &AtomicBool,
) -> Fallible<Vec<u8>> {
    let count = ((span + 4) / 5) as usize;
    let mut ff = command("ffmpeg")?;
    ff.args([
        "-nostdin",
        "-v",
        "error",
        "-xerror",
        "-threads",
        "1",
        "-ss",
        &format!("{:.9}", start as f64 / T as f64),
        "-t",
        &format!("{:.9}", span as f64 / T as f64 + 0.125),
    ]);
    input(&mut ff, path);
    ff.args([
        "-vn",
        "-sn",
        "-map",
        "0:a:0",
        "-filter_threads",
        "1",
        "-af",
        &format!("aresample=48000:async=1:first_pts=0,atrim=end_sample={count}"),
        "-c:a",
        "pcm_s16le",
        "-f",
        "s16le",
        "pipe:1",
    ]);
    let frame = channels * 2;
    let pcm = capture_with_cancel(&mut ff, (frame * count) as u64, 60, Some(stop))?;
    if !pcm.len().is_multiple_of(frame) {
        return Err("音频数据不完整，请检查原片".into());
    }
    let mut levels = Vec::with_capacity(count.div_ceil(480));
    for offset in (0..count).step_by(480) {
        check(stop)?;
        let block = pcm.get(offset * frame..(offset + 480).min(count) * frame);
        levels.push(block.map_or(MISSING, |b| level(b, channels)));
    }
    Ok(levels)
}

fn scan(request: Request, stop: &AtomicBool, progress: impl Fn(i64)) -> Fallible<Vec<u8>> {
    let Request {
        path,
        key,
        revision: expected,
        start,
        duration,
    } = request;
    let limit = 360000 * T;
    if !(0..limit).contains(&start) || !(1..=limit - start).contains(&duration) {
        return Err("静音分析区间超出范围".into());
    }
    let path = media_file(&path)?;
    progress(0);
    let channels = {
        let _permit = MEDIA.background(Some(stop))?;
        if revision(&path, &key)? != expected {
            return Err(CHANGED.into());
        }
        let info = metadata_with_cancel(&path, Some(stop))?;
        info["streams"]
            .as_array()
            .and_then(|streams| streams.iter().find(|v| v["codec_type"] == "audio"))
            .and_then(|a| a["channels"].as_u64())
            .unwrap_or(0) as usize
    };
    if channels == 0 {
        return Err("原片没有可读取的音轨".into());
    }
    if channels > MAX_CHANNELS {
        return Err("暂不支持超过 16 个声道的素材".into());
    }
    // At most 3.84 MB of decoded PCM per window. Let queued jobs take a
    // turn between windows and discard the samples immediately afterwards.
    let window = (40 / channels as i64).min(20) * T;
    let mut out = Vec::with_capacity(((duration + BIN - 1) / BIN) as usize);
    let mut done = 0;
    while done < duration {
        let span = (duration - done).min(window);
        let bytes = {
            let _permit = MEDIA.background(Some(stop))?;
            read(&path, start + done, span, channels, stop)?
        };
        out.extend(bytes);
        done += span;
        progress(done);
    }
    check(stop)?;
    if revision(&path, &key)? != expected {
        return Err(CHANGED.into());
    }
    if out.iter().all(|&v| v == MISSING) {
        return Err("所选区间没有可分析的音频采样".into());
    }
    Ok(out)
}

#[derive(Default)]
pub struct Scans(Mutex<Option<(String, Arc<AtomicBool>)>>);
impl Scans {
    fn begin(&self, id: String) -> Fallible<Arc<AtomicBool>> {
        let flag = Arc::new(AtomicBool::new(false));
        let mut active = self.0.lock().map_err(|_| "分析队列不可用")?;
        if let Some((_, previous)) = active.replace((id, flag.clone())) {
            previous.store(true, Ordering::Release);
        }
        Ok(flag)
    }
    fn finish(&self, flag: &Arc<AtomicBool>) {
        if let Ok(mut active) = self.0.lock() {
            if active
                .as_ref()
                .is_some_and(|(_, current)| Arc::ptr_eq(current, flag))
            {
                active.take();
            }
        }
    }
    pub fn cancel(&self, id: Option<&str>) {
        if let Ok(active) = self.0.lock() {
            if let Some((key, flag)) = &*active {
                if id.is_none_or(|id| id == key) {
                    flag.store(true, Ordering::Release);
                }
            }
        }
    }
}

#[tauri::command]
pub async fn scan_silence(
    app: AppHandle,
    scans: State<'_, Scans>,
    job: String,
    request: Request,
    progress: Channel<i64>,
) -> Fallible<Response> {
    if job.is_empty() || job.len() > 128 || !app.asset_protocol_scope().is_allowed(&request.path) {
        return Err("原片未授权或已离线".into());
    }
    let flag = scans.begin(job)?;
    let stop = flag.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        scan(request, &stop, |n| {
            if progress.send(n).is_err() {
                stop.store(true, Ordering::Release);
            }
        })
    })
    .await;
    scans.finish(&flag);
    check(&flag)?;
    result.map_err(|_| "静音分析中断")?.map(Response::new)
}

#[tauri::command]
pub fn cancel_silence(scans: State<'_, Scans>, job: String) {
    scans.cancel(Some(&job));
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::export::Temp;
    use std::cell::RefCell;

    fn source() -> PathBuf {
        Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/A.mp4")
    }
    fn request(path: &Path, start: i64, duration: i64) -> Request {
        let key = fingerprint(path).unwrap().2;
        Request {
            path: path.into(),
            revision: revision(path, &key).unwrap(),
            key,
            start,
            duration,
        }
    }
    fn fixture(ext: &str, args: &[&str]) -> Temp {
        let temp = Temp::create(&std::env::current_exe().unwrap(), ext).unwrap();
        let result = command("ffmpeg")
            .unwrap()
            .args(["-v", "error", "-nostdin", "-y"])
            .args(args)
            .arg(&temp.0)
            .output()
            .unwrap();
        assert!(
            result.status.success(),
            "{}",
            String::from_utf8_lossy(&result.stderr)
        );
        temp
    }

    #[test]
    fn measured_original_has_six_cues_and_an_exact_subrange() {
        let flag = AtomicBool::new(false);
        let bytes = scan(request(&source(), 0, 6 * T), &flag, |_| {}).unwrap();
        assert_eq!(bytes.len(), 600);
        for sec in bytes.as_chunks::<100>().0 {
            assert!(sec[..10].iter().any(|&v| v > 175 && v < MISSING));
            assert!(sec[30..90].iter().all(|&v| v < 135));
        }
        let bytes = scan(request(&source(), T / 2, T / 2 + T / 10), &flag, |_| {}).unwrap();
        assert_eq!(bytes.len(), 60);
        assert!(bytes[..40].iter().all(|&v| v < 135));
        assert!(bytes[50..].iter().any(|&v| v > 175 && v < MISSING));
    }
    #[test]
    fn preserve_anti_phase_and_single_sided_voice_across_chunks() {
        // Use a source filter directly. The bundled FFmpeg has no lavfi input device.
        let signal = concat!(
            r"aevalsrc=if(lt(t\,1)\,0.25*sin(6283*t)\,0)|",
            r"if(lt(t\,1)\,-0.25*sin(6283*t)\,if(gte(t\,19.9)\,0.125*sin(6283*t)\,0))",
            ":s=48000:d=20.37"
        );
        let file = fixture("wav", &["-filter_complex", signal, "-c:a", "pcm_s16le"]);
        let progress = RefCell::new(vec![]);
        let bytes = scan(
            request(&file.0, 0, 2037 * BIN),
            &AtomicBool::new(false),
            |n| progress.borrow_mut().push(n),
        )
        .unwrap();
        assert_eq!(progress.into_inner(), [0, 20 * T, 2037 * BIN]);
        assert_eq!(bytes.len(), 2037);
        assert!(bytes[..100].iter().all(|v| (209..=211).contains(v)));
        assert!(bytes[101..1989].iter().all(|&v| v == 0));
        assert!(bytes[1991..].iter().all(|v| (197..=199).contains(v)));
        let tail = scan(
            request(&file.0, 2030 * BIN, 20 * BIN),
            &AtomicBool::new(false),
            |_| {},
        )
        .unwrap();
        assert_eq!(tail.len(), 20);
        assert!(tail[7..].iter().all(|&v| v == MISSING));
    }
    #[test]
    fn distinguish_quiet_media_missing_audio_and_a_replaced_file() {
        let stop = AtomicBool::new(false);
        let file = fixture("wav", &["-filter_complex", "anullsrc=cl=mono:r=44100:d=1"]);
        let bytes = scan(request(&file.0, 0, T), &stop, |_| {}).unwrap();
        assert_eq!(bytes, vec![0; 100]);
        let silent_video = fixture(
            "mp4",
            &["-i", source().to_str().unwrap(), "-an", "-c:v", "copy"],
        );
        let error = scan(request(&silent_video.0, 0, T), &stop, |_| {}).unwrap_err();
        assert!(error.contains("音轨"));
        let mut req = request(&file.0, 0, T);
        req.key.push('x');
        assert_eq!(scan(req, &stop, |_| {}).unwrap_err(), CHANGED);
        let req = request(&file.0, 0, T);
        let error = scan(req, &stop, |n| {
            if n > 0 {
                std::fs::write(&file.0, b"changed").unwrap();
            }
        })
        .unwrap_err();
        assert_eq!(error, CHANGED);
        assert!(scan(request(&source(), i64::MAX, 1), &stop, |_| {}).is_err());
    }
    #[test]
    fn cancellation_cannot_retire_a_new_scan() {
        let jobs = Scans::default();
        let first = jobs.begin("one".into()).unwrap();
        let next = jobs.begin("two".into()).unwrap();
        jobs.cancel(Some("one"));
        jobs.finish(&first);
        assert!(first.load(Ordering::Acquire));
        assert!(!next.load(Ordering::Acquire));
        let result = scan(request(&source(), 0, T), &next, |n| {
            if n > 0 {
                jobs.cancel(Some("two"));
            }
        });
        assert_eq!(result.unwrap_err(), STOPPED);
        jobs.finish(&next);
        assert!(jobs.0.lock().unwrap().is_none());
    }
}
