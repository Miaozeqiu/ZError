use std::{
    sync::{mpsc, Arc},
    time::{Duration, Instant},
};

use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, SampleFormat, SizedSample,
};
use parking_lot::Mutex;
use tauri::ipc::Channel;

use super::{dictation::Packet, RecordingPhase};

const LIMIT: Duration = Duration::from_secs(60);

pub(super) enum Control {
    Finish,
    Cancel,
    DeviceFailed,
}

pub(super) fn record(
    control: mpsc::Sender<Control>,
    receiver: mpsc::Receiver<Control>,
    phase: &Channel<RecordingPhase>,
    tx: mpsc::Sender<Packet>,
) -> Result<(), String> {
    let device = cpal::default_host()
        .default_input_device()
        .ok_or("找不到麦克风，请检查系统的声音输入设置")?;
    let supported = device
        .default_input_config()
        .map_err(|_| "无法访问麦克风，请检查系统麦克风权限")?;
    let format = supported.sample_format();
    let config = supported.config();
    let rate = config.sample_rate.0;
    let channels = usize::from(config.channels);
    if !(8_000..=192_000).contains(&rate) || channels == 0 {
        return Err("当前麦克风的音频格式无法使用".into());
    }

    let limit = rate as usize * LIMIT.as_secs() as usize;
    let samples = Arc::new(Mutex::new(Vec::with_capacity(rate as usize)));
    macro_rules! input_stream {
        ($sample:ty) => {
            device.build_input_stream(
                &config,
                {
                    let samples = Arc::clone(&samples);
                    move |data: &[$sample], _| {
                        accumulate(data, channels, limit, &mut samples.lock())
                    }
                },
                move |_| {
                    control.send(Control::DeviceFailed).ok();
                },
                None,
            )
        };
    }
    let stream = match format {
        SampleFormat::F32 => input_stream!(f32),
        SampleFormat::I16 => input_stream!(i16),
        SampleFormat::U16 => input_stream!(u16),
        SampleFormat::I8 => input_stream!(i8),
        SampleFormat::I32 => input_stream!(i32),
        SampleFormat::I64 => input_stream!(i64),
        SampleFormat::U8 => input_stream!(u8),
        SampleFormat::U32 => input_stream!(u32),
        SampleFormat::U64 => input_stream!(u64),
        SampleFormat::F64 => input_stream!(f64),
        _ => return Err("当前麦克风的采样格式无法使用".into()),
    }
    .map_err(|_| "无法启动麦克风，请检查设备与系统权限")?;
    stream
        .play()
        .map_err(|_| "无法录音，请检查麦克风是否可用")?;
    if phase.send(RecordingPhase::Recording).is_err() {
        return Ok(());
    }

    let start = Instant::now();
    let mut deadline = start + LIMIT;
    let mut stopping = false;
    let mut last_voice = None;
    let mut sent = 0;
    let mut stream = Some(stream);
    loop {
        let wait = deadline
            .saturating_duration_since(Instant::now())
            .min(Duration::from_millis(65));
        let stop = match receiver.recv_timeout(wait) {
            Ok(Control::Cancel) | Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(()),
            Ok(Control::DeviceFailed) => return Err("麦克风已断开，请重新录音".into()),
            Ok(Control::Finish) => true,
            Err(mpsc::RecvTimeoutError::Timeout) => false,
        };
        let now = Instant::now();
        let done = now >= deadline;
        if done {
            drop(stream.take());
        }
        let chunk = {
            let mut buffer = samples.lock();
            let chunk = buffer[..buffer.len().min(limit - sent)].to_vec();
            buffer.clear();
            chunk
        };
        let level = rms(&chunk);
        if level > 0.004 {
            last_voice = Some(now);
        }
        sent += chunk.len();
        if !chunk.is_empty() && tx.send(Packet::Samples(rate, chunk)).is_err() {
            // The decoder returned its own error (e.g. a damaged model).
            return Ok(());
        }
        if done || sent == limit {
            drop(stream.take());
            if phase.send(RecordingPhase::Transcribing).is_ok() {
                let _ = tx.send(Packet::Finish);
            }
            return Ok(());
        }
        if stop && !stopping {
            stopping = true;
            let recent =
                last_voice.is_some_and(|at| now.duration_since(at) < Duration::from_millis(400));
            deadline = deadline.min(now + Duration::from_millis(if recent { 260 } else { 120 }));
        }
        if !stopping
            && phase
                .send(RecordingPhase::Meter {
                    level: (level.sqrt() * 255.0).min(100.0) as u8,
                    elapsed_ms: start.elapsed().as_millis() as u64,
                })
                .is_err()
        {
            return Ok(());
        }
    }
}

pub(super) fn rms(samples: &[f32]) -> f32 {
    (samples.iter().map(|v| v * v).sum::<f32>() / samples.len().max(1) as f32).sqrt()
}

fn accumulate<T: SizedSample>(input: &[T], channels: usize, limit: usize, output: &mut Vec<f32>)
where
    f32: FromSample<T>,
{
    let remaining = limit.saturating_sub(output.len());
    output.extend(
        input.chunks_exact(channels).take(remaining).map(|frame| {
            frame.iter().copied().map(f32::from_sample_).sum::<f32>() / channels as f32
        }),
    );
}

pub(super) fn has_sound(samples: &[f32], sample_rate: usize) -> bool {
    let frame_size = sample_rate / 50;
    samples.len() >= sample_rate / 4
        && samples.chunks_exact(frame_size).any(|frame| {
            frame.iter().map(|value| value * value).sum::<f32>()
                > frame_size as f32 * 0.002_f32.powi(2)
        })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stereo_is_downmixed_and_recording_is_bounded() {
        let mut output = vec![0.0];
        accumulate(&[0.25_f32, 0.75, -0.25, -0.75], 2, 2, &mut output);
        assert_eq!(output, [0.0, 0.5]);
    }

    #[test]
    fn excludes_silence_and_taps() {
        assert!(!has_sound(&[0.0; 48_000], 48_000));
        assert!(!has_sound(&[0.1; 2400], 48_000));
        assert!(has_sound(&[0.1; 12_000], 48_000));
    }
}
