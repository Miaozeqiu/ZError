mod capture;
mod dialogue;
mod dictation;
mod media;
mod model;
pub(crate) mod synthesis;

use std::sync::{mpsc, Arc};

use parking_lot::Mutex;
use serde::Serialize;
use tauri::{ipc::Channel, Manager, State, Webview};
use uuid::Uuid;

#[derive(Default)]
pub(crate) struct Speech {
    install: tokio::sync::Mutex<()>,
    active: Mutex<Option<Recording>>,
    recognizer: Arc<dictation::Cache>,
    voices: dialogue::Cache,
}

struct Recording {
    id: Uuid,
    control: mpsc::Sender<capture::Control>,
}

#[derive(Clone, Serialize)]
pub(crate) struct DownloadProgress {
    received: u64,
    total: u64,
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum RecordingPhase {
    Recording,
    Meter { level: u8, elapsed_ms: u64 },
    Preview(String),
    Transcribing,
}

fn check_view(webview: &Webview) -> Result<(), String> {
    if webview.label() != "main" || webview.window().label() != "main" {
        return Err("请在 Agent 输入框使用语音输入".into());
    }
    Ok(())
}

fn model_dir(webview: &Webview) -> Result<std::path::PathBuf, String> {
    let cache = webview
        .path()
        .app_cache_dir()
        .map_err(|_| "无法打开语音模型缓存")?;
    Ok(cache.join("speech").join(model::CACHE_KEY))
}

#[tauri::command]
pub(crate) async fn speech_prepare(
    webview: Webview,
    speech: State<'_, Speech>,
    progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    check_view(&webview)?;
    let directory = model_dir(&webview)?;
    let _install = speech.install.lock().await;
    if model::ready(&directory) {
        return Ok(());
    }
    model::download(&directory, progress).await
}

#[tauri::command]
pub(crate) async fn speech_transcribe_media(
    webview: Webview,
    speech: State<'_, Speech>,
    document_url: String,
    sources: Vec<String>,
    language: String,
    dialogue: Option<bool>,
) -> Result<Vec<String>, String> {
    check_view(&webview)?;
    let directory = model_dir(&webview)?;
    if !model::ready(&directory) {
        return Err("语音模型尚未下载，请重试".into());
    }
    media::transcribe(
        directory,
        &document_url,
        sources,
        language,
        dialogue.unwrap_or(false),
        &speech.voices,
    )
    .await
}

#[tauri::command]
pub(crate) async fn speech_record(
    webview: Webview,
    speech: State<'_, Speech>,
    recording_id: String,
    phase: Channel<RecordingPhase>,
) -> Result<Option<String>, String> {
    check_view(&webview)?;
    let id = Uuid::parse_str(&recording_id).map_err(|_| "语音输入已失效")?;
    let directory = model_dir(&webview)?;
    if !model::ready(&directory) {
        return Err("语音模型尚未下载，请重试".into());
    }

    let (control, receiver) = mpsc::channel();
    {
        let mut active = speech.active.lock();
        if active.is_some() {
            return Err("上一段语音仍在处理，请稍后重试".into());
        }
        *active = Some(Recording {
            id,
            control: control.clone(),
        });
    }
    let cache = speech.recognizer.clone();
    let result = tauri::async_runtime::spawn_blocking(move || {
        std::thread::scope(|scope| {
            let (tx, rx) = mpsc::channel();
            // Model loading overlaps microphone startup. Never run inference on
            // the CPAL callback or the thread responsible for closing the mic.
            let worker = scope.spawn(|| dictation::recognize(&directory, &cache, id, rx, &phase));
            capture::record(control, receiver, &phase, tx)?;
            worker
                .join()
                .map_err(|_| "语音识别意外结束，请重试".to_owned())?
        })
    })
    .await;
    speech.active.lock().take();
    let cache = speech.recognizer.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_secs(300)).await;
        let _ = tauri::async_runtime::spawn_blocking(move || cache.expire(id)).await;
    });
    result.map_err(|_| "语音识别意外结束，请重试".to_owned())?
}

#[tauri::command]
pub(crate) fn speech_stop(
    webview: Webview,
    speech: State<'_, Speech>,
    recording_id: String,
    discard: bool,
) -> Result<(), String> {
    check_view(&webview)?;
    let id = Uuid::parse_str(&recording_id).map_err(|_| "语音输入已失效")?;
    if let Some(active) = speech
        .active
        .lock()
        .as_ref()
        .filter(|active| active.id == id)
    {
        let action = if discard {
            capture::Control::Cancel
        } else {
            capture::Control::Finish
        };
        active.control.send(action).ok();
    }
    Ok(())
}
