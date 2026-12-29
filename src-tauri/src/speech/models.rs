//! A model is selected by the user or supplied inside the installed application.
//! Verify the complete file before each job. Never import a path from project JSON.
use super::{check, worker, Job};
use crate::{engine::Fallible, projects};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
    sync::{LazyLock, Mutex, OnceLock},
};
use tauri::{AppHandle, Manager};

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Model {
    Tiny,
    Base,
    Small,
    #[serde(rename = "large-v3-turbo-q5_0")]
    TurboQ5,
    #[serde(rename = "large-v3-turbo")]
    Turbo,
}

#[derive(Deserialize)]
struct Spec {
    name: Model,
    bytes: u64,
    ggml: String,
    // Some reproducible conversions match the upstream bytes exactly.
    converted: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Origin {
    Ggml,
    Converted,
}

#[derive(Deserialize, Serialize, Clone)]
struct Choice {
    path: PathBuf,
    origin: Origin,
}

#[derive(Serialize)]
pub struct Entry {
    name: Model,
    bytes: u64,
    filename: Option<String>,
    origin: Option<Origin>,
    available: bool,
    bundled: bool,
    problem: Option<Problem>,
}

#[derive(Serialize, Debug, PartialEq)]
#[serde(rename_all = "lowercase")]
enum Problem {
    Missing,
    Damaged,
}

#[derive(Serialize)]
pub struct Catalog {
    attached: Option<Model>,
    engine: bool,
    models: Vec<Entry>,
}

static LIST: LazyLock<Vec<Spec>> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../../../scripts/speech-models.json"))
        .expect("invalid built-in speech model manifest")
});
static LOCK: Mutex<()> = Mutex::new(());
type Choices = BTreeMap<Model, Choice>;

static BUNDLED: OnceLock<PathBuf> = OnceLock::new();

// Only this exact application resource is eligible for automatic discovery.
// Never walk the user's Desktop, Downloads, project or working directory.
pub fn configure(app: &AppHandle) {
    if let Ok(dir) = app.path().resource_dir() {
        let _ = BUNDLED.set(dir.join("models/ggml-large-v3-turbo-q5_0.bin"));
    }
}

fn bundle() -> Option<&'static Path> {
    let file = BUNDLED.get()?;
    // The resource is optional. A symlink must not redirect model discovery.
    file.symlink_metadata()
        .ok()?
        .is_file()
        .then_some(file.as_path())
}

fn path(root: &Path) -> PathBuf {
    root.join("speech-models.json")
}

fn read(root: &Path) -> Fallible<Choices> {
    match File::open(path(root)) {
        Ok(file) => serde_json::from_reader(file.take(65_536))
            .map_err(|_| "本机语音模型配置无法读取，请检查应用数据目录".into()),
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => Ok(Choices::new()),
        Err(_) => Err("无法访问语音模型设置".into()),
    }
}

fn list(values: &Choices) -> Catalog {
    catalog(values, bundle())
}

fn catalog(values: &Choices, bundled: Option<&Path>) -> Catalog {
    let models = LIST
        .iter()
        .map(|s| {
            let choice = values.get(&s.name);
            let supplied = bundled.filter(|_| s.name == Model::TurboQ5);
            let file = choice.map(|c| c.path.as_path()).or(supplied);
            let problem = file.and_then(|path| {
                if !path.is_absolute() {
                    return Some(Problem::Missing);
                }
                match path.metadata().ok() {
                    Some(m) if m.is_file() && m.len() == s.bytes => None,
                    Some(m) if m.is_file() => Some(Problem::Damaged),
                    _ => Some(Problem::Missing),
                }
            });
            Entry {
                name: s.name,
                bytes: s.bytes,
                filename: choice
                    .and_then(|v| v.path.file_name())
                    .map(|v| v.to_string_lossy().to_string()),
                origin: choice.map(|v| v.origin),
                available: file.is_some() && problem.is_none(),
                bundled: supplied.is_some(),
                problem,
            }
        })
        .collect();
    Catalog {
        engine: worker::engine().is_ok(),
        attached: None,
        models,
    }
}

fn change(root: &Path, update: impl FnOnce(&mut Choices)) -> Fallible<Catalog> {
    let _guard = LOCK.lock().map_err(|_| "模型设置暂不可用")?;
    let mut values = read(root)?;
    update(&mut values);
    let data = serde_json::to_vec(&values).map_err(|_| "无法写入语音模型设置")?;
    projects::atomic_write(&path(root), &data)?;
    Ok(list(&values))
}

const MISSING: &str = "模型文件已移动或不可读，请重新选择本地模型";
const DAMAGED: &str = "模型摘要不符，请重新选择完整的官方多语 GGML 文件";

fn inspect(path: &Path, job: Option<&Job>) -> Fallible<(Model, Origin)> {
    if !path.is_absolute()
        || !path.is_file()
        || !path
            .extension()
            .is_some_and(|v| v.eq_ignore_ascii_case("bin"))
    {
        return Err("请选择本地 .bin 模型文件".into());
    }
    let mut file = File::open(path).map_err(|_| MISSING)?;
    let info = file.metadata().map_err(|_| MISSING)?;
    let spec = LIST
        .iter()
        .find(|s| s.bytes == info.len())
        .ok_or("模型大小不符，请选择多语版 Tiny、Base、Small 或 Turbo 的完整 .bin 文件")?;
    let mut digest = Sha256::new();
    let mut buf = vec![0; 256 * 1024];
    let mut total = 0_u64;
    loop {
        if let Some(active) = job {
            check(&active.stop)?;
        }
        let n = file.read(&mut buf).map_err(|_| MISSING)?;
        if n == 0 {
            break;
        }
        total += n as u64;
        if total > spec.bytes {
            return Err(DAMAGED.into());
        }
        digest.update(&buf[..n]);
    }
    if total != spec.bytes
        || info.modified().ok() != fs::metadata(path).and_then(|m| m.modified()).ok()
    {
        return Err(DAMAGED.into());
    }
    let value = format!("{:x}", digest.finalize());
    if value == spec.ggml {
        Ok((spec.name, Origin::Ggml))
    } else if spec.converted.as_ref() == Some(&value) {
        Ok((spec.name, Origin::Converted))
    } else {
        Err(DAMAGED.into())
    }
}

pub(super) fn resolve(root: &Path, model: Model, job: &Job) -> Fallible<PathBuf> {
    resolve_with(root, model, job, bundle())
}

fn resolve_with(root: &Path, model: Model, job: &Job, bundled: Option<&Path>) -> Fallible<PathBuf> {
    let choice = read(root)?
        .remove(&model)
        .or_else(|| {
            bundled
                .filter(|_| model == Model::TurboQ5)
                .map(|path| Choice {
                    path: path.to_owned(),
                    origin: Origin::Ggml,
                })
        })
        .ok_or("请先选择本地语音模型")?;
    if !choice.path.is_file() {
        return Err(MISSING.into());
    }
    if inspect(&choice.path, Some(job))? != (model, choice.origin) {
        return Err(DAMAGED.into());
    }
    Ok(choice.path)
}

pub(super) fn attach(root: &Path, path: PathBuf) -> Fallible<Catalog> {
    let (name, origin) = inspect(&path, None)?;
    let mut catalog = change(root, |values| {
        values.insert(name, Choice { path, origin });
    })?;
    catalog.attached = Some(name);
    Ok(catalog)
}

async fn background(
    task: impl FnOnce() -> Fallible<Catalog> + Send + 'static,
) -> Fallible<Catalog> {
    tauri::async_runtime::spawn_blocking(task)
        .await
        .map_err(|_| "模型检查中断")?
}

#[tauri::command]
pub async fn speech_models(app: AppHandle) -> Fallible<Catalog> {
    background(move || Ok(list(&read(&projects::storage(&app)?)?))).await
}

#[tauri::command]
pub async fn attach_speech_model(app: AppHandle, path: PathBuf) -> Fallible<Catalog> {
    if !app.asset_protocol_scope().is_allowed(&path) {
        return Err("请通过文件选择器指定本地模型".into());
    }
    background(move || attach(&projects::storage(&app)?, path)).await
}

#[tauri::command]
pub async fn forget_speech_model(app: AppHandle, model: Model) -> Fallible<Catalog> {
    background(move || {
        change(&projects::storage(&app)?, |values| {
            values.remove(&model);
        })
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::speech::{Jobs, Scratch};

    fn recommended(catalog: &Catalog) -> &Entry {
        catalog
            .models
            .iter()
            .find(|entry| entry.name == Model::TurboQ5)
            .unwrap()
    }

    #[test]
    fn manual_choices_do_not_silently_switch_to_a_different_file() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let root = &dir.0;
        let job = Jobs::default().start("catalog".into()).unwrap();
        let broken = root.join("incomplete.bin");
        fs::write(&broken, b"bad").unwrap();
        let available = catalog(&Choices::new(), Some(&broken));
        assert_eq!(recommended(&available).problem, Some(Problem::Damaged));
        assert!(!recommended(&available).available);
        assert!(resolve_with(root, Model::TurboQ5, &job, Some(&broken)).is_err());
        assert!(resolve_with(root, Model::Small, &job, Some(&broken)).is_err());
        assert!(!path(root).exists());
        change(root, |values| {
            values.insert(
                Model::TurboQ5,
                Choice {
                    path: root.join("moved.bin"),
                    origin: Origin::Ggml,
                },
            );
        })
        .unwrap();
        let missing = catalog(&read(root).unwrap(), Some(&broken));
        assert_eq!(recommended(&missing).problem, Some(Problem::Missing));
        assert!(recommended(&missing).bundled);
        assert_eq!(
            resolve_with(root, Model::TurboQ5, &job, Some(&broken)).unwrap_err(),
            MISSING
        );
        assert_eq!(fs::read(&broken).unwrap(), b"bad");
    }

    #[test]
    fn missing_corrupt_and_forgotten_models_leave_manual_projects_and_files_alone() {
        let dir = Scratch::new(&std::env::temp_dir()).unwrap();
        let root = &dir.0;
        assert_eq!(LIST.len(), 5);
        let live = Jobs::default();
        let job = live.start("job".into()).unwrap();
        let sample = root.join("sample.bin");
        fs::write(&sample, b"incomplete").unwrap();
        assert!(attach(root, sample.clone()).err().unwrap().contains("大小"));
        let spec = &LIST[0];
        File::create(&sample).unwrap().set_len(spec.bytes).unwrap();
        assert!(attach(root, sample.clone()).err().unwrap().contains("摘要"));
        assert!(!path(root).exists());
        change(root, |v| {
            v.insert(
                spec.name,
                Choice {
                    path: sample.clone(),
                    origin: Origin::Ggml,
                },
            );
        })
        .unwrap();
        assert!(resolve(root, spec.name, &job).unwrap_err().contains("摘要"));
        let original = root.join("preserve.bin");
        fs::rename(&sample, &original).unwrap();
        assert!(!list(&read(root).unwrap()).models[0].available);
        assert!(resolve(root, spec.name, &job).unwrap_err().contains("移动"));
        change(root, |v| v.clear()).unwrap();
        assert!(read(root).unwrap().is_empty());
        assert!(original.exists());
    }
}
