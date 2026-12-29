//! Windows frame discovery and targeted reads. Never share a JS world with
//! the fixed website_document commands or a context from a different loader.
use serde_json::{json, Value};

const STALE: &str = "目标 frame 文档已更换，请重新读取页面快照";
const MISSING: &str = "目标 frame 不存在或不唯一，请使用快照中的 frameId";

#[derive(Debug, PartialEq, Eq)]
pub(crate) struct Frame {
    pub(crate) id: String,
    pub(crate) loader: String,
    pub(crate) url: String,
    pub(crate) origin: String,
    pub(crate) name: String,
    pub(crate) path: String,
}

fn frames(tree: &Value) -> Result<Vec<Frame>, String> {
    fn walk(node: &Value, path: String, out: &mut Vec<Frame>) -> Result<(), String> {
        if path.split('/').count() > 16 || out.len() >= 128 {
            return Err("页面包含过多文档".into());
        }
        let row = &node["frame"];
        let text = |key: &str| row[key].as_str().unwrap_or_default().to_owned();
        let id = text("id");
        let loader = text("loaderId");
        // A just-created child can still be waiting for its first document. Do not
        // publish a partial identity, or drop usable controls elsewhere on the page.
        if !path.is_empty() && (loader.is_empty() || text("url").is_empty()) {
            return Ok(());
        }
        if id.is_empty() || loader.is_empty() || out.iter().any(|f| f.id == id) {
            return Err(STALE.into());
        }
        out.push(Frame {
            id,
            loader,
            url: super::documents::cdp_frame_url(row),
            origin: text("securityOrigin"),
            name: text("name"),
            path: path.clone(),
        });
        for (i, child) in node["childFrames"]
            .as_array()
            .into_iter()
            .flatten()
            .enumerate()
        {
            let next = if path.is_empty() {
                i.to_string()
            } else {
                format!("{path}/{i}")
            };
            walk(child, next, out)?;
        }
        Ok(())
    }
    let mut rows = Vec::new();
    walk(&tree["frameTree"], String::new(), &mut rows)?;
    Ok(rows)
}

fn snapshot(rows: &[Frame], args: &Value) -> Result<Value, String> {
    if rows[0].url != args["url"].as_str().unwrap_or_default() {
        return Err(STALE.into());
    }
    let limit = args["maxFrames"].as_u64().unwrap_or(8).min(8) as usize;
    let hint = args["frame"].as_str().unwrap_or_default();
    let mut children: Vec<_> = rows.iter().skip(1).collect();
    if !hint.is_empty() {
        children.sort_by_key(|f| {
            !(f.id == hint || f.name == hint || f.path == hint || f.url.contains(hint))
        });
    }
    let items: Vec<_> = children.iter().take(limit).map(|f| json!({
        "frameId": f.id, "loaderId": f.loader, "framePath": f.path, "url": f.url, "name": f.name
    })).collect();
    Ok(json!({ "frames": items, "framesCapped": children.len() > limit }))
}

// An exact locator must never be silently reinterpreted as a hint.
fn exact<'a>(rows: &'a [Frame], args: &Value) -> Result<Option<&'a Frame>, String> {
    let Some(locator) = args.get("locator") else {
        return Ok(None);
    };
    let id = locator["frameId"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(MISSING)?;
    let row = rows.iter().find(|f| f.id == id).ok_or(MISSING)?;
    if locator
        .get("loaderId")
        .is_some_and(|value| value.as_str() != Some(row.loader.as_str()))
    {
        return Err(STALE.into());
    }
    Ok(Some(row))
}

fn hint_match(frame: &Frame, hint: &str, attributes: &Value) -> bool {
    !frame.path.is_empty()
        && !hint.is_empty()
        && (frame.name == hint
            || frame.path == hint
            || frame.url.contains(hint)
            || attributes.as_array().is_some_and(|attrs| {
                attrs.chunks_exact(2).any(|pair| {
                    matches!(pair[0].as_str(), Some("id" | "name" | "mid" | "data-mid"))
                        && pair[1].as_str() == Some(hint)
                })
            }))
}

fn unique<'a>(hits: &[&'a Frame]) -> Result<&'a Frame, String> {
    match hits {
        [frame] => Ok(*frame),
        _ => Err(MISSING.into()),
    }
}

#[cfg(windows)]
async fn call(view: &tauri::Webview, method: &'static str, args: Value) -> Result<Value, String> {
    crate::webview2::call(
        view,
        method,
        zeroize::Zeroizing::new(args.to_string()),
        "目标 frame 读取失败",
    )
    .await
}

#[cfg(windows)]
pub(crate) async fn read(view: &tauri::Webview) -> Result<Vec<Frame>, String> {
    frames(&call(view, "Page.getFrameTree", json!({})).await?)
}

#[cfg(windows)]
pub(super) async fn identities(view: &tauri::Webview, args: &Value) -> Result<Value, String> {
    snapshot(&read(view).await?, args)
}

#[cfg(windows)]
pub(crate) async fn select<'a>(
    view: &tauri::Webview,
    rows: &'a [Frame],
    args: &Value,
) -> Result<&'a Frame, String> {
    if let Some(row) = exact(rows, args)? {
        return Ok(row);
    }
    let hint = args["frame"]
        .as_str()
        .filter(|s| !s.is_empty())
        .ok_or(MISSING)?;
    find_hint(view, rows, hint)
        .await?
        .ok_or_else(|| MISSING.to_owned())
}

#[cfg(windows)]
pub(crate) async fn find_hint<'a>(
    view: &tauri::Webview,
    rows: &'a [Frame],
    hint: &str,
) -> Result<Option<&'a Frame>, String> {
    if let Some(row) = rows.iter().skip(1).find(|f| f.id == hint) {
        return Ok(Some(row));
    }
    let mut hits = Vec::new();
    for row in rows.iter().skip(1) {
        if !hint_match(row, hint, &Value::Null) {
            // The owner element's HTML id/mid is not necessarily the CDP frame name.
            let owner = call(view, "DOM.getFrameOwner", json!({"frameId": row.id})).await?;
            let backend = owner["backendNodeId"].as_i64().ok_or(STALE)?;
            let node = call(
                view,
                "DOM.describeNode",
                json!({"backendNodeId": backend, "depth": 0}),
            )
            .await?;
            if !hint_match(row, hint, &node["node"]["attributes"]) {
                continue;
            }
        }
        hits.push(row);
        if hits.len() > 1 {
            break;
        }
    }
    if hits.is_empty() {
        Ok(None)
    } else {
        unique(&hits).map(Some)
    }
}

fn is_current(initial: &[Frame], fresh: &[Frame], selected: &Frame) -> bool {
    initial.first() == fresh.first() && fresh.contains(selected)
}

#[cfg(windows)]
pub(super) async fn evaluate(view: &tauri::Webview, args: &Value) -> Result<Value, String> {
    let script = args["script"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty() && s.len() <= 400_000)
        .ok_or("目标 frame 脚本为空或过长")?;
    let rows = read(view).await?;
    let frame = select(view, &rows, args).await?;
    let world = call(
        view,
        "Page.createIsolatedWorld",
        json!({
            "frameId": frame.id, "worldName": "zerror-frame-read"
        }),
    )
    .await?;
    let context = world["executionContextId"].as_i64().ok_or(STALE)?;
    let fresh = read(view).await?;
    if !is_current(&rows, &fresh, frame) {
        return Err(STALE.into());
    }
    let reply = call(
        view,
        "Runtime.evaluate",
        json!({
            "contextId": context, "expression": script, "returnByValue": true,
            "awaitPromise": false, "userGesture": false
        }),
    )
    .await?;
    let value = &reply["result"]["value"];
    if value.to_string().len() > 128 * 1024 {
        return Err("目标 frame 回执过大，请缩小读取范围".into());
    }
    Ok(json!({ "ok": true, "result": value }))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tree() -> Value {
        json!({"frameTree":{
            "frame":{"id":"main", "loaderId":"top-doc", "url":"https://course.test/"},
            "childFrames":[
                {"frame":{"id":"a", "loaderId":"doc1", "url":"https://child.test/course", "name":"lesson"},
                 "childFrames":[{"frame":{"id":"nested", "loaderId":"doc2", "url":"https://child.test/page", "urlFragment":"#x"}}]},
                {"frame":{"id":"b", "loaderId":"doc3", "url":"https://child.test/course", "name":"lesson"}},
                {"frame":{"id":"loading", "loaderId":"", "url":"about:blank"}}
            ]
        }})
    }

    #[test]
    fn identities_are_bounded_and_do_not_treat_a_path_as_a_frame_id() {
        let rows = frames(&tree()).unwrap();
        assert_eq!(rows.len(), 4);
        let page = snapshot(
            &rows,
            &json!({"url":"https://course.test/", "frame":"nested", "maxFrames":1}),
        )
        .unwrap();
        assert_eq!(
            page["frames"],
            json!([{"frameId":"nested","loaderId":"doc2","framePath":"0/0","name":"","url":"https://child.test/page#x"}])
        );
        assert_eq!(page["framesCapped"], true);
        assert!(snapshot(&rows, &json!({"url":"https://other.test/"})).is_err());
        let mut invalid = tree();
        invalid["frameTree"]["childFrames"][1]["frame"]["id"] = json!("a");
        assert!(frames(&invalid).is_err());
    }

    #[test]
    fn stale_or_missing_exact_identity_never_falls_back_to_the_hint() {
        let rows = frames(&tree()).unwrap();
        for locator in [
            json!({"frameId":"a","loaderId":"old"}),
            json!({"frameId":"gone"}),
            json!({"loaderId":"doc1"}),
        ] {
            assert!(exact(&rows, &json!({"locator":locator, "frame":"lesson"})).is_err());
        }
        let found = exact(&rows, &json!({"locator":{"frameId":"a","loaderId":"doc1"}}))
            .unwrap()
            .unwrap();
        let mut changed = tree();
        changed["frameTree"]["childFrames"][0]["frame"]["loaderId"] = json!("doc4");
        assert!(!is_current(&rows, &frames(&changed).unwrap(), found));
        changed = tree();
        changed["frameTree"]["frame"]["loaderId"] = json!("top-doc2");
        assert!(!is_current(&rows, &frames(&changed).unwrap(), found));
        assert!(is_current(&rows, &rows, found));
    }

    #[test]
    fn hints_require_a_unique_child_and_accept_html_owner_ids() {
        let rows = frames(&tree()).unwrap();
        for hint in ["course", "lesson", "missing"] {
            let hits: Vec<_> = rows
                .iter()
                .filter(|f| hint_match(f, hint, &Value::Null))
                .collect();
            assert!(unique(&hits).is_err());
        }
        assert!(!hint_match(&rows[0], "course", &Value::Null));
        for attribute in ["id", "name", "mid", "data-mid"] {
            assert!(hint_match(
                &rows[1],
                "frame_content",
                &json!([attribute, "frame_content"])
            ));
        }
        assert!(!hint_match(
            &rows[1],
            "frame_content",
            &json!(["title", "frame_content"])
        ));
        assert!(hint_match(&rows[2], "0/0", &Value::Null));
        assert_eq!(unique(&[&rows[2]]).unwrap().id, "nested");
    }
}
