use serde_json::{json, Value};
use tauri::AppHandle;

pub(super) async fn viewport(app: AppHandle, id: String) -> Result<Value, String> {
    let raw = super::browser_eval_main(app, id, crate::browser_pointer::VIEWPORT.into(), None).await?;
    serde_json::from_str(&raw).map_err(|_| "无法读取当前浏览器视口".into())
}

pub(super) async fn hover_at(app: AppHandle, id: String, args: Value) -> Result<Value, String> {
    #[cfg(windows)]
    return crate::webview2_input::hover_at(&app, &id, &args).await;
    #[cfg(target_os = "macos")]
    if crate::cef_runtime::cef_enabled() {
        return crate::cef::cdp_hover_at(&id, &args).await;
    }
    #[cfg(any(target_os = "linux", target_os = "macos"))]
    {
        let live = viewport(app.clone(), id.clone()).await?;
        let (x, y) = match crate::browser_pointer::viewport_point(&args, &live) {
            Ok(point) => point,
            Err(error) => return Ok(json!({"ok":false,"dispatched":false,"reason":"stale","error":error})),
        };
        let view = super::find_browser(&app, &id)?;
        #[cfg(target_os = "linux")]
        {
            let mut result = crate::linux_input::dispatch(view, json!({"op":"hover","x":x,"y":y})).await?;
            result["input"] = json!("native");
            return Ok(result);
        }
        #[cfg(target_os = "macos")]
        return hover_wk(view, (x, y), &live).await;
    }
    #[cfg(not(any(windows, target_os = "linux", target_os = "macos")))]
    Err("当前浏览器不支持原生鼠标移动".into())
}

#[cfg(target_os = "macos")]
async fn hover_wk(view: tauri::Webview, (x, y): (f64, f64), viewport: &Value) -> Result<Value, String> {
    use objc2_app_kit::{NSEvent, NSEventModifierFlags, NSEventType, NSView};
    use objc2_foundation::NSPoint;

    let size = (viewport["width"].as_f64().ok_or("视口宽度无效")?, viewport["height"].as_f64().ok_or("视口高度无效")?);
    let permit = crate::browser_control::current_permit();
    let cursor_view = view.clone();
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        if send.is_closed() { return; }
        let move_pointer = || -> Result<Value, String> {
            if let Some(permit) = &permit { permit.check()?; }
            let native = unsafe { &*(platform.inner() as *const NSView) };
            let window = native.window().filter(|w| w.isVisible()).ok_or("请先展开浏览器再悬停")?;
            if native.isHiddenOrHasHiddenAncestor() { return Err("请先展开浏览器再悬停".into()); }
            let bounds = native.bounds();
            let relative_y = y / size.1;
            let local_y = if native.isFlipped() { relative_y } else { 1.0 - relative_y };
            let location = native.convertPoint_toView(NSPoint::new(
                bounds.origin.x + bounds.size.width * x / size.0,
                bounds.origin.y + bounds.size.height * local_y,
            ), None);
            let content = window.contentView().ok_or("浏览器窗口尚未就绪")?;
            let hit = content.hitTest(content.convertPoint_fromView(location, None))
                .filter(|view| &**view == native || view.isDescendantOf(native)).ok_or("浏览器鼠标落点不可用")?;
            let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
                NSEventType::MouseMoved, location, NSEventModifierFlags::empty(), 0.0, window.windowNumber(), None, 0, 0, 0.0,
            ).ok_or("无法创建浏览器鼠标事件")?;
            hit.mouseMoved(&event);
            crate::browser_cursor::show_webview_cursor(&cursor_view, "move", x, y);
            Ok(json!({"ok":true,"dispatched":true,"input":"native"}))
        };
        let _ = send.send(move_pointer());
    }).map_err(|err| err.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(3), receive).await
        .map_err(|_| "浏览器鼠标移动超时")?.map_err(|_| "浏览器鼠标移动回执丢失")?
}
