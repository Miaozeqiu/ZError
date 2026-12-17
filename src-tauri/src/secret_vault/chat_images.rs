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

pub(super) fn write(
    data: Value,
    save: impl FnOnce(Value) -> Result<Value, String>,
) -> Result<Value, String> {
    let mut retained = RETAINED.lock();
    commit(&directory(), &mut retained, data, save)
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
