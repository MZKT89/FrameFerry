//! Single-project command line export. The same WebView and Rust pipeline as
//! File > Export run in a visible window. This mode never replaces files.
use crate::engine::{extension, Fallible};
use serde::Serialize;
use std::{
    ffi::OsString,
    io::Write,
    path::{Path, PathBuf},
};
use tauri::{AppHandle, State};

const HELP: &str = "帧渡 FrameFerry\n\
用法  frameferry --export <工程.fferry> <新文件.mp4> [--hardware] [--bitrate kbps] [--background]\n\
使用 --background 可将导出窗口置底，避免打断其他窗口的操作。\n\
导出完整时间线，沿用工程画幅和帧率。视频码率范围为 300 到 150000 kbps。\n\
需要本机图形会话。目标若已存在将安全退出。";

#[derive(Clone, Debug, Serialize)]
pub struct Request {
    project: PathBuf,
    pub output: PathBuf,
    hardware: bool,
    #[serde(skip)]
    pub background: bool,
    bitrate: Option<u32>,
}

#[derive(Default)]
pub struct Launch(pub Option<Request>);

fn parse(mut args: impl Iterator<Item = OsString>) -> Fallible<Option<Request>> {
    if args.next().as_deref() != Some(std::ffi::OsStr::new("--export")) {
        return Ok(None);
    }
    let missing = "需要指定工程文件和新的 MP4 路径";
    let source = PathBuf::from(args.next().ok_or(missing)?);
    let output = PathBuf::from(args.next().ok_or(missing)?);
    if extension(&source) != "fferry" || extension(&output) != "mp4" {
        return Err("请输入 .fferry 工程和 .mp4 目标".into());
    }
    let mut hardware = false;
    let mut background = false;
    let mut bitrate = None;
    while let Some(flag) = args.next() {
        match flag.to_str() {
            Some("--hardware") if !hardware => hardware = true,
            Some("--background") if !background => background = true,
            Some("--bitrate") if bitrate.is_none() => {
                let value = args
                    .next()
                    .and_then(|s| s.to_str()?.parse::<u32>().ok())
                    .filter(|n| (300..=150_000).contains(n))
                    .ok_or("视频码率须在 300 到 150000 kbps 内")?;
                bitrate = Some(value);
            }
            _ => return Err("未知或重复的命令行选项".into()),
        }
    }
    let absolute = |path: &Path| std::path::absolute(path).map_err(|_| "路径无效");
    Ok(Some(Request {
        project: absolute(&source)?,
        output: absolute(&output)?,
        hardware,
        background,
        bitrate,
    }))
}

fn validate(r: &Request) -> Fallible<()> {
    if !r.project.is_file() {
        return Err("工程文件不存在或无权访问".into());
    }
    if !r.output.parent().is_some_and(Path::is_dir) {
        return Err("目标文件夹不存在或无权访问".into());
    }
    if r.output.try_exists().unwrap_or(true) || r.output.is_symlink() {
        return Err("目标已存在或不可访问，请另选输出文件".into());
    }
    if r.project.to_str().is_none() || r.output.to_str().is_none() {
        return Err("请输入有效的 Unicode 路径".into());
    }
    Ok(())
}

pub fn launch() -> Launch {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|v| v == "--help" || v == "-h") {
        println!("{HELP}");
        std::process::exit(0)
    }
    let parsed = parse(args).and_then(|job| {
        if let Some(r) = &job {
            validate(r)?;
        }
        Ok(job)
    });
    match parsed {
        Ok(job) => Launch(job),
        Err(e) => {
            eprintln!("{e}\n{HELP}");
            std::process::exit(2)
        }
    }
}

#[tauri::command]
pub fn export_request(launch: State<'_, Launch>) -> Option<Request> {
    launch.0.clone()
}

#[tauri::command]
pub fn finish_export_request(
    app: AppHandle,
    launch: State<'_, Launch>,
    error: Option<String>,
) -> Fallible<()> {
    if launch.0.is_none() {
        return Err("未从命令行导出".into());
    }
    let code = if let Some(msg) = error {
        // Keep local source paths, filenames and multiline inputs out of logs.
        let summary = msg
            .split(['「', '/', '\\', '\n', '\r'])
            .next()
            .unwrap_or("");
        eprintln!(
            "导出失败  {}",
            summary
                .chars()
                .filter(|c| !c.is_control())
                .take(150)
                .collect::<String>()
        );
        1
    } else {
        0
    };
    let _ = std::io::stdout().flush();
    app.exit(code);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn job(args: &str) -> Fallible<Option<Request>> {
        parse(args.split_whitespace().map(OsString::from))
    }
    #[test]
    fn only_explicit_render_starts_export() {
        assert!(job("").unwrap().is_none());
        assert!(job("旅行.fferry").unwrap().is_none());
        let request = job("--export 工程.fferry 成片.mp4 --hardware --bitrate 12500")
            .unwrap()
            .unwrap();
        assert_eq!(request.bitrate, Some(12500));
        assert!(!request.background);
        assert!(
            job("--export 一.fferry 二.mp4 --background")
                .unwrap()
                .unwrap()
                .background
        );
        assert!(request.hardware && request.project.is_absolute() && request.output.is_absolute());
        assert_eq!(
            job("--export 片.FFERRY 片.MP4").unwrap().unwrap().bitrate,
            None
        );
    }
    #[test]
    fn unsafe_or_invalid_requests_cannot_start() {
        for flags in [
            "--export",
            "--export 一.mp4 二.mp4",
            "--export 一.fferry 原片.mov",
            "--export 一.fferry 二.mp4 --replace",
            "--export 一.fferry 二.mp4 --bitrate 100",
            "--export 一.fferry 二.mp4 --hardware --hardware",
            "--export 一.fferry 二.mp4 --background --background",
            "--export 一.fferry 二.mp4 --bitrate",
        ] {
            assert!(job(flags).is_err());
        }
        let root = std::env::temp_dir().join(uuid::Uuid::new_v4().to_string());
        std::fs::create_dir(&root).unwrap();
        let request = Request {
            project: root.join("保留.fferry"),
            output: root.join("勿动.mp4"),
            hardware: false,
            background: false,
            bitrate: None,
        };
        assert!(validate(&request).is_err());
        std::fs::write(&request.project, b"{}").unwrap();
        validate(&request).unwrap();
        std::fs::write(&request.output, b"existing").unwrap();
        assert!(validate(&request).is_err());
        assert_eq!(std::fs::read(&request.output).unwrap(), b"existing");
        std::fs::remove_dir_all(root).unwrap();
    }
}
