use serde_json::{json, Value};

pub(crate) const VIEWPORT: &str = r#"(() => ({
    url: location.href, document: String(performance.timeOrigin), width: innerWidth, height: innerHeight,
    scrollX, scrollY, dpr: devicePixelRatio, scale: visualViewport?.scale ?? 1,
    offsetX: visualViewport?.offsetLeft ?? 0, offsetY: visualViewport?.offsetTop ?? 0,
}))()"#;

pub(crate) fn viewport_point(args: &Value, live: &Value) -> Result<(f64, f64), String> {
    let expected = &args["viewport"];
    if live["document"].as_str().is_none() || expected["document"] != live["document"] || expected["url"] != live["url"] {
        return Err("截图已失效，网页已跳转或重载，请重新截图".into());
    }
    for field in ["width", "height", "scrollX", "scrollY", "dpr", "scale", "offsetX", "offsetY"] {
        let same = expected[field].as_f64().zip(live[field].as_f64()).is_some_and(|(before, after)| before == after);
        if !same { return Err(format!("截图已失效，视口的 {field} 已变化，请重新截图")); }
    }
    if live["scale"].as_f64() != Some(1.0) || live["offsetX"].as_f64() != Some(0.0) || live["offsetY"].as_f64() != Some(0.0) {
        return Err("当前页面处于手势缩放状态，无法使用截图坐标".into());
    }
    let project = |axis: &str, dimension: &str| {
        let point = args[axis].as_f64().filter(|n| (0.0..1000.0).contains(n))?;
        let length = live[dimension].as_f64().filter(|n| (1.0..=32768.0).contains(n))?;
        Some(point * length / 1000.0)
    };
    project("x", "width").zip(project("y", "height")).ok_or_else(|| "悬停坐标超出视口".into())
}

pub(crate) fn mouse_move(x: f64, y: f64) -> Value {
    json!({"type":"mouseMoved","x":x,"y":y,"button":"none","buttons":0,"pointerType":"mouse"})
}

pub fn drag_events(from: (f64, f64), to: (f64, f64)) -> impl Iterator<Item = Value> {
    let event = |kind, (x, y), button, buttons, count| {
        json!({
            "type":kind,"x":x,"y":y,"button":button,"buttons":buttons,"clickCount":count,"pointerType":"mouse",
        })
    };
    let start = [
        event("mouseMoved", from, "none", 0, 0),
        event("mousePressed", from, "left", 1, 1),
    ];
    let moves = (1..=8).map(move |index| {
        let fraction = f64::from(index) / 8.0;
        let point = (
            from.0 + (to.0 - from.0) * fraction,
            from.1 + (to.1 - from.1) * fraction,
        );
        event("mouseMoved", point, "none", 1, 0)
    });
    start
        .into_iter()
        .chain(moves)
        .chain([event("mouseReleased", to, "left", 0, 1)])
}

pub fn release_outside() -> Value {
    json!({"type":"mouseReleased","x":-1,"y":-1,"button":"left","buttons":0,"clickCount":0,"pointerType":"mouse"})
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn screenshot_hover_requires_the_same_viewport_and_never_presses_a_button() {
        let viewport = json!({"url":"https://example.org/","document":"42","width":1920,"height":1080,
            "scrollX":0,"scrollY":20,"dpr":2,"scale":1,"offsetX":0,"offsetY":0});
        let mut args = json!({"x":750,"y":250,"viewport":viewport});
        assert_eq!(viewport_point(&args, &viewport), Ok((1440.0, 270.0)));
        args["viewport"]["dpr"] = json!(2.0);
        assert_eq!(viewport_point(&args, &viewport), Ok((1440.0, 270.0)));
        let mut scrolled = viewport.clone();
        scrolled["scrollY"] = json!(21);
        assert!(viewport_point(&args, &scrolled).is_err());
        args["x"] = json!(1000);
        assert!(viewport_point(&args, &viewport).is_err());
        let event = mouse_move(1440.0, 270.0);
        assert_eq!(event["type"], "mouseMoved");
        assert_eq!(event["buttons"], 0);
    }

    #[test]
    fn drag_uses_one_press_and_releases_the_pointer_at_the_destination() {
        let events: Vec<_> = drag_events((20.0, 40.0), (80.0, 100.0)).collect();
        assert_eq!(
            events
                .iter()
                .filter(|event| event["type"] == "mousePressed")
                .count(),
            1
        );
        assert!(events[2..events.len() - 1]
            .iter()
            .all(|event| event["type"] == "mouseMoved" && event["buttons"] == 1));
        assert_eq!(events.last().unwrap()["x"], 80.0);
        assert_eq!(events.last().unwrap()["buttons"], 0);
        assert_eq!(release_outside()["clickCount"], 0);
    }
}
