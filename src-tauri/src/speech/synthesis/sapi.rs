//! Windows desktop speech voices. Use plain text, never interpret input as SSML or a filename.
use std::path::Path;
use windows::{
    core::{BSTR, HSTRING},
    Win32::{
        Foundation::VARIANT_FALSE,
        Media::{
            Audio::{PlaySoundW, SND_FILENAME, SND_NODEFAULT, SND_SYNC},
            Speech::{
                ISpeechFileStream, ISpeechVoice, SSFMCreateForWrite, SVSFIsNotXML, SpFileStream,
                SpVoice,
            },
        },
        System::Com::{
            CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_MULTITHREADED,
        },
    },
};

struct Apartment;
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe { CoUninitialize() };
    }
}

pub(super) fn synthesize(
    texts: &[String],
    language: &str,
    rate: i32,
    folder: &Path,
) -> Result<String, String> {
    let filter = match language {
        "en-US" => "Language=409",
        "zh-CN" => "Language=804",
        _ => return Err("不支持该语言".into()),
    };
    unsafe { CoInitializeEx(None, COINIT_MULTITHREADED) }
        .ok()
        .map_err(|_| "无法初始化 Windows 语音服务")?;
    let _apartment = Apartment;
    // All COM objects live on the same blocking worker, within the apartment.
    let render = || -> windows::core::Result<Option<String>> {
        unsafe {
            let voice: ISpeechVoice = CoCreateInstance(&SpVoice, None, CLSCTX_INPROC_SERVER)?;
            let voices = voice.GetVoices(&BSTR::from(filter), &BSTR::new())?;
            if voices.Count()? < 1 {
                return Ok(None);
            }
            let speaker = voices.Item(0)?;
            voice.putref_Voice(&speaker)?;
            voice.SetRate(rate)?;
            for (i, text) in texts.iter().enumerate() {
                let path = folder.join(format!("{:02}.wav", i + 1));
                let file: ISpeechFileStream =
                    CoCreateInstance(&SpFileStream, None, CLSCTX_INPROC_SERVER)?;
                file.Open(
                    &BSTR::from(path.to_string_lossy().as_ref()),
                    SSFMCreateForWrite,
                    VARIANT_FALSE,
                )?;
                voice.putref_AudioOutputStream(&file)?;
                voice.Speak(&BSTR::from(text.trim()), SVSFIsNotXML)?;
                file.Close()?;
            }
            Ok(Some(speaker.GetDescription(0)?.to_string()))
        }
    };
    render()
        .map_err(|e| format!("Windows 语音合成失败 ({:?})", e.code()))?
        .ok_or_else(|| format!("请先在 Windows 中安装 {language} 桌面语音包"))
}

pub(super) fn play(path: &Path) -> bool {
    let name = HSTRING::from(path.as_os_str());
    unsafe { PlaySoundW(&name, None, SND_FILENAME | SND_NODEFAULT | SND_SYNC).as_bool() }
}
