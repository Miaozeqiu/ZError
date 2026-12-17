//! 只有桌面选择附件或 CLI 显式附加时才创建授权。后续 Agent 读取不接收文件路径。
use super::documents::{doc_from_bytes, docx_from_reader, workbook_range};
use base64::Engine;
use ring::digest::{digest, Digest, SHA256};
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    fs::{self, File},
    io::{Cursor, Read},
    path::PathBuf,
    sync::{Mutex, OnceLock},
    time::{Duration, Instant, SystemTime},
};

const MAX_BYTES: u64 = 40 * 1024 * 1024;
const TTL: Duration = Duration::from_secs(3600);
const EXPIRED: &str = "附件授权已过期或不属于当前对话，请重新添加文件";
const CHANGED: &str = "附件已更换或不可用，请重新添加文件";

#[derive(Clone)]
struct Grant {
    session: String,
    path: PathBuf,
    ext: String,
    expires: Instant,
    size: u64,
    modified: SystemTime,
    fingerprint: Digest,
}

fn grants() -> std::sync::MutexGuard<'static, HashMap<String, Grant>> {
    static GRANTS: OnceLock<Mutex<HashMap<String, Grant>>> = OnceLock::new();
    GRANTS
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner())
}
fn bytes(file: File) -> Result<Vec<u8>, String> {
    let mut data = Vec::new();
    file.take(MAX_BYTES + 1)
        .read_to_end(&mut data)
        .map_err(|_| CHANGED)?;
    if data.len() as u64 > MAX_BYTES {
        return Err("附件超过 40 MB".into());
    }
    Ok(data)
}

#[tauri::command]
pub async fn grant_agent_document(session_id: String, path: String) -> Result<String, String> {
    let path = PathBuf::from(path);
    let ext = path
        .extension()
        .and_then(|e| e.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !path.is_absolute()
        || session_id.trim().is_empty()
        || !matches!(
            ext.as_str(),
            "xlsx" | "xls" | "docx" | "doc" | "pdf" | "txt" | "md" | "csv"
        )
    {
        return Err("请附加支持的本地文档，CLI 请提供绝对路径".into());
    }
    let path = fs::canonicalize(path).map_err(|_| CHANGED)?;
    if !path.is_file() {
        return Err(CHANGED.into());
    }
    let file = File::open(&path).map_err(|_| CHANGED)?;
    let meta = file.metadata().map_err(|_| CHANGED)?;
    if !meta.is_file() || meta.len() > MAX_BYTES {
        return Err("请选择不超过 40 MB 的普通文件".into());
    }
    let grant = Grant {
        session: session_id,
        path,
        ext,
        expires: Instant::now() + TTL,
        size: meta.len(),
        modified: meta.modified().map_err(|_| CHANGED)?,
        fingerprint: digest(&SHA256, &bytes(file)?),
    };
    let mut entries = grants();
    entries.retain(|_, item| item.expires > Instant::now());
    if entries.len() >= 1024 {
        return Err("打开的附件过多，请先关闭不需要的对话".into());
    }
    let id = uuid::Uuid::new_v4().to_string();
    entries.insert(id.clone(), grant);
    Ok(id)
}

#[tauri::command]
pub async fn revoke_agent_documents(session_id: String) {
    grants().retain(|_, grant| grant.session != session_id)
}

#[tauri::command]
pub async fn read_agent_document(
    session_id: String,
    file_id: String,
    action: String,
    start: Option<i32>,
    end: Option<i32>,
) -> Result<Value, String> {
    let grant = grants()
        .get(&file_id)
        .filter(|g| g.session == session_id && g.expires > Instant::now())
        .cloned()
        .ok_or(EXPIRED)?;
    let file = File::open(&grant.path).map_err(|_| CHANGED)?;
    let meta = file.metadata().map_err(|_| CHANGED)?;
    if !meta.is_file() || meta.len() != grant.size || meta.modified().ok() != Some(grant.modified) {
        return Err(CHANGED.into());
    }
    if action == "stat_local_file" {
        return Ok(json!({"size":grant.size}));
    }
    // 校验和解析使用同一份有界字节，路径被替换或指向其他文件时不向前端返回新内容。
    let data = bytes(file)?;
    if digest(&SHA256, &data).as_ref() != grant.fingerprint.as_ref() {
        return Err(CHANGED.into());
    }
    let start = start.unwrap_or(0);
    let end = end.unwrap_or(0);
    if !(0..=1000000).contains(&start) || end < start || end - start > 20000 {
        return Err("文档范围无效".into());
    }
    let slice = |paragraphs: Vec<String>| {
        let from = (start as usize).min(paragraphs.len());
        let to = (end as usize + 1).min(paragraphs.len());
        json!(&paragraphs[from..to])
    };
    let result = match (grant.ext.as_str(), action.as_str()) {
        ("xlsx" | "xls", "read_excel_range") => {
            let mut workbook = calamine::open_workbook_auto_from_rs(Cursor::new(data))
                .map_err(|_| "无法打开 Excel 文件")?;
            json!(workbook_range(&mut workbook, start, end)?)
        }
        ("docx", "read_docx_range") => slice(docx_from_reader(Cursor::new(data))?),
        ("doc", "read_doc_range") => slice(doc_from_bytes(data)?),
        ("pdf", "read_file_bytes") => {
            Value::String(base64::engine::general_purpose::STANDARD.encode(data))
        }
        ("txt" | "csv" | "md", "read_file_text") => Value::String(
            String::from_utf8(data).map_err(|_| "文本编码无效，请转换为 UTF-8 后重试")?,
        ),
        _ => return Err("文档类型与读取方式不符".into()),
    };
    if grant.expires <= Instant::now() || !grants().contains_key(&file_id) {
        return Err(EXPIRED.into());
    }
    Ok(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[tokio::test]
    async fn document_grant_is_bound_to_session_content_type_and_lifetime() {
        let session = uuid::Uuid::new_v4().to_string();
        let path = std::env::temp_dir().join(format!("{}.txt", session));
        fs::write(&path, "abc").unwrap();
        let grant = || grant_agent_document(session.clone(), path.to_string_lossy().into_owned());
        let read = |sid: &str, id: &str, kind: &str| {
            read_agent_document(sid.to_owned(), id.to_owned(), kind.to_owned(), None, None)
        };
        let id = grant().await.unwrap();
        assert_eq!(
            read(&session, &id, "read_file_text").await.unwrap(),
            json!("abc")
        );
        assert!(read("another", &id, "read_file_text").await.is_err());
        assert!(read(&session, &id, "read_excel_range").await.is_err());
        fs::write(&path, "xyz").unwrap();
        assert!(read(&session, &id, "read_file_text").await.is_err());
        let id = grant().await.unwrap();
        grants().get_mut(&id).unwrap().expires = Instant::now();
        assert!(read(&session, &id, "stat_local_file").await.is_err());
        let id = grant().await.unwrap();
        revoke_agent_documents(session.clone()).await;
        assert!(read(&session, &id, "read_file_text").await.is_err());
        fs::remove_file(path).unwrap();
    }
}
