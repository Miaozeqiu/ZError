use objc2::{msg_send, rc::Retained, runtime::AnyObject, sel};

pub(crate) fn enable_content_process_recovery(window: &tauri::WebviewWindow) -> tauri::Result<()> {
    window.with_webview(|platform| unsafe {
        let webview = &*platform.inner().cast::<AnyObject>();
        let delegate: Option<Retained<AnyObject>> = msg_send![webview, navigationDelegate];
        if let Some(delegate) = delegate {
            // 复用 Wry 的导航代理，只为软件主界面启用恢复。
            let supports_recovery: bool =
                msg_send![&*delegate, respondsToSelector: sel!(zerrorEnableContentProcessRecovery)];
            if supports_recovery {
                let _: () = msg_send![&*delegate, zerrorEnableContentProcessRecovery];
            }
        }
    })
}
