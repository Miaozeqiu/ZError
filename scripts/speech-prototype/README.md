# ZError 本地语音转写原型

原型在终端转写 16 kHz 单声道 PCM WAV。Whisper 通过 `whisper.cpp` 运行，SenseVoiceSmall 通过 sherpa-onnx 运行。选定模型时才下载权重，校验后写入本地缓存。转写只在本机运行。

原型的 Node 原生依赖独立于桌面应用，可以用它比较引擎、测试课程音频或检查听写样本。Agent 输入框使用 Rust 接入 SenseVoiceSmall：点击麦克风时准备模型，结束录音后把文字追加到草稿，由用户确认发送。桌面应用使用自己的模型缓存。

## 本机运行

在项目根目录执行以下命令。开发工具需要 Node.js 22 或更新版本，解包 SenseVoice 时使用系统的 `tar`。

```sh
npm ci --ignore-scripts --prefix scripts/speech-prototype
npm test --prefix scripts/speech-prototype
node scripts/speech-prototype/run.mjs transcribe /path/to/16k-mono.wav --model whisper-base
node scripts/speech-prototype/run.mjs transcribe /path/to/16k-mono.wav --model sensevoice --language ja
```

`--model` 可选 `whisper-base`、`whisper-small` 或 `sensevoice`。识别默认使用 `auto`，也可以选择 `zh`、`ja` 或 `en`。权重默认保存在 `~/.cache/zerror-speech-prototype`，可以用 `--cache` 改目录。下载后可加 `--offline`，缺少模型时会直接报错。

## 复跑对比

下载测试样本的脚本使用 Python 3 标准库和 FFmpeg。语音模型的下载和转写本身只使用上面的 Node 原型。

```sh
python3 scripts/speech-prototype/prepare-corpus.py output/speech-prototype/clips
node scripts/speech-prototype/run.mjs benchmark output/speech-prototype/clips/manifest.json \
  > output/speech-prototype/results.json
```

- 普通话和日语取自 FLEURS 真人朗读测试集，每组按归档顺序取前 20 条符合时长要求、参考文本各异的录音。两组分别计算字符错误率（CER），忽略空白和标点，普通话统一繁简。
- 中英混说取自 ASCEND 自然对话测试集，按说话人轮流选取共 20 条同时有汉字和英文词的录音，排除未知文本和只有英文口头填充词的片段。混合错误率（MER）每个汉字和每个英文词各计为一个单位。
- 模型使用同一批音频和相同线程数。记录加载耗时，先转写一条音频预热，再逐条计时。结果中的实时率是推理时间除以音频时长，越低越快。样本是小规模筛选，两组朗读和一组对话的难度不同，应在同一组内比较引擎。

数据来源见 [FLEURS](https://huggingface.co/datasets/google/fleurs) 和 [ASCEND](https://huggingface.co/datasets/CAiRE/ASCEND)。音频、权重和逐条转写输出保存在本机，不提交到仓库。

## 本地 dev 实测

Apple M4、macOS 26.5.2，两个模型均使用四个 CPU 线程和自动语言识别。60 条录音共 546.7 秒。表中耗时为预热后的单条转写中位数，包含推理与返回文本。

| 语种与样本 | Whisper base Q5_1 错误率 | Whisper 中位耗时 | SenseVoiceSmall INT8 错误率 | SenseVoice 中位耗时 |
| --- | ---: | ---: | ---: | ---: |
| 普通话 20 条 | 19.6% CER | 678 ms | 11.5% CER | 103 ms |
| 日语 20 条 | 22.6% CER | 702 ms | 7.1% CER | 125 ms |
| 中英混说 20 条 | 45.9% MER | 738 ms | 13.5% MER | 47 ms |

Whisper 首次下载 56.9 MiB，实测加载 185 ms。SenseVoice 首次下载 155.5 MiB，实测加载 809 ms。整组预热后推理分别用时 43.0 秒和 6.1 秒。SenseVoiceSmall 在本轮三组的错误率和耗时都更低，可以优先进入 Agent 听写验证。混说组只包含两位说话人，正式选型还需补录贴近软件使用场景的指令并在 Windows、Linux 上验证。
