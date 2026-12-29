use std::{io::Cursor, net::IpAddr, path::PathBuf, sync::Arc, time::Duration};

use symphonia::core::{
    audio::SampleBuffer, codecs::DecoderOptions, errors::Error as DecodeError,
    formats::FormatOptions, io::MediaSourceStream, meta::MetadataOptions, probe::Hint,
};
use url::Url;

use super::model;

const MAX_BYTES: usize = 24 * 1024 * 1024;
const MAX_VIDEO_BYTES: usize = 96 * 1024 * 1024;
const MAX_SECONDS: usize = 360;

fn site_url(value: &str) -> Result<Url, String> {
    let url = Url::parse(value).map_err(|_| "音频地址无效")?;
    if value.len() > 2048
        || url.scheme() != "https"
        || url.port().is_some()
        || !url.username().is_empty()
        || url.password().is_some()
        || !matches!(url.host(), Some(url::Host::Domain(_)))
    {
        return Err("音频来源不在授权范围内".into());
    }
    Ok(url)
}

fn public_ip(address: IpAddr) -> bool {
    match address {
        IpAddr::V4(v4) => {
            let [a, b, c, _] = v4.octets();
            a > 0
                && a < 224
                && !matches!(a, 10 | 127)
                && (a, b) != (169, 254)
                && !(a == 172 && (16..=31).contains(&b))
                && (a, b) != (192, 168)
                && !(a == 100 && (64..=127).contains(&b))
                && !(a == 198 && matches!(b, 18 | 19))
                && (a, b) != (192, 0)
                && (a, b, c) != (198, 51, 100)
                && (a, b, c) != (203, 0, 113)
        }
        IpAddr::V6(v6) => {
            let segments = v6.segments();
            (0x2000..=0x3fff).contains(&segments[0])
                && segments[0] != 0x2002
                && !(segments[0] == 0x2001 && (segments[1] < 0x0200 || segments[1] == 0x0db8))
        }
    }
}

async fn fetch(url: Url) -> Result<Vec<u8>, String> {
    let limit = if url.path().to_ascii_lowercase().ends_with(".mp4") {
        MAX_VIDEO_BYTES
    } else {
        MAX_BYTES
    };
    let host = url.host_str().ok_or("音频地址无效")?;
    let addresses: Vec<_> = tokio::time::timeout(
        Duration::from_secs(10),
        tokio::net::lookup_host((host, 443)),
    )
    .await
    .map_err(|_| "解析课程音频地址超时")?
    .map_err(|_| "无法解析课程音频地址")?
    .collect();
    if addresses.is_empty() || addresses.iter().any(|address| !public_ip(address.ip())) {
        return Err("音频来源不在授权范围内".into());
    }
    // 固定已核验的公网解析结果。音频请求不携带浏览器凭据，也不跟随跳转。
    let mut response = reqwest::Client::builder()
        .no_proxy()
        .resolve_to_addrs(host, &addresses)
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(60))
        .build()
        .map_err(|_| "无法准备音频下载")?
        .get(url)
        .send()
        .await
        .map_err(|_| "课程音频下载失败，请稍后重试")?;
    if !response.status().is_success()
        || response
            .content_length()
            .is_some_and(|size| size > limit as u64)
    {
        return Err("课程音频无法下载或超出大小限制".into());
    }
    let mut bytes = Vec::new();
    while let Some(chunk) = response.chunk().await.map_err(|_| "课程音频下载中断")? {
        if bytes.len() + chunk.len() > limit {
            return Err("课程音频超出大小限制".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    Ok(bytes)
}

pub(super) fn decode_audio(bytes: Vec<u8>) -> Result<(u32, Vec<f32>), String> {
    let bad_audio = |_| "课程音频格式无法读取".to_owned();
    let input = MediaSourceStream::new(Box::new(Cursor::new(bytes)), Default::default());
    let mut format = symphonia::default::get_probe()
        .format(
            &Hint::new(),
            input,
            &FormatOptions::default(),
            &MetadataOptions::default(),
        )
        .map_err(bad_audio)?
        .format;
    // MP4 的第一条轨道可能是视频。选取解码器支持的第一条音轨。
    let track = format
        .tracks()
        .iter()
        .find(|track| {
            track.codec_params.sample_rate.is_some()
                && symphonia::default::get_codecs()
                    .get_codec(track.codec_params.codec)
                    .is_some()
        })
        .ok_or("课程媒体没有支持的音轨")?;
    let id = track.id;
    let rate = track
        .codec_params
        .sample_rate
        .filter(|rate| (8_000..=96_000).contains(rate))
        .ok_or("课程音频采样率不受支持")?;
    let mut decoder = symphonia::default::get_codecs()
        .make(&track.codec_params, &DecoderOptions::default())
        .map_err(bad_audio)?;
    let mut mono = Vec::new();
    let mut buffer = None;
    loop {
        let packet = match format.next_packet() {
            Ok(packet) => packet,
            Err(DecodeError::IoError(error))
                if error.kind() == std::io::ErrorKind::UnexpectedEof =>
            {
                break
            }
            Err(error) => return Err(bad_audio(error)),
        };
        if packet.track_id() != id {
            continue;
        }
        let decoded = decoder.decode(&packet).map_err(bad_audio)?;
        let spec = *decoded.spec();
        if spec.rate != rate || spec.channels.count() == 0 {
            return Err("课程音频格式发生变化".into());
        }
        let samples =
            buffer.get_or_insert_with(|| SampleBuffer::<f32>::new(decoded.capacity() as u64, spec));
        if samples.capacity() < decoded.capacity() * spec.channels.count() {
            *samples = SampleBuffer::new(decoded.capacity() as u64, spec);
        }
        samples.copy_interleaved_ref(decoded);
        let channels = spec.channels.count();
        if mono.len() + samples.samples().len() / channels > rate as usize * MAX_SECONDS {
            return Err("单段课程音频过长，请分段转写".into());
        }
        mono.extend(
            samples
                .samples()
                .chunks_exact(channels)
                .map(|frame| frame.iter().sum::<f32>() / channels as f32),
        );
    }
    if mono.is_empty() {
        return Err("课程音频中没有可转写内容".into());
    }
    Ok((rate, mono))
}

fn transcribe_audio(
    engine: &sherpa_onnx::OfflineRecognizer,
    rate: u32,
    samples: &[f32],
) -> Result<String, String> {
    let rate = rate as usize;
    let mut parts = Vec::new();
    let mut start = 0;
    while start < samples.len() {
        let limit = (start + rate * 27).min(samples.len());
        // 较长素材在接近分段边界的低能量处切分，避免一次推理占用过多内存。
        let end = if limit < samples.len() {
            let silence_frame = rate / 20;
            ((limit - rate * 3)..limit)
                .step_by(silence_frame)
                .min_by(|&left, &right| {
                    let energy = |position| {
                        samples[position..position + silence_frame]
                            .iter()
                            .map(|value| value * value)
                            .sum::<f32>()
                    };
                    energy(left).total_cmp(&energy(right))
                })
                .unwrap_or(limit)
                + silence_frame / 2
        } else {
            limit
        };
        let text = model::decode(engine, rate as i32, &samples[start..end]);
        if !text.is_empty() {
            parts.push(text);
        }
        start = end;
    }
    let text = parts.join(" ");
    if text.is_empty() {
        return Err("课程音频中没有识别到语音".into());
    }
    if text.len() > 48_000 {
        return Err("课程音频转写结果过长".into());
    }
    Ok(text)
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct EmbeddedAudio {
    player: String,
    source_origin: String,
}

// This trust boundary is shipped with the desktop application. Neither page
// data nor a website repository can register additional network origins.
fn embedded_audio() -> &'static [EmbeddedAudio] {
    static RULES: std::sync::OnceLock<Vec<EmbeddedAudio>> = std::sync::OnceLock::new();
    RULES.get_or_init(|| {
        serde_json::from_str(include_str!("../../security/embedded-audio.json")).unwrap_or_default()
    })
}

fn course_source(document: &Url, source: &str) -> Result<Url, String> {
    let site = psl::domain_str(document.host_str().unwrap()).ok_or("课程网站域名无效")?;
    let url = site_url(source)?;
    // The browser separately checks the loaded audio's currentSrc before
    // and after ASR. Compare the entire player path and the exact CDN origin.
    let player_audio = url.path().ends_with(".mp3")
        && embedded_audio().iter().any(|rule| {
            rule.player == document[..url::Position::AfterPath]
                && rule.source_origin == url[..url::Position::BeforePath]
        });
    if !player_audio && psl::domain_str(url.host_str().unwrap()) != Some(site) {
        return Err("音频来源不在课程网站范围内".to_owned());
    }
    Ok(url)
}

pub(super) async fn transcribe(
    directory: PathBuf,
    document: &str,
    sources: Vec<String>,
    language: String,
    dialogue: bool,
    cache: &super::dialogue::Cache,
) -> Result<Vec<String>, String> {
    if !(1..=13).contains(&sources.len())
        || !["auto", "en", "zh", "ja"].contains(&language.as_str())
    {
        return Err("课程音频转写参数无效".into());
    }
    let document = site_url(document)?;
    let urls = sources
        .iter()
        .map(|source| course_source(&document, source))
        .collect::<Result<Vec<_>, _>>()?;
    // A fresh model session and optional speaker models are independent of
    // the first validated media request. Keep subsequent downloads sequential.
    let prepare = async {
        if dialogue && language == "en" {
            cache.acquire(&directory).await
        } else {
            None
        }
    };
    let model_dir = directory.clone();
    let lang = language.clone();
    let engine = tauri::async_runtime::spawn_blocking(move || {
        model::recognizer(&model_dir, &lang).map(Arc::new)
    });
    let (voices, engine, first) = tokio::join!(prepare, engine, fetch(urls[0].clone()));
    let engine = engine.map_err(|_| "无法加载课程语音模型")??;
    let mut first = Some(first?);
    let mut texts = Vec::new();
    for url in urls {
        let bytes = match first.take() {
            Some(bytes) => bytes,
            None => fetch(url).await?,
        };
        let engine = Arc::clone(&engine);
        let voices = voices.clone();
        texts.push(
            tauri::async_runtime::spawn_blocking(move || {
                let (rate, samples) = decode_audio(bytes)?;
                if dialogue {
                    if let Some(text) =
                        super::dialogue::transcribe(&engine, voices.as_deref(), rate, &samples)
                    {
                        return Ok(text);
                    }
                }
                transcribe_audio(&engine, rate, &samples)
            })
            .await
            .map_err(|_| "课程音频转写意外结束")??,
        );
        if texts.iter().map(String::len).sum::<usize>() > 48_000 {
            return Err("当前题组的音频转写结果过长".into());
        }
    }
    Ok(texts)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn external_audio_requires_an_exact_configured_pair() {
        assert!(!embedded_audio().is_empty());
        for rule in embedded_audio() {
            let player = site_url(&format!("{}?id=example", rule.player)).unwrap();
            let cdn = &rule.source_origin;
            let source = format!("{cdn}/audio/example.mp3?expires=123");
            assert!(course_source(&player, &source).is_ok());
            assert!(course_source(&player, player.join("test.mp3").unwrap().as_str()).is_ok());
            let other = site_url("https://unrelated.example.org/player").unwrap();
            assert!(course_source(&other, &source).is_err());
            let mut different_path = player.clone();
            different_path.set_path("/other");
            assert!(course_source(&different_path, &source).is_err());
            for invalid in [
                format!("{cdn}.invalid/example.mp3"),
                format!("{cdn}:8080/example.mp3"),
                format!("{cdn}/example.html?name=example.mp3"),
                format!("{cdn}@other.example/example.mp3"),
                source.replace("https://", "https://name@"),
                source.replace("https://", "http://"),
            ] {
                assert!(course_source(&player, &invalid).is_err());
            }
        }
    }

    #[test]
    fn model_downloads_only_from_public_networks() {
        for address in [
            "127.0.0.1",
            "169.254.169.254",
            "100.64.0.1",
            "192.168.1.1",
            "::ffff:127.0.0.1",
            "::1",
            "fd01::1",
        ] {
            assert!(!public_ip(address.parse().unwrap()), "{address}");
        }
        assert!(public_ip("1.1.1.1".parse().unwrap()));
        assert!(site_url("https://name@media.example.com/course.mp3").is_err());
        assert!(site_url("http://media.example.com/course.mp3").is_err());
    }

    #[test]
    #[ignore = "需要真实本地模型与 MP3 音频"]
    fn mp3_decodes_and_transcribes_offline() {
        let directory = PathBuf::from(std::env::var_os("ZERROR_SPEECH_TEST_MODEL").unwrap());
        let input = std::fs::read(std::env::var_os("ZERROR_SPEECH_TEST_MP3").unwrap()).unwrap();
        let expected = std::env::var("ZERROR_SPEECH_TEST_TEXT").unwrap();
        let (rate, samples) = decode_audio(input).unwrap();
        let engine = model::recognizer(&directory, "en").unwrap();
        let text = transcribe_audio(&engine, rate, &samples).unwrap();
        assert!(
            text.to_lowercase().contains(&expected.to_lowercase()),
            "{text}"
        );
    }
}
