//! Preserve same-origin native actions and allow plain text in a verified same-site child. The caller holds
//! the tab lock, has checked the credential guard and owns the automation epoch.
use super::{cdp, Value, Webview, LOCATE, STALE};
use crate::app_browser::windows_frames::{find_hint, read, select, Frame};
use serde_json::json;

const LOOKUP: &str = include_str!("child_lookup.js");
const LOCAL: &str = include_str!("child_local.js");
const TARGET: &str = include_str!("child_target.js");
const OWNER: &str = include_str!("child_owner.js");
const GROUP: &str = "zerror-child-input";

pub(super) fn requested(loc: &Value, root: &Value) -> bool {
    // A path from a same-origin script snapshot still uses its original DOM walk.
    if let Some(id) = loc.get("frameId") {
        return id != &root["id"];
    }
    loc["frame"].as_str().is_some_and(|s| !s.is_empty())
        && !loc["framePath"].as_str().is_some_and(|s| !s.is_empty())
}

pub(crate) fn site(url: &str, origin: &str) -> Option<String> {
    let parsed = url::Url::parse(url).ok()?;
    if parsed.scheme() != "https"
        || parsed.port().is_some()
        || !parsed.username().is_empty()
        || parsed.password().is_some()
        || parsed.origin().ascii_serialization() != origin.trim_end_matches('/')
    {
        return None;
    }
    psl::domain_str(parsed.domain()?).map(str::to_owned)
}

fn allow_cross_input(
    op: &str,
    path: &str,
    parent: (&str, &str),
    child: (&str, &str),
) -> Result<(), String> {
    if op != "fill" {
        return Err("当前不支持跨源子框点击，未发送任何点击事件".into());
    }
    if path.is_empty() || path.contains('/') {
        return Err("当前只能核实直接子框的输入位置，请重新读取页面".into());
    }
    let domain = site(parent.0, parent.1).ok_or("无法核实顶层页面的 HTTPS 来源")?;
    if child.1 == parent.1 || site(child.0, child.1).as_ref() != Some(&domain) {
        return Err("不允许在跨站或来源不明的子框中输入".into());
    }
    Ok(())
}

async fn world(view: &Webview, id: &str) -> Result<i64, String> {
    let world = cdp(
        view,
        "Page.createIsolatedWorld",
        json!({
            "frameId": id, "worldName": "zerror-native-input"
        }),
    )
    .await?;
    world["executionContextId"]
        .as_i64()
        .ok_or_else(|| STALE.into())
}

async fn owner_id(view: &Webview, child: &Frame) -> Result<i64, String> {
    let result = cdp(view, "DOM.getFrameOwner", json!({"frameId":child.id})).await?;
    result["backendNodeId"]
        .as_i64()
        .filter(|id| *id > 0)
        .ok_or_else(|| STALE.into())
}

struct Binding<'a> {
    view: &'a Webview,
    root: &'a Frame,
    child: &'a Frame,
    backend: i64,
    owner: &'a str,
    target: &'a str,
}

async fn inspect(
    view: &Webview,
    object: &str,
    function: &str,
    args: Value,
) -> Result<Value, String> {
    let reply = cdp(view, "Runtime.callFunctionOn", json!({
        "objectId":object, "functionDeclaration":function, "arguments":args, "returnByValue":true,
    })).await?;
    let value = &reply["result"]["value"];
    if value["ok"] != true {
        return Err(match value["reason"].as_str() {
            Some("not_found") => "目标 frame 中没有找到元素",
            Some("ambiguous") => "目标 frame 中元素不唯一",
            Some("private_input") => "禁止在子框中操作敏感字段",
            Some("focus_changed" | "selection_changed") => "子框输入焦点或选区已变化",
            Some("hidden" | "covered") => "子框或目标元素不可见或被遮挡",
            Some("disabled" | "readonly") => "子框控件不可编辑或已禁用",
            Some("stale") => STALE,
            _ => "无法核实子框或目标元素的身份与位置",
        }
        .into());
    }
    Ok(value.clone())
}

impl Binding<'_> {
    async fn verify(&self) -> Result<(), String> {
        let fresh = read(self.view).await?;
        if fresh.first() != Some(self.root)
            || !fresh.contains(self.child)
            || owner_id(self.view, self.child).await? != self.backend
        {
            return Err(STALE.into());
        }
        Ok(())
    }

    async fn point(&self, phase: &str) -> Result<(f64, f64), String> {
        self.verify().await?;
        let local = inspect(
            self.view,
            self.target,
            TARGET,
            json!([
                {"value":phase}, {"value":self.child.url}
            ]),
        )
        .await?;
        let point = inspect(self.view, self.owner, OWNER, json!([
            {"value":local}, {"value":matches!(phase, "focused" | "selected")}, {"value":self.root.url}
        ])).await?;
        point["x"]
            .as_f64()
            .zip(point["y"].as_f64())
            .ok_or_else(|| STALE.into())
    }

    async fn stable(&self, expected: (f64, f64), phase: &str) -> Result<(), String> {
        if self.point(phase).await? != expected {
            return Err("子框或目标元素的落点已变化".into());
        }
        Ok(())
    }

    async fn fill(&self, point: (f64, f64), text: &str) -> Result<Value, String> {
        crate::browser_cursor::show_webview_cursor(self.view, "type", point.0, point.1);
        cdp(self.view, "DOM.focus", json!({"objectId":self.target})).await?;
        self.stable(point, "focused").await?;
        if super::fill_selection(self.view, self.target, "select").await? != "range" {
            return Ok(super::selection_lost());
        }
        self.stable(point, "selected").await?;
        cdp(self.view, "Input.insertText", json!({"text":text})).await?;
        self.verify().await?;
        let reply = cdp(self.view,"Runtime.callFunctionOn",json!({
            "objectId":self.target,
            "functionDeclaration":"function(text){return this.isConnected && this.ownerDocument===document && this.value===text;}",
            "arguments":[{"value":text}],"returnByValue":true
        })).await?;
        if reply["result"]["value"] != true {
            return Err("子框填写结果未通过核对".into());
        }
        Ok(json!({"ok":true,"dispatched":true,"filled":true,"length":text.encode_utf16().count()}))
    }
}

async fn run(
    view: &Webview,
    root: &Value,
    loc: &Value,
    op: &str,
    args: &Value,
) -> Result<Value, String> {
    if loc.get("backend").is_some_and(|v| !v.is_null())
        || loc.get("frameId").is_some() != loc.get("loaderId").is_some()
        || !matches!(loc["by"].as_str(), Some("css" | "text" | "role" | "label"))
        || loc["value"]
            .as_str()
            .is_none_or(|v| v.is_empty() || v.len() > 4096)
        || loc
            .get("nth")
            .is_some_and(|v| v.as_u64().is_none_or(|n| n == 0))
    {
        return Err("子框输入定位条件无效，请核对 frameId 和 loaderId".into());
    }
    let fill = op == "fill";
    let text = if fill {
        args["text"]
            .as_str()
            .filter(|s| !s.contains("{{secret:"))
            .ok_or("子框需要普通文本")?
    } else {
        ""
    };
    let rows = read(view).await?;
    let parent = rows.first().ok_or(STALE)?;
    if root["id"] != parent.id || root["loaderId"] != parent.loader {
        return Err(STALE.into());
    }
    let top_context = world(view, &parent.id).await?;
    // Resolve once, before any input. An exact identity cannot fall back to a
    // matching name, path, URL or same-origin node in another frame.
    let (candidate, local_owner) = if loc.get("frameId").is_some() {
        (
            Some(select(view, &rows, &json!({"locator":loc})).await?),
            None,
        )
    } else {
        let hint = loc["frame"]
            .as_str()
            .filter(|s| !s.is_empty())
            .ok_or(STALE)?;
        let raw = cdp(
            view,
            "Runtime.evaluate",
            json!({
                "contextId":top_context, "objectGroup":GROUP, "returnByValue":false,
                "expression":format!("({LOOKUP})({})",json!(hint))
            }),
        )
        .await?;
        if raw["result"]["value"] == "ambiguous" {
            return Err("目标 frame 不唯一，请使用 frameId 和 loaderId".into());
        }
        let object = raw["result"]["objectId"].as_str().map(str::to_owned);
        (find_hint(view, &rows, hint).await?, object)
    };
    let backend = match candidate {
        Some(child) => Some(owner_id(view, child).await?),
        None => None,
    };
    let owner =
        match local_owner {
            Some(owner) => {
                if let Some(expected) = backend {
                    let node = cdp(
                        view,
                        "DOM.describeNode",
                        json!({"objectId":owner,"depth":0}),
                    )
                    .await?;
                    if node["node"]["backendNodeId"].as_i64() != Some(expected) {
                        return Err("目标 frame 不唯一或已变化，请重新读取".into());
                    }
                }
                owner
            }
            None => {
                let backend = backend.ok_or("找不到指定的目标 frame，请重新读取")?;
                let resolved = cdp(view, "DOM.resolveNode", json!({
                "backendNodeId":backend, "executionContextId":top_context, "objectGroup":GROUP
            })).await?;
                resolved["object"]["objectId"]
                    .as_str()
                    .ok_or(STALE)?
                    .to_owned()
            }
        };
    let result = cdp(view, "Runtime.callFunctionOn", json!({
        "objectId":owner, "objectGroup":GROUP, "returnByValue":false,
        "functionDeclaration":format!("function(loc){{return ({LOCAL}).call(this, loc, {LOCATE})}}"),
        "arguments":[{"value":loc}]
    })).await?;
    let fresh = read(view).await?;
    if fresh.first() != Some(parent) || candidate.is_some_and(|frame| !fresh.contains(frame)) {
        return Err(STALE.into());
    }
    if let Some(object) = result["result"]["objectId"].as_str() {
        // Same-origin, including nested editors, inherited documents and local
        // development URLs. Only the original native action can dispatch here.
        let mut reply = super::act(view, root, object, op, args)
            .await
            .unwrap_or_else(
                |error| json!({"ok":false,"dispatched":true,"error":error,"reason":"unstable"}),
            );
        reply["retry"] = json!(false);
        return Ok(reply);
    }
    if result["result"]["subtype"] != "null" {
        return Err(STALE.into());
    }
    let child = candidate.ok_or("无法核实目标 frame 的文档身份")?;
    allow_cross_input(
        op,
        &child.path,
        (&parent.url, &parent.origin),
        (&child.url, &child.origin),
    )?;
    let backend = backend.ok_or(STALE)?;
    let owner = owner.as_str();
    let context = world(view, &child.id).await?;
    let raw = cdp(
        view,
        "Runtime.evaluate",
        json!({
            "contextId":context, "objectGroup":GROUP, "returnByValue":false,
            "expression":format!("({LOCATE})({loc},true)")
        }),
    )
    .await?;
    let target = raw["result"]["objectId"].as_str().ok_or(STALE)?;
    let binding = Binding {
        view,
        root: parent,
        child,
        backend,
        owner,
        target,
    };
    binding.verify().await?;
    inspect(
        view,
        owner,
        OWNER,
        json!([{"value":null},{"value":false},{"value":parent.url}]),
    )
    .await?;
    let point = binding.point("scroll").await?;
    tokio::time::sleep(std::time::Duration::from_millis(32)).await;
    binding.stable(point, "check").await?;
    let result = binding.fill(point, text).await;
    let mut value = result.unwrap_or_else(|error| {
        json!({
            "ok":false, "reason":"unstable", "error":error, "dispatched":true, "retry":false
        })
    });
    value["frameId"] = json!(child.id);
    value["loaderId"] = json!(child.loader);
    Ok(value)
}

pub(super) async fn dispatch(
    view: &Webview,
    root: &Value,
    loc: &Value,
    op: &str,
    args: &Value,
) -> Result<Value, String> {
    let result = run(view, root, loc, op, args).await;
    let _ = cdp(
        view,
        "Runtime.releaseObjectGroup",
        json!({"objectGroup":GROUP}),
    )
    .await;
    Ok(result.unwrap_or_else(|error| json!({"ok":false,"error":error,"dispatched":false,"retry":false,"reason":"invalid"})))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_only_explicit_unscoped_hints_or_exact_child_identities() {
        let root = json!({"id":"main"});
        for locator in [
            json!({}),
            json!({"frameId":"main", "loaderId":"main-doc"}),
            json!({"frame":"old-name", "framePath":"0/1"}),
        ] {
            assert!(!requested(&locator, &root));
        }
        for locator in [
            json!({"frame":"/chapter/test/home"}),
            json!({"frameId":"child","loaderId":"doc"}),
        ] {
            assert!(requested(&locator, &root));
        }
    }

    #[test]
    fn cross_origin_never_clicks_and_only_accepts_a_direct_same_site_text_target() {
        let parent = ("https://one.example.org/index", "https://one.example.org");
        let child = ("https://two.example.org/form", "https://two.example.org");
        let third = ("https://two.other.org/form", "https://two.other.org");
        assert!(allow_cross_input("fill", "0", parent, child).is_ok());
        assert!(allow_cross_input("click", "0", parent, child)
            .unwrap_err()
            .contains("不支持跨源"));
        assert!(allow_cross_input("fill", "0/1", parent, child).is_err());
        assert!(allow_cross_input("fill", "0", parent, third).is_err());
        assert!(allow_cross_input("fill", "0", parent, parent).is_err());
    }

    #[test]
    fn allows_an_actual_https_site_not_an_opaque_origin_or_suffix_lookalike() {
        let root = site(
            "https://courses.example.com/course/index",
            "https://courses.example.com",
        )
        .unwrap();
        assert_eq!(
            site(
                "https://course-quiz.example.com/chapter/test/home",
                "https://course-quiz.example.com"
            ),
            Some(root.clone())
        );
        for (url, origin) in [
            ("https://courses.example.com/", "null"),
            ("https://courses.example.com/", "https://quiz.example.com"),
            ("http://courses.example.com/", "http://courses.example.com"),
            (
                "https://courses.example.com:8443/",
                "https://courses.example.com:8443",
            ),
            (
                "https://name@courses.example.com/",
                "https://courses.example.com",
            ),
            ("https://127.0.0.1/", "https://127.0.0.1"),
        ] {
            assert!(site(url, origin).is_none());
        }
        assert_ne!(
            site(
                "https://example.com.other.org/",
                "https://example.com.other.org"
            ),
            Some(root)
        );
        assert_ne!(
            site("https://one.github.io/", "https://one.github.io"),
            site("https://two.github.io/", "https://two.github.io")
        );
    }
}
