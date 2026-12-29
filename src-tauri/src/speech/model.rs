use std::{fs, io, path::Path, time::Duration};

use bzip2::read::BzDecoder;
use ring::digest::{Context, SHA256};
use sherpa_onnx::{OfflineRecognizer, OfflineRecognizerConfig, OfflineSenseVoiceModelConfig};
use tauri::ipc::Channel;
use tempfile::NamedTempFile;
use tokio::io::AsyncWriteExt;

use super::DownloadProgress;

pub(super) const CACHE_KEY: &str = "sensevoice-7d1efa2138a6";
const ARCHIVE_ROOT: &str = "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17";
const URL: &str = concat!(
    "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/",
    "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2024-07-17.tar.bz2"
);
const BYTES: u64 = 163_002_883;
const HASH: &str = "7d1efa2138a65b0b488df37f8b89e3d91a60676e416f515b952358d83dfd347e";
const MODEL_FILES: [(&str, u64); 2] = [("model.int8.onnx", 239_233_841), ("tokens.txt", 315_894)];

fn has_file(path: &Path, bytes: u64) -> bool {
    path.symlink_metadata()
        .is_ok_and(|file| file.is_file() && file.len() == bytes)
}

pub(super) fn ready(directory: &Path) -> bool {
    MODEL_FILES
        .iter()
        .all(|(name, bytes)| has_file(&directory.join(name), *bytes))
}

pub(super) async fn download(
    directory: &Path,
    progress: Channel<DownloadProgress>,
) -> Result<(), String> {
    tokio::fs::create_dir_all(directory)
        .await
        .map_err(|_| "无法创建语音模型缓存")?;
    let temporary = NamedTempFile::new_in(directory).map_err(|_| "无法写入语音模型缓存")?;
    let mut writer = tokio::fs::File::create(temporary.path())
        .await
        .map_err(|_| "无法写入语音模型缓存")?;
    progress
        .send(DownloadProgress {
            received: 0,
            total: BYTES,
        })
        .ok();
    let client = reqwest::Client::builder()
        .connect_timeout(Duration::from_secs(15))
        .read_timeout(Duration::from_secs(45))
        .build()
        .map_err(|_| "无法启动语音模型下载")?;
    let mut response = client
        .get(URL)
        .send()
        .await
        .map_err(|_| "无法下载语音模型，请检查网络后重试")?
        .error_for_status()
        .map_err(|error| {
            format!(
                "语音模型下载失败，请稍后重试（{}）",
                error.status().map_or(0, |s| s.as_u16())
            )
        })?;

    let mut hash = Context::new(&SHA256);
    let mut received = 0;
    let mut reported = 0;
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|_| "语音模型下载中断，请重试")?
    {
        received += chunk.len() as u64;
        if received > BYTES {
            return Err("语音模型文件校验失败，请重试".into());
        }
        hash.update(&chunk);
        writer
            .write_all(&chunk)
            .await
            .map_err(|_| "语音模型写入失败，请检查磁盘空间")?;
        if received - reported >= 1024 * 1024 || received == BYTES {
            progress
                .send(DownloadProgress {
                    received,
                    total: BYTES,
                })
                .ok();
            reported = received;
        }
    }
    let checksum: String = hash
        .finish()
        .as_ref()
        .iter()
        .map(|value| format!("{value:02x}"))
        .collect();
    if received != BYTES || checksum != HASH {
        return Err("语音模型文件校验失败，请重试".into());
    }
    writer.flush().await.map_err(|_| "无法保存语音模型")?;
    drop(writer);

    let directory = directory.to_owned();
    tauri::async_runtime::spawn_blocking(move || unpack(&directory, temporary.reopen()?))
        .await
        .map_err(|_| "无法解压语音模型")?
        .map_err(|_| "无法安装语音模型，请检查磁盘空间后重试".to_owned())
}

fn unpack(directory: &Path, archive_file: fs::File) -> io::Result<()> {
    let mut archive = tar::Archive::new(BzDecoder::new(archive_file));
    let mut extracted = Vec::with_capacity(MODEL_FILES.len());
    for entry in archive.entries()? {
        let mut entry = entry?;
        let path = entry.path()?;
        let Some((name, bytes)) = MODEL_FILES
            .iter()
            .find(|(name, _)| path == Path::new(ARCHIVE_ROOT).join(name))
        else {
            continue;
        };
        if !entry.header().entry_type().is_file() || entry.size() != *bytes {
            return Err(io::Error::new(
                io::ErrorKind::InvalidData,
                "语音模型内容不完整",
            ));
        }
        let mut file = NamedTempFile::new_in(directory)?;
        io::copy(&mut entry, file.as_file_mut())?;
        extracted.push((directory.join(name), *bytes, file));
    }
    for (path, bytes, file) in extracted {
        if !has_file(&path, bytes) {
            match file.persist(&path) {
                Ok(_) => {}
                Err(error) if !has_file(&path, bytes) => return Err(error.error),
                Err(_) => {}
            }
        }
    }
    if !ready(directory) {
        return Err(io::Error::new(
            io::ErrorKind::InvalidData,
            "语音模型内容不完整",
        ));
    }
    Ok(())
}

pub(super) fn dictation_recognizer(directory: &Path) -> Result<OfflineRecognizer, String> {
    // Use SenseVoice's own punctuation and number formatting for editable drafts.
    build_recognizer(directory, "auto", true)
}

pub(super) fn recognizer(directory: &Path, language: &str) -> Result<OfflineRecognizer, String> {
    build_recognizer(directory, language, false)
}

fn build_recognizer(
    directory: &Path,
    language: &str,
    use_itn: bool,
) -> Result<OfflineRecognizer, String> {
    let path = |file| {
        directory
            .join(file)
            .to_str()
            .map(str::to_owned)
            .ok_or("语音模型路径无效".to_owned())
    };
    let mut config = OfflineRecognizerConfig::default();
    config.model_config.tokens = Some(path(MODEL_FILES[1].0)?);
    config.model_config.sense_voice = OfflineSenseVoiceModelConfig {
        model: Some(path(MODEL_FILES[0].0)?),
        language: Some(language.into()),
        use_itn,
    };
    config.model_config.provider = Some("cpu".into());
    config.model_config.num_threads = 4;
    OfflineRecognizer::create(&config).ok_or_else(|| "无法加载语音模型".into())
}

pub(super) fn decode(engine: &OfflineRecognizer, sample_rate: i32, samples: &[f32]) -> String {
    let stream = engine.create_stream();
    stream.accept_waveform(sample_rate, samples);
    engine.decode(&stream);
    stream
        .get_result()
        .map(|result| result.text.trim().to_owned())
        .unwrap_or_default()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    #[ignore = "需要真实的本地 SenseVoice 模型与 WAV 测试音频"]
    fn offline_transcribes_fixture() {
        let extracted = tempfile::tempdir().unwrap();
        let model = match std::env::var_os("ZERROR_SPEECH_TEST_ARCHIVE") {
            Some(archive) => {
                unpack(extracted.path(), fs::File::open(archive).unwrap()).unwrap();
                extracted.path().to_owned()
            }
            None => std::env::var_os("ZERROR_SPEECH_TEST_MODEL").unwrap().into(),
        };
        let wave_path = std::env::var("ZERROR_SPEECH_TEST_WAV").unwrap();
        let expected = std::env::var("ZERROR_SPEECH_TEST_TEXT").unwrap();
        let wave = sherpa_onnx::Wave::read(&wave_path).unwrap();
        let engine = recognizer(&model, "auto").unwrap();
        let result = decode(&engine, wave.sample_rate(), wave.samples());
        assert!(result.contains(&expected), "{result}");
    }
}
