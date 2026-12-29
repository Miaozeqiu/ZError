//! 仅截取当前 WebView。外层 browser_screenshot 持有凭据互斥锁并检查敏感文档。
use base64::{engine::general_purpose::STANDARD, Engine};
use serde_json::{json, Value};
use std::time::Duration;
use tauri::Webview;
use tokio::sync::oneshot;
use webview2_com::{
    CapturePreviewCompletedHandler,
    Microsoft::Web::WebView2::Win32::COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
};
use windows::Win32::{
    Foundation::HWND,
    UI::WindowsAndMessaging::{GetWindowLongW, GWL_STYLE, WS_CHILD, WS_VISIBLE},
};
use windows_webview::Win32::{
    System::Com::{IStream, STREAM_SEEK_END, STREAM_SEEK_SET},
    UI::Shell::SHCreateMemStream,
};
use zeroize::Zeroizing;

use crate::browser_control;

// Wry 同时隐藏宿主子窗口和控制器。只临时恢复后者的渲染，不显示、移动或聚焦窗口。
fn hidden_child(host: HWND) -> bool {
    let style = unsafe { GetWindowLongW(host, GWL_STYLE) } as u32;
    style & (WS_CHILD.0 | WS_VISIBLE.0) == WS_CHILD.0
}

pub(crate) struct RestoreHidden(Webview, isize);

impl Drop for RestoreHidden {
    fn drop(&mut self) {
        // 即使操作取消或超时也要恢复；用户已显示的标签不再隐藏。
        let handle = self.1;
        let _ = self.0.with_webview(move |platform| {
            if super::browser_host(&platform)
                .is_ok_and(|host| host.0 == handle && hidden_child(host))
            {
                let _ = unsafe { platform.controller().SetIsVisible(false) };
            }
        });
    }
}

pub(crate) async fn enable_render(view: &Webview) -> Result<Option<RestoreHidden>, String> {
    let (send, receive) = oneshot::channel();
    let permit = browser_control::current_permit();
    let restore = view.clone();
    view.with_webview(move |platform| {
        if send.is_closed() {
            return;
        }
        let result = (|| {
            if let Some(permit) = permit {
                permit.check()?;
            }
            let controller = platform.controller();
            let mut visible = windows_core::BOOL::default();
            unsafe { controller.IsVisible(&mut visible) }.map_err(|e| e.to_string())?;
            if visible.as_bool() {
                return Ok(None);
            }
            let host = super::browser_host(&platform)?;
            if !hidden_child(host) {
                return Ok(None);
            }
            unsafe { controller.SetIsVisible(true) }.map_err(|e| e.to_string())?;
            Ok(Some(RestoreHidden(restore, host.0)))
        })();
        let _ = send.send(result);
    })
    .map_err(|e| e.to_string())?;
    tokio::time::timeout(Duration::from_secs(2), receive)
        .await
        .map_err(|_| "Windows 浏览器渲染失败 [IsVisible: timeout]")?
        .map_err(|_| "Windows 浏览器渲染失败 [IsVisible: response_closed]")?
}

// 模型图像附件上限是 2,500,000 个字符。过大的原生 JPEG 回退到可调质量的 CDP。
const MAX_JPEG_BYTES: u64 = (2_500_000 - 24) / 4 * 3;

fn read_jpeg(stream: &IStream) -> Option<Vec<u8>> {
    let mut len = 0;
    unsafe { stream.Seek(0, STREAM_SEEK_END, Some(&mut len)) }.ok()?;
    if !(4..=MAX_JPEG_BYTES).contains(&len) {
        return None;
    }
    let mut bytes = vec![0; len as usize];
    let mut read = 0;
    unsafe {
        stream.Seek(0, STREAM_SEEK_SET, None).ok()?;
        stream
            .Read(bytes.as_mut_ptr().cast(), len as u32, Some(&mut read))
            .ok()
            .ok()?;
    }
    (u64::from(read) == len && bytes.starts_with(&[0xff, 0xd8]) && bytes.ends_with(&[0xff, 0xd9]))
        .then_some(bytes)
}

async fn capture_preview(view: &Webview) -> Result<Vec<u8>, &'static str> {
    let (send, receive) = oneshot::channel();
    let permit = browser_control::current_permit();
    view.with_webview(move |platform| {
        if send.is_closed() || permit.is_some_and(|p| p.check().is_err()) {
            return;
        }
        let Ok(core) = (unsafe { platform.controller().CoreWebView2() }) else {
            return;
        };
        let Some(stream) = (unsafe { SHCreateMemStream(None) }) else {
            return;
        };
        // COM 流与回调均留在 UI 线程。超时后的迟到回调不读取也不返回图像。
        let output = stream.clone();
        let handler = CapturePreviewCompletedHandler::create(Box::new(move |result| {
            if !send.is_closed() {
                let image = result
                    .map_err(|_| "capture_failed")
                    .and_then(|_| read_jpeg(&output).ok_or("invalid_image"));
                let _ = send.send(image);
            }
            Ok(())
        }));
        // 同步调用失败会释放回调并关闭通道。
        let _ = unsafe {
            core.CapturePreview(
                COREWEBVIEW2_CAPTURE_PREVIEW_IMAGE_FORMAT_JPEG,
                &stream,
                &handler,
            )
        };
    })
    .map_err(|_| "dispatch_failed")?;
    tokio::time::timeout(Duration::from_secs(4), receive)
        .await
        .map_err(|_| "timeout")?
        .map_err(|_| "response_closed")?
}

pub(crate) async fn screenshot(view: &Webview) -> Result<Value, String> {
    let id = crate::app_browser::id_from_label(view.label()).ok_or("浏览器标识无效")?;
    browser_control::run(id, false, async {
        let url = view.url().map_err(|e| e.to_string())?;
        let _restore = enable_render(view).await?;
        let data = match capture_preview(view).await {
            Ok(bytes) => STANDARD.encode(bytes),
            Err(reason) => {
                browser_control::check_current()?;
                let shot = super::call(view, "Page.captureScreenshot", Zeroizing::new(json!({
                    "format": "jpeg", "quality": 55, "fromSurface": true, "captureBeyondViewport": false,
                }).to_string()), "Windows 浏览器截图失败").await
                    .map_err(|error| format!("{error} [CapturePreview: {reason}]"))?;
                shot["data"].as_str().filter(|data| !data.is_empty()).ok_or("截图为空")?.to_owned()
            }
        };
        if view.url().map_err(|e| e.to_string())? != url {
            return Err("截图时网页已跳转，请重新核对页面".into());
        }
        Ok(json!({ "url": url.as_str(), "image": format!("data:image/jpeg;base64,{data}") }))
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn captures_exact_jpeg_bytes_and_rewinds_the_memory_stream() {
        let image = [0xff, 0xd8, 1, 2, 3, 0xff, 0xd9];
        let stream = unsafe { SHCreateMemStream(None) }.unwrap();
        unsafe { stream.Write(image.as_ptr().cast(), image.len() as u32, None) }
            .ok()
            .unwrap();
        assert_eq!(read_jpeg(&stream).unwrap(), image);
        assert_eq!(read_jpeg(&stream).unwrap(), image);
    }

    #[test]
    fn rejects_empty_truncated_non_jpeg_and_oversized_streams() {
        for bytes in [
            vec![],
            vec![0xff, 0xd8, 0, 1],
            vec![0, 1, 0xff, 0xd9],
            vec![0; MAX_JPEG_BYTES as usize + 1],
        ] {
            let stream = unsafe { SHCreateMemStream(Some(&bytes)) }.unwrap();
            assert!(read_jpeg(&stream).is_none());
        }
    }
}
