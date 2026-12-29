//! One bounded WAV stream on stdin. Only word times and text touch the private
//! scratch directory. Never pass input filenames or content to a shell.
use super::{check, models, Job, Scratch};
use crate::{engine::Fallible, schedule::MEDIA};
use serde::{Deserialize, Serialize};
use std::{
    fs::File,
    io::{BufRead, BufReader, Read, Write},
    path::{Path, PathBuf},
    process::{Child, Command, Stdio},
    sync::atomic::{AtomicU8, Ordering},
    thread,
    time::{Duration, Instant},
};

pub(super) const MAX_SECS: usize = 600;
pub(super) const PER_SECOND: usize = 32000;
const MAX_DOCUMENT: u64 = 32 * 1024 * 1024;
const INVALID: &str = "语音引擎未能生成可读内容，请尝试更短的区间或其他模型";
const FAILED: &str = "本地语音引擎中断，请检查可用内存或改用较小模型";
const MISSING: &str = "本机缺少语音引擎，仍可导入或手工编辑字幕";

#[derive(Clone, Copy, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub(super) enum Language {
    Auto,
    Zh,
    En,
    Ja,
    Ko,
    Es,
    Fr,
    De,
}
impl Language {
    fn code(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Zh => "zh",
            Self::En => "en",
            Self::Ja => "ja",
            Self::Ko => "ko",
            Self::Es => "es",
            Self::Fr => "fr",
            Self::De => "de",
        }
    }
}

#[derive(Deserialize, Serialize, Debug, Clone, Copy)]
pub(super) struct Offsets {
    pub from: i64,
    pub to: i64,
}
#[derive(Deserialize, Serialize, Debug)]
pub(super) struct Token {
    pub text: String,
    pub offsets: Option<Offsets>,
    pub id: u32,
    pub p: f64,
}
#[derive(Deserialize, Serialize, Debug)]
pub(super) struct Segment {
    pub text: String,
    pub offsets: Offsets,
    #[serde(default)]
    pub tokens: Vec<Token>,
}
#[derive(Deserialize, Debug)]
pub(super) struct Detection {
    pub language: String,
}
#[derive(Deserialize, Debug)]
pub(super) struct Transcript {
    pub result: Detection,
    pub transcription: Vec<Segment>,
}

pub(super) fn engine() -> Fallible<PathBuf> {
    let name = format!("whisper-cli{}", std::env::consts::EXE_SUFFIX);
    #[cfg(debug_assertions)]
    let dirs = [Path::new(env!("CARGO_MANIFEST_DIR")).join("../.tools/speech-local/bin")];
    #[cfg(not(debug_assertions))]
    let dirs = {
        let exe = std::env::current_exe().map_err(|_| MISSING)?;
        let bin = exe.parent().ok_or(MISSING)?;
        [
            bin.join("../Resources/bin"),
            bin.join("bin"),
            bin.to_owned(),
        ]
    };
    dirs.iter()
        .map(|d| d.join(&name))
        .find(|path| path.is_file())
        .ok_or_else(|| MISSING.into())
}

pub(super) fn write_wave(mut to: impl Write, pcm: &[u8]) -> std::io::Result<()> {
    to.write_all(b"RIFF")?;
    to.write_all(&(36 + pcm.len() as u32).to_le_bytes())?;
    to.write_all(b"WAVEfmt \x10\0\0\0\x01\0\x01\0")?;
    to.write_all(&16000_u32.to_le_bytes())?;
    to.write_all(&32000_u32.to_le_bytes())?;
    to.write_all(b"\x02\0\x10\0data")?;
    to.write_all(&(pcm.len() as u32).to_le_bytes())?;
    to.write_all(pcm)
}

// Suppress hallucinations from digital silence, including low-level dither.
pub(super) fn audible(pcm: &[u8]) -> bool {
    pcm.chunks(640).any(|frame| {
        let power = frame
            .as_chunks::<2>()
            .0
            .iter()
            .map(|v| {
                let n = i64::from(i16::from_le_bytes([v[0], v[1]]));
                n * n
            })
            .sum::<i64>();
        power > 100 * (frame.len() / 2) as i64
    })
}

struct Running(Child);
impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn percent(line: &str) -> Option<u8> {
    let (_, v) = line.split_once("progress =")?;
    v.trim()
        .strip_suffix('%')?
        .parse::<u8>()
        .ok()
        .filter(|&p| p <= 100)
}

fn run(cmd: &mut Command, pcm: &[u8], job: &Job, mut report: impl FnMut(u8)) -> Fallible<()> {
    check(&job.stop)?;
    cmd.stdin(Stdio::piped())
        .stderr(Stdio::piped())
        .stdout(Stdio::null());
    #[cfg(target_os = "windows")]
    {
        use std::os::windows::process::CommandExt;
        cmd.creation_flags(0x08000000);
    }
    let mut running = Running(cmd.spawn().map_err(|_| MISSING)?);
    let input = running.0.stdin.take().ok_or(FAILED)?;
    let diagnostics = running.0.stderr.take().ok_or(FAILED)?;
    let progress = AtomicU8::new(0);
    let limit = Duration::from_secs(120 + 6 * (pcm.len() / PER_SECOND) as u64);
    let since = Instant::now();
    thread::scope(|scope| {
        let write = scope.spawn(move || write_wave(input, pcm));
        scope.spawn(|| {
            for line in BufReader::new(diagnostics).lines().map_while(Result::ok) {
                if let Some(value) = percent(&line) {
                    progress.store(value, Ordering::Relaxed);
                }
            }
        });
        // Drop inside the thread scope. This closes both pipes before joining
        // workers even when the child hangs during model loading.
        let mut guard = running;
        let mut last = 0;
        report(0);
        loop {
            check(&job.stop)?;
            if since.elapsed() > limit {
                return Err("字幕识别超时，请缩短区间后重试".into());
            }
            if let Some(status) = guard.0.try_wait().map_err(|_| FAILED)? {
                if !status.success() {
                    return Err(FAILED.into());
                }
                break;
            }
            let current = progress.load(Ordering::Relaxed).min(99);
            if current > last {
                report(current);
                last = current;
            }
            thread::sleep(Duration::from_millis(35));
        }
        check(&job.stop)?;
        write
            .join()
            .map_err(|_| FAILED)?
            .map_err(|_| "无法传输所选音频")?;
        Ok(())
    })
}

pub(super) struct Recognizer {
    binary: PathBuf,
    model: PathBuf,
    language: Language,
    cpu: bool,
}

impl Recognizer {
    pub fn load(
        root: &Path,
        model: models::Model,
        language: Language,
        cpu: bool,
        job: &Job,
    ) -> Fallible<Self> {
        check(&job.stop)?;
        Ok(Self {
            binary: engine()?,
            model: models::resolve(root, model, job)?,
            language,
            cpu,
        })
    }

    pub fn recognize(
        &mut self,
        root: &Path,
        pcm: &[u8],
        job: &Job,
        mut report: impl FnMut(u8, bool),
    ) -> Fallible<Transcript> {
        check(&job.stop)?;
        if pcm.is_empty() || pcm.len() > PER_SECOND * MAX_SECS || !pcm.len().is_multiple_of(2) {
            return Err("语音采样长度无效".into());
        }
        if !audible(pcm) {
            return Ok(Transcript {
                result: Detection {
                    language: self.language.code().into(),
                },
                transcription: Vec::new(),
            });
        }
        let _permit = MEDIA.background(Some(&job.stop))?;
        loop {
            let scratch = Scratch::new(root)?;
            let output = scratch.0.join("result");
            let mut cmd = Command::new(&self.binary);
            cmd.arg("-m")
                .arg(&self.model)
                .args([
                    "-t",
                    "4",
                    "-l",
                    self.language.code(),
                    "-f",
                    "-",
                    "-pp",
                    "-sns",
                    "-ojf",
                    "-of",
                ])
                .arg(&output);
            if self.language == Language::Zh {
                cmd.args(["--prompt", "以下是简体中文的普通话字幕。"]);
            }
            if self.cpu {
                cmd.arg("-ng");
            }
            let result = run(&mut cmd, pcm, job, |p| report(p, self.cpu));
            if !self.cpu && result.as_ref().is_err_and(|e| e == FAILED) {
                check(&job.stop)?;
                self.cpu = true;
                continue;
            }
            result?;
            check(&job.stop)?;
            let f = File::open(output.with_extension("json")).map_err(|_| INVALID)?;
            if f.metadata().map_err(|_| INVALID)?.len() > MAX_DOCUMENT {
                return Err(INVALID.into());
            }
            let mut buf = Vec::new();
            f.take(MAX_DOCUMENT + 1)
                .read_to_end(&mut buf)
                .map_err(|_| INVALID)?;
            let transcript: Transcript = serde_json::from_slice(&buf).map_err(|_| INVALID)?;
            check(&job.stop)?;
            report(100, self.cpu);
            return Ok(transcript);
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pcm_and_progress_have_explicit_bounds() {
        let mut wav = vec![];
        write_wave(&mut wav, &[0, 128, 255, 127]).unwrap();
        assert_eq!(wav.len(), 48);
        assert_eq!(&wav[..4], b"RIFF");
        assert_eq!(&wav[24..28], &16000u32.to_le_bytes());
        assert_eq!(&wav[40..44], &4u32.to_le_bytes());
        assert!(audible(&wav[44..]));
        assert!(!audible(&[0; 640]));
        assert!(!audible(&[1, 0, 2, 0]));
        assert_eq!(
            percent("whisper_print_progress_callback: progress =  30%"),
            Some(30)
        );
        assert_eq!(percent("progress = 101%"), None);
        assert_eq!(percent("100 MB left"), None);
    }
}
