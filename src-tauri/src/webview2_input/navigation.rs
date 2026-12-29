//! Guard a top-level navigation when focus is in a child frame. A hidden
//! WebView2 may acknowledge input before its new frame has painted.
use super::{inspect, press_and_release, verify};
use serde_json::Value;
use std::time::{Duration, Instant};
use tauri::Webview;
use zeroize::Zeroizing;

#[derive(Clone, Copy, Debug, PartialEq)]
enum Target {
    Move(f64, f64),
    Ready(f64, f64),
    Changed,
}

fn locate(binding: &Value, current: &Value, moved: Option<(f64, f64)>) -> Target {
    let link = &current["navigation"];
    if current["ok"] != true || !binding.is_array() || link["binding"] != *binding {
        return Target::Changed;
    }
    let Some((x, y)) = current["x"].as_f64().zip(current["y"].as_f64()) else {
        return Target::Changed;
    };
    if moved == Some((x, y)) && link["hovered"] == true {
        Target::Ready(x, y)
    } else {
        Target::Move(x, y)
    }
}

pub(super) async fn click(
    view: &Webview,
    doc: &Value,
    object: &str,
    binding: &Value,
) -> Result<Value, String> {
    let _render = crate::webview2::enable_render(view).await?;
    let point = align(view, doc, object, binding).await;
    let (x, y) = match point {
        Ok(Some(point)) => point,
        Ok(None) => return super::changed_click_target(1),
        Err(error) if error == super::STALE => {
            return Ok(
                serde_json::json!({"ok":false,"reason":"stale","dispatched":false,"retry":false,"error":error}),
            );
        }
        Err(error) => return Err(error),
    };
    // No retry beyond this point. Even a timeout can follow a delivered press.
    press_and_release(view, x, y, "left", 1, 1).await?;
    Ok(serde_json::json!({"ok":true,"dispatched":true}))
}

async fn align(
    view: &Webview,
    doc: &Value,
    object: &str,
    binding: &Value,
) -> Result<Option<(f64, f64)>, String> {
    let started = Instant::now();
    let mut moved = None;
    // Keep the same remote object, not a selector which could now resolve
    // to a different row. Only pointer movement is allowed inside the loop.
    for delay in [0, 40, 80, 150, 250, 400, 600] {
        if delay > 0 {
            tokio::time::sleep(Duration::from_millis(delay)).await;
        }
        if started.elapsed() > Duration::from_secs(2) {
            break;
        }
        verify(view, doc).await?;
        let current = inspect(view, object, true).await?;
        match locate(binding, &current, moved) {
            Target::Changed => return Ok(None),
            Target::Ready(x, y) => {
                verify(view, doc).await?;
                return Ok(Some((x, y)));
            }
            Target::Move(x, y) => {
                let result = crate::webview2::call_ms(
                    view,
                    "Input.dispatchMouseEvent",
                    Zeroizing::new(crate::browser_pointer::mouse_move(x, y).to_string()),
                    "Windows 鼠标移动失败",
                    450,
                )
                .await;
                match result {
                    Ok(_) => moved = Some((x, y)),
                    Err(e) if e.ends_with("[Input.dispatchMouseEvent: timeout]") => moved = None,
                    Err(e) => return Err(e),
                }
            }
        }
    }
    Ok(None)
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn move_to_the_current_point_until_the_same_link_receives_hover() {
        let binding = json!(["A", "作业", "#"]);
        let mut probe = json!({
            "ok":true, "x":90.0,"y":412.0,
            "navigation":{"hovered":true, "binding":binding}
        });
        // A pre-existing hover, or a successful CDP movement alone, is insufficient.
        assert_eq!(locate(&binding, &probe, None), Target::Move(90.0, 412.0));
        let before = Some((90.0, 412.0));
        probe["navigation"]["hovered"] = json!(false);
        assert_eq!(locate(&binding, &probe, before), Target::Move(90.0, 412.0));
        probe["navigation"]["hovered"] = json!(true);
        probe["y"] = json!(423.0);
        assert_eq!(locate(&binding, &probe, before), Target::Move(90.0, 423.0));
        let current = Some((90.0, 423.0));
        assert_eq!(
            locate(&binding, &probe, current),
            Target::Ready(90.0, 423.0)
        );
        for (path, value) in [
            ("/navigation/binding/1", json!("提交作业")),
            ("/navigation/binding/2", json!("/other")),
            ("/navigation", Value::Null),
            ("/ok", json!(false)),
            ("/x", Value::Null),
        ] {
            let mut stale = probe.clone();
            *stale.pointer_mut(path).unwrap() = value;
            assert_eq!(locate(&binding, &stale, current), Target::Changed);
        }
    }
}
