//! GDK input is delivered directly to the controlled WebKit widget, never to the OS pointer.
use gtk::{
    gdk::{self, ffi},
    glib::translate::{from_glib_full, ToGlibPtr},
    prelude::*,
};
use serde_json::{json, Value};
use tauri::Manager;
use webkit2gtk::WebViewExt;

pub async fn screenshot(view: tauri::Webview) -> Result<Value, String> {
    use base64::Engine;
    use webkit2gtk::{SnapshotOptions, SnapshotRegion};

    let url = view.url().map_err(|err| err.to_string())?.to_string();
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        platform.inner().snapshot(SnapshotRegion::Visible, SnapshotOptions::empty(), None::<&gtk::gio::Cancellable>, move |surface| {
            let result = (|| -> Result<Value, String> {
                let image = gtk::cairo::ImageSurface::try_from(surface.map_err(|err| err.to_string())?)
                    .map_err(|_| "无法转换浏览器截图")?;
                let pixels = gdk::pixbuf_get_from_surface(&image, 0, 0, image.width(), image.height()).ok_or("截图为空")?;
                let png = pixels.save_to_bufferv("png", &[]).map_err(|err| err.to_string())?;
                Ok(json!({"url":url,"image":format!("data:image/png;base64,{}",base64::engine::general_purpose::STANDARD.encode(png))}))
            })();
            let _ = send.send(result);
        });
    }).map_err(|error| error.to_string())?;
    tokio::time::timeout(std::time::Duration::from_secs(5), receive).await
        .map_err(|_| "Linux 浏览器截图超时")?.map_err(|_| "Linux 浏览器截图回执丢失")?
}

pub fn install_dialog_handler(view: &tauri::Webview, id: String) -> Result<(), String> {
    use webkit2gtk::ScriptDialogType;
    let app = view.app_handle().clone();
    view.with_webview(move |platform| {
        platform.inner().connect_script_dialog(move |view, dialog| {
            if crate::browser_control::user_input_allowed(&id) {
                return false;
            }
            let kind = match dialog.dialog_type() {
                ScriptDialogType::Alert => "alert",
                ScriptDialogType::Confirm => "confirm",
                ScriptDialogType::Prompt => "prompt",
                ScriptDialogType::BeforeUnloadConfirm => "beforeunload",
                _ => return false,
            };
            let message = dialog.message().unwrap_or_default();
            let initial = if kind == "prompt" {
                dialog.prompt_get_default_text().unwrap_or_default()
            } else {
                Default::default()
            };
            let dialog = dialog.clone();
            crate::browser_events::open_dialog(
                &app,
                &id,
                kind,
                view.uri().as_deref().unwrap_or(""),
                &message,
                &initial,
                Box::new(move |accept, text| {
                    if matches!(kind, "confirm" | "beforeunload") {
                        dialog.confirm_set_confirmed(accept);
                    }
                    if kind == "prompt" && accept {
                        dialog.prompt_set_text(text);
                    }
                    dialog.close();
                    Ok(())
                }),
            )
        });
    })
    .map_err(|error| error.to_string())
}

fn gdk_modifiers(mask: u32) -> ffi::GdkModifierType {
    [
        (1, ffi::GDK_MOD1_MASK),
        (2, ffi::GDK_CONTROL_MASK),
        (4, ffi::GDK_META_MASK),
        (8, ffi::GDK_SHIFT_MASK),
    ]
    .into_iter()
    .filter(|(bit, _)| mask & bit != 0)
    .fold(0, |state, (_, flag)| state | flag)
}

fn location(args: &Value) -> Result<(f64, f64), String> {
    let component = |name: &str| args[name].as_f64().filter(|n| (0.0..=32768.0).contains(n));
    component("x")
        .zip(component("y"))
        .ok_or_else(|| "鼠标落点无效".into())
}

pub async fn dispatch(view: tauri::Webview, args: Value) -> Result<Value, String> {
    let cursor = match args["op"].as_str() {
        Some("hover") => Some("move"),
        Some("rightclick" | "dblclick" | "drag") => Some("click"),
        _ => None,
    };
    if let Some(kind) = cursor {
        if let Ok((x, y)) = location(&args) {
            crate::browser_cursor::show_webview_cursor(&view, kind, x, y);
        }
    }
    let destination = if args["op"] == "drag" { location(&args["to"]).ok() } else { None };
    let permit = crate::browser_control::current_permit();
    let (send, receive) = tokio::sync::oneshot::channel();
    view.with_webview(move |platform| {
        if send.is_closed() {
            return;
        }
        let result = permit
            .as_ref()
            .map_or(Ok(()), |permit| permit.check())
            .and_then(|_| send_input(platform.inner(), &args));
        let _ = send.send(result);
    })
    .map_err(|error| error.to_string())?;
    let result = tokio::time::timeout(std::time::Duration::from_secs(3), receive)
        .await
        .map_err(|_| "WebKit 输入回执超时")?
        .map_err(|_| "WebKit 输入回执丢失")??;
    if let Some((x, y)) = destination {
        crate::browser_cursor::show_webview_cursor(&view, "move", x, y);
    }
    Ok(result)
}

fn send_input(view: webkit2gtk::WebView, args: &Value) -> Result<Value, String> {
    let window = view.window().ok_or("WebKit 输入窗口尚未就绪")?;
    let seat = WidgetExt::display(&view)
        .default_seat()
        .ok_or("没有可用的输入设备")?;
    if args["op"] == "press" {
        let key = crate::browser_keys::resolve(
            args["key"].as_str().unwrap_or(""),
            crate::browser_keys::modifiers(&args["modifiers"])?,
        )?;
        let name = match key.name.as_str() {
            "Enter" => "Return",
            " " => "space",
            "ArrowUp" => "Up",
            "ArrowDown" => "Down",
            "ArrowLeft" => "Left",
            "ArrowRight" => "Right",
            "PageUp" => "Page_Up",
            "PageDown" => "Page_Down",
            "Backspace" => "BackSpace",
            "Tab" if key.modifiers & 8 != 0 => "ISO_Left_Tab",
            name => name,
        };
        let keyval = gdk::keys::Key::from_name(name);
        let device = seat.keyboard().ok_or("没有可用的键盘")?;
        for kind in [ffi::GDK_KEY_PRESS, ffi::GDK_KEY_RELEASE] {
            // GDK copies the event during dispatch; the owned window reference is released with the event.
            let event = unsafe {
                let raw = ffi::gdk_event_new(kind);
                (*raw).key.window = window.to_glib_full();
                (*raw).key.keyval = *keyval;
                (*raw).key.state = gdk_modifiers(key.modifiers);
                ffi::gdk_event_set_device(raw, device.to_glib_none().0);
                from_glib_full::<_, gdk::Event>(raw)
            };
            view.event(&event);
        }
        return Ok(json!({"ok":true,"dispatched":true}));
    }
    let from = location(args)?;
    let zoom = view.zoom_level();
    let device = seat.pointer().ok_or("没有可用的鼠标")?;
    let events: Vec<_> = match args["op"].as_str() {
        Some("hover") => vec![(ffi::GDK_MOTION_NOTIFY, from, 0, 0)],
        Some("rightclick") => vec![
            (ffi::GDK_BUTTON_PRESS, from, 3, 0),
            (ffi::GDK_BUTTON_RELEASE, from, 3, ffi::GDK_BUTTON3_MASK),
        ],
        Some("dblclick") => vec![
            (ffi::GDK_BUTTON_PRESS, from, 1, 0),
            (ffi::GDK_BUTTON_RELEASE, from, 1, ffi::GDK_BUTTON1_MASK),
            (ffi::GDK_BUTTON_PRESS, from, 1, 0),
            (ffi::GDK_DOUBLE_BUTTON_PRESS, from, 1, 0),
            (ffi::GDK_BUTTON_RELEASE, from, 1, ffi::GDK_BUTTON1_MASK),
        ],
        Some("drag") => crate::browser_pointer::drag_events(from, location(&args["to"])?)
            .filter_map(|event| {
                let point = event["x"].as_f64().zip(event["y"].as_f64())?;
                let (kind, button, state) = match event["type"].as_str()? {
                    "mousePressed" => (ffi::GDK_BUTTON_PRESS, 1, 0),
                    "mouseReleased" => (ffi::GDK_BUTTON_RELEASE, 1, ffi::GDK_BUTTON1_MASK),
                    _ => (
                        ffi::GDK_MOTION_NOTIFY,
                        0,
                        if event["buttons"] == 1 {
                            ffi::GDK_BUTTON1_MASK
                        } else {
                            0
                        },
                    ),
                };
                Some((kind, point, button, state))
            })
            .collect(),
        _ => return Err("不支持的 WebKit 鼠标操作".into()),
    };
    let (_, root_x, root_y) = window.origin();
    for (kind, (x, y), button, state) in events {
        let (x, y) = (x * zoom, y * zoom);
        let event = unsafe {
            let raw = ffi::gdk_event_new(kind);
            if kind == ffi::GDK_MOTION_NOTIFY {
                let motion = &mut (*raw).motion;
                motion.window = window.to_glib_full();
                motion.state = state;
                motion.x = x;
                motion.y = y;
                motion.x_root = x + f64::from(root_x);
                motion.y_root = y + f64::from(root_y);
            } else {
                let press = &mut (*raw).button;
                press.window = window.to_glib_full();
                press.button = button;
                press.state = state;
                press.x = x;
                press.y = y;
                press.x_root = x + f64::from(root_x);
                press.y_root = y + f64::from(root_y);
            }
            ffi::gdk_event_set_device(raw, device.to_glib_none().0);
            from_glib_full::<_, gdk::Event>(raw)
        };
        view.event(&event);
    }
    Ok(json!({"ok":true,"dispatched":true}))
}
