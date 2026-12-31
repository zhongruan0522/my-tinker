# CLI

`breeze-cli` 执行一次请求并写出一个 WAV 文件。

```
breeze-cli <model.gguf> --text <text> [options]
```

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `--text <s>` | 必填 | 要朗读的文本，UTF-8。 |
| `--instruction <s>` | `Speak clearly and naturally.` | 音色描述或表达指令。 |
| `--ref-audio <wav>` | 无 | 用于克隆的参考音频。会重采样为模型采样率的单声道。 |
| `--ref-text <s>` | 无 | 参考音频的逐字文本。与 `--ref-audio` 搭配时必填。 |
| `--voice <name>` | 无 | 使用已保存的音色代替 `--ref-audio`。见 [voices.md](voices.md)。 |
| `--save-voice <name>` | 无 | 把 `--ref-audio` 编码为可复用的音色文件后退出。 |
| `--description <s>` | 无 | 随 `--save-voice` 一并存储的可选描述。之后可在 WebUI 或通过 HTTP 修改，见 [voices.md](voices.md#描述与元数据)。 |
| `--list-voices` | | 列出已保存的音色后退出，不加载模型。 |
| `--voices-dir <path>` | `voices` | 已保存音色的存放目录。 |
| `--cfg-scale <f>` | `1.0` | 无分类器引导。`1.0` 为关闭。 |
| `--seed <n>` | `42` | 随机种子。 |
| `--temp <f>` | 模型默认值 | 采样温度。`0` 表示沿用 GGUF 自带的值。 |
| `--top-k <n>` | 模型默认值 | 采样 top-k。`0` 表示沿用模型默认值。 |
| `--top-p <f>` | 模型默认值 | 采样 top-p。`0` 表示沿用模型默认值。 |
| `--rep-penalty <f>` | 模型默认值 | 重复惩罚。`0` 表示沿用模型默认值。 |
| `--max-new <n>` | 模型默认值（750） | 帧数上限。一帧为 80 ms。 |
| `--split-chars <n>` | `600` | 把长文本切成分段，每段约这么多字符。`0` 表示一次性生成。 |
| `--output <wav>` | `output.wav` | 输出路径。 |
| `--chunk-first <n>` | `1` | 首个流式分块包含的帧数。 |
| `--chunk-max <n>` | `25` | 分块增长到的最大帧数。 |
| `--timings` | 关 | 打印逐阶段的耗时分解。 |
| `--cpu` | 关 | 强制使用 CPU 后端。 |
| `--te-cpu` | 关 | 在 CPU 上运行文本编码器并把其权重留在系统内存。约省 1 GB 显存。每段文本前约增加 0.7 s，带引导时约 1.3 s。见 [performance.md](performance.md#显存不足)。`BREEZE_TE_THREADS` 设置其线程数（默认为核心数的一半）。 |
| `-h`、`--help` | | 打印用法。 |

音频流入时会以 `generated N.NN s` 的形式打印进度。

Windows 上二进制以 UTF-8 模式运行，无论系统语言设为什么，命令行中的中文或任何其他非 ASCII 文本与文件路径都会原样到达模型。这需要 Windows 10 1903 及以上版本。更老的版本会把文本按系统代码页交给程序，无法表示的字符会变成 `?`，所以在那些系统上请改用[服务端](server.md)，文本在那里以 UTF-8 到达。

## 延迟

`--timings` 会报告时间花在了哪里：

```
time to first audio 190 ms over 9 flushes
  reference encode       0.0 ms
  prompt build          42.0 ms
  backbone prefill      39.5 ms
  first vocoder         45.9 ms  (1 frames)
  backbone decode      712.3 ms  (9.37 ms/frame)
  depth decode        1924.3 ms  (25.32 ms/frame)
  vocoder              279.0 ms  (3.67 ms/frame)
  76 frames, 6.08 s audio
```

深度解码器占大头，因为它每帧要跑 15 次串行的单 token 前向。它们作为一个图送到 GPU，但每一次前向仍要等上一次选出的编码。相比之下其他部分都很小。

音频按逐渐增大的分块刷出，从 1 帧开始，这样播放可以尽早开始，然后增长到 25 帧。声码器在各次刷新之间保留状态，只解码新帧，所以小块的代价很低。

`--chunk-first` 和 `--chunk-max` 调整这个增长过程，配合 `--timings` 可以看到在特定设备上的效果。默认值是实测最快的设置，调高 `--chunk-max` 不再带来任何收益。GPU 驱动会在第一次运行时构建管线，所以跑两次，以第二次为准。测量数据见 [performance.md](performance.md)，客户端拿到结果后要做的事见 [server.md](server.md)。

## 示例

普通合成：

```
breeze-cli breeze-tts-2-q4_k.gguf \
  --text "构建完成，没有一条警告。" \
  --output out.wav
```

从描述设计音色：

```
breeze-cli breeze-tts-2-f16.gguf \
  --text "欢迎登机，你的旅程现在开始。" \
  --instruction "温暖细腻的年轻女声，吐字清晰，语气平静。" \
  --cfg-scale 1 \
  --output design.wav
```

克隆音色。文本必须与参考音频逐字一致，包括标点，否则克隆效果会严重劣化：

```
breeze-cli breeze-tts-2-f16.gguf \
  --text "隔了这么久，能再次听到你的声音真好。" \
  --ref-audio reference.wav \
  --ref-text "这是参考音频的逐字文本。" \
  --output clone.wav
```

克隆音色并指挥表达：

```
breeze-cli breeze-tts-2-f16.gguf \
  --text "我们需要谈谈昨晚发生的事。" \
  --instruction "放慢语速，语气克制而严肃。" \
  --ref-audio reference.wav \
  --ref-text "这是参考音频的逐字文本。" \
  --cfg-scale 1 \
  --output direction.wav
```

## 参数说明

**`--cfg-scale`** 让整个流水线跑两遍，一遍带条件，一遍不带，然后按 `uncond + scale * (cond - uncond)` 合并 logits。深度解码器把两条分支合进一个图里批量处理，所以真实开销约为 23%，而不是想象中的翻倍，生成仍然快过播放。参考实现默认为 `1.0`，完全跳过第二遍。数值越高越向指令靠拢；超过约 2 之后输出会带上可听的粗糙感，所以只在音色不理会描述时才调高。

**`--seed`** 在给定模型与输入下完全决定输出。采样使用温度 0.9 和 top-k 50，不同种子会给出真正不同的演绎。多生成几段挑最好的一个是正常做法。

**`--max-new`** 限制的是帧数，不是字符数。按每秒 12.5 帧，默认的 750 帧是 60 秒。模型会在结束 token 处自行停止，所以这是防止失控生成的保险，而不是长度控制。它按段生效，不是对整个请求。

**`--split-chars`** 才是真正的长度控制。超出预算的文本会在句子边界切分，逐段生成，每段都以第一段为条件，这样音色不会漂移。中文字符比拉丁字母计得更重，因为说出来更耗时。

切分不是装饰性的。一次性要求生成几分钟，模型能保持音色但会丢掉文本，大约一分半之后就开始出现乱词。分段之间听起来脱节就调高预算，句子丢失就调低，设 `0` 关闭切分。

**`--ref-audio`** 接受读取器能识别的任何 WAV，并转换为模型采样率的单声道。五到十五秒的干净语音效果最好。背景噪声和音乐会随音色一起被克隆。

## 参考音频质量

克隆复制它听到的一切。在安静房间里用耳机麦克风录的参考克隆效果很好。带房间回声、风扇声或底下有音乐的参考会把这些瑕疵带进每一次生成，调多少 `--cfg-scale` 都救不回来。
