use std::mem::size_of_val;

use windows::Win32::{
    Foundation::HWND,
    Graphics::Dwm::{
        DwmExtendFrameIntoClientArea, DwmSetWindowAttribute, DWMSBT_MAINWINDOW,
        DWMWA_SYSTEMBACKDROP_TYPE,
    },
    UI::Controls::MARGINS,
};

pub fn apply<R: tauri::Runtime>(window: &tauri::WebviewWindow<R>) {
    let Ok(handle) = window.hwnd() else { return };
    let hwnd = HWND(handle.0 as _);
    let backdrop = DWMSBT_MAINWINDOW;
    // Mica covers the full window. Extending the native frame into the client
    // area also paints an accent stripe inside our custom title bar on focus.
    let margins = MARGINS::default();
    let applied = unsafe {
        DwmSetWindowAttribute(
            hwnd,
            DWMWA_SYSTEMBACKDROP_TYPE,
            std::ptr::from_ref(&backdrop).cast(),
            size_of_val(&backdrop) as u32,
        )
        .and_then(|()| DwmExtendFrameIntoClientArea(hwnd, &margins))
    };
    if applied.is_ok() {
        let _ = window.eval("document.documentElement.dataset.windowBackdrop = 'mica'");
    }
}
