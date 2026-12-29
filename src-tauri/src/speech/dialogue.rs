//! Optional short-dialogue transcription. Speaker labels are local to one clip.
use super::model;
use ort::{session::Session, value::Tensor};
use ring::digest::{digest, SHA256};
use sherpa_onnx::{OfflineRecognizer, SpeakerEmbeddingExtractor, SpeakerEmbeddingExtractorConfig};
use std::{
    io::Write,
    path::Path,
    sync::Arc,
    time::{Duration, Instant},
};

struct Asset {
    name: &'static str,
    url: &'static str,
    bytes: usize,
    sha256: &'static str,
}

const GROUPING: Asset = Asset {
    name: "wespeaker_en_voxceleb_resnet34_LM.onnx",
    url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/wespeaker_en_voxceleb_resnet34_LM.onnx",
    bytes: 26_530_589,
    sha256: "ce2c5db3fb2c438f1d58de35577c951bc27ea0d41ef74968de4a480a1a59e39b",
};

// Quantized ECAPA-TDNN. Estimates voice characteristics, not a person's identity.
const TIMBRE: Asset = Asset {
    name: "voice-gender-classifier-q8-33a7f84f.onnx",
    url: "https://huggingface.co/Alice-Sabrina-Ivy/voice-gender-classifier-onnx-q8/resolve/5debf995242f9851881d4e4848fe6eed2bb5ade7/onnx/model_quantized.onnx",
    bytes: 15_779_619,
    sha256: "33a7f84f17d5ceee61aae8b23488e06fc1e3295a44eaf7eb5744f3e01e380784",
};

impl Asset {
    fn valid(&self, data: &[u8]) -> bool {
        data.len() == self.bytes
            && digest(&SHA256, data)
                .as_ref()
                .iter()
                .map(|v| format!("{v:02x}"))
                .collect::<String>()
                == self.sha256
    }

    async fn prepare(&self, dir: &Path) -> Option<std::path::PathBuf> {
        let path = dir.join(self.name);
        if let Ok(meta) = tokio::fs::symlink_metadata(&path).await {
            if !meta.is_file()
                || meta.len() != self.bytes as u64
                || !self.valid(&tokio::fs::read(&path).await.ok()?)
            {
                return None;
            }
            return Some(path);
        }
        let mut response = reqwest::Client::builder()
            .connect_timeout(Duration::from_secs(5))
            .timeout(Duration::from_secs(20))
            .build()
            .ok()?
            .get(self.url)
            .send()
            .await
            .ok()?
            .error_for_status()
            .ok()?;
        let mut data = Vec::with_capacity(self.bytes);
        while let Some(chunk) = response.chunk().await.ok()? {
            if data.len() + chunk.len() > self.bytes {
                return None;
            }
            data.extend_from_slice(&chunk);
        }
        if !self.valid(&data) {
            return None;
        }
        let mut temp = tempfile::NamedTempFile::new_in(dir).ok()?;
        temp.write_all(&data).ok()?;
        temp.persist_noclobber(&path).ok()?;
        Some(path)
    }
}

pub(super) struct Voices {
    grouping: SpeakerEmbeddingExtractor,
    classifier: Option<parking_lot::Mutex<Session>>,
}

// Cache models, never samples, embeddings, or speaker assignments. A failed
// download must not hold up each subsequent question in the same batch.
struct CachedModels {
    used: Instant,
    voices: Option<Arc<Voices>>,
}

const REUSE: Duration = Duration::from_secs(120);

#[derive(Default)]
pub(super) struct Cache(Arc<tokio::sync::Mutex<Option<CachedModels>>>);

impl Cache {
    pub(super) async fn acquire(&self, dir: &Path) -> Option<Arc<Voices>> {
        let mut slot = self.0.lock().await;
        if let Some(cached) = slot.as_mut() {
            if cached.voices.is_some() {
                cached.used = Instant::now();
                return cached.voices.clone();
            }
            if cached.used.elapsed() < REUSE {
                return None;
            }
        }
        let voices = prepare(dir).await.map(Arc::new);
        *slot = Some(CachedModels {
            used: Instant::now(),
            voices: voices.clone(),
        });
        if voices.is_some() {
            let active = Arc::downgrade(&self.0);
            tauri::async_runtime::spawn(async move {
                let mut delay = REUSE;
                loop {
                    tokio::time::sleep(delay).await;
                    let Some(cache) = active.upgrade() else { break };
                    let mut guard = cache.lock().await;
                    let Some(current) = guard.as_ref() else { break };
                    delay = REUSE.saturating_sub(current.used.elapsed());
                    if delay.is_zero() {
                        let expired = guard.take();
                        drop(guard);
                        let _ = tauri::async_runtime::spawn_blocking(move || drop(expired)).await;
                        break;
                    }
                }
            });
        }
        voices
    }
}

async fn prepare(dir: &Path) -> Option<Voices> {
    let (grouping, timbre) = tokio::join!(GROUPING.prepare(dir), TIMBRE.prepare(dir));
    let grouping = grouping?;
    tauri::async_runtime::spawn_blocking(move || {
        let grouping = SpeakerEmbeddingExtractor::create(&SpeakerEmbeddingExtractorConfig {
            model: Some(grouping.to_str()?.to_owned()),
            num_threads: 2,
            ..Default::default()
        })?;
        let classifier = timbre
            .and_then(|path| {
                Session::builder()
                    .ok()?
                    .with_intra_threads(2)
                    .ok()?
                    .commit_from_file(path)
                    .ok()
            })
            .map(parking_lot::Mutex::new);
        Some(Voices {
            grouping,
            classifier,
        })
    })
    .await
    .ok()
    .flatten()
}

fn probability(model: &mut Session, rate: u32, samples: &[f32]) -> Option<f32> {
    let n = (samples.len() as u64 * 16_000 / u64::from(rate)) as usize;
    if n < 16000 {
        return None;
    }
    let mut input = Vec::with_capacity(n.min(80_000));
    for i in 0..n.min(80_000) {
        let pos = i * rate as usize;
        let j = pos / 16000;
        let part = (pos % 16000) as f32 / 16000.;
        let a = samples[j];
        input.push(a + (samples.get(j + 1).copied().unwrap_or(a) - a) * part);
    }
    let input = Tensor::from_array(([1, input.len()], input)).ok()?;
    let output = model.run(ort::inputs![input]).ok()?;
    let (_, logits) = output.get("logits")?.try_extract_tensor::<f32>().ok()?;
    let [a, b] = logits else {
        return None;
    };
    let p = 1. / (1. + (a - b).exp());
    p.is_finite().then_some(p)
}

// Require at least two independently classified turns and no strong contradiction.
fn voice_hint(probs: &[f32]) -> &'static str {
    let high = probs.iter().filter(|&&p| p >= 0.90).count();
    let low = probs.iter().filter(|&&p| p <= 0.10).count();
    if high >= 2 && low == 0 {
        " 偏女声"
    } else if low >= 2 && high == 0 {
        " 偏男声"
    } else {
        ""
    }
}

// Split textbook dialogues at sustained pauses. Pad both sides for ASR.
// No claim is made that every pause means a speaker change.
fn spans(rate: usize, samples: &[f32]) -> Vec<(usize, usize)> {
    let frame = (rate / 100).max(1);
    let energy: Vec<f32> = samples
        .chunks(frame)
        .map(|s| s.iter().map(|x| x * x).sum::<f32>() / s.len() as f32)
        .collect();
    if energy.is_empty() {
        return vec![];
    }
    let mut sorted = energy.clone();
    let index = sorted.len() * 95 / 100;
    let threshold = (sorted
        .select_nth_unstable_by(index, f32::total_cmp)
        .1
        .to_owned()
        * 0.002)
        .max(1e-7);
    let mut out = vec![];
    let mut start = None;
    let mut last = 0;
    for (i, e) in energy.iter().enumerate() {
        if *e >= threshold {
            start.get_or_insert(i);
            last = i;
        }
        if i - last >= 24 || i + 1 == energy.len() {
            if let Some(first) = start.take() {
                if last - first >= 7 {
                    out.push((
                        first.saturating_sub(10) * frame,
                        ((last + 11) * frame).min(samples.len()),
                    ));
                }
            }
        }
    }
    out
}

fn speaker_id(bank: &mut Vec<Vec<f32>>, mut vector: Vec<f32>) -> Option<usize> {
    let norm = vector.iter().map(|v| v * v).sum::<f32>().sqrt();
    if !norm.is_finite() || norm < 1e-6 {
        return None;
    }
    for v in &mut vector {
        *v /= norm;
    }
    let mut scores: Vec<_> = bank
        .iter()
        .enumerate()
        .map(|(i, old)| (i, old.iter().zip(&vector).map(|(a, b)| a * b).sum::<f32>()))
        .collect();
    scores.sort_by(|a, b| b.1.total_cmp(&a.1));
    if let Some(&(id, score)) = scores.first() {
        if score >= 0.48 && scores.get(1).is_none_or(|s| score - s.1 >= 0.08) {
            return Some(id + 1);
        }
        if score > 0.32 || bank.len() >= 12 {
            return None;
        }
    }
    bank.push(vector);
    Some(bank.len())
}

pub(super) fn transcribe(
    engine: &OfflineRecognizer,
    voices: Option<&Voices>,
    rate: u32,
    samples: &[f32],
) -> Option<String> {
    let ranges = spans(rate as usize, samples);
    if !(2..=100).contains(&ranges.len()) || ranges.iter().any(|(a, b)| b - a > rate as usize * 27)
    {
        return None;
    }
    let mut bank = Vec::new();
    let mut lines = Vec::new();
    for (start, end) in ranges {
        let clip = &samples[start..end];
        let text = model::decode(engine, rate as i32, clip);
        if text.is_empty() {
            continue;
        }
        let voice = voices.and_then(|models| {
            let model = &models.grouping;
            if clip.len() < rate as usize {
                return None;
            }
            let stream = model.create_stream()?;
            stream.accept_waveform(rate as i32, clip);
            stream.input_finished();
            if !model.is_ready(&stream) {
                return None;
            }
            speaker_id(&mut bank, model.compute(&stream)?)
        });
        lines.push((start, end, voice, text));
    }
    if lines.len() < 2 {
        return None;
    }
    let mut hints = vec![""; bank.len() + 1];
    if let Some(classifier) = voices.and_then(|v| v.classifier.as_ref()) {
        let mut classifier = classifier.lock();
        for (id, label) in hints.iter_mut().enumerate().skip(1) {
            let mut turns: Vec<_> = lines.iter().filter(|(_, _, s, _)| *s == Some(id)).collect();
            if turns.len() < 2 {
                continue;
            }
            turns.sort_by_key(|(start, end, _, _)| std::cmp::Reverse(end - start));
            let probabilities: Vec<_> = turns
                .iter()
                .take(4)
                .filter_map(|&&(start, end, _, _)| {
                    probability(&mut classifier, rate, &samples[start..end])
                })
                .collect();
            *label = voice_hint(&probabilities);
        }
    }
    Some(
        lines
            .into_iter()
            .map(|(start, end, voice, text)| {
                let label = voice
                    .map(|i| format!("S{i}{}", hints[i]))
                    .unwrap_or_else(|| "S?".to_owned());
                format!(
                    "[{:.1}-{:.1}s {label}] {text}",
                    start as f32 / rate as f32,
                    end as f32 / rate as f32
                )
            })
            .collect::<Vec<_>>()
            .join("\n"),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn silence_and_short_gaps_do_not_invent_turns() {
        assert!(spans(16000, &vec![0.; 32000]).is_empty());
        let mut x = vec![0.; 48000];
        x[4000..12000].fill(0.25);
        x[12800..18000].fill(0.25);
        x[30000..46000].fill(0.3);
        let parts = spans(16000, &x);
        assert_eq!(parts.len(), 2);
        assert!(parts[0].1 < parts[1].0 && parts[1].1 <= x.len());
    }
    #[test]
    fn no_hint_for_a_single_turn_or_disagreement() {
        assert_eq!(voice_hint(&[0.98]), "");
        assert_eq!(voice_hint(&[0.99, 0.95, 0.08]), "");
        assert_eq!(voice_hint(&[0.66, 0.52]), "");
        assert_eq!(voice_hint(&[0.95, 0.93]), " 偏女声");
        assert_eq!(voice_hint(&[0.05, 0.02]), " 偏男声");
    }
    #[test]
    fn separate_voices_and_ambiguous_matches() {
        let mut bank = vec![];
        assert_eq!(speaker_id(&mut bank, vec![1., 0.]), Some(1));
        assert_eq!(speaker_id(&mut bank, vec![0., 1.]), Some(2));
        assert_eq!(speaker_id(&mut bank, vec![0.8, 0.1]), Some(1));
        assert_eq!(speaker_id(&mut bank, vec![1., 1.]), None);
        assert_eq!(speaker_id(&mut bank, vec![0., 0.]), None);
        assert_eq!(speaker_id(&mut bank, vec![f32::NAN, 0.]), None);
        assert_eq!(bank.len(), 2);
    }
}
