//! Sentence-level preview for the composer's offline SenseVoice recognizer.
use super::{capture, model, RecordingPhase};
use parking_lot::Mutex;
use sherpa_onnx::OfflineRecognizer;
use std::{
    path::Path,
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};
use tauri::ipc::Channel;
use uuid::Uuid;

// One composer recording at a time. Media transcription uses a separate engine
// with its own language and must not block microphone decoding.
#[derive(Default)]
pub(super) struct Cache(Mutex<Option<(Uuid, Arc<OfflineRecognizer>)>>);

impl Cache {
    fn acquire(&self, directory: &Path, id: Uuid) -> Result<Arc<OfflineRecognizer>, String> {
        let mut slot = self.0.lock();
        if let Some((owner, engine)) = slot.as_mut() {
            *owner = id;
            return Ok(engine.clone());
        }
        let engine = Arc::new(model::dictation_recognizer(directory)?);
        *slot = Some((id, engine.clone()));
        Ok(engine)
    }

    pub(super) fn expire(&self, id: Uuid) {
        let mut slot = self.0.lock();
        if slot.as_ref().is_some_and(|(owner, _)| *owner == id) {
            let expired = slot.take();
            drop(slot);
            drop(expired);
        }
    }
}

pub(super) enum Packet {
    Samples(u32, Vec<f32>),
    Finish,
}

pub(super) fn recognize(
    directory: &Path,
    cache: &Cache,
    id: Uuid,
    rx: mpsc::Receiver<Packet>,
    phase: &Channel<RecordingPhase>,
) -> Result<Option<String>, String> {
    let engine = cache.acquire(directory, id)?;
    let mut session = Dictation::default();
    let mut decode = |rate, audio: &[f32]| model::decode(&engine, rate, audio);
    let mut shown = String::new();
    while let Ok(mut packet) = rx.recv() {
        // Coalesce audio queued during an inference. Never queue intermediate
        // hypotheses or decode a stale preview after Finish.
        loop {
            match packet {
                Packet::Samples(rate, samples) => {
                    session.rate = rate as usize;
                    session.samples.extend(samples);
                }
                Packet::Finish => return session.finish(&mut decode).map(Some),
            }
            match rx.try_recv() {
                Ok(next) => packet = next,
                Err(mpsc::TryRecvError::Empty) => break,
                Err(mpsc::TryRecvError::Disconnected) => return Ok(None),
            }
        }
        if let Some(text) = session.update(&mut decode, true) {
            if text != shown {
                shown = text;
                if phase.send(RecordingPhase::Preview(shown.clone())).is_err() {
                    break;
                }
            }
        }
    }
    Ok(None)
}

#[derive(Default)]
struct Dictation {
    rate: usize,
    samples: Vec<f32>,
    scanned: usize,
    voiced: usize,
    last_voice: usize,
    noise: f32,
    committed: String,
    previewed: usize,
    cost: Duration,
}

fn append(text: &mut String, next: &str) {
    if next.is_empty() {
        return;
    }
    if let (Some(left), Some(right)) = (text.chars().last(), next.chars().next()) {
        if (left.is_ascii_alphanumeric() || ".!?,:;".contains(left))
            && right.is_ascii_alphanumeric()
        {
            text.push(' ');
        } else if !".!?,:;。！？；，、…".contains(left) && !"。！？；，、".contains(right)
        {
            text.push('，');
        }
    }
    text.push_str(next);
}

impl Dictation {
    fn commit(&mut self, end: usize, decode: &mut impl FnMut(i32, &[f32]) -> String) {
        if self.voiced >= self.rate / 12 && capture::has_sound(&self.samples[..end], self.rate) {
            let text = decode(self.rate as i32, &self.samples[..end]);
            append(&mut self.committed, &text);
        }
        self.samples.drain(..end);
        self.scanned = 0;
        self.last_voice = 0;
        self.voiced = 0;
        self.previewed = 0;
        self.cost = Duration::ZERO;
    }

    fn update(
        &mut self,
        decode: &mut impl FnMut(i32, &[f32]) -> String,
        preview: bool,
    ) -> Option<String> {
        let frame = self.rate / 50;
        let mut changed = false;
        while self.scanned + frame <= self.samples.len() {
            let power = capture::rms(&self.samples[self.scanned..self.scanned + frame]);
            self.scanned += frame;
            // Low-energy frames track the background. Keep a short lead-in even
            // during silence so that a quiet initial consonant is not clipped.
            if power > (self.noise * 2.5).clamp(0.002, 0.015) {
                self.voiced += frame;
                self.last_voice = self.scanned;
            } else {
                self.noise = 0.94 * self.noise + 0.06 * power;
            }
            if self.last_voice == 0 && self.scanned >= self.rate {
                self.samples.drain(..self.scanned - self.rate / 4);
                self.scanned = self.rate / 4;
            }
            let pause = if self.scanned > self.rate * 12 {
                360
            } else {
                900
            };
            if self.last_voice > 0 && self.scanned - self.last_voice >= self.rate * pause / 1000 {
                self.commit(self.scanned, decode);
                changed = true;
            }
        }
        let interval = Duration::from_millis(800).max(self.cost * 4);
        let fresh = self.last_voice.saturating_sub(self.previewed);
        if preview
            && self.voiced >= self.rate / 12
            && fresh as f64 >= interval.as_secs_f64() * self.rate as f64
        {
            let start = Instant::now();
            let partial = decode(self.rate as i32, &self.samples);
            self.cost = start.elapsed();
            self.previewed = self.samples.len();
            let mut preview = self.committed.clone();
            append(&mut preview, &partial);
            return Some(preview);
        }
        changed.then(|| self.committed.clone())
    }

    fn finish(mut self, decode: &mut impl FnMut(i32, &[f32]) -> String) -> Result<String, String> {
        if self.rate > 0 {
            // Drain pending frames without starting another speculative decode.
            self.update(decode, false);
            if !self.samples.is_empty() {
                self.commit(self.samples.len(), decode);
            }
        }
        if self.committed.is_empty() {
            return Err("没有听清语音，请重新录音".into());
        }
        Ok(self.committed)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn preview_is_replaced_and_finalized_sentences_are_not_decoded_twice() {
        let mut session = Dictation {
            rate: 16000,
            ..Default::default()
        };
        let mut words = ["帮我", "帮我打开课程表", "查看作业"].into_iter();
        let mut decode = |_: i32, _: &[f32]| words.next().unwrap().to_owned();
        session.samples.extend(vec![0.08; 16000]);
        assert_eq!(session.update(&mut decode, true).as_deref(), Some("帮我"));
        session.samples.extend(vec![0.; 16000]);
        assert_eq!(
            session.update(&mut decode, true).as_deref(),
            Some("帮我打开课程表")
        );
        session.samples.extend(vec![0.09; 16000]);
        assert_eq!(
            session.finish(&mut decode).unwrap(),
            "帮我打开课程表，查看作业"
        );
        assert!(words.next().is_none());
    }

    #[test]
    fn rejects_noise_and_retains_a_quiet_lead_in() {
        let mut session = Dictation {
            rate: 8000,
            samples: vec![0.0001; 24000],
            ..Default::default()
        };
        session.update(&mut |_, _| panic!("silent preview"), true);
        assert!((2000..8000).contains(&session.samples.len()));
        session.samples.extend(vec![0.08; 160]);
        assert!(session.finish(&mut |_, _| panic!("tap")).is_err());
    }

    #[test]
    fn slow_inference_throttles_previews_but_does_not_skip_the_tail() {
        let mut session = Dictation {
            rate: 8000,
            samples: vec![0.08; 8000],
            cost: Duration::from_millis(500),
            ..Default::default()
        };
        assert!(session
            .update(&mut |_, _| panic!("preview too early"), true)
            .is_none());
        assert_eq!(session.finish(&mut |_, _| "hello".into()).unwrap(), "hello");
    }

    #[test]
    #[ignore = "requires a local SenseVoice model and a short WAV fixture"]
    fn real_preview_and_warm_cache() {
        let directory =
            std::path::PathBuf::from(std::env::var_os("ZERROR_SPEECH_TEST_MODEL").unwrap());
        let wav =
            sherpa_onnx::Wave::read(&std::env::var("ZERROR_SPEECH_TEST_WAV").unwrap()).unwrap();
        let expected = std::env::var("ZERROR_SPEECH_TEST_TEXT").unwrap();
        let cache = Cache::default();
        let first = Uuid::new_v4();
        let second = Uuid::new_v4();
        let now = Instant::now();
        let engine = cache.acquire(&directory, first).unwrap();
        eprintln!("cold load: {:?}", now.elapsed());
        let now = Instant::now();
        assert!(Arc::ptr_eq(
            &engine,
            &cache.acquire(&directory, second).unwrap()
        ));
        eprintln!("reuse: {:?}", now.elapsed());
        cache.expire(first);
        assert!(cache.0.lock().is_some());
        let rate = wav.sample_rate() as usize;
        let mut session = Dictation {
            rate,
            ..Default::default()
        };
        let mut decode = |r, s: &[f32]| model::decode(&engine, r, s);
        let mut previews = 0;
        for chunk in wav.samples().chunks(rate / 10) {
            session.samples.extend_from_slice(chunk);
            if let Some(text) = session.update(&mut decode, true) {
                if !text.is_empty() {
                    previews += 1;
                }
            }
        }
        let start = Instant::now();
        let text = session.finish(&mut decode).unwrap();
        eprintln!(
            "previews={previews}, final decode={:?}, result={text}",
            start.elapsed()
        );
        assert!(previews > 0 && text.contains(&expected));
        let mut two = Dictation {
            rate,
            samples: wav.samples().to_vec(),
            ..Default::default()
        };
        two.samples.extend(vec![0.; rate]);
        two.samples.extend_from_slice(wav.samples());
        let combined = two.finish(&mut decode).unwrap();
        assert_eq!(combined.matches(&expected).count(), 2, "{combined}");
        cache.expire(second);
        assert!(cache.0.lock().is_none());
    }
}
