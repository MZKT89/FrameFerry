//! Bounded background reads. Peaks are positive/negative extrema over 160 stereo
//! samples at 48 kHz. The timeline only requests chunks intersecting its viewport.
use crate::engine::{capture, command, fingerprint, input, media_file, Fallible};
use std::{
    path::{Path, PathBuf},
    sync::{Condvar, Mutex},
};
use tauri::{ipc::Response, AppHandle, Manager};

static ACTIVE: Mutex<usize> = Mutex::new(0);
static FREE: Condvar = Condvar::new();
struct Slot;
impl Slot {
    fn acquire() -> Fallible<Self> {
        let mut n = ACTIVE.lock().map_err(|_| "分析队列不可用")?;
        while *n >= 2 {
            n = FREE.wait(n).map_err(|_| "分析队列错误")?;
        }
        *n += 1;
        Ok(Self)
    }
}
impl Drop for Slot {
    fn drop(&mut self) {
        if let Ok(mut n) = ACTIVE.lock() {
            *n -= 1;
            FREE.notify_one();
        }
    }
}
fn peaks(path: &Path, part: u32) -> Fallible<Vec<u8>> {
    let mut ff = command("ffmpeg")?;
    ff.args([
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "1",
        "-ss",
        &(part * 30).to_string(),
    ]);
    input(&mut ff, path);
    ff.args([
        "-map", "0:a:0", "-vn", "-t", "30", "-ar", "48000", "-ac", "2", "-f", "s16le", "pipe:1",
    ]);
    let pcm = capture(&mut ff, 30 * 48000 * 4 + 4096, 60)?;
    let mut bytes = Vec::with_capacity(18000);
    for span in pcm.chunks(160 * 4) {
        let (mut hi, mut lo) = (0i32, 0i32);
        for w in span.as_chunks::<2>().0 {
            let s = i16::from_le_bytes(*w) as i32;
            hi = hi.max(s);
            lo = lo.min(s);
        }
        bytes.extend([(hi / 128) as u8, ((-lo / 128).min(255)) as u8]);
    }
    Ok(bytes)
}
fn strip(path: &Path, part: u32) -> Fallible<Vec<u8>> {
    let mut ff = command("ffmpeg")?;
    ff.args([
        "-v",
        "error",
        "-nostdin",
        "-threads",
        "2",
        "-ss",
        &(part * 12).to_string(),
        "-t",
        "12",
    ]);
    input(&mut ff, path);
    // One 24-frame horizontal atlas every 12 seconds. Padding is only used for
    // incomplete final chunks and is never sampled beyond the source duration.
    ff.args(["-map","0:V:0","-an","-vf","fps=2:round=near:eof_action=pass,scale=112:64:force_original_aspect_ratio=decrease:flags=bilinear,pad=112:64:(ow-iw)/2:(oh-ih)/2,setsar=1,tile=24x1","-frames:v","1","-q:v","4","-c:v","mjpeg","-f","image2pipe","pipe:1"]);
    capture(&mut ff, 2_097_152, 60)
}
#[tauri::command]
pub async fn analyze_media(
    app: AppHandle,
    path: PathBuf,
    key: String,
    part: u32,
    wave: bool,
) -> Fallible<Response> {
    if part > 30000 || !app.asset_protocol_scope().is_allowed(&path) {
        return Err("素材不可用".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _slot = Slot::acquire()?;
        let path = media_file(&path)?;
        if fingerprint(&path)?.2 != key {
            return Err("素材已发生变化，请重新链接".into());
        }
        let data = if wave {
            peaks(&path, part)?
        } else {
            strip(&path, part)?
        };
        Ok(Response::new(data))
    })
    .await
    .map_err(|_| "波形或缩略图读取失败")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn real_peaks_and_filmstrip() {
        let a = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/A.mp4");
        let bytes = peaks(&a, 0).unwrap();
        assert!((3590..3640).contains(&bytes.len()));
        for sec in 0..6 {
            assert!(*bytes[sec * 600..sec * 600 + 60].iter().max().unwrap() > 6);
            assert!(
                *bytes[sec * 600 + 200..sec * 600 + 550]
                    .iter()
                    .max()
                    .unwrap()
                    < 2
            );
        }
        let image = strip(&a, 0).unwrap();
        assert_eq!(image[..2], [0xff, 0xd8]);
        assert!(image.len() > 1000);
    }
}
