//! A narrow exception for a visible HTTPS sign-in widget. No arbitrary frame
//! selector, script, URL, text or click point is accepted from a caller.
use super::{cdp, lock, write_input, InputPurpose, STALE};
use crate::app_browser::windows_frames::{read, Frame};
use crate::webview2_input::{enable_focus, press_and_release, verified_site};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::{Mutex, OnceLock};
use tauri::{AppHandle, Webview};

const PROBE: &str = include_str!("login_frame.js");
const OWNER: &str = include_str!("../webview2_input/child_owner.js");
const GROUP: &str = "zerror-login-widget";
const AMBIGUOUS: &str = "多个登录表单同时可见，请先选择唯一的登录方式";

#[derive(Default)]
struct Attempt {
    binding: Value,
    account: bool,
    password: bool,
    submitted: bool,
    uncertain: bool,
}

impl Attempt {
    fn check(&self, field: &str) -> Result<(), String> {
        if self.uncertain {
            return Err("登录字段回执不确定，请核对当前页面，不要重复填写".into());
        }
        if self.submitted {
            return Err("已在此表单发送登录，请核对页面结果，不要重复登录".into());
        }
        match field {
            "account" if !self.account => Ok(()),
            "password" if !self.password => Ok(()),
            "submit" if self.account && self.password => Ok(()),
            "submit" => Err("当前表单尚未安全填写账号和密码".into()),
            _ => Err("该字段已填写或操作无效，请核对当前表单".into()),
        }
    }
}

// Keep the submit guard when switching away from a login method and back.
// Entries are tied to one top document, never to a credential or its value.
static STATE: OnceLock<Mutex<HashMap<String, Vec<Attempt>>>> = OnceLock::new();

pub(crate) fn forget(id: &str) {
    if let Some(state) = STATE.get() {
        state.lock().unwrap_or_else(|e| e.into_inner()).remove(id);
    }
}

fn attempt<T>(id: &str, binding: &Value, f: impl FnOnce(&mut Attempt) -> T) -> T {
    let mut rows = STATE
        .get_or_init(Default::default)
        .lock()
        .unwrap_or_else(|e| e.into_inner());
    let forms = rows.entry(id.to_owned()).or_default();
    forms.retain(|a| a.binding["topLoader"] == binding["topLoader"]);
    if let Some(row) = forms.iter_mut().find(|a| a.binding == *binding) {
        return f(row);
    }
    // A page replacing its form repeatedly is unstable. Fail closed until
    // navigation instead of forgetting an earlier submission.
    if forms.len() >= 16 {
        return f(&mut Attempt {
            uncertain: true,
            ..Default::default()
        });
    }
    forms.push(Attempt {
        binding: binding.clone(),
        ..Default::default()
    });
    f(forms.last_mut().unwrap())
}

fn allowed(root: &Frame, child: &Frame) -> bool {
    if child.path.is_empty() || child.path.contains('/') || root.origin == child.origin {
        return false;
    }
    let Some(domain) = verified_site(&root.url, &root.origin) else {
        return false;
    };
    // A sibling site cannot embed a different sibling's saved login. The
    // vault separately enforces an exact origin grant for the input itself.
    (root.origin == format!("https://{domain}") || root.origin == format!("https://www.{domain}"))
        && verified_site(&child.url, &child.origin).as_ref() == Some(&domain)
}

struct Form {
    binding: Value,
    info: Value,
    account: String,
    password: String,
    points: Value,
    origin: String,
}

async fn world(view: &Webview, frame: &Frame) -> Result<i64, String> {
    cdp(
        view,
        "Page.createIsolatedWorld",
        json!({
            "frameId":frame.id, "worldName":"ZError secure input"
        }),
    )
    .await?["executionContextId"]
        .as_i64()
        .ok_or_else(|| STALE.into())
}

async fn probe(
    view: &Webview,
    root: &Frame,
    context: i64,
    child: &Frame,
) -> Result<Option<Form>, String> {
    let backend = cdp(view, "DOM.getFrameOwner", json!({"frameId":child.id})).await?
        ["backendNodeId"]
        .as_i64()
        .filter(|n| *n > 0)
        .ok_or(STALE)?;
    let owner = cdp(
        view,
        "DOM.resolveNode",
        json!({
            "backendNodeId":backend, "executionContextId":context, "objectGroup":GROUP
        }),
    )
    .await?;
    let owner = owner["object"]["objectId"].as_str().ok_or(STALE)?;
    let shown = cdp(view,"Runtime.callFunctionOn",json!({
        "objectId":owner, "returnByValue":true,
        "functionDeclaration":"function(){const r=this.getBoundingClientRect();return this instanceof HTMLIFrameElement && !this.hasAttribute('sandbox') && this.isConnected && this.checkVisibility({opacityProperty:true, visibilityProperty:true}) && document.elementFromPoint(r.x+r.width/2,r.y+r.height/2)===this;}"
    })).await?;
    if shown["result"]["value"] != true {
        return Ok(None);
    }
    let child_context = world(view, child).await?;
    let raw = cdp(
        view,
        "Runtime.evaluate",
        json!({
            "contextId":child_context, "objectGroup":GROUP, "silent":true,
            "expression":format!("({PROBE})({})",json!(child.url))
        }),
    )
    .await?;
    if raw.get("exceptionDetails").is_some() {
        return Err(STALE.into());
    }
    let Some(object) = raw["result"]["objectId"].as_str() else {
        return Ok(None);
    };
    let properties = cdp(
        view,
        "Runtime.getProperties",
        json!({
            "objectId":object, "ownProperties":true, "generatePreview":false
        }),
    )
    .await?;
    let entries = properties["result"].as_array().ok_or(STALE)?;
    let prop = |name: &str, attr: &str| {
        entries
            .iter()
            .find(|p| p["name"] == name)
            .and_then(|p| p["value"][attr].as_str())
            .ok_or(STALE)
    };
    let info: Value = serde_json::from_str(prop("info", "value")?).map_err(|_| STALE)?;
    let mut binding = json!({
        "root":root.id,"topLoader":root.loader,"frameId":child.id,"loaderId":child.loader,
        "owner":backend,"kind":info["kind"],"origin":child.origin
    });
    for field in ["account", "password", "submit"] {
        let object = prop(field, "objectId")?;
        let node = cdp(
            view,
            "DOM.describeNode",
            json!({"objectId":object,"depth":0}),
        )
        .await?;
        binding[field] = json!(node["node"]["backendNodeId"]
            .as_i64()
            .filter(|n| *n > 0)
            .ok_or(STALE)?);
    }
    let projection = cdp(view, "Runtime.callFunctionOn", json!({
        "objectId":owner, "returnByValue":true,
        "functionDeclaration":format!("function(info,url){{return ['account','password','submit'].map(k=>info[k] && ({OWNER}).call(this,info[k],false,url))}}"),
        "arguments":[{"value":info},{"value":root.url}]
    })).await?;
    let points = &projection["result"]["value"];
    if !points
        .as_array()
        .is_some_and(|p| p.len() == 3 && p.iter().all(|v| v["ok"] == true))
    {
        return Ok(None);
    }
    Ok(Some(Form {
        binding,
        info,
        points: points.clone(),
        origin: child.origin.clone(),
        account: prop("account", "objectId")?.into(),
        password: prop("password", "objectId")?.into(),
    }))
}

async fn current(view: &Webview) -> Result<Option<Form>, String> {
    let rows = read(view).await?;
    let root = rows.first().ok_or(STALE)?;
    let candidates = rows
        .iter()
        .filter(|row| allowed(root, row))
        .collect::<Vec<_>>();
    if candidates.is_empty() {
        return Ok(None);
    }
    if candidates.len() > 8 {
        return Err("登录子页面过多，无法确认唯一表单".into());
    }
    let context = world(view, root).await?;
    let mut found = None;
    for child in candidates {
        if let Some(form) = probe(view, root, context, child).await? {
            if found.is_some() {
                return Err(AMBIGUOUS.into());
            }
            found = Some(form);
        }
    }
    if found.is_some() && rows != read(view).await? {
        return Err(STALE.into());
    }
    Ok(found)
}

async fn run(
    view: &Webview,
    id: &str,
    args: &Value,
    dispatched: &mut bool,
) -> Result<Value, String> {
    let field = args["action"].as_str().ok_or(STALE)?;
    let Some(form) = current(view).await? else {
        if field == "inspect" {
            return Ok(json!({"ok":true,"form":null}));
        }
        return Err(STALE.into());
    };
    if field == "inspect" {
        return Ok(attempt(id, &form.binding, |a| {
            json!({"ok":true,"form":{
                "binding":form.binding, "blocked":form.info["blocked"], "disabled":form.info["disabled"],
                "accountFilled":a.account && form.info["hasAccount"] == true,
                "passwordFilled":a.password && form.info["hasPassword"] == true, "submitted":a.submitted,
                "uncertain":a.uncertain, "signal":form.info["signal"],
            }})
        }));
    }
    if form.binding != args["binding"] {
        return Err(STALE.into());
    }
    if form.info["blocked"] != "" {
        return Err("登录页出现验证或拒绝提示，已停止填写和登录".into());
    }
    attempt(id, &form.binding, |a| a.check(field))?;
    let password = field == "password";
    let secret = if field == "submit" {
        if form.info["hasAccount"] != true || form.info["hasPassword"] != true {
            return Err("页面已清空登录字段，请重新核对表单".into());
        }
        if form.info["disabled"] != false {
            return Err("登录按钮尚未启用".into());
        }
        enable_focus(view).await?;
        None
    } else {
        let reference = args["secret_ref"]
            .as_str()
            .ok_or("缺少凭据引用")?
            .to_owned();
        let origin = form.origin.clone();
        Some(
            tauri::async_runtime::spawn_blocking(move || {
                crate::secret_vault::resolve_site_input(&reference, &origin, password)
            })
            .await
            .map_err(|_| "无法读取登录凭据")??,
        )
    };
    // Check the same DOM nodes and the hit test again after the vault/OS
    // round trip. Never reinterpret a stale reference as a CSS selector.
    let fresh = current(view).await?.ok_or(STALE)?;
    if fresh.binding != form.binding || fresh.points != form.points || fresh.info != form.info {
        return Err(STALE.into());
    }
    if let Some(value) = secret {
        let object = if password {
            &fresh.password
        } else {
            &fresh.account
        };
        let info = super::describe_input(view, object, InputPurpose::VerifiedLogin).await?;
        let kind = info["type"].as_str().ok_or(STALE)?;
        if info["origin"] != fresh.origin
            || password != (kind == "password")
            || !matches!(kind, "email" | "tel" | "text" | "number" | "password")
        {
            return Err(STALE.into());
        }
        crate::secret_browser::mark(id, fresh.binding["topLoader"].as_str().ok_or(STALE)?);
        *dispatched = true;
        // Set this before the asynchronous write so cancellation and lost
        // callbacks are as conservative as an explicit transport error.
        attempt(id, &fresh.binding, |a| a.uncertain = true);
        let filled = write_input(
            view, object, value.as_str(), &fresh.origin, kind, InputPurpose::VerifiedLogin,
        ).await?;
        let next = attempt(id, &fresh.binding, |a| {
            a.uncertain = false;
            if filled {
                if password {
                    a.password = true
                } else {
                    a.account = true
                }
            }
            if !a.account {
                "account"
            } else if !a.password {
                "password"
            } else {
                "submit"
            }
        });
        if !filled {
            return Ok(
                json!({"ok":false,"filled":false,"dispatched":false,"reason":"stale",
                "error":"登录输入框已变化或被遮挡，请先核对页面"}),
            );
        }
        return Ok(json!({"ok":true,"filled":true,"dispatched":true,"nextField":next}));
    }
    let point = &fresh.points[2];
    let (x, y) = point["x"].as_f64().zip(point["y"].as_f64()).ok_or(STALE)?;
    attempt(id, &fresh.binding, |a| {
        a.check(field)?;
        a.submitted = true;
        Ok::<(), String>(())
    })?;
    *dispatched = true;
    press_and_release(view, x, y, "left", 1, 1).await?;
    Ok(json!({"ok":true,"dispatched":true}))
}

pub(crate) async fn dispatch(app: &AppHandle, id: &str, args: &Value) -> Result<Value, String> {
    let _operation = lock(id).await;
    let view = crate::app_browser::find_browser(app, id)?;
    let mut dispatched = false;
    let result = run(&view, id, args, &mut dispatched).await;
    let _ = cdp(
        &view,
        "Runtime.releaseObjectGroup",
        json!({"objectGroup":GROUP}),
    )
    .await;
    match result {
        Err(error) if !dispatched => Ok(json!({
            "ok":false,"dispatched":false,"retry":false,"reason":"invalid","error":error
        })),
        other => other,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn frame(url: &str, path: &str) -> Frame {
        Frame {
            id: "f".into(),
            loader: "l".into(),
            path: path.into(),
            url: url.into(),
            origin: url::Url::parse(url).unwrap().origin().ascii_serialization(),
            name: String::new(),
        }
    }
    #[test]
    fn requires_canonical_https_parent_and_first_party_direct_child() {
        let top = frame("https://www.school.example.com/", ""); // A sibling, not the site's apex.
        let child = frame("https://login.example.com/", "0");
        assert!(!allowed(&top, &child));
        let root = frame("https://www.example.com/", "");
        assert!(allowed(&root, &child));
        for url in [
            "https://login.example.com.attacker.net/",
            "https://www.example.com/",
            "http://login.example.com/",
            "https://login.example.com:444/",
            "https://name@login.example.com/",
        ] {
            assert!(!allowed(&root, &frame(url, "0")));
        }
        assert!(!allowed(&root, &frame("https://login.example.com/", "1/0")));
        let mut opaque = child;
        opaque.origin = "null".into();
        assert!(!allowed(&root, &opaque));
    }
    #[test]
    fn switching_methods_does_not_reset_a_submission() {
        let id = "test-login-switch";
        let one = json!({"topLoader":"a","frameId":"1"});
        attempt(id, &one, |a| a.submitted = true);
        attempt(id, &json!({"topLoader":"a","frameId":"2"}), |a| {
            assert!(!a.submitted)
        });
        attempt(id, &one, |a| assert!(a.submitted));
        attempt(id, &json!({"topLoader":"b","frameId":"1"}), |a| {
            assert!(!a.submitted)
        });
        forget(id);
    }
    #[test]
    fn only_both_fields_in_the_same_live_form_authorize_one_click() {
        let mut a = Attempt::default();
        a.uncertain = true;
        assert!(a.check("password").is_err());
        assert!(a.check("account").is_err());
        a.uncertain = false;
        assert!(a.check("submit").is_err());
        a.password = true;
        assert!(a.check("password").is_err());
        assert!(a.check("submit").is_err());
        a.account = true;
        assert!(a.check("submit").is_ok());
        a.submitted = true;
        assert!(a.check("submit").is_err());
        assert!(a.check("account").is_err());
    }
}
