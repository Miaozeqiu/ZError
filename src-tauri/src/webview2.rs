use serde_json::{json, Value};
use std::{
    collections::HashMap,
    sync::{Mutex, OnceLock},
    time::Duration,
};
use tauri::{LogicalPosition, LogicalSize, Manager, Rect, Webview};
use tokio::sync::oneshot;
use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
use windows::Win32::{Foundation::HWND, UI::Input::KeyboardAndMouse::EnableWindow};
use windows_core::{Interface, PCWSTR};
use zeroize::Zeroizing;

use crate::browser_geometry::{PAGE_H, PAGE_W};

mod capture;
pub(crate) use capture::{enable_render, screenshot};
pub(crate) mod popup;

pub(crate) async fn install_handlers(view: &Webview, id: String) -> Result<(), String> {
    use webview2_com::{take_pwstr, Microsoft::Web::WebView2::Win32::*, ScriptDialogOpeningEventHandler};
    use windows_core::PWSTR;
    struct HeldDialog(ICoreWebView2Deferral);
    impl Drop for HeldDialog {
        fn drop(&mut self) { let _ = unsafe { self.0.Complete() }; }
    }
    let app = view.app_handle().clone();
    let (send, receive) = oneshot::channel();
    view.with_webview(move |platform| {
        let result = (|| unsafe {
            let core = platform.controller().CoreWebView2()?;
            core.Settings()?.SetAreDefaultScriptDialogsEnabled(crate::browser_control::user_input_allowed(&id))?;
            popup::install(&app, &id, &core, platform.environment())?;
            let handler = ScriptDialogOpeningEventHandler::create(Box::new(move |_, args| {
                let Some(args) = args else { return Ok(()); };
                let mut kind = COREWEBVIEW2_SCRIPT_DIALOG_KIND_ALERT;
                let mut uri = PWSTR::null();
                let mut message = PWSTR::null();
                let mut initial = PWSTR::null();
                args.Kind(&mut kind)?;
                args.Uri(&mut uri)?;
                let uri = take_pwstr(uri);
                args.Message(&mut message)?;
                let message = take_pwstr(message);
                let name = match kind {
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_CONFIRM => "confirm",
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_PROMPT => "prompt",
                    COREWEBVIEW2_SCRIPT_DIALOG_KIND_BEFOREUNLOAD => "beforeunload",
                    _ => "alert",
                };
                if name == "prompt" { args.DefaultText(&mut initial)?; }
                let initial = take_pwstr(initial);
                let held = HeldDialog(args.GetDeferral()?);
                crate::browser_events::open_dialog(&app, &id, name, &uri, &message, &initial,
                    Box::new(move |accept, value| {
                        let _held = held;
                        if accept {
                            if name == "prompt" {
                                let text: Vec<u16> = value.encode_utf16().chain([0]).collect();
                                args.SetResultText(PCWSTR(text.as_ptr())).map_err(|error| error.to_string())?;
                            }
                            args.Accept().map_err(|error| error.to_string())?;
                        }
                        Ok(())
                    }));
                Ok(())
            }));
            core.add_ScriptDialogOpening(&handler, &mut 0i64)?;
            Ok::<_, windows_core::Error>(())
        })().map_err(|error| error.to_string());
        let _ = send.send(result);
    }).map_err(|error| error.to_string())?;
    receive.await.map_err(|error| error.to_string())?
}

pub(crate) async fn call(
    webview: &Webview,
    method: &'static str,
    params: Zeroizing<String>,
    error: &'static str,
) -> Result<Value, String> {
    // 只允许重发只读的帧树查询。超时的鼠标事件可能已触发站点提交，只延长回执等待。
    if method == "Page.getFrameTree" {
        return read_frame_tree(|timeout| call_ms(webview, method, params.clone(), error, timeout)).await;
    }
    let timeout_ms = if method == "Input.dispatchMouseEvent" { 12_000 } else { 5_000 };
    call_ms(webview, method, params, error, timeout_ms).await
}

async fn read_frame_tree<F, Fut>(mut read: F) -> Result<Value, String>
where
    F: FnMut(u64) -> Fut,
    Fut: std::future::Future<Output = Result<Value, String>>,
{
    match read(5_000).await {
        Err(error) if error.ends_with("[Page.getFrameTree: timeout]") => read(10_000).await,
        result => result,
    }
}

#[cfg(test)]
mod frame_tree_tests {
    use super::*;

    #[tokio::test]
    async fn reads_fresh_frame_tree_only_after_a_timeout() {
        let timeout = "浏览器文档操作失败 [Page.getFrameTree: timeout]";
        let mut waits = Vec::new();
        let mut responses = [Err(timeout.to_owned()), Ok(json!({"loaderId":"new"}))].into_iter();
        let result = read_frame_tree(|ms| {
            waits.push(ms);
            std::future::ready(responses.next().unwrap())
        }).await.unwrap();
        assert_eq!(waits, [5_000, 10_000]);
        assert_eq!(result["loaderId"], "new");
        for (error, attempts) in [(timeout, 2), ("[Page.getFrameTree: CDP -1]", 1),
            ("[Input.dispatchMouseEvent: timeout]", 1), ("已取消", 1)] {
            let mut seen = 0;
            let result = read_frame_tree(|_| {
                seen += 1;
                std::future::ready(Err(error.to_owned()))
            }).await;
            assert_eq!(result.unwrap_err(), error);
            assert_eq!(seen, attempts);
        }
    }
}

pub(crate) async fn call_ms(
    webview: &Webview,
    method: &'static str,
    params: Zeroizing<String>,
    error: &'static str,
    timeout_ms: u64,
) -> Result<Value, String> {
    let (send, receive) = oneshot::channel();
    let permit = crate::browser_control::current_permit();
    let browser_id = crate::app_browser::id_from_label(webview.label()).map(str::to_owned);
    webview
        .with_webview(move |platform| {
            if send.is_closed() {
                return;
            }
            let mut params = params;
            if let Err(error) = crate::browser_control::guard_cdp_serialized(&permit, method, &mut params) {
                let _ = send.send(Err(error));
                return;
            }
            if method == "Input.dispatchMouseEvent" {
                // 在 UI 线程读取当前缩放，覆盖点击、双击、勾选及 iframe 的投递路径。
                let scale = browser_id.as_deref().and_then(|id| presentations().lock().unwrap_or_else(|err| err.into_inner()).get(id).map(|state| state.scale)).unwrap_or(1.0);
                let projected = serde_json::from_str::<Value>(&params).map_err(|_| "鼠标参数无效".to_owned()).and_then(|mut value| {
                    crate::browser_geometry::project_mouse_coordinates(&mut value, scale)?;
                    Ok(Zeroizing::new(value.to_string()))
                });
                match projected {
                    Ok(value) => params = value,
                    Err(error) => { let _ = send.send(Err(error)); return; }
                }
            }
            let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
                let _ = send.send(Err(error.into()));
                return;
            };
            let method_name = method;
            let method: Vec<u16> = method.encode_utf16().chain([0]).collect();
            let params = Zeroizing::new(params.encode_utf16().chain([0]).collect::<Vec<_>>());
            let completion = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                move |result, payload| {
                    // 只报告固定方法名、错误码和脚本位置，不回传参数或网页异常正文。
                    let parsed = result.map_err(|cause| format!("{error} [{method_name}: HRESULT {:#x}]", cause.code().0)).and_then(|_| {
                        let value: Value = serde_json::from_str(&payload)
                            .map_err(|_| format!("{error} [{method_name}: invalid_json]"))?;
                        if let Some(detail) = value.get("exceptionDetails") {
                            let class = match detail.pointer("/exception/className").and_then(Value::as_str) {
                                Some("TypeError") => "TypeError", Some("ReferenceError") => "ReferenceError",
                                Some("SyntaxError") => "SyntaxError", Some("EvalError") => "EvalError", _ => "script_exception",
                            };
                            return Err(format!("{error} [{method_name}: {class} @{}:{}]", detail["lineNumber"].as_u64().unwrap_or(0), detail["columnNumber"].as_u64().unwrap_or(0)));
                        }
                        if let Some(detail) = value.get("error") {
                            return Err(format!("{error} [{method_name}: CDP {}]", detail["code"].as_i64().unwrap_or(0)));
                        }
                        Ok(value)
                    });
                    let _ = send.send(parsed);
                    Ok(())
                },
            ));
            // The callback is dropped on a synchronous COM failure, which closes receive.
            let _ = unsafe {
                core.CallDevToolsProtocolMethod(
                    PCWSTR(method.as_ptr()),
                    PCWSTR(params.as_ptr()),
                    &completion,
                )
            };
        })
        .map_err(|_| format!("{error} [{method}: dispatch_failed]"))?;
    tokio::time::timeout(Duration::from_millis(timeout_ms.clamp(80, 35000)), receive)
        .await
        .map_err(|_| format!("{error} [{method}: timeout]"))?
        .map_err(|_| format!("{error} [{method}: response_closed]"))?
}

#[derive(Clone, Copy)]
struct Presentation { scale: f64, preview: bool }
static PRESENTATIONS: OnceLock<Mutex<HashMap<String, Presentation>>> = OnceLock::new();

pub(crate) async fn set_audio_muted(webview: &Webview, muted: bool) -> Result<(), String> {
    use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2_8;
    let (send, receive) = oneshot::channel();
    webview.with_webview(move |platform| {
        let result = unsafe {
            platform.controller().CoreWebView2()
                .and_then(|core| core.cast::<ICoreWebView2_8>())
                .and_then(|core| core.SetIsMuted(muted))
        }.map_err(|err| format!("无法设置 Windows 浏览器静音: {err}"));
        let _ = send.send(result);
    }).map_err(|err| err.to_string())?;
    receive.await.map_err(|err| err.to_string())?
}

fn presentations() -> &'static Mutex<HashMap<String, Presentation>> {
    PRESENTATIONS.get_or_init(Default::default)
}

pub(crate) fn forget_preview(id: &str) {
    presentations()
        .lock()
        .unwrap_or_else(|err| err.into_inner())
        .remove(id);
}

fn browser_host(platform: &tauri::webview::PlatformWebview) -> Result<HWND, String> {
    let mut host = Default::default();
    unsafe { platform.controller().ParentWindow(&mut host) }.map_err(|err| err.to_string())?;
    Ok(HWND(host.0 as isize))
}

fn apply_input(host: HWND, id: &str, preview: bool) {
    let enabled = !preview && crate::browser_control::user_input_allowed(id);
    let _ = unsafe { EnableWindow(host, enabled) };
}

pub(crate) async fn refresh_browser_input(webview: &Webview, id: String) -> Result<(), String> {
    let (send, receive) = oneshot::channel();
    webview
        .with_webview(move |platform| {
            let settings = unsafe { platform.controller().CoreWebView2().and_then(|core| core.Settings()) };
            if let Ok(settings) = settings {
                let _ = unsafe { settings.SetAreDefaultScriptDialogsEnabled(crate::browser_control::user_input_allowed(&id)) };
            }
            let result = browser_host(&platform).map(|host| {
                let preview = presentations()
                    .lock()
                    .unwrap_or_else(|err| err.into_inner())
                    .get(&id).is_some_and(|state| state.preview);
                apply_input(host, &id, preview);
            });
            let _ = send.send(result);
        })
        .map_err(|err| err.to_string())?;
    receive.await.map_err(|err| err.to_string())?
}

pub(crate) async fn set_browser_bounds(
    webview: &Webview,
    id: String,
    (x, y, width, height): (f64, f64, f64, f64),
    preview: bool,
) -> Result<(), String> {
    let width = width.max(1.0);
    let height = height.max(1.0);
    let scale = (width / PAGE_W).min(height / PAGE_H);
    let fitted_width = PAGE_W * scale;
    let fitted_height = PAGE_H * scale;
    let params = json!({
        "width": PAGE_W as u32,
        "height": PAGE_H as u32,
        "deviceScaleFactor": 0,
        "mobile": false,
        "scale": scale,
        "dontSetVisibleSize": true,
    });
    // CSS layout dimensions stay fixed; the scale only affects presentation.
    call(
        webview,
        "Emulation.setDeviceMetricsOverride",
        Zeroizing::new(params.to_string()),
        "无法设置 Windows 浏览器的固定视口",
    )
    .await?;
    webview
        .set_bounds(Rect {
            position: LogicalPosition::new(
                (x + (width - fitted_width) / 2.0).max(0.0),
                (y + (height - fitted_height) / 2.0).max(0.0),
            )
            .into(),
            size: LogicalSize::new(fitted_width, fitted_height).into(),
        })
        .map_err(|err| err.to_string())?;

    let (send, receive) = oneshot::channel();
    webview
        .with_webview(move |platform| {
            let result = browser_host(&platform).and_then(|host| {
                presentations().lock().unwrap_or_else(|err| err.into_inner()).insert(id.clone(), Presentation { scale, preview });
                apply_input(host, &id, preview);
                set_preview_region(host, preview)
            });
            let _ = send.send(result);
        })
        .map_err(|err| err.to_string())?;
    receive.await.map_err(|err| err.to_string())?
}

fn preview_region(
    width: i32,
    height: i32,
    dpi: u32,
) -> Result<windows::Win32::Graphics::Gdi::HRGN, String> {
    use windows::Win32::Graphics::Gdi::CreateRoundRectRgn;

    // Match the inner .browser-preview-screen, inside the 12px frame's 1px border.
    const INNER_RADIUS: f64 = 11.0;
    let diameter = ((2.0 * INNER_RADIUS * f64::from(dpi) / 96.0).round() as i32)
        .min(width.min(height))
        .max(1);
    // GDI omits the last column and row of the supplied rounding rectangle.
    // Extend only the clip, never the WebView's bounds or its page scale.
    let region = unsafe { CreateRoundRectRgn(0, 0, width + 1, height + 1, diameter, diameter) };
    if region.is_invalid() {
        return Err("无法创建 Windows 浏览器预览的圆角区域".into());
    }
    Ok(region)
}

#[cfg(test)]
#[test]
fn preview_clip_fills_all_four_edges_at_windows_display_scales() {
    use windows::Win32::{Foundation::RECT, Graphics::Gdi::{DeleteObject, GetRgnBox, PtInRegion}};

    for (width, height, dpi) in [(131, 74, 96), (277, 156, 120), (281, 158, 120), (332, 186, 144), (442, 249, 192)] {
        let region = preview_region(width, height, dpi).unwrap();
        let mut bounds = RECT::default();
        let right = width - 1;
        let bottom = height - 1;
        let (edges, corners) = unsafe {
            GetRgnBox(region, &mut bounds);
            let contains = |(x, y)| PtInRegion(region, x, y).as_bool();
            let edges = [(0, height / 2), (right, height / 2), (width / 2, 0), (width / 2, bottom)].map(contains);
            let corners = [(0, 0), (right, 0), (0, bottom), (right, bottom)].map(contains);
            let _ = DeleteObject(region);
            (edges, corners)
        };
        assert_eq!((bounds.left, bounds.top, bounds.right, bounds.bottom), (0, 0, width, height));
        assert_eq!(edges, [true; 4], "{dpi} DPI");
        assert_eq!(corners, [false; 4], "{dpi} DPI");
    }
}

fn set_preview_region(host: HWND, preview: bool) -> Result<(), String> {
    use windows::Win32::{
        Foundation::RECT,
        Graphics::Gdi::{DeleteObject, SetWindowRgn, HRGN},
        UI::{HiDpi::GetDpiForWindow, WindowsAndMessaging::GetWindowRect},
    };

    unsafe {
        let region = if preview {
            let mut bounds = RECT::default();
            GetWindowRect(host, &mut bounds).map_err(|err| err.to_string())?;
            let width = bounds.right - bounds.left;
            let height = bounds.bottom - bounds.top;
            preview_region(width, height, GetDpiForWindow(host))?
        } else {
            HRGN::default()
        };
        if SetWindowRgn(host, region, true) == 0 {
            if preview {
                let _ = DeleteObject(region);
            }
            return Err("无法裁剪 Windows 浏览器预览".into());
        }
    }
    Ok(())
}

// Read live page identity for the handoff without exposing DOM or form values.
pub(crate) async fn snapshot(webview: &Webview) -> Result<Value, String> {
    let tree = call(
        webview,
        "Page.getFrameTree",
        Zeroizing::new("{}".into()),
        "无法确认 Windows 浏览器的当前页面",
    )
    .await?;
    let frame = tree
        .pointer("/frameTree/frame")
        .ok_or("浏览器页面尚未就绪")?;
    let frame_id = frame["id"].as_str().ok_or("缺少浏览器页面身份")?;
    let loader_id = frame["loaderId"].as_str().ok_or("缺少浏览器文档身份")?;
    let url = frame["url"].as_str().ok_or("缺少浏览器页面地址")?;
    Ok(json!({
        "url": url,
        "frames": [{"frameId": frame_id, "loaderId": loader_id, "framePath": "", "url": url}],
    }))
}
