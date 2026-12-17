use super::*;

fn active_app() -> Option<AppHandle> {
    app_handle().lock().ok()?.clone()
}

wrap_download_handler! {
  pub(super) struct ZeDownload { tab: String }
  impl DownloadHandler {
    fn can_download(&self, _browser: Option<&mut Browser>, _url: Option<&CefString>, _method: Option<&CefString>) -> i32 { 1 }

    fn on_before_download(&self, _browser: Option<&mut Browser>, item: Option<&mut DownloadItem>,
      suggested: Option<&CefString>, callback: Option<&mut BeforeDownloadCallback>) -> i32 {
      if let (Some(app), Some(item), Some(callback)) = (active_app(), item, callback) {
        let filename = suggested.map(ToString::to_string).unwrap_or_else(|| "download".into());
        if let Some(path) = crate::browser_events::begin_download(&app, &self.tab, &item.id().to_string(), &filename) {
          callback.cont(Some(&CefString::from(path.to_string_lossy().as_ref())), 0);
        }
      }
      1
    }

    fn on_download_updated(&self, _browser: Option<&mut Browser>, item: Option<&mut DownloadItem>, _callback: Option<&mut DownloadItemCallback>) {
      let Some(item) = item else { return; };
      let status = if item.is_complete() != 0 { "completed" } else if item.is_canceled() != 0 { "cancelled" }
        else if item.is_interrupted() != 0 { "failed" } else { "in_progress" };
      crate::browser_events::update_download(&self.tab, &item.id().to_string(), None, status,
        u64::try_from(item.received_bytes()).ok(), u64::try_from(item.total_bytes()).ok());
    }
  }
}

fn open(
    tab: &str,
    kind: &'static str,
    origin: &str,
    message: Option<&CefString>,
    initial: Option<&CefString>,
    callback: Option<&mut JsdialogCallback>,
) -> i32 {
    if crate::browser_control::user_input_allowed(tab) {
        return 0;
    }
    let (Some(app), Some(callback)) = (active_app(), callback) else {
        return 0;
    };
    let callback = callback.clone();
    i32::from(crate::browser_events::open_dialog(
        &app,
        tab,
        kind,
        origin,
        &message.map(ToString::to_string).unwrap_or_default(),
        &initial.map(ToString::to_string).unwrap_or_default(),
        Box::new(move |accept, text| {
            callback.cont(i32::from(accept), Some(&CefString::from(text)));
            Ok(())
        }),
    ))
}

wrap_jsdialog_handler! {
  pub(super) struct ZeDialog { tab: String }
  impl JsdialogHandler {
    fn on_jsdialog(&self, _browser: Option<&mut Browser>, origin: Option<&CefString>, kind: JsdialogType,
      message: Option<&CefString>, initial: Option<&CefString>, callback: Option<&mut JsdialogCallback>, _suppress: Option<&mut i32>) -> i32 {
      let name = if kind == JsdialogType::PROMPT { "prompt" } else if kind == JsdialogType::CONFIRM { "confirm" } else { "alert" };
      open(&self.tab, name, &origin.map(ToString::to_string).unwrap_or_default(), message, initial, callback)
    }

    fn on_before_unload_dialog(&self, _browser: Option<&mut Browser>, message: Option<&CefString>, _reload: i32, callback: Option<&mut JsdialogCallback>) -> i32 {
      open(&self.tab, "beforeunload", &remembered_url(&self.tab), message, None, callback)
    }

    fn on_reset_dialog_state(&self, _browser: Option<&mut Browser>) {
      if let Some(app) = active_app() { crate::browser_events::clear_dialog(&app, &self.tab); }
    }
  }
}
