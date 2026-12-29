//! One typed FFmpeg audio chain for the desktop playback window and final export.
use crate::engine::{capture, command, input, media_file, Fallible, T};
use serde::Deserialize;
use std::path::PathBuf;
use tauri::{ipc::Response, AppHandle, Manager};

#[derive(Debug, Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Tempo {
    speed: [u32; 2],
    pub input: i64,
    pub(crate) reverse: bool,
    preserve_pitch: bool,
}
impl Tempo {
    pub fn validate(&self, duration: i64) -> Fallible<()> {
        let [n, d] = self.speed;
        if !(1..=10000).contains(&n)
            || !(1..=10000).contains(&d)
            || n > 4 * d
            || d > 4 * n
            || !(1..=360000 * T).contains(&self.input)
            || self.input > duration * 4 + T
        {
            return Err("音频倍速或源区间无效".into());
        }
        Ok(())
    }
}
pub fn filters(tempo: Option<&Tempo>, samples: i64) -> Fallible<String> {
    let mut graph =
        "aresample=48000:async=1:first_pts=0,aformat=sample_fmts=fltp:channel_layouts=stereo"
            .to_string();
    if let Some(t) = tempo {
        t.validate(samples * 5)?;
        let source_samples = ((t.input + 2) / 5).max(1);
        graph.push_str(&format!(
            ",atrim=end_sample={source_samples},asetpts=N/SR/TB"
        ));
        if t.reverse {
            graph.push_str(",areverse");
        }
        let [n, d] = t.speed;
        if n != d {
            let mut speed = n as f64 / d as f64;
            if t.preserve_pitch {
                while speed > 2.0 {
                    graph.push_str(",atempo=2");
                    speed /= 2.;
                }
                while speed < 0.5 {
                    graph.push_str(",atempo=0.5");
                    speed *= 2.;
                }
                graph.push_str(&format!(",atempo={speed:.9}"));
            } else {
                let rate = (48000. * speed).round() as u32;
                graph.push_str(&format!(",asetrate={rate},aresample=48000"));
            }
        }
        graph.push_str(&format!(",apad=whole_len={samples}"));
    }
    graph.push_str(&format!(",atrim=end_sample={samples},asetpts=N/SR/TB"));
    Ok(graph)
}
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AudioRequest {
    path: PathBuf,
    source_in: i64,
    duration: i64,
    tempo: Option<Tempo>,
}
fn read_pcm(request: AudioRequest) -> Fallible<Vec<u8>> {
    let AudioRequest {
        path,
        source_in,
        duration,
        tempo,
    } = request;
    if !(0..=360000 * T).contains(&source_in) || !(1..=12 * T).contains(&duration) {
        return Err("声音窗口时间超出范围".into());
    }
    let path = media_file(&path)?;
    let count = ((duration + 2) / 5).max(1);
    let chain = filters(tempo.as_ref(), count)?;
    let mut ff = command("ffmpeg")?;
    let input_len = tempo.as_ref().map_or(duration, |t| t.input);
    ff.args([
        "-nostdin",
        "-loglevel",
        "error",
        "-threads",
        "1",
        "-ss",
        &format!("{:.9}", source_in as f64 / T as f64),
        "-t",
        &format!("{:.9}", input_len as f64 / T as f64 + 0.125),
    ]);
    input(&mut ff, &path);
    ff.args([
        "-vn",
        "-sn",
        "-map",
        "0:a:0",
        "-filter_threads",
        "1",
        "-af",
        &chain,
        "-ar",
        "48000",
        "-ac",
        "2",
        "-f",
        "f32le",
        "pipe:1",
    ]);
    let mut pcm = capture(&mut ff, (count * 8) as u64, 30)?;
    pcm.resize(count as usize * 8, 0);
    Ok(pcm)
}
#[tauri::command]
pub async fn audio_window(app: AppHandle, request: AudioRequest) -> Fallible<Response> {
    if !app.asset_protocol_scope().is_allowed(&request.path) {
        return Err("音频素材未授权".into());
    }
    tauri::async_runtime::spawn_blocking(move || {
        let _viewer = crate::schedule::MEDIA.viewer();
        read_pcm(request).map(Response::new)
    })
    .await
    .map_err(|_| "读取声音失败")?
}
#[cfg(test)]
mod tests {
    use super::*;
    use std::path::Path;
    #[test]
    fn bounded_stereo_audio() {
        let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures/A.mp4");
        for speed in [[1, 4], [1, 1], [2, 1], [4, 1]] {
            let tempo = Tempo {
                speed,
                input: T * speed[0] as i64 / speed[1] as i64,
                reverse: false,
                preserve_pitch: true,
            };
            let bytes = read_pcm(AudioRequest {
                path: path.clone(),
                source_in: T,
                duration: T,
                tempo: Some(tempo),
            })
            .unwrap();
            assert_eq!(bytes.len(), 48000 * 8);
            assert!(bytes
                .as_chunks::<4>()
                .0
                .iter()
                .any(|v| f32::from_le_bytes(*v).abs() > 0.001));
        }
        let bad = Tempo {
            speed: [0, 1],
            input: T,
            reverse: false,
            preserve_pitch: true,
        };
        assert!(filters(Some(&bad), 48000).is_err());
    }
}
