//! 聊天图片独立加密。先写新图，原子提交主文档后才能回收旧图。
use super::*;
use std::path::Path;

static RETAINED: Mutex<Option<BTreeSet<String>>> = Mutex::new(None);

fn directory() -> PathBuf {
    root().join("secure/chat-images")
}

fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|parsed| parsed.to_string() == id)
}

fn visit(chats: &mut Value, mut f: impl FnMut(&str, &mut Value)) {
    for session in chats.as_array_mut().into_iter().flatten() {
        let mut attachments = |row: &mut Value| {
            let items = row.get_mut("attachments").and_then(Value::as_array_mut);
            for item in items.into_iter().flatten() {
                if let Some(id) = item["imageRef"]["id"]
                    .as_str()
                    .filter(|id| valid_id(id))
                    .map(str::to_owned)
                {
                    f(&id, item)
                }
            }
        };
        attachments(session);
        for message in session
            .get_mut("messages")
            .and_then(Value::as_array_mut)
            .into_iter()
            .flatten()
        {
            attachments(message)
        }
    }
}

fn read_image(dir: &Path, id: &str) -> Option<String> {
    let cipher = std::fs::read_to_string(dir.join(id)).ok()?;
    let bytes = with_key(|key| open(key, &format!("chat-image/{id}"), &cipher)).ok()?;
    std::str::from_utf8(&bytes).ok().map(str::to_owned)
}

pub(super) fn read(load: impl FnOnce() -> Result<Value, String>) -> Result<Value, String> {
    let _guard = RETAINED.lock();
    let mut chats = load()?;
    let dir = directory();
    // 单张图片丢失或校验失败不应导致整个会话无法恢复，保留引用以便还原备份。
    visit(&mut chats, |id, item| {
        if let Some(data) = read_image(&dir, id) {
            item["imageUrl"] = Value::String(data);
        }
    });
    Ok(chats)
}

fn collect(dir: &Path, keep: &BTreeSet<String>) {
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let name = entry.file_name();
            if let Some(id) = name.to_str() {
                if valid_id(id) && !keep.contains(id) {
                    let _ = std::fs::remove_file(entry.path());
                }
            }
        }
    }
}

pub(super) struct Writer(parking_lot::MutexGuard<'static, Option<BTreeSet<String>>>);

pub(super) fn begin_write() -> Writer {
    Writer(RETAINED.lock())
}

impl Writer {
    pub(super) fn write(
        mut self,
        data: Value,
        save: impl FnOnce(Value) -> Result<Value, String>,
    ) -> Result<Value, String> {
        commit(&directory(), &mut self.0, data, save)
    }
}

// Only the transport is incremental. Build the full document before checking
// attachments and committing the encrypted vault. Missing rows mean deletion.
pub(super) fn prepare(
    previous: &Vault,
    next: &mut Vault,
    data: &mut Value,
    ack_only: bool,
) -> Result<Vec<Option<usize>>, String> {
    const INVALID: &str = "聊天记录增量无效";
    let mut sources = Vec::new();
    if let Some(base) = data.get("chatBase") {
        if !ack_only || data.get("sessions").is_some() || !base.is_string() {
            return Err(INVALID.into());
        }
        if previous.chat_revision.as_deref() != base.as_str() {
            return Err("CHAT_SNAPSHOT_STALE".into());
        }
        let saved = previous.documents.get("agent_chats").and_then(Value::as_array).ok_or(INVALID)?;
        let mut rows = data["rows"].take();
        // Process every newly supplied object. Only numeric indices into this
        // exact, immutable, already protected snapshot can reuse stored values.
        protect_document(next, "agent_chats", &mut rows)?;
        let mut seen = BTreeSet::new();
        for row in rows.as_array_mut().ok_or(INVALID)? {
            if row.is_object() {
                sources.push(None);
                continue;
            }
            let index = row.as_u64().and_then(|n| usize::try_from(n).ok()).ok_or(INVALID)?;
            if !seen.insert(index) {
                return Err(INVALID.into());
            }
            *row = saved.get(index).filter(|v| v.is_object()).ok_or(INVALID)?.clone();
            sources.push(Some(index));
        }
        data["sessions"] = rows;
    } else {
        let chats = if data.is_object() { &mut data["sessions"] } else { data };
        protect_document(next, "agent_chats", chats)?;
    }
    next.chat_revision = ack_only.then(|| uuid::Uuid::new_v4().to_string());
    Ok(sources)
}

fn commit(
    dir: &Path,
    retained: &mut Option<BTreeSet<String>>,
    mut data: Value,
    save: impl FnOnce(Value) -> Result<Value, String>,
) -> Result<Value, String> {
    // 兼容旧版直接写入数组。新图片只随首次写入传输，普通检查点只包含引用。
    let mut images = Value::Null;
    if data.is_object() {
        images = data["images"].take();
        data = data["sessions"].take();
    }
    if !data.is_array() {
        return Err("聊天记录格式无效".into());
    }
    let mut keep = BTreeSet::new();
    visit(&mut data, |id, _| {
        keep.insert(id.to_owned());
    });
    let mut staged = Vec::new();
    let result = (|| {
        for (id, value) in images.as_object().into_iter().flatten() {
            if !keep.contains(id) {
                return Err("聊天图片引用无效".into());
            }
            let image = value
                .as_str()
                .filter(|s| s.starts_with("data:image/"))
                .ok_or("聊天图片格式无效")?;
            let path = dir.join(id);
            // 新图片使用随机标识，绝不覆盖旧快照正在使用的图片。
            if path.exists() {
                return Err("聊天图片标识冲突".into());
            }
            let cipher = with_key(|key| seal(key, &format!("chat-image/{id}"), image.as_bytes()))?;
            atomic_write(&path, cipher.as_bytes())?;
            staged.push(path);
        }
        save(data)
    })();
    if result.is_err() {
        for path in staged {
            let _ = std::fs::remove_file(path);
        }
    } else if retained.as_ref() != Some(&keep) {
        // 首次成功保存同时清理崩溃时尚未写入主文档的孤立图片。
        collect(dir, &keep);
        *retained = Some(keep);
    }
    result
}

#[cfg(test)]
mod tests {
    use super::*;

    fn batch(id: &str, image: &str) -> Value {
        json!({
            "sessions": [{"messages": [{"attachments": [{"imageRef": {"id": id}}]}]}],
            "images": { (id): image }
        })
    }

    #[test]
    fn incremental_transport_keeps_the_full_commit_atomic_and_protected() {
        let mut vault = Vault::default();
        vault.retired.push(("synthetic-value".into(), "{{secret:example}}".into()));
        let store = RwLock::new(Some(vault));
        let name = "agent_chats";
        let rows = json!([{"id":"a"}, {"id":"b","content":"synthetic-value"}, {"id":"drop"}]);
        let first = write_progress(&store, name, rows, true, |_| Ok(())).unwrap();
        let base = &first["chatRevision"];
        assert!(base.is_string());
        let patch = json!({"chatBase":base, "rows":[1,{"id":"c","content":"synthetic-value"},0]});
        let expected = json!([{"id":"b","content":"{{secret:example}}"},
            {"id":"c","content":"{{secret:example}}"},{"id":"a"}]);
        let failure = write_progress(&store, name, patch.clone(), true, |next| {
            assert_eq!(next.documents[name], expected);
            assert_eq!(serde_json::to_value(next).unwrap()["documents"][name], expected);
            let cached = store.try_read().unwrap();
            assert_eq!(cached.as_ref().unwrap().documents[name][2]["id"], "drop");
            Err("disk full".into())
        });
        assert_eq!(failure.unwrap_err(), "disk full");
        let committed = serde_json::to_value(store.read().as_ref().unwrap()).unwrap();
        assert_eq!(committed["documents"][name][2]["id"], "drop");
        assert!(!committed["documents"][name].to_string().contains("synthetic-value"));
        let second = write_progress(&store, name, patch.clone(), true, |next| {
            assert_eq!(next.documents[name], expected);
            // No transport state is serialized to disk.
            let saved = serde_json::to_value(next).unwrap();
            assert!(saved.get("chat_revision").is_none());
            assert_eq!(saved["documents"][name], expected);
            Ok(())
        }).unwrap();
        assert_ne!(*base, second["chatRevision"]);
        assert_eq!(write_progress(&store, name, patch, true, |_| panic!("stale write"))
            .unwrap_err(), "CHAT_SNAPSHOT_STALE");
        assert_eq!(store.read().as_ref().unwrap().documents[name], expected);
    }

    #[test]
    fn credential_change_invalidates_serialized_chat_rows() {
        let store = RwLock::new(Some(Vault::default()));
        let name = "agent_chats";
        let rows = json!([{"id":"a","content":"credential-before-rotation"}]);
        let first = write_progress(&store, name, rows.clone(), true, |_| Ok(())).unwrap();
        {
            let mut guard = store.write();
            let vault = guard.as_mut().unwrap();
            vault.retired.push(("credential-before-rotation".into(), "{{secret:new}}".into()));
            vault.chat_revision = None;
            scrub_stored_chats(vault);
            let saved = serde_json::to_value(&*vault).unwrap();
            assert_eq!(saved["documents"][name][0]["content"], "{{secret:new}}");
        }
        let patch = json!({"chatBase":first["chatRevision"],"rows":[0]});
        assert_eq!(write_progress(&store, name, patch, true, |_| panic!("stale write"))
            .unwrap_err(), "CHAT_SNAPSHOT_STALE");
        write_progress(&store, name, rows, true, |next| {
            let saved = serde_json::to_value(next).unwrap();
            assert_eq!(saved["documents"][name][0]["content"], "{{secret:new}}");
            Ok(())
        }).unwrap();
    }

    #[test]
    fn invalid_reuse_is_refused_before_images_or_vault_are_changed() {
        let mut previous = Vault::default();
        previous.chat_revision = Some("active".into());
        previous.documents.insert("agent_chats".into(), json!([{"id":"kept"}]));
        for mut invalid in [
            json!({"chatBase":"active","rows":[0,0]}),
            json!({"chatBase":"active","rows":[1]}),
            json!({"chatBase":"active","rows":[-1]}),
            json!({"chatBase":"active","rows":[null]}),
            json!({"chatBase":"active","rows":"missing"}),
            json!({"chatBase":"active","rows":[0],"sessions":[]}),
            json!({"chatBase":null,"rows":[0]}),
        ] {
            assert!(prepare(&previous, &mut Vault::default(), &mut invalid, true).is_err());
        }
        let mut patch = json!({"chatBase":"active","rows":[0]});
        assert!(prepare(&previous, &mut Vault::default(), &mut patch, false).is_err());
        previous.chat_revision = None;
        assert_eq!(prepare(&previous, &mut Vault::default(), &mut patch, true)
            .unwrap_err(), "CHAT_SNAPSHOT_STALE");
    }

    #[test]
    fn reused_chat_attachments_are_visited_before_collecting_images() {
        let dir = root().join(uuid::Uuid::new_v4().to_string());
        let id = uuid::Uuid::new_v4().to_string();
        let image = "data:image/png;base64,YQ==";
        let mut retained = None;
        let rows = commit(&dir, &mut retained, batch(&id, image), Ok).unwrap();
        let mut previous = Vault::default();
        previous.chat_revision = Some("active".into());
        previous.documents.insert("agent_chats".into(), rows);
        let mut patch = json!({"chatBase":"active", "rows":[{"id":"new"},0]});
        prepare(&previous, &mut Vault::default(), &mut patch, true).unwrap();
        let kept = commit(&dir, &mut retained, patch, Ok).unwrap();
        assert_eq!(kept[1]["messages"][0]["attachments"][0]["imageRef"]["id"], id);
        assert_eq!(read_image(&dir, &id).as_deref(), Some(image));
        commit(&dir, &mut retained, json!([]), Ok).unwrap();
        assert!(!dir.join(id).exists());
    }

    #[test]
    fn images_are_encrypted_and_bound_to_their_own_id() {
        let dir = root().join(uuid::Uuid::new_v4().to_string());
        let mut retained = None;
        let id = uuid::Uuid::new_v4().to_string();
        let image = "data:image/png;base64,ZmFrZQ==";
        let legacy = json!([{"attachments": [{"imageUrl": image}]}]);
        assert_eq!(
            commit(&dir, &mut retained, legacy.clone(), Ok).unwrap(),
            legacy
        );

        let chats = commit(&dir, &mut retained, batch(&id, image), Ok).unwrap();
        assert!(!chats.to_string().contains(image));
        let path = dir.join(&id);
        let cipher = std::fs::read_to_string(&path).unwrap();
        assert!(cipher.starts_with(PREFIX));
        assert!(!cipher.contains(image));
        assert_eq!(read_image(&dir, &id).as_deref(), Some(image));

        let other = uuid::Uuid::new_v4().to_string();
        std::fs::copy(&path, dir.join(&other)).unwrap();
        assert!(read_image(&dir, &other).is_none());
        // 重启后首次成功保存时回收孤立文件，不重写已保存的图片。
        commit(&dir, &mut None, chats.clone(), Ok).unwrap();
        assert!(!dir.join(&other).exists());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), cipher);

        assert!(commit(&dir, &mut retained, batch("../bad", image), Ok).is_err());
        assert!(commit(&dir, &mut retained, batch(&id, image), Ok).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), cipher);
        std::fs::remove_file(&path).unwrap();
        assert!(read_image(&dir, &id).is_none());
        assert_eq!(
            commit(&dir, &mut retained, chats.clone(), Ok).unwrap(),
            chats
        );
        std::fs::remove_dir(dir).unwrap();
    }

    #[test]
    fn failed_main_document_commit_preserves_the_previous_images() {
        let dir = root().join(uuid::Uuid::new_v4().to_string());
        let mut retained = None;
        let id = uuid::Uuid::new_v4().to_string();
        let other = uuid::Uuid::new_v4().to_string();
        let image = "data:image/png;base64,ZmFrZQ==";
        commit(&dir, &mut retained, batch(&id, image), Ok).unwrap();
        let replacement = batch(&other, image);
        let result = commit(&dir, &mut retained, replacement.clone(), |_| {
            assert!(dir.join(&id).exists() && dir.join(&other).exists());
            Err("模拟主文档保存失败".to_string())
        });
        assert!(result.is_err());
        assert!(dir.join(&id).exists());
        assert!(!dir.join(&other).exists());

        commit(&dir, &mut retained, replacement, Ok).unwrap();
        assert!(!dir.join(&id).exists());
        assert!(dir.join(&other).exists());
        commit(&dir, &mut retained, json!([]), Ok).unwrap();
        assert!(!dir.join(&other).exists());
        std::fs::remove_dir(dir).unwrap();
    }
}
