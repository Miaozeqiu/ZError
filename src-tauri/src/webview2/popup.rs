//! WebView2 needs a fresh, unnavigated view in the opener's environment.
//! Hand the native request to the ordinary chat tab creation path so that
//! window.open keeps its WindowProxy, form body and opener/referrer semantics.
use crate::app_browser::{emit_opened, new_browser_id, popup_should_drop};
use std::{cell::RefCell, collections::HashMap, time::Duration};
use tauri::{webview::WebviewBuilder, AppHandle, Emitter, WebviewUrl, Wry};
use webview2_com::{
    take_pwstr, Microsoft::Web::WebView2::Win32::*, NewWindowRequestedEventHandler,
    WindowCloseRequestedEventHandler,
};
use windows_core::PWSTR;

struct Popup {
    opener: String,
    environment: ICoreWebView2Environment,
    request: ICoreWebView2NewWindowRequestedEventArgs,
    deferral: ICoreWebView2Deferral,
}

impl Drop for Popup {
    fn drop(&mut self) {
        // Also release blocked window.open calls on timeout, close or error.
        let _ = unsafe { self.deferral.Complete() };
    }
}

// The COM objects and all calls on them stay on the WebView2 UI thread.
thread_local! {
    static PENDING: RefCell<HashMap<String, Popup>> = RefCell::new(HashMap::new());
}

fn take(id: &str) -> Option<Popup> {
    PENDING.with(|pending| pending.borrow_mut().remove(id))
}

pub(crate) fn cancel_for(tab: &str) {
    let ids = PENDING.with(|pending| {
        pending
            .borrow()
            .iter()
            .filter(|(id, popup)| id.as_str() == tab || popup.opener == tab)
            .map(|(id, _)| id.clone())
            .collect::<Vec<_>>()
    });
    for id in ids {
        drop(take(&id));
    }
}

fn allowed(url: &str) -> bool {
    url == "about:blank" || !popup_should_drop("", url)
}

pub(crate) async fn tab_builder(
    app: &AppHandle,
    id: &str,
    label: String,
    url: WebviewUrl,
) -> Result<WebviewBuilder<Wry>, String> {
    let id = id.to_owned();
    let (send, receive) = tokio::sync::oneshot::channel();
    app.run_on_main_thread(move || {
        let env = PENDING.with(|pending| pending.borrow().get(&id).map(|p| p.environment.clone()));
        let builder = match env {
            Some(env) => {
                WebviewBuilder::new(label, WebviewUrl::External("about:blank".parse().unwrap()))
                    .with_environment(env)
                    .on_navigation(|url| allowed(url.as_str()))
            }
            None => WebviewBuilder::new(label, url),
        };
        let _ = send.send(builder);
    })
    .map_err(|e| e.to_string())?;
    receive.await.map_err(|e| e.to_string())
}

pub(crate) fn install(
    app: &AppHandle,
    id: &str,
    core: &ICoreWebView2,
    environment: ICoreWebView2Environment,
) -> windows_core::Result<()> {
    let popup_app = app.clone();
    let opener = id.to_owned();
    unsafe {
        let handler = NewWindowRequestedEventHandler::create(Box::new(move |_, args| {
            let app = &popup_app;
            let Some(request) = args else {
                return Ok(());
            };
            request.SetHandled(true)?;
            let mut uri = PWSTR::null();
            request.Uri(&mut uri)?;
            let url = take_pwstr(uri);
            if !allowed(&url) {
                return Ok(());
            }

            let tab = new_browser_id();
            let popup = Popup {
                opener: opener.clone(),
                environment: environment.clone(),
                deferral: request.GetDeferral()?,
                request,
            };
            PENDING.with(|pending| pending.borrow_mut().insert(tab.clone(), popup));
            emit_opened(app, &tab, url, Some(&opener));
            // The owner may have closed before the frontend received the event.
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(Duration::from_secs(15)).await;
                let _ = handle.run_on_main_thread(move || drop(take(&tab)));
            });
            Ok(())
        }));
        core.add_NewWindowRequested(&handler, &mut 0)?;
        if let Some(popup) = take(id) {
            // A script-created popup can request window.close() immediately.
            // Only its native view can request its own removal. Let the tab
            // owner close it outside the WebView2 callback.
            let app = app.clone();
            let tab = id.to_owned();
            let opener = popup.opener.clone();
            let close = WindowCloseRequestedEventHandler::create(Box::new(move |_, _| {
                let _ = app.emit(
                    "app-browser-close-requested",
                    serde_json::json!({ "id": tab, "openerId": opener }),
                );
                Ok(())
            }));
            core.add_WindowCloseRequested(&close, &mut 0)?;
            popup.request.SetNewWindow(core)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::allowed;

    #[test]
    fn accepts_blank_bootstrap_and_web_targets_only() {
        for url in [
            "about:blank",
            "https://example.org/",
            "http://localhost:8080/post",
        ] {
            assert!(allowed(url), "{url}");
        }
        for url in [
            "",
            "about:config",
            "about:blank.evil",
            "javascript:alert(1)",
            "file:///C:/a",
            "data:text/html,hi",
            "tauri://localhost/",
            "https://user:secret@example.org/",
        ] {
            assert!(!allowed(url), "{url}");
        }
    }
}
