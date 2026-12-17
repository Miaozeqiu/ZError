use serde_json::json;

const VIRTUAL_MOUSE: &str = include_str!("../../src/services/browser/engine/virtualMouse.inject.js");
pub(crate) const HIDE_CURSOR: &str = "window.__ZE_MOUSE__?.cover(false)";

pub(crate) fn cursor_script(kind: &str, x: f64, y: f64) -> String {
    let kind = json!(kind);
    let point = json!([x, y]);
    format!("(function(){{\n{VIRTUAL_MOUSE}\nvar p = {point}; __zeEnsureMouse(window).act({kind}, p[0], p[1]); }})()")
}

#[cfg(any(windows, target_os = "linux", target_os = "macos"))]
pub(crate) fn show_webview_cursor(view: &tauri::Webview, kind: &str, x: f64, y: f64) {
    if crate::browser_control::check_current().is_ok() {
        let _ = view.eval(cursor_script(kind, x, y));
    }
}
