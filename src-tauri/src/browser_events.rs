//! Native modal and download receipts are scoped to the browser tab.
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    cell::RefCell,
    collections::{HashMap, VecDeque},
    path::{Path, PathBuf},
    sync::{Mutex, OnceLock},
};
use tauri::{AppHandle, Emitter, Manager};

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Dialog {
    pub id: String,
    pub kind: &'static str,
    pub origin: String,
    pub message: String,
    pub default_text: String,
}

type Reply = Box<dyn FnOnce(bool, &str) -> Result<(), String>>;
thread_local! { static REPLIES: RefCell<HashMap<String, Reply>> = RefCell::new(HashMap::new()); }
fn dialogs() -> &'static Mutex<HashMap<String, Dialog>> {
    static DIALOGS: OnceLock<Mutex<HashMap<String, Dialog>>> = OnceLock::new();
    DIALOGS.get_or_init(Default::default)
}

pub fn dialog(id: &str) -> Option<Dialog> {
    dialogs().lock().ok()?.get(id).cloned()
}

pub fn open_dialog(
    app: &AppHandle,
    tab: &str,
    kind: &'static str,
    url: &str,
    message: &str,
    default_text: &str,
    reply: Reply,
) -> bool {
    let redacted = |text: &str, limit| {
        let value = Value::String(text.chars().take(limit).collect());
        crate::secret_vault::redact_best_effort(value)
            .as_str()
            .unwrap_or("")
            .to_owned()
    };
    let value = Dialog {
        id: uuid::Uuid::new_v4().to_string(),
        kind,
        origin: url::Url::parse(url)
            .ok()
            .map(|url| url.origin().ascii_serialization())
            .unwrap_or_default(),
        message: redacted(message, 1024),
        default_text: redacted(default_text, 256),
    };
    if let Ok(mut rows) = dialogs().lock() {
        if rows.contains_key(tab) {
            return false;
        }
        REPLIES.with(|callbacks| callbacks.borrow_mut().insert(tab.to_owned(), reply));
        rows.insert(tab.to_owned(), value.clone());
    } else {
        return false;
    }
    let _ = app.emit(
        "app-browser-dialog",
        json!({"browserId":tab,"dialog":value}),
    );
    true
}

pub fn clear_dialog(app: &AppHandle, tab: &str) {
    let removed = dialogs().lock().ok().and_then(|mut rows| rows.remove(tab));
    REPLIES.with(|callbacks| callbacks.borrow_mut().remove(tab));
    if removed.is_some() {
        let _ = app.emit("app-browser-dialog", json!({"browserId":tab,"dialog":null}));
    }
}

pub async fn answer_dialog(app: &AppHandle, tab: String, args: Value) -> Result<Value, String> {
    let expected = args["dialogId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or("缺少对话框 ID")?
        .to_owned();
    let accept = args["accept"].as_bool().ok_or("缺少确认或取消操作")?;
    let text = args["text"].as_str().unwrap_or("").to_owned();
    if text.len() > 4096 || text.contains('\0') {
        return Err("对话框输入内容无效".into());
    }
    let permit = crate::browser_control::current_permit();
    let (send, receive) = tokio::sync::oneshot::channel();
    let handle = app.clone();
    app.run_on_main_thread(move || {
        if send.is_closed() {
            return;
        }
        let result = (|| {
            if let Some(permit) = permit {
                permit.check()?;
            }
            let current = dialog(&tab)
                .filter(|current| current.id == expected)
                .ok_or("网页对话框已更换或关闭")?;
            if current.kind != "prompt" && !text.is_empty() {
                return Err("只有输入框可以填写文字".into());
            }
            let reply = REPLIES
                .with(|callbacks| callbacks.borrow_mut().remove(&tab))
                .ok_or("网页对话框已关闭")?;
            clear_dialog(&handle, &tab);
            reply(accept, &text)?;
            Ok(json!({"ok":true,"dialogId":expected,"accepted":accept}))
        })();
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(3), receive)
        .await
        .map_err(|_| "网页对话框响应超时")?
        .map_err(|_| "网页对话框回执丢失")?
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Download {
    id: String,
    name: String,
    status: &'static str,
    received_bytes: u64,
    total_bytes: Option<u64>,
    #[serde(skip)]
    key: String,
    #[serde(skip)]
    path: PathBuf,
}

fn downloads() -> &'static Mutex<HashMap<String, VecDeque<Download>>> {
    static DOWNLOADS: OnceLock<Mutex<HashMap<String, VecDeque<Download>>>> = OnceLock::new();
    DOWNLOADS.get_or_init(Default::default)
}

fn filename(name: &str) -> String {
    let name: String = name
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("")
        .chars()
        .filter(|ch| !ch.is_control())
        .take(64)
        .map(|ch| if "<>:\"|?*".contains(ch) { '_' } else { ch })
        .collect();
    let name = name.trim_matches(|ch| ch == '.' || ch == ' ');
    let stem = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    if name.is_empty() {
        "download".into()
    } else if matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
        || ["COM", "LPT"].iter().any(|prefix| {
            stem.strip_prefix(prefix)
                .is_some_and(|suffix| suffix.len() == 1 && suffix.as_bytes()[0].is_ascii_digit())
        })
    {
        format!("_{name}")
    } else {
        name.into()
    }
}

pub fn begin_download(app: &AppHandle, tab: &str, key: &str, suggested: &str) -> Option<PathBuf> {
    let mut all = downloads().lock().ok()?;
    let rows = all.entry(tab.to_owned()).or_default();
    if rows.len() >= 32 {
        let completed = rows.iter().position(|row| row.status != "in_progress")?;
        rows.remove(completed);
    }
    let id = uuid::Uuid::new_v4().to_string();
    let folder = app.path().download_dir().ok()?.join("ZError").join(&id);
    std::fs::create_dir_all(&folder).ok()?;
    let name = filename(suggested);
    let path = folder.join(&name);
    rows.push_back(Download {
        id,
        name,
        path: path.clone(),
        key: key.to_owned(),
        status: "in_progress",
        received_bytes: 0,
        total_bytes: None,
    });
    Some(path)
}

pub fn update_download(
    tab: &str,
    key: &str,
    path: Option<&Path>,
    status: &'static str,
    received: Option<u64>,
    total: Option<u64>,
) {
    if let Ok(mut all) = downloads().lock() {
        if let Some(rows) = all.get_mut(tab) {
            if let Some(row) = rows.iter_mut().find(|row| {
                row.key == key
                    && row.status == "in_progress"
                    && path.is_none_or(|path| row.path == path)
            }) {
                row.status = status;
                if let Some(size) = received.or_else(|| {
                    (status == "completed")
                        .then(|| row.path.metadata().ok().map(|meta| meta.len()))
                        .flatten()
                }) {
                    row.received_bytes = size;
                }
                if let Some(total) = total {
                    row.total_bytes = Some(total);
                }
            }
        }
    }
}

pub fn download_status(tab: &str) -> Value {
    json!({"ok":true,"downloads":downloads().lock().ok().as_ref().and_then(|all| all.get(tab)).map(|rows| rows.iter().rev().collect::<Vec<_>>()).unwrap_or_default()})
}

pub fn forget_downloads(tab: &str) {
    if let Ok(mut all) = downloads().lock() {
        all.remove(tab);
    }
}

#[cfg(test)]
mod tests {
    use super::filename;

    #[test]
    fn browser_download_filename_cannot_choose_a_directory_or_windows_device() {
        assert_eq!(filename("../../课程资料.pdf"), "课程资料.pdf");
        assert_eq!(filename("..\\NUL.txt"), "_NUL.txt");
        assert_eq!(filename(".."), "download");
        assert_eq!(filename("a:b\n"), "a_b");
    }
}
