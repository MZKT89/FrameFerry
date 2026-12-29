//! Timeline clocks stay in project ticks, including silent gaps and overlapping
//! read windows. Only the internal 16 kHz pipe uses a sample clock.
use super::{
    check,
    models::Model,
    worker::{Language, Recognizer, Transcript, MAX_SECS, PER_SECOND},
    Job, Jobs, Scratch,
};
use crate::{
    engine::{fingerprint, media_file, Fallible, T},
    export::{speech_pcm, Segment, Source},
    projects,
    schedule::MEDIA,
};
use serde::{Deserialize, Serialize};
use std::{path::Path, sync::atomic::Ordering};
use tauri::{ipc::Channel, AppHandle, Manager, State};

const INVALID: &str = "字幕识别范围或音频参数无效";
const CHANGED: &str = "所用音频有变化，请重新链接原片后识别";
const SAMPLE: i64 = T / 16000;
const MS: i64 = T / 1000;

#[derive(Deserialize)]
struct Piece {
    duration: i64,
    audio: Vec<Segment>,
}
#[derive(Deserialize, Serialize, Clone, Copy)]
struct Range {
    start: i64,
    end: i64,
}
#[derive(Deserialize)]
struct Window {
    start: i64,
    duration: i64,
    keep: Range,
    pieces: Vec<Piece>,
}
#[derive(Deserialize)]
struct Plan {
    fps: i64,
    sources: Vec<Source>,
    windows: Vec<Window>,
}

#[derive(Deserialize)]
pub struct Request {
    plan: Plan,
    language: Language,
    model: Model,
    cpu: bool,
}

#[derive(Serialize)]
pub struct Progress {
    phase: &'static str,
    done: i64,
    total: i64,
}
#[derive(Serialize)]
struct Phrase {
    start: i64,
    end: i64,
    text: String,
    tokens: Vec<(String, i64, i64)>,
    confidence: f64,
}
#[derive(Serialize)]
pub struct ResultWindow {
    language: String,
    keep: Range,
    voiced: Vec<(i64, i64)>,
    phrases: Vec<Phrase>,
}

impl Plan {
    fn validate(&self) -> Fallible<i64> {
        if !matches!(self.fps, 24 | 25 | 30 | 60)
            || self.sources.is_empty()
            || self.sources.len() > 20000
            || self.windows.is_empty()
            || self.windows.len() > 20000
        {
            return Err(INVALID.into());
        }
        let mut last = 0;
        let mut total = 0;
        let mut count = 0;
        for w in &self.windows {
            if !(0..360000 * T).contains(&w.start)
                || !(1..=T * MAX_SECS as i64).contains(&w.duration)
                || w.keep.start < last
                || w.keep.start < w.start
                || w.keep.end <= w.keep.start
                || w.keep.end > w.start + w.duration
                || w.start + w.duration > 360000 * T
                || w.pieces.len() > 24000
            {
                return Err(INVALID.into());
            }
            let mut length = 0;
            for piece in &w.pieces {
                if !(1..=w.duration - length).contains(&piece.duration) || piece.audio.len() > 64 {
                    return Err(INVALID.into());
                }
                length += piece.duration;
                count += piece.audio.len() + 1;
                if count > 48000 {
                    return Err(INVALID.into());
                }
                for c in &piece.audio {
                    if c.source >= self.sources.len()
                        || !(0..piece.duration).contains(&c.start)
                        || !(1..=piece.duration - c.start).contains(&c.duration)
                        || !(0..=360000 * T).contains(&c.source_in)
                    {
                        return Err(INVALID.into());
                    }
                    if let Some(t) = &c.tempo {
                        t.validate(c.duration)?;
                        if t.reverse && t.input > 24 * T + T / 10 {
                            return Err(INVALID.into());
                        }
                    }
                    if let Some(m) = &c.mix {
                        m.validate(c.duration)?
                    }
                }
            }
            if length != w.duration {
                return Err(INVALID.into());
            }
            total += w.duration;
            last = w.keep.end;
        }
        Ok(total)
    }

    fn revisions(&self, job: &Job) -> Fallible<Vec<u64>> {
        self.sources
            .iter()
            .map(|s| {
                check(&job.stop)?;
                let (_, time, key) = fingerprint(&media_file(&s.path)?)?;
                if key != s.fingerprint {
                    return Err(CHANGED.into());
                }
                Ok(time.to_bits())
            })
            .collect()
    }
}

fn decode(
    root: &Path,
    plan: &Plan,
    w: &Window,
    job: &Job,
    progress: impl Fn(i64),
) -> Fallible<Vec<u8>> {
    let scratch = Scratch::new(root)?;
    let mut pcm = Vec::with_capacity((w.duration / SAMPLE + 1) as usize * 2);
    let mut completed = 0;
    for piece in &w.pieces {
        check(&job.stop)?;
        let _permit = MEDIA.background(Some(&job.stop))?;
        let mut part = if piece.audio.is_empty() {
            Vec::new()
        } else {
            speech_pcm(
                &plan.sources,
                &piece.audio,
                plan.fps,
                piece.duration,
                &scratch.0,
                &job.stop,
            )?
        };
        completed += piece.duration;
        // Quantize absolute end points, never accumulate fractional sample errors.
        let target = (((completed + SAMPLE / 2) / SAMPLE) as usize * 2).saturating_sub(pcm.len());
        if !piece.audio.is_empty() && part.len().abs_diff(target) > 128 {
            return Err("音频解码长度异常，请检查文件或重新链接".into());
        }
        part.resize(target, 0);
        pcm.extend_from_slice(&part);
        progress(completed);
    }
    Ok(pcm)
}

// Use 20 ms acoustic windows to refine coarse decoder timestamps. Keep short
// consonants and join pauses within a word; no inferred text can occupy silence.
fn activity(pcm: &[u8], w: &Window) -> Vec<(i64, i64)> {
    let bin = T / 50;
    let levels: Vec<_> = pcm
        .chunks(PER_SECOND / 50)
        .map(|frame| {
            let energy = frame
                .as_chunks::<2>()
                .0
                .iter()
                .map(|p| {
                    let v = i64::from(i16::from_le_bytes([p[0], p[1]]));
                    v * v
                })
                .sum::<i64>();
            energy / (frame.len() / 2).max(1) as i64
        })
        .collect();
    let threshold = (levels.iter().max().copied().unwrap_or(0) / 20000).clamp(100, 22500);
    let mut spans: Vec<(i64, i64)> = vec![];
    for (i, level) in levels.iter().enumerate() {
        if *level <= threshold {
            continue;
        }
        let start = w.start + bin * i as i64;
        let end = (start + bin).min(w.start + w.duration);
        if let Some(last) = spans.last_mut().filter(|s| start - s.1 < 280 * MS) {
            last.1 = end;
        } else {
            spans.push((start, end))
        }
    }
    spans.retain(|(a, b)| b - a >= 60 * MS);
    for s in &mut spans {
        s.0 = (s.0 - 60 * MS).max(w.start);
        s.1 = (s.1 + 80 * MS).min(w.start + w.duration);
    }
    // Acoustic padding must stop at an edit, even if the first sample is
    // already speech. Intersect against the union of actual clip intervals.
    let mut occupied = Vec::new();
    let mut origin = w.start;
    for p in &w.pieces {
        for c in &p.audio {
            occupied.push((origin + c.start, c));
        }
        origin += p.duration;
    }
    occupied.sort_unstable_by_key(|&(start, c)| (start, c.duration));
    let mut intervals: Vec<(i64, i64)> = Vec::new();
    let mut previous: Option<&Segment> = None;
    for (a, clip) in occupied {
        let b = a + clip.duration;
        // Preserve a touching pair only at a real source discontinuity.
        // Boundaries created by chunking a continuous input are invisible.
        let cut = previous.is_some_and(|last| {
            last.source != clip.source
                || (last.tempo.is_none()
                    && clip.tempo.is_none()
                    && last.source_in + last.duration != clip.source_in)
        });
        if let Some(tail) = intervals
            .last_mut()
            .filter(|r| a < r.1 || (!cut && a == r.1))
        {
            if b <= tail.1 {
                continue;
            }
            tail.1 = b;
        } else {
            intervals.push((a, b))
        }
        previous = Some(clip)
    }
    let mut result = Vec::new();
    let mut i = 0;
    for (a, b) in spans {
        while i < intervals.len() && intervals[i].1 <= a {
            i += 1
        }
        for &(start, end) in intervals[i..].iter().take_while(|x| x.0 < b) {
            result.push((a.max(start), b.min(end)));
        }
    }
    result
}

fn map_result(w: &Window, voiced: Vec<(i64, i64)>, transcript: Transcript) -> ResultWindow {
    let at = |ms: i64| w.start + ms.saturating_mul(MS).clamp(0, w.duration);
    let mut phrases = vec![];
    for segment in transcript.transcription {
        let text = segment.text.trim();
        let start = at(segment.offsets.from);
        let end = at(segment.offsets.to);
        let first = voiced.partition_point(|s| s.1 <= start);
        let last = voiced.partition_point(|s| s.0 < end);
        if text.is_empty() || start >= end || first >= last {
            continue;
        }
        let start = start.max(voiced[first].0);
        let end = end.min(voiced[last - 1].1);
        let mut tokens = vec![];
        let mut sum = 0.0;
        let mut count = 0;
        for t in segment.tokens {
            if t.id >= 50257 {
                continue;
            }
            sum += t.p.clamp(0., 1.);
            count += 1;
            if let Some(times) = t.offsets {
                tokens.push((
                    t.text,
                    at(times.from).clamp(start, end),
                    at(times.to).clamp(start, end),
                ));
            }
        }
        phrases.push(Phrase {
            start,
            end,
            text: text.to_owned(),
            tokens,
            confidence: if count > 0 { sum / count as f64 } else { 0.0 },
        });
    }
    ResultWindow {
        language: transcript.result.language,
        keep: w.keep,
        voiced,
        phrases,
    }
}

fn execute(
    root: &Path,
    request: Request,
    job: &Job,
    report: impl Fn(Progress),
) -> Fallible<Vec<ResultWindow>> {
    let Request {
        plan,
        language,
        model,
        cpu,
    } = request;
    let total = plan.validate()? * 10;
    let mut completed = 0;
    report(Progress {
        phase: "verify",
        done: 0,
        total,
    });
    let before = plan.revisions(job)?;
    let mut engine = Recognizer::load(root, model, language, cpu, job)?;
    let mut result = vec![];
    let mut words = 0;
    for w in &plan.windows {
        check(&job.stop)?;
        report(Progress {
            phase: "decode",
            done: completed,
            total,
        });
        let mut pcm = decode(root, &plan, w, job, |done| {
            report(Progress {
                phase: "decode",
                done: completed + done,
                total,
            })
        })?;
        let voiced = activity(&pcm, w);
        if !voiced.is_empty() {
            if pcm.len() < 2 * PER_SECOND {
                pcm.resize(2 * PER_SECOND, 0);
            }
            let transcript = engine.recognize(root, &pcm, job, |p, cpu| {
                report(Progress {
                    phase: if cpu { "cpu" } else { "recognize" },
                    done: completed + w.duration + 9 * w.duration * i64::from(p) / 100,
                    total,
                });
            })?;
            let mapped = map_result(w, voiced, transcript);
            words += mapped
                .phrases
                .iter()
                .map(|p| p.tokens.len() + 1)
                .sum::<usize>();
            if words > 250000 {
                return Err("字幕结果过长，请分区间识别".into());
            }
            result.push(mapped);
        }
        completed += w.duration * 10;
    }
    check(&job.stop)?;
    if plan.revisions(job)? != before {
        return Err(CHANGED.into());
    }
    check(&job.stop)?;
    report(Progress {
        phase: "complete",
        done: total,
        total,
    });
    Ok(result)
}

#[tauri::command]
pub async fn transcribe_speech(
    app: AppHandle,
    jobs: State<'_, Jobs>,
    job: String,
    request: Request,
    progress: Channel<Progress>,
) -> Fallible<Vec<ResultWindow>> {
    if request
        .plan
        .sources
        .iter()
        .any(|s| !app.asset_protocol_scope().is_allowed(&s.path))
    {
        return Err("音频未授权或已离线，请重新链接原片".into());
    }
    let active = jobs.start(job)?;
    tauri::async_runtime::spawn_blocking(move || {
        let result = execute(&projects::storage(&app)?, request, &active, |p| {
            if progress.send(p).is_err() {
                active.stop.store(true, Ordering::Release);
            }
        });
        check(&active.stop)?;
        result
    })
    .await
    .map_err(|_| "本地字幕任务意外中断")?
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::{fs, path::PathBuf};
    fn request(path: PathBuf, duration: i64, clips: serde_json::Value) -> Request {
        let key = fingerprint(&path).unwrap().2;
        serde_json::from_value(json!({
            "language":"zh","model":"small","cpu":false,
            "plan":{"fps":30,"sources":[{"path":path,"fingerprint":key,"kind":"audio"}],
            "windows":[{"start":7*T,"duration":duration,"keep":{"start":7*T,"end":7*T+duration},
                "pieces":[{"duration":duration,"audio":clips}]}]}
        }))
        .unwrap()
    }
    fn pulse(root: &Path) -> PathBuf {
        let path = root.join("clock.wav");
        let mut pcm = Vec::new();
        for i in 0..16000 * 4 {
            let v = if (8000..12000).contains(&i) || (32000..40000).contains(&i) {
                (i as f64 * 0.08).sin() * 16000.
            } else {
                0.
            };
            pcm.extend_from_slice(&(v as i16).to_le_bytes());
        }
        super::super::worker::write_wave(fs::File::create(&path).unwrap(), &pcm).unwrap();
        path
    }
    #[test]
    fn cut_at_a_source_jump_but_not_a_seamless_split_or_overlapping_audio() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let mut req = request(
            pulse(&dir.0),
            3 * T,
            json!([
                {"source":0,"start":0,"duration":T,"sourceIn":0},
                {"source":0,"start":T,"duration":T,"sourceIn":T},
                {"source":0,"start":2*T,"duration":T,"sourceIn":0}
            ]),
        );
        let w = &mut req.plan.windows[0];
        let pcm = vec![1; 3 * PER_SECOND];
        assert_eq!(activity(&pcm, w), [(7 * T, 9 * T), (9 * T, 10 * T)]);
        w.pieces[0].audio.push(
            serde_json::from_value(json!(
                {"source":0,"start":T,"duration":2*T,"sourceIn":T}
            ))
            .unwrap(),
        );
        assert_eq!(activity(&pcm, w), [(7 * T, 10 * T)]);
    }

    #[test]
    fn mixed_clock_includes_head_gap_reverse_and_speed_with_sample_accuracy() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let path = pulse(&dir.0);
        let job = Jobs::default().start("pulse".into()).unwrap();
        let req = request(
            path.clone(),
            7 * T,
            json!([
                {"source":0,"sourceIn":T/4,"start":T,"duration":T},
                {"source":0,"sourceIn":0,"start":3*T,"duration":T,
                 "tempo":{"speed":[2,1],"input":2*T,"reverse":false,"preservePitch":false}},
                {"source":0,"sourceIn":2*T,"start":5*T,"duration":2*T,
                 "tempo":{"speed":[1,1],"input":2*T,"reverse":true,"preservePitch":true}}
            ]),
        );
        assert_eq!(req.plan.validate().unwrap(), 7 * T);
        let w = &req.plan.windows[0];
        let pcm = decode(&dir.0, &req.plan, w, &job, |_| {}).unwrap();
        assert_eq!(pcm.len(), 7 * PER_SECOND);
        let spans = activity(&pcm, w);
        assert_eq!(spans.len(), 3, "{spans:?}");
        for ((a, b), (start, end)) in spans.iter().zip([(1250, 1500), (3250, 3375), (6500, 7000)]) {
            assert!((*a - 7 * T - start * MS).abs() < 100 * MS, "{spans:?}");
            assert!((*b - 7 * T - end * MS).abs() <= 110 * MS, "{spans:?}");
        }
        fs::write(path, "replaced").unwrap();
        assert_eq!(req.plan.revisions(&job).unwrap_err(), CHANGED);
    }
    #[test]
    fn reject_bad_windows_before_launch_and_drop_hallucinations_outside_sound() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let mut req = request(
            pulse(&dir.0),
            3 * T,
            json!([{"source":4,"start":0,"duration":T,"sourceIn":0}]),
        );
        assert!(req.plan.validate().is_err());
        req.plan.windows[0].pieces[0].audio[0].source = 0;
        assert!(req.plan.validate().is_ok());
        let w = &mut req.plan.windows[0];
        let data = serde_json::from_value(json!({"result":{"language":"en"},"transcription":[
            {"text":"Hi","offsets":{"from":100,"to":1500}},
            {"text":"noise","offsets":{"from":2000,"to":3000}}]}))
        .unwrap();
        let out = map_result(w, vec![(7 * T, 8 * T)], data);
        assert_eq!(out.phrases.len(), 1);
        assert_eq!(out.phrases[0].start, 7 * T + 100 * MS);
        w.keep.start = -1;
        assert!(req.plan.validate().is_err());
    }
}
