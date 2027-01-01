//! Fixed locator probes followed by CDP input. No page script dispatches clicks or keystrokes.
use serde_json::{json, Value};
use tauri::{AppHandle, Webview};
use zeroize::Zeroizing;

const LOCATE: &str = concat!(
    "((loc, doc) => (",
    include_str!("webview2_input.js"),
    ")(loc, doc, ",
    include_str!("webview2_input/shadow.js"),
    "))"
);
const STALE: &str = "页面文档已变化，请重新读取后操作";
mod child;
mod navigation;
pub(crate) use child::site as verified_site;

async fn cdp(view: &Webview, method: &'static str, args: Value) -> Result<Value, String> {
    crate::webview2::call(
        view,
        method,
        Zeroizing::new(args.to_string()),
        "Windows CDP 输入操作失败",
    )
    .await
}

async fn frame(view: &Webview) -> Result<Value, String> {
    let tree = cdp(view, "Page.getFrameTree", json!({})).await?;
    let row = tree["frameTree"]["frame"].clone();
    if row["id"].as_str().is_none() || row["loaderId"].as_str().is_none() {
        return Err(STALE.into());
    }
    Ok(row)
}

async fn verify(view: &Webview, expected: &Value) -> Result<(), String> {
    let current = frame(view).await?;
    if current["id"] != expected["id"]
        || current["loaderId"] != expected["loaderId"]
        || crate::app_browser::cdp_frame_url(&current) != crate::app_browser::cdp_frame_url(expected)
    {
        return Err(STALE.into());
    }
    Ok(())
}

// A package releases its document lock before native input reacquires it.
// Recheck the full identity in that gap, including SPA and hash navigation.
fn matches_scoped_root(frame: &Value, expected: &Value) -> bool {
    frame["id"] == expected["frameId"]
        && frame["loaderId"] == expected["loaderId"]
        && expected["url"].as_str().is_some_and(|url| {
            !url.is_empty() && crate::app_browser::cdp_frame_url(frame) == url
        })
}

// Call only at a document check *before* pressing. Never translate input,
// release or transport errors into permission to replay the operation.
fn click_preflight_error(error: String, count: u8) -> Result<Value, String> {
    if count == 1 && error == STALE {
        return Ok(json!({"ok":false, "reason":"stale", "dispatched":false, "retry":false, "error":error}));
    }
    Err(error)
}

const PROBE: &str = include_str!("webview2_input/probe.js");

// 仅重试设置焦点模拟和对同一 DOM 对象的落点检查。不得重放输入、填写或提交。
async fn preflight<F, Fut>(mut inspect: F) -> Result<Value, String>
where
    F: FnMut() -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    match inspect().await {
        Err(error) if error.ends_with("[Runtime.callFunctionOn: timeout]")
            || error.ends_with("[Emulation.setFocusEmulationEnabled: timeout]") => inspect().await,
        result => result,
    }
}

pub(crate) async fn enable_focus(view: &Webview) -> Result<(), String> {
    preflight(|| cdp(view, "Emulation.setFocusEmulationEnabled", json!({"enabled": true}))).await?;
    Ok(())
}

async fn probe(view: &Webview, object: &str) -> Result<Value, String> {
    inspect(view, object, false).await
}

async fn inspect(view: &Webview, object: &str, check_link: bool) -> Result<Value, String> {
    let raw = preflight(|| cdp(
        view,
        "Runtime.callFunctionOn",
        json!({"objectId":object,"functionDeclaration":PROBE,"arguments":[{"value":check_link}],"returnByValue":true}),
    )).await?;
    Ok(raw["result"]["value"].clone())
}

#[cfg(test)]
mod probe_tests {
    use super::*;

    #[test]
    fn scoped_click_requires_the_same_root_before_input() {
        let frame = json!({"id":"root", "loaderId":"l1", "url":"https://example.org/list", "urlFragment":"#page2"});
        let expected = json!({"frameId":"root", "loaderId":"l1", "url":"https://example.org/list#page2"});
        assert!(matches_scoped_root(&frame, &expected));
        for (key, value) in [("frameId", "child"), ("loaderId", "l2"), ("url", "https://example.org/list"),
            ("url", "https://example.org/list#page1"), ("url", "https://example.org/other#page2")] {
            let mut other = expected.clone();
            other[key] = json!(value);
            assert!(!matches_scoped_root(&frame, &other));
        }
        let stale = click_preflight_error(STALE.into(), 1).unwrap();
        assert_eq!(stale["reason"], "stale");
        assert_eq!(stale["dispatched"], false);
        assert_eq!(stale["retry"], false);
        assert!(click_preflight_error(STALE.into(), 2).is_err());
        assert!(click_preflight_error("[Input.dispatchMouseEvent: timeout]".into(), 1).is_err());
    }

    #[test]
    fn a_moved_target_can_only_certify_the_absence_of_a_first_press() {
        let refused = changed_click_target(1).unwrap();
        assert_eq!(refused["dispatched"], false);
        assert_eq!(refused["retry"], false);
        assert!(changed_click_target(2).is_err());
    }

    #[test]
    fn pointer_and_text_input_keep_the_renderer_active() {
        for op in ["click", "dblclick", "rightclick", "hover", "check", "uncheck", "fill"] {
            assert!(super::needs_render(op, &serde_json::Value::Null));
        }
        assert!(super::needs_render("element_action", &serde_json::json!({"action":"drag"})));
        for op in ["ready", "element_action"] {
            assert!(!super::needs_render(op, &serde_json::json!({"action":"select"})));
        }
    }

    #[tokio::test]
    async fn retries_only_one_timed_out_preflight_check() {
        let timeout = "Windows CDP 输入操作失败 [Runtime.callFunctionOn: timeout]";
        for (error, expected) in [
            (timeout, 2),
            ("[Emulation.setFocusEmulationEnabled: timeout]", 2),
            ("[Input.dispatchMouseEvent: timeout]", 1),
            ("[Runtime.callFunctionOn: TypeError]", 1),
            (STALE, 1),
        ] {
            let mut calls = 0;
            let result = preflight(|| {
                calls += 1;
                std::future::ready(Err(error.to_string()))
            }).await;
            assert_eq!(calls, expected);
            assert_eq!(result.unwrap_err(), error);
        }
        let mut results = [
            Err(timeout.to_string()),
            Ok(json!({"result":{"value":{"ok":false,"reason":"not_found"}}})),
        ].into_iter();
        let result = preflight(|| std::future::ready(results.next().unwrap())).await.unwrap();
        assert_eq!(result["result"]["value"]["reason"], "not_found");
    }
}

async fn key(
    view: &Webview,
    name: &str,
    code: &str,
    vk: i64,
    modifiers: u32,
) -> Result<(), String> {
    // 按下事件超时也可能已生效，始终尝试释放；保留原始操作错误。
    let text = if modifiers & 7 != 0 { "" } else if name == "Enter" { "\r" } else if name.len() == 1 { name } else { "" };
    let pressed = cdp(view,"Input.dispatchKeyEvent",json!({"type":"keyDown","key":name,"code":code,"windowsVirtualKeyCode":vk,"modifiers":modifiers,"text":text})).await;
    let released = cdp(view,"Input.dispatchKeyEvent",json!({"type":"keyUp","key":name,"code":code,"windowsVirtualKeyCode":vk,"modifiers":modifiers})).await;
    pressed?;
    released?;
    Ok(())
}

pub(crate) async fn press(app: &AppHandle, id: &str, name: &str, modifiers: u32) -> Result<Value, String> {
    let _lock = crate::webview2_secrets::lock(id).await;
    let view = crate::app_browser::find_browser(app, id)?;
    let spec = crate::browser_keys::resolve(name, modifiers)?;
    let _render = crate::webview2::enable_render(&view).await?;
    enable_focus(&view).await?;
    key(&view, &spec.name, &spec.code, spec.vk, spec.modifiers).await?;
    Ok(json!({"ok":true,"dispatched":true}))
}

pub(crate) async fn hover_at(app: &AppHandle, id: &str, args: &Value) -> Result<Value, String> {
    let _lock = crate::webview2_secrets::lock(id).await;
    let view = crate::app_browser::find_browser(app, id)?;
    let live = cdp(&view, "Runtime.evaluate", json!({
        "expression": crate::browser_pointer::VIEWPORT, "returnByValue": true,
    })).await?;
    let (x, y) = match crate::browser_pointer::viewport_point(args, &live["result"]["value"]) {
        Ok(point) => point,
        Err(error) => return Ok(json!({"ok":false,"dispatched":false,"reason":"stale","error":error})),
    };
    move_mouse(&view, x, y).await?;
    Ok(json!({"ok":true,"dispatched":true,"input":"native"}))
}

async fn move_mouse(view: &Webview, x: f64, y: f64) -> Result<(), String> {
    crate::webview2::call_ms(view, "Input.dispatchMouseEvent",
        Zeroizing::new(crate::browser_pointer::mouse_move(x, y).to_string()), "Windows 鼠标移动失败", 2500).await?;
    crate::browser_cursor::show_webview_cursor(view, "move", x, y);
    Ok(())
}

pub(crate) async fn press_and_release(
    view: &Webview, x: f64, y: f64, button: &str, buttons: u8, count: u8,
) -> Result<(), String> {
    if count == 1 {
        crate::browser_cursor::show_webview_cursor(view, "click", x, y);
    }
    let pressed = cdp(view, "Input.dispatchMouseEvent", json!({
        "type":"mousePressed","x":x,"y":y,"button":button,"buttons":buttons,"clickCount":count
    })).await;
    let released = cdp(view, "Input.dispatchMouseEvent", json!({
        "type":"mouseReleased","x":x,"y":y,"button":button,"buttons":0,"clickCount":count
    })).await;
    pressed?;
    released?;
    Ok(())
}

// Only the preflight before the first press can prove non-dispatch.
// A second lost target in a double-click must remain uncertain.
fn changed_click_target(count: u8) -> Result<Value, String> {
    if count == 1 {
        Ok(json!({"ok":false, "reason":"unstable", "dispatched":false, "retry":false,
            "error":"点击落点已变化，未点击，请重新核对页面"}))
    } else {
        Err("双击的第一击已发出，落点已变化，请先核对页面".into())
    }
}

async fn click(
    view: &Webview,
    doc: &Value,
    object: &str,
    x: f64,
    y: f64,
    op: &str,
) -> Result<Value, String> {
    let button = if op == "rightclick" { "right" } else { "left" };
    let buttons = if op == "rightclick" { 2 } else { 1 };
    // 按下、释放已携带落点。隐藏的 WebView2 不绘制移动帧，预先等待
    // mouseMoved 的回执会一直挂起；直接投递原生点击，不重放结果未知的事件。
    for count in 1..=if op == "dblclick" { 2 } else { 1 } {
        let current = probe(view, object).await?;
        if let Err(error) = verify(view, doc).await {
            return click_preflight_error(error, count);
        }
        if current["ok"] != true
            || current["x"].as_f64() != Some(x)
            || current["y"].as_f64() != Some(y)
        {
            return changed_click_target(count);
        }
        press_and_release(view, x, y, button, buttons, count).await?;
    }
    Ok(json!({"ok":true,"dispatched":true}))
}

pub(crate) async fn dispatch(app: &AppHandle, id: &str, args: &Value) -> Result<Value, String> {
    let timeout = args["timeout"].as_u64().unwrap_or(1500).clamp(0, 20000);
    let deadline = std::time::Instant::now() + std::time::Duration::from_millis(timeout);
    loop {
        let result = dispatch_once(app, id, args).await?;
        if result["ok"] == true
            || result["dispatched"] == true
            || result["retry"] == false
            || !matches!(
                result["reason"].as_str(),
                Some("not_found" | "hidden" | "covered" | "unstable")
            )
            || std::time::Instant::now() >= deadline
        {
            return Ok(result);
        }
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
}

async fn fill_selection(view: &Webview, object: &str, phase: &str) -> Result<Value, String> {
    const SELECT: &str = concat!(
        "function(phase){return ",
        include_str!("webview2_input/select_for_fill.js"),
        ".call(this,phase,",
        include_str!("browser_credential_field.js"),
        ");}",
    );
    let response = cdp(view, "Runtime.callFunctionOn", json!({
        "objectId": object, "functionDeclaration": SELECT,
        "arguments": [{"value": phase}], "returnByValue": true
    })).await?;
    Ok(response["result"]["value"].clone())
}

fn selection_lost() -> Value {
    json!({
        "ok": false, "filled": false, "reason": "unstable", "requiresRefresh": true,
        "dispatched": false, "retry": false, "error": "输入焦点或选区已变化，未输入文字。请重新读取原字段。"
    })
}

fn needs_render(op: &str, args: &Value) -> bool {
    matches!(op, "click" | "dblclick" | "rightclick" | "hover" | "check" | "uncheck" | "fill")
        || (op == "element_action" && args["action"] == "drag")
}

async fn dispatch_once(app: &AppHandle, id: &str, args: &Value) -> Result<Value, String> {
    let op = args["op"].as_str().ok_or("缺少输入操作")?;
    if ![
        "click",
        "dblclick",
        "rightclick",
        "hover",
        "element_action",
        "fill",
        "ready",
        "check",
        "uncheck",
    ]
    .contains(&op)
    {
        return Err("不支持的输入操作".into());
    }
    let locators = args["locators"].as_array().ok_or("缺少定位条件")?;
    if locators.is_empty() || locators.len() > 16 || args.to_string().len() > 100_000 {
        return Err("定位参数超出范围".into());
    }
    let _lock = crate::webview2_secrets::lock(id).await;
    let view = crate::app_browser::find_browser(app, id)?;
    // A hidden WebView2 can acknowledge input without delivering events.
    // Keep the renderer active through release or readback without showing
    // the host window or switching the user's foreground application.
    let _render = if needs_render(op, args) {
        crate::webview2::enable_render(&view).await?
    } else {
        None
    };
    enable_focus(&view).await?;
    if op == "fill" || op == "element_action" {
        crate::secret_browser::guard(app, id).await?;
    }
    let doc = match frame(&view).await {
        Ok(doc) => doc,
        Err(error) if op == "click" => return click_preflight_error(error, 1),
        Err(error) => return Err(error),
    };
    if op == "click" && args.get("expectedRoot").is_some_and(|expected| !matches_scoped_root(&doc, expected)) {
        return click_preflight_error(STALE.into(), 1);
    }
    // Explicit child inputs bind one document once. Never poll a hint across a
    // navigation, retry a dispatched write, or fall back to an unrelated locator.
    if matches!(op, "click" | "fill") && locators.iter().any(|loc| child::requested(loc, &doc)) {
        if locators.len() != 1 {
            return Err("子框输入需要唯一定位条件".into());
        }
        crate::secret_browser::guard(app, id).await?;
        return child::dispatch(&view, &doc, &locators[0], op, args).await;
    }
    let world = cdp(
        &view,
        "Page.createIsolatedWorld",
        json!({"frameId":doc["id"],"worldName":"zerror-native-input"}),
    )
    .await?;
    let Some(context) = world["executionContextId"].as_i64() else {
        return if op == "click" { click_preflight_error(STALE.into(), 1) } else { Err(STALE.into()) };
    };
    let mut last = json!({"ok":false,"reason":"not_found","retry":true,"dispatched":false});
    for loc in locators {
        // Native backend identities belong to a different snapshot path. Never reinterpret them as text.
        if loc.get("backend").is_some_and(|v| !v.is_null())
            || loc.get("frameId").is_some() != loc.get("loaderId").is_some()
            || loc.get("frameId").is_some_and(|v| v != &doc["id"])
            || loc.get("loaderId").is_some_and(|v| v != &doc["loaderId"])
        {
            if op == "click" {
                return click_preflight_error(STALE.into(), 1);
            }
            return Err(STALE.into());
        }
        if !["css", "text", "role", "label", "shadow"].contains(&loc["by"].as_str().unwrap_or(""))
            || loc["value"]
                .as_str()
                .is_none_or(|v| v.is_empty() || v.len() > 4096)
        {
            return Err("定位条件无效".into());
        }
        let mut locator = loc.clone();
        if matches!(args["action"].as_str(), Some("file_probe" | "file_upload")) { locator["fileInput"] = json!(true); }
        let only_root = loc.get("frameId").is_some();
        let raw = cdp(&view,"Runtime.evaluate",json!({"contextId":context,"expression":format!("({LOCATE})({locator},{only_root})"),"returnByValue":false})).await?;
        let Some(object) = raw["result"]["objectId"].as_str() else {
            return Err("无法定位当前元素".into());
        };
        let result = act(&view, &doc, object, op, args).await;
        let _ = cdp(&view, "Runtime.releaseObject", json!({"objectId":object})).await;
        let value = result?;
        if value["ok"] == true || value["dispatched"] == true || value["retry"] == false {
            return Ok(value);
        }
        if value["reason"] == "ambiguous" || value["reason"] == "disabled" {
            return Ok(value);
        }
        last = value;
    }
    Ok(last)
}

// The caller holds the tab operation lock and has already checked its scoped document.
pub(crate) async fn click_object(view: &Webview, object: &str) -> Result<Value, String> {
    let _render = crate::webview2::enable_render(view).await?;
    enable_focus(view).await?;
    let allowed = cdp(view, "Runtime.callFunctionOn", json!({
        "objectId": object,
        "functionDeclaration": "function(){return this.isConnected && this.ownerDocument===document && this.matches('a,button,[role=button],input[type=submit],input[type=button]');}",
        "returnByValue": true,
    })).await?;
    if allowed["result"]["value"] != true {
        return Ok(json!({"ok":false,"dispatched":false,"reason":"invalid"}));
    }
    let doc = frame(view).await?;
    act(view, &doc, object, "click", &json!({})).await
}

async fn act(
    view: &Webview,
    doc: &Value,
    object: &str,
    op: &str,
    args: &Value,
) -> Result<Value, String> {
    if op == "element_action" {
        let action = args["action"].as_str().unwrap_or("");
        if matches!(action, "file_probe" | "file_upload") {
            let native = |phase: &str| json!({ "objectId":object,"functionDeclaration":include_str!("browser_element_action.js"),
                "arguments":[{"value":phase},{"value":{"token":args["params"]["token"]}}],"returnByValue":true });
            verify(view, doc).await?;
            let result = cdp(view, "Runtime.callFunctionOn", native(if action == "file_probe" { action } else { "file_validate" })).await?;
            let result = result.pointer("/result/value").cloned().ok_or("文件控件未返回回执")?;
            if action == "file_probe" || result["ok"] != true { return Ok(result); }
            verify(view, doc).await?;
            let path = args["params"]["path"].as_str().ok_or("未选择文件")?;
            if !std::path::Path::new(path).is_absolute() { return Err("文件路径无效".into()); }
            cdp(view,"DOM.setFileInputFiles",json!({"objectId":object,"files":[path]})).await?;
            let report = cdp(view,"Runtime.callFunctionOn",native("file_result")).await?;
            return report.pointer("/result/value").cloned().ok_or_else(|| "网页未返回上传回执".into());
        }
        if !matches!(action, "select" | "scroll" | "drag") { return Err("不支持的元素操作".into()); }
        let mut arguments = vec![json!({"value": action}), json!({"value":args["params"]})];
        let mut other = None;
        if action == "drag" {
            let locator = &args["other"];
            if locator.get("backend").is_some_and(|row| !row.is_null())
                || locator.get("frameId").is_some_and(|row| row != &doc["id"])
                || locator.get("loaderId").is_some_and(|row| row != &doc["loaderId"]) { return Err(STALE.into()); }
            let value = cdp(view, "Runtime.callFunctionOn", json!({"objectId":object,
                "functionDeclaration":format!("function(loc){{return ({LOCATE})(loc);}}"),
                "arguments":[{"value":locator}],"returnByValue":false })).await?;
            other = value.pointer("/result/objectId").and_then(Value::as_str).map(str::to_owned);
            if let Some(id) = &other { arguments.push(json!({"objectId":id})); }
        }
        let result = async {
            verify(view, doc).await?;
            if action == "drag" && args["params"]["mode"] == "pointer" {
                let target = other.as_deref().ok_or("拖放终点已移除")?;
                let destination = probe(view, target).await?;
                let source = probe(view, object).await?;
                if source["ok"] != true || destination["ok"] != true || object == target {
                    return Ok(json!({"result":{"value":{"ok":false,"reason":"invalid","error":"拖放起点和终点必须可见且不同"}}}));
                }
                verify(view,doc).await?;
                let xy = |value: &Value| value["x"].as_f64().zip(value["y"].as_f64()).ok_or("拖放坐标已失效");
                let from = xy(&source)?;
                let to = xy(&destination)?;
                crate::browser_cursor::show_webview_cursor(view, "click", from.0, from.1);
                for event in crate::browser_pointer::drag_events(from, to) {
                    if let Err(error) = cdp(view,"Input.dispatchMouseEvent",event).await {
                        let _ = cdp(view,"Input.dispatchMouseEvent",crate::browser_pointer::release_outside()).await;
                        return Err(error);
                    }
                    tokio::time::sleep(std::time::Duration::from_millis(16)).await;
                }
                crate::browser_cursor::show_webview_cursor(view, "move", to.0, to.1);
                return Ok(json!({"result":{"value":{"ok":true,"dispatched":true}}}));
            }
            cdp(view, "Runtime.callFunctionOn", json!({"objectId":object,
                "functionDeclaration":include_str!("browser_element_action.js"),"arguments":arguments,"returnByValue":true})).await
        }.await;
        if let Some(id) = other { let _ = cdp(view, "Runtime.releaseObject", json!({"objectId":id})).await; }
        return result?.pointer("/result/value").cloned().ok_or_else(|| "页面未返回元素操作回执".into());
    }
    let mut first = inspect(view, object, op == "click").await?;
    if first["ok"] != true {
        first["dispatched"] = json!(false);
        return Ok(first);
    }
    if op == "ready" {
        return Ok(first);
    }
    if op == "click" && first["navigation"]["focusedFrame"] == true {
        return navigation::click(view, doc, object, &first["navigation"]["binding"]).await;
    }
    tokio::time::sleep(std::time::Duration::from_millis(32)).await;
    let mut fresh = probe(view, object).await?;
    if fresh["ok"] != true {
        fresh["dispatched"] = json!(false);
        return Ok(fresh);
    }
    if first["x"] != fresh["x"] || first["y"] != fresh["y"] {
        return Ok(json!({"ok":false,"reason":"unstable","dispatched":false}));
    }
    if let Err(error) = verify(view, doc).await {
        return if op == "click" { click_preflight_error(error, 1) } else { Err(error) };
    }
    let x = fresh["x"].as_f64().ok_or(STALE)?;
    let y = fresh["y"].as_f64().ok_or(STALE)?;
    if matches!(op, "check" | "uncheck") {
        if fresh["checkable"] != true {
            return Err("目标不是复选框或单选框".into());
        }
        let checked = op == "check";
        if fresh["checked"] == checked {
            return Ok(json!({"ok":true,"checked":checked,"dispatched":false}));
        }
        let clicked = click(view, doc, object, x, y, "click").await?;
        if clicked["ok"] != true {
            return Ok(clicked);
        }
        let actual = probe(view, object).await?;
        let confirmed = actual["ok"] == true && actual["checkable"] == true && actual["checked"] == checked;
        return Ok(json!({"ok":confirmed,"checked":actual["checked"],"dispatched":true}));
    }
    if op == "fill" {
        if fresh["editable"] != true || fresh["readonly"] == true {
            return Err("目标不可编辑".into());
        }
        let text = args["text"].as_str().ok_or("缺少填写内容")?;
        crate::browser_cursor::show_webview_cursor(view, "type", x, y);
        let selection = fill_selection(view, object, "focus").await?;
        if selection == "credential" {
            return Ok(json!({"ok":false,"filled":false,"reason":"invalid","dispatched":false,"retry":false,
                "error":"账号密码请通过 browser_request_credentials 获取本站引用，再用 browser_type(secret_ref=变量) 填写。"}));
        } else if selection == "keyboard" {
            verify(view, doc).await?;
            key(view, "a", "KeyA", 65, 2).await?;
        } else if selection != "range" {
            return Ok(selection_lost());
        }
        verify(view, doc).await?;
        if fill_selection(view, object, "verify").await? != selection {
            return Ok(selection_lost());
        }
        // The input may already have been delivered on a transport error.
        // Never fall back to another locator or repeat Input.insertText.
        if cdp(view, "Input.insertText", json!({"text":text})).await.is_err() {
            return Ok(json!({"ok":false,"filled":false,"dispatched":true,"retry":false,"reason":"unstable",
                "error":"输入请求未能确认，请先核对原字段，不要重复填写。"}));
        }
        let receipt = cdp(view,"Runtime.callFunctionOn",json!({
            "objectId":object,"functionDeclaration":include_str!("webview2_input/verify_fill.js"),
            "arguments":[{"value":text}],"returnByValue":true
        })).await;
        if !receipt.is_ok_and(|r| r["result"]["value"] == true) {
            return Ok(json!({"ok":false,"filled":false,"dispatched":true,"retry":false,"reason":"unstable",
                "error":"已发送填写操作，原输入框内容未能回读一致。请先核对页面。"}));
        }
        return Ok(json!({"ok":true,"filled":true,"password":fresh["password"],"length":text.encode_utf16().count(),"dispatched":true}));
    }
    if op == "hover" {
        move_mouse(view, x, y).await?;
        return Ok(json!({"ok":true,"dispatched":true,"input":"native"}));
    }
    click(view, doc, object, x, y, op).await
}
