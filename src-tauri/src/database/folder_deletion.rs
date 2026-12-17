use super::{conn::get_conn, questions::collect_folder_subtree_ids};
use rusqlite::{Connection, TransactionBehavior};

#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DeletionPreview {
    path: Vec<String>,
    parent_id: i64,
    subfolders: usize,
    questions: usize,
    revision: String,
}

// 授权范围包括祖先路径、整棵目录树及每一道题的 ID，避免数量相同但内容已换批。
fn inspect(conn: &Connection, id: i64, ids: &[i64]) -> Result<DeletionPreview, String> {
    if id <= 0 {
        return Err("默认文件夹不能被删除".into());
    }
    let mut digest = ring::digest::Context::new(&ring::digest::SHA256);
    let mut directory = conn
        .prepare("SELECT Name, COALESCE(ParentId,0) FROM Folders WHERE Id=?")
        .map_err(|e| e.to_string())?;
    let mut read_folder = |fid: i64| -> Result<(String, i64), String> {
        let (name, parent): (String, i64) = directory
            .query_row([fid], |row| Ok((row.get(0)?, row.get(1)?)))
            .map_err(|_| "文件夹或其父目录已不存在，请重新核对".to_string())?;
        digest.update(&fid.to_le_bytes());
        digest.update(&parent.to_le_bytes());
        digest.update(&name.len().to_le_bytes());
        digest.update(name.as_bytes());
        Ok((name, parent))
    };
    let (name, parent_id) = read_folder(id)?;
    let mut path = vec![name];
    let mut next = parent_id;
    let mut visited = std::collections::HashSet::from([id]);
    while next != 0 {
        if !visited.insert(next) {
            return Err("文件夹层级存在循环".into());
        }
        let (name, parent) = read_folder(next)?;
        path.push(name);
        next = parent;
    }
    path.reverse();
    for &fid in ids {
        read_folder(fid)?;
    }
    let mut statement = conn
        .prepare("SELECT Id FROM AIResponses WHERE FolderId=? ORDER BY Id")
        .map_err(|e| e.to_string())?;
    let mut questions: usize = 0;
    for &fid in ids {
        digest.update(&fid.to_le_bytes());
        let rows = statement
            .query_map([fid], |row| row.get::<_, i64>(0))
            .map_err(|e| e.to_string())?;
        for item in rows {
            digest.update(&item.map_err(|e| e.to_string())?.to_le_bytes());
            questions += 1;
        }
        digest.update(&questions.to_le_bytes());
    }
    use base64::Engine;
    Ok(DeletionPreview {
        path,
        parent_id,
        subfolders: ids.len() - 1,
        questions,
        revision: base64::engine::general_purpose::STANDARD.encode(digest.finish()),
    })
}

fn preview(conn: &Connection, id: i64) -> Result<DeletionPreview, String> {
    let mut ids = collect_folder_subtree_ids(conn, id)?;
    ids.sort_unstable();
    inspect(conn, id, &ids)
}

#[tauri::command]
pub async fn preview_folder_deletion(id: i64) -> Result<DeletionPreview, String> {
    let mut conn = get_conn()?;
    let tx = conn.transaction().map_err(|e| e.to_string())?;
    preview(&tx, id)
}

#[tauri::command]
pub async fn delete_folder(
    id: i64,
    delete_questions: bool,
    expected_revision: Option<String>,
) -> Result<(), String> {
    remove(
        &mut get_conn()?,
        id,
        delete_questions,
        expected_revision.as_deref(),
    )
}

fn remove(
    conn: &mut Connection,
    id: i64,
    delete_questions: bool,
    expected_revision: Option<&str>,
) -> Result<(), String> {
    let tx = conn
        .transaction_with_behavior(TransactionBehavior::Immediate)
        .map_err(|e| e.to_string())?;
    let mut ids = collect_folder_subtree_ids(&tx, id)?;
    let mut ordered = ids.clone();
    ordered.sort_unstable();
    let scope = inspect(&tx, id, &ordered)?;
    if expected_revision.is_some_and(|expected| expected != scope.revision) {
        return Err("确认后目录或题目已变化，未删除，请重新核对".into());
    }
    ids.reverse();
    for fid in ids {
        if delete_questions {
            tx.execute("DELETE FROM QuestionKnowledgeNodes WHERE QuestionId IN (SELECT Id FROM AIResponses WHERE FolderId = ?)", [fid]).map_err(|e|e.to_string())?;
            tx.execute("DELETE FROM AIResponses WHERE FolderId = ?", [fid])
                .map_err(|e| e.to_string())?;
        } else {
            tx.execute(
                "UPDATE AIResponses SET FolderId = ? WHERE FolderId = ?",
                [scope.parent_id, fid],
            )
            .map_err(|e| e.to_string())?;
        }
        tx.execute("DELETE FROM Folders WHERE Id = ?", [fid])
            .map_err(|e| e.to_string())?;
    }
    tx.commit().map_err(|e| e.to_string())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn fixture() -> Connection {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE Folders(Id INTEGER PRIMARY KEY, Name TEXT, ParentId INTEGER);
        CREATE TABLE AIResponses(Id INTEGER PRIMARY KEY, FolderId INTEGER);
        CREATE TABLE QuestionKnowledgeNodes(QuestionId INTEGER);
        INSERT INTO Folders VALUES (1,'理科',0),(2,'物理',1),(3,'运动',2);
        INSERT INTO AIResponses VALUES (11,2),(12,3); INSERT INTO QuestionKnowledgeNodes VALUES (11),(12);").unwrap();
        db
    }
    #[test]
    fn preview_matches_recursive_move_to_parent() {
        let mut db = fixture();
        let plan = preview(&db, 2).unwrap();
        assert_eq!(plan.path, vec!["理科", "物理"]);
        assert_eq!((plan.subfolders, plan.questions), (1, 2));
        remove(&mut db, 2, false, Some(&plan.revision)).unwrap();
        assert_eq!(
            db.query_row(
                "SELECT COUNT(*) FROM AIResponses WHERE FolderId=1",
                [],
                |r| r.get::<_, i64>(0)
            )
            .unwrap(),
            2
        );
        remove(&mut db, 1, true, None).unwrap();
        assert_eq!(
            db.query_row("SELECT COUNT(*) FROM QuestionKnowledgeNodes", [], |r| r
                .get::<_, i64>(0))
                .unwrap(),
            0
        );
    }
    #[test]
    fn refusal_after_scope_changed_and_rollback() {
        let mut db = fixture();
        assert!(preview(&db, 0).is_err());
        assert!(preview(&db, 9).is_err());
        let original = preview(&db, 2).unwrap();
        db.execute("UPDATE AIResponses SET Id=16 WHERE Id=12", [])
            .unwrap();
        assert!(remove(&mut db, 2, true, Some(&original.revision)).is_err());
        let changed = preview(&db, 2).unwrap();
        db.execute_batch("CREATE TRIGGER block BEFORE DELETE ON Folders WHEN OLD.Id=2 BEGIN SELECT RAISE(ABORT,'blocked'); END;").unwrap();
        assert!(remove(&mut db, 2, true, Some(&changed.revision)).is_err());
        assert_eq!(preview(&db, 2).unwrap().revision, changed.revision);
    }
}
