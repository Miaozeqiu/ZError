use std::{
    sync::{mpsc, Arc},
    time::Duration,
};

use cpal::{
    traits::{DeviceTrait, HostTrait, StreamTrait},
    FromSample, SampleFormat, SizedSample,
};
use parking_lot::Mutex;
use tauri::ipc::Channel;

use super::RecordingPhase;

const LIMIT: Duration = Duration::from_secs(60);

pub(super) enum Control {
    Finish,
    Cancel,
    DeviceFailed,
}

pub(super) struct Audio {
    pub sample_rate: i32,
    pub samples: Vec<f32>,
}

pub(super) fn record(
    control: mpsc::Sender<Control>,
    receiver: mpsc::Receiver<Control>,
    phase: &Channel<RecordingPhase>,
) -> Result<Option<Audio>, String> {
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
    let samples = Arc::new(Mutex::new(Vec::with_capacity(limit)));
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
        return Ok(None);
    }

    let action = receiver.recv_timeout(LIMIT);
    drop(stream);
    match action {
        Ok(Control::Cancel) | Err(mpsc::RecvTimeoutError::Disconnected) => return Ok(None),
        Ok(Control::DeviceFailed) => return Err("麦克风已断开，请重新录音".into()),
        Ok(Control::Finish) | Err(mpsc::RecvTimeoutError::Timeout) => {}
    }
    let samples = std::mem::take(&mut *samples.lock());
    if !has_sound(&samples, rate as usize) {
        return Err("没有听清语音，请重新录音".into());
    }
    Ok(Some(Audio {
        sample_rate: rate as i32,
        samples,
    }))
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

fn has_sound(samples: &[f32], sample_rate: usize) -> bool {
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
