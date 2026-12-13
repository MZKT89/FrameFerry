//! Transactional project I/O. Only the explicit save command may touch a user project.
//! An autosave is stored by a random session ID, never at a path supplied by a project.
use crate::engine::{extension, fingerprint, media_file, Fallible};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::Write,
    path::{Path, PathBuf},
    sync::Mutex,
};
use tauri::AppHandle;
#[cfg(not(debug_assertions))]
use tauri::Manager;
use uuid::Uuid;

const LIMIT: u64 = 64_000_000;
static WRITE_LOCK: Mutex<()> = Mutex::new(());
pub fn storage(app: &AppHandle) -> Fallible<PathBuf> {
    #[cfg(debug_assertions)]
    let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("../.build/dev-data");
    #[cfg(debug_assertions)]
    let _ = app;
    #[cfg(not(debug_assertions))]
    let dir = app
        .path()
        .app_local_data_dir()
        .map_err(|_| "无法定位应用数据目录")?;
    fs::create_dir_all(&dir).map_err(|_| "无法创建应用数据目录")?;
    Ok(dir)
}
pub fn atomic_write(path: &Path, content: &[u8]) -> Fallible<()> {
    publish(path, content, false)
}
fn publish(path: &Path, content: &[u8], exclusive: bool) -> Fallible<()> {
    let temp = path.with_file_name(format!(".frameferry-{}.tmp", Uuid::new_v4()));
    let mut file = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(&temp)
        .map_err(|_| "无法写入目录，请检查权限或更换保存位置")?;
    let result = file.write_all(content).and_then(|_| file.sync_all());
    drop(file);
    let result = result.and_then(|_| {
        if exclusive {
            fs::hard_link(&temp, path)
        } else {
            fs::rename(&temp, path)
        }
    });
    if exclusive || result.is_err() {
        let _ = fs::remove_file(&temp);
    }
    if let Err(error) = result {
        return Err(format!("无法保存，旧文件已保留。{error}"));
    }
    // macOS Open/Save panels may authorize only the chosen file. Reopening the
    // entire parent after rename can block on a separate TCC permission request.
    // The file itself is always synced before the atomic replacement.
    #[cfg(all(unix, not(target_os = "macos")))]
    if let Some(parent) = path.parent() {
        let _ = fs::File::open(parent).and_then(|f| f.sync_all());
    }
    Ok(())
}
fn digest(data: &[u8]) -> String {
    format!("{:x}", Sha256::digest(data))
}
fn load_bytes(path: &Path) -> Fallible<Vec<u8>> {
    if !path.is_file() || fs::metadata(path).map_err(|_| "无法读取工程")?.len() > LIMIT {
        return Err("工程不存在、无权限或文件过大".into());
    }
    fs::read(path).map_err(|_| "工程无法读取".into())
}
fn parse(data: &[u8]) -> Fallible<Value> {
    let doc: Value = serde_json::from_slice(data).map_err(|_| "工程损坏，请尝试恢复副本")?;
    if doc["schemaVersion"] != 1 {
        return Err("工程版本不兼容，原文件未更改".into());
    }
    if doc["timebase"] != 240000
        || !doc["sequence"].is_object()
        || !doc["tracks"].is_array()
        || !doc["assets"].is_array()
    {
        return Err("工程数据不完整，请尝试上次保存的副本".into());
    }
    Ok(doc)
}
fn resolve(mut doc: Value, path: &Path) -> Fallible<Value> {
    let dir = path.parent().ok_or("找不到工程目录")?;
    if let Some(assets) = doc["assets"].as_array_mut() {
        for asset in assets {
            let uri = asset["uri"].as_str().ok_or("工程缺少素材路径")?;
            if uri.is_empty()
                || uri.contains("://")
                || uri.starts_with("//")
                || uri.starts_with("\\\\")
                || uri.contains('\0')
            {
                return Err("仅可引用本地媒体".into());
            }
            let source = dir.join(uri);
            asset["uri"] = Value::from(
                source
                    .canonicalize()
                    .unwrap_or(source)
                    .to_string_lossy()
                    .into_owned(),
            );
        }
    }
    Ok(doc)
}
fn directory(root: &Path, name: &str) -> Fallible<PathBuf> {
    let path = root.join(name);
    fs::create_dir_all(&path).map_err(|_| "无法创建工程恢复目录")?;
    Ok(path)
}
fn backup(root: &Path, path: &Path) -> Fallible<PathBuf> {
    let key = digest(path.as_os_str().as_encoded_bytes());
    Ok(directory(root, "previous")?.join(format!("{key}.json")))
}
fn read_file(root: &Path, path: &Path, previous: bool) -> Fallible<Value> {
    if extension(path) != "fferry" {
        return Err("请选择 .fferry 工程".into());
    }
    let doc_path = if previous {
        backup(root, path)?
    } else {
        path.to_path_buf()
    };
    let data = load_bytes(&doc_path)?;
    let doc = resolve(parse(&data)?, path)?;
    Ok(json!({"project":doc,"revision":digest(&data),"backup":backup(root,path)?.is_file()}))
}
#[tauri::command]
pub async fn read_project(
    app: AppHandle,
    path: PathBuf,
    previous: Option<bool>,
) -> Fallible<Value> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || read_file(&root, &path, previous.unwrap_or(false)))
        .await
        .map_err(|_| "读取失败")?
}
fn serialize(path: &Path, mut doc: Value) -> Fallible<Vec<u8>> {
    let dir = path.parent().ok_or("找不到保存目录")?;
    let assets = doc["assets"].as_array_mut().ok_or("素材列表异常")?;
    for asset in assets {
        let src = Path::new(asset["uri"].as_str().ok_or("素材引用异常")?);
        if src == path {
            return Err("不能覆盖源素材".into());
        }
        if let Ok(relative) = src.strip_prefix(dir) {
            asset["uri"] = Value::from(relative.to_string_lossy().replace('\\', "/"));
        }
    }
    let encoded = serde_json::to_vec_pretty(&doc).map_err(|_| "工程序列化失败")?;
    if encoded.len() as u64 > LIMIT {
        return Err("工程超出当前 64 MB 上限".into());
    }
    parse(&encoded)?;
    Ok(encoded)
}
fn write_file(root: &Path, path: &Path, data: &str, expected: Option<&str>) -> Fallible<String> {
    let _lock = WRITE_LOCK.lock().map_err(|_| "文件写入异常")?;
    if extension(path) != "fferry" || !path.is_absolute() || path.is_symlink() {
        return Err("请使用本地 .fferry 工程文件".into());
    }
    let encoded = serialize(path, parse(data.as_bytes())?)?;
    if path.exists() {
        let old = load_bytes(path)?;
        if expected.is_some_and(|known| known != digest(&old)) {
            return Err("文件已在外部修改，请另存为以保留两个版本".into());
        }
        parse(&old).map_err(|_| "目标版本不兼容或内容受损，已阻止覆盖。请另存为。")?;
        atomic_write(&backup(root, path)?, &old)?;
    } else if expected.is_some() {
        return Err("原工程已移动或删除，请另存为新文件".into());
    }
    atomic_write(path, &encoded)?;
    Ok(digest(&encoded))
}
#[tauri::command]
pub async fn write_project(
    app: AppHandle,
    path: PathBuf,
    data: String,
    expected: Option<String>,
    exclusive: Option<bool>,
) -> Fallible<String> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        if exclusive.unwrap_or(false) {
            write_copy(&path, &data)
        } else {
            write_file(&root, &path, &data, expected.as_deref())
        }
    })
    .await
    .map_err(|_| "写入失败")?
}
fn write_copy(path: &Path, data: &str) -> Fallible<String> {
    let _lock = WRITE_LOCK.lock().map_err(|_| "文件写入异常")?;
    if extension(path) != "fferry" || !path.is_absolute() {
        return Err("请使用本地 .fferry 工程文件".into());
    }
    if path.exists() || path.is_symlink() {
        return Err("副本需使用新文件名，原文件未改动".into());
    }
    let encoded = serialize(path, parse(data.as_bytes())?)?;
    publish(path, &encoded, true)?;
    Ok(digest(&encoded))
}

fn snapshot_paths(root: &Path, key: &str) -> Fallible<[PathBuf; 2]> {
    let id = Uuid::parse_str(key).map_err(|_| "恢复编号无效")?;
    let dir = directory(root, "recovery")?;
    Ok([
        dir.join(format!("{id}.json")),
        dir.join(format!("{id}.previous")),
    ])
}
fn parse_snapshot(bytes: &[u8], key: &str) -> Option<Value> {
    let record: Value = serde_json::from_slice(bytes).ok()?;
    if record["key"] != key
        || !record["at"].is_u64()
        || record["project"]["schemaVersion"] != 1
        || !record["project"]["assets"].is_array()
        || !record["project"]["tracks"].is_array()
    {
        return None;
    }
    let raw = serde_json::to_vec(&record["project"]).ok()?;
    if record["checksum"] != digest(&raw) {
        return None;
    }
    Some(record)
}
fn store_snapshot(
    root: &Path,
    key: &str,
    data: Option<&str>,
    at: u64,
    cursor: i64,
) -> Fallible<()> {
    let _guard = WRITE_LOCK.lock().map_err(|_| "自动保存不可用")?;
    let [path, previous] = snapshot_paths(root, key)?;
    let Some(data) = data else {
        for file in [path, previous] {
            if file.is_file() && !file.is_symlink() {
                fs::remove_file(file).map_err(|_| "无法移除旧恢复记录")?;
            }
        }
        return Ok(());
    };
    let doc = parse(data.as_bytes())?;
    let hash = digest(&serde_json::to_vec(&doc).map_err(|_| "无法校验工程")?);
    let record = json!({"key":key,"at":at,"cursor":cursor,"project":doc,"checksum":hash});
    let bytes = serde_json::to_vec(&record).map_err(|_| "无法生成恢复文件")?;
    if bytes.len() as u64 > LIMIT || parse_snapshot(&bytes, key).is_none() {
        return Err("恢复副本校验失败".into());
    }
    if let Ok(old) = load_bytes(&path) {
        if parse_snapshot(&old, key).is_some() {
            atomic_write(&previous, &old)?;
        }
    }
    atomic_write(&path, &bytes)
}
fn recover(root: &Path, key: &str) -> Fallible<Value> {
    for path in snapshot_paths(root, key)? {
        if let Ok(bytes) = load_bytes(&path) {
            if let Some(doc) = parse_snapshot(&bytes, key) {
                return Ok(doc);
            }
        }
    }
    Err("恢复记录损坏或已清理，原工程未更改".into())
}
fn list(root: &Path) -> Fallible<Vec<Value>> {
    let dir = directory(root, "recovery")?;
    let mut keys = HashSet::new();
    let mut result = Vec::new();
    for f in fs::read_dir(dir).map_err(|_| "无法访问恢复目录")?.flatten() {
        let path = f.path();
        let Some(key) = path.file_stem().and_then(|s| s.to_str()) else {
            continue;
        };
        if !keys.insert(key.to_string()) {
            continue;
        }
        if let Ok(doc) = recover(root, key) {
            result.push(json!({"key":key,"at":doc["at"],"name":doc["project"]["name"]}));
        }
    }
    result.sort_by_key(|v| std::cmp::Reverse(v["at"].as_u64()));
    Ok(result)
}
#[tauri::command]
pub async fn save_recovery(
    app: AppHandle,
    key: String,
    data: Option<String>,
    at: u64,
    cursor: i64,
) -> Fallible<()> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || {
        store_snapshot(&root, &key, data.as_deref(), at, cursor)
    })
    .await
    .map_err(|_| "自动保存失败")?
}
#[tauri::command]
pub async fn recovery_list(app: AppHandle) -> Fallible<Vec<Value>> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || list(&root))
        .await
        .map_err(|_| "无法列出恢复记录")?
}
#[tauri::command]
pub async fn load_recovery(app: AppHandle, key: String) -> Fallible<Value> {
    let root = storage(&app)?;
    tauri::async_runtime::spawn_blocking(move || recover(&root, &key))
        .await
        .map_err(|_| "恢复失败")?
}

#[derive(serde::Deserialize)]
pub struct Wanted {
    pub fingerprint: String,
    pub bytes: u64,
}
fn scan(path: &Path, wanted: Vec<Wanted>) -> Fallible<HashMap<String, PathBuf>> {
    let mut dirs = vec![path.to_path_buf()];
    let mut result = HashMap::new();
    let sizes: HashSet<_> = wanted.iter().map(|w| w.bytes).collect();
    let mut keys: HashSet<_> = wanted.into_iter().map(|w| w.fingerprint).collect();
    let mut count = 0;
    while let Some(dir) = dirs.pop() {
        let Ok(entries) = fs::read_dir(&dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_symlink() || entry.file_name().to_string_lossy().starts_with('.') {
                continue;
            }
            count += 1;
            if count > 100000 {
                return Err("目录超过十万项，请选择更具体的素材目录".into());
            }
            if path.is_dir() {
                dirs.push(path);
                continue;
            }
            if !entry.metadata().is_ok_and(|m| sizes.contains(&m.len()))
                || media_file(&path).is_err()
            {
                continue;
            }
            if let Ok((_, _, hash)) = fingerprint(&path) {
                if keys.remove(&hash) {
                    result.insert(hash, path);
                }
            }
            if keys.is_empty() {
                return Ok(result);
            }
        }
    }
    Ok(result)
}
#[tauri::command]
pub async fn find_assets(path: PathBuf, wanted: Vec<Wanted>) -> Fallible<HashMap<String, PathBuf>> {
    tauri::async_runtime::spawn_blocking(move || scan(&path, wanted))
        .await
        .map_err(|_| "目录检查失败")?
}

#[cfg(test)]
mod tests {
    use super::*;
    struct Area(PathBuf);
    impl Area {
        fn new() -> Self {
            let dir = Path::new(env!("CARGO_MANIFEST_DIR"))
                .join("../.build/test")
                .join(Uuid::new_v4().to_string());
            fs::create_dir_all(&dir).unwrap();
            Self(dir.canonicalize().unwrap())
        }
    }
    impl Drop for Area {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }
    fn test_document(name: &str, asset: &Path) -> String {
        json!({"name":name,"schemaVersion":1,"timebase":240000,"sequence":{"width":640,"height":360,"fps":[30,1],"sampleRate":48000},
             "tracks":[{"kind":"video","name":"主视频","id":"main","clips":[]}],"assets":[{"uri":asset}]}).to_string()
    }
    #[test]
    fn manual_save_and_backup_remain_independent() {
        let root = Area::new();
        let path = root.0.join("测试 ' 工程.fferry");
        let source = root.0.join("测试 A.mp4");
        let original = test_document("第一版", &source);
        let modified = test_document("第二版", &source);
        let rev = write_file(&root.0, &path, &original, None).unwrap();
        let old = fs::read(&path).unwrap();
        assert_eq!(parse(&old).unwrap()["assets"][0]["uri"], "测试 A.mp4");
        let rev2 = write_file(&root.0, &path, &modified, Some(&rev)).unwrap();
        assert_ne!(rev, rev2);
        assert_eq!(
            read_file(&root.0, &path, true).unwrap()["project"]["name"],
            "第一版"
        );
        assert_eq!(
            read_file(&root.0, &path, false).unwrap()["project"]["name"],
            "第二版"
        );
        assert!(write_file(&root.0, &path, &original, Some(&rev)).is_err());
        for corrupt in [
            b"not a project".to_vec(),
            br#"{"schemaVersion":999}"#.to_vec(),
        ] {
            fs::write(&path, &corrupt).unwrap();
            assert!(write_file(&root.0, &path, &modified, None).is_err());
            assert_eq!(fs::read(&path).unwrap(), corrupt);
            assert_eq!(read_file(&root.0, &path, true).unwrap()["revision"], rev);
        }
    }
    #[test]
    fn exclusive_layout_copy_cannot_replace_the_original() {
        let root = Area::new();
        let path = root.0.join("横版.fferry");
        let data = test_document("横版", &root.0.join("A.mp4"));
        let revision = write_copy(&path, &data).unwrap();
        assert!(write_copy(&path, &data.replace("横版", "竖版")).is_err());
        assert_eq!(
            read_file(&root.0, &path, false).unwrap()["revision"],
            revision
        );
        assert!(publish(&path, b"new", true).is_err());
        assert_eq!(
            read_file(&root.0, &path, false).unwrap()["project"]["name"],
            "横版"
        );
    }
    #[test]
    fn recovery_survives_an_interrupted_last_write() {
        let root = Area::new();
        let key = Uuid::new_v4().to_string();
        let original = test_document("草稿 1", &root.0.join("A.mp4"));
        let modified = test_document("草稿 2", &root.0.join("B.mp4"));
        store_snapshot(&root.0, &key, Some(&original), 1000, 0).unwrap();
        store_snapshot(&root.0, &key, Some(&modified), 2000, 240000).unwrap();
        assert_eq!(recover(&root.0, &key).unwrap()["cursor"], 240000);
        let [path, _] = snapshot_paths(&root.0, &key).unwrap();
        let mut record = recover(&root.0, &key).unwrap();
        record["project"]["name"] = json!("无效");
        fs::write(&path, record.to_string()).unwrap();
        assert_eq!(recover(&root.0, &key).unwrap()["project"]["name"], "草稿 1");
        assert_eq!(list(&root.0).unwrap().len(), 1);
        fs::write(&path, b"{").unwrap();
        assert_eq!(recover(&root.0, &key).unwrap()["at"], 1000);
        store_snapshot(&root.0, &key, None, 0, 0).unwrap();
        assert!(list(&root.0).unwrap().is_empty());
        assert!(snapshot_paths(&root.0, "../test").is_err());
    }
    #[test]
    fn relink_uses_contents_instead_of_filename() {
        let area = Area::new();
        let root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../fixtures");
        let a = root.join("A.mp4");
        let (bytes, _, hash) = fingerprint(&a).unwrap();
        fs::copy(root.join("B.mp4"), area.0.join("A.mp4")).unwrap();
        let nested = area.0.join("含 空格 ' 目录");
        fs::create_dir(&nested).unwrap();
        let moved = nested.join("重命名.mp4");
        fs::copy(&a, &moved).unwrap();
        let files = scan(
            &area.0,
            vec![Wanted {
                fingerprint: hash.clone(),
                bytes,
            }],
        )
        .unwrap();
        assert_eq!(files[&hash], moved);
        assert_eq!(fingerprint(&a).unwrap().2, hash);
    }
}
