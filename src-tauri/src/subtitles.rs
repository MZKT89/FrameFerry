//! Only user-chosen SRT files. Export is create-only, so an imported source
//! cannot be overwritten, even if another process wins the race after a save panel.
use crate::engine::{extension, Fallible};
use crate::export::Temp;
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
const LIMIT: u64 = 8 * 1024 * 1024;

fn validate(path: &Path) -> Fallible<()> {
    if !path.is_absolute() || extension(path) != "srt" || path.is_symlink() {
        return Err("请选择本地 .srt 字幕文件".into());
    }
    Ok(())
}
fn read(path: &Path) -> Fallible<String> {
    validate(path)?;
    if !path.is_file() {
        return Err("找不到字幕文件".into());
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|file| file.take(LIMIT + 1).read_to_end(&mut bytes))
        .map_err(|_| "无法读取字幕，请检查文件权限")?;
    if bytes.len() as u64 > LIMIT {
        return Err("字幕文件超过 8 MB".into());
    }
    String::from_utf8(bytes).map_err(|_| "请先将字幕另存为 UTF-8 编码".into())
}
fn write(path: &Path, data: &str) -> Fallible<()> {
    validate(path)?;
    if data.len() as u64 > LIMIT || !data.contains("-->") {
        return Err("字幕内容无效或超过 8 MB".into());
    }
    let temp = Temp::create(path, "srt")?;
    fs::File::create(&temp.0)
        .and_then(|mut file| {
            file.write_all(data.as_bytes())?;
            file.sync_all()
        })
        .map_err(|_| "字幕保存失败，请检查磁盘空间")?;
    fs::hard_link(&temp.0, path).map_err(|e| match e.kind() {
        std::io::ErrorKind::AlreadyExists => "同名字幕已存在，请另存为新文件".to_string(),
        _ => "无法保存字幕，请另选本地目录".to_string(),
    })
}
#[tauri::command]
pub async fn read_subtitles(path: PathBuf) -> Fallible<String> {
    tauri::async_runtime::spawn_blocking(move || read(&path))
        .await
        .map_err(|_| "读取字幕失败")?
}
#[tauri::command]
pub async fn write_subtitles(path: PathBuf, data: String) -> Fallible<()> {
    tauri::async_runtime::spawn_blocking(move || write(&path, &data))
        .await
        .map_err(|_| "导出字幕失败")?
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn srt_round_trip_without_overwrite() {
        let project = Path::new(env!("CARGO_MANIFEST_DIR")).join("..");
        let root = project.join("artifacts/checks");
        fs::create_dir_all(&root).unwrap();
        let path = root.join(format!("{}.srt", uuid::Uuid::new_v4()));
        let source = read(&project.join("fixtures/captions.srt")).unwrap();
        assert!(source.contains("帧渡"));
        write(&path, &source).unwrap();
        assert!(write(&path, "-->").is_err());
        assert!(write(&path.with_extension("mp4"), &source).is_err());
        assert_eq!(source, read(&path).unwrap());
        fs::remove_file(path).unwrap();
    }
}
