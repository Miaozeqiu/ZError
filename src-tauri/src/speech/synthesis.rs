#[cfg(windows)]
mod sapi;

fn validate(texts: &[String], language: &str, rate: i32, play: bool) -> Result<(), String> {
    if !matches!(language, "en-US" | "zh-CN") || !(-5..=5).contains(&rate) {
        return Err("仅支持 en-US 或 zh-CN，语速为 -5 至 5 的整数".into());
    }
    if !(1..=16).contains(&texts.len())
        || texts.iter().any(|s| {
            s.trim().is_empty()
                || s.contains('\0')
                || s.contains("{{secret:")
                || s.chars().count() > 300
        })
        || texts.iter().map(|s| s.chars().count()).sum::<usize>() > if play { 240 } else { 1600 }
    {
        return Err("请提供 1 至 16 段非空普通文本，每段最多 300 字符，总共最多 1600 字符，试听最多 240 字符。请勿包含凭据。".into());
    }
    Ok(())
}

#[tauri::command]
pub(crate) async fn speech_synthesize(
    webview: tauri::Webview,
    texts: Vec<String>,
    language: String,
    rate: i32,
    play: bool,
) -> Result<serde_json::Value, String> {
    super::check_view(&webview)?;
    validate(&texts, &language, rate, play)?;
    #[cfg(not(windows))]
    return Err("本地语音合成目前仅支持 Windows 桌面版".into());

    #[cfg(windows)]
    {
        use tauri::Manager;
        let root = webview
            .path()
            .app_cache_dir()
            .map_err(|_| "无法定位语音缓存")?
            .join("speech")
            .join("synthetic");
        tauri::async_runtime::spawn_blocking(move || {
            std::fs::create_dir_all(&root).map_err(|_| "无法创建语音缓存")?;
            let dir = tempfile::Builder::new().prefix("tts-").tempdir_in(&root).map_err(|_| "无法创建合成目录")?;
            let voice = sapi::synthesize(&texts, &language, rate, dir.path())?;
            let mut clips = Vec::with_capacity(texts.len());
            let mut played = 0;
            for index in 1..=texts.len() {
                let file = format!("{index:02}.wav");
                let path = dir.path().join(&file);
                let bytes = std::fs::read(&path).map_err(|_| "无法读取合成音频")?;
                let (hz, samples) = super::media::decode_audio(bytes).map_err(|_| "合成音频无法解码")?;
                if !samples.iter().any(|v| v.abs() > 0.001) { return Err("语音合成结果为空白音频".to_string()) }
                clips.push(serde_json::json!({ "file": file, "duration_ms": samples.len() * 1000 / hz as usize }));
            }
            if play {
                for index in 1..=texts.len() {
                    if !sapi::play(&dir.path().join(format!("{index:02}.wav"))) { break }
                    played += 1;
                }
            }
            Ok(serde_json::json!({
                "ok": true, "synthetic": true, "voice": voice, "language": language,
                "directory": dir.keep(), "clips": clips, "played": played,
            }))
        }).await.map_err(|_| "合成任务异常结束".to_string())?
    }
}

#[cfg(test)]
mod tests {
    use super::validate;
    #[test]
    fn synthesis_limits_plain_text_and_playback() {
        assert!(validate(&["Classic of Tea".into()], "en-US", 0, true).is_ok());
        for bad in [
            vec![],
            vec![" ".into()],
            vec!["{{secret:example}}".into()],
            vec!["a".repeat(301)],
            vec!["a".into(); 17],
            vec!["a".repeat(300); 6],
        ] {
            assert!(validate(&bad, "en-US", 0, false).is_err());
        }
        assert!(validate(&["a".repeat(241)], "zh-CN", 0, true).is_err());
        assert!(validate(&["你好".into()], "zh-CN", 6, false).is_err());
        assert!(validate(&["a".into()], "invalid", 0, false).is_err());
    }
}
