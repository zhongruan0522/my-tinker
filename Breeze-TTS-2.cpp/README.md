当前版本为上游的：https://github.com/HoppouAI/Breeze-TTS-2.cpp/commit/ea3e3960c9ce7a3bcad7216173d6521878e3277a

## 与上游的差异

本仓库基于上游 ea3e3960 收录后的二次开发改动，行为边界以下表为准（API 细节见 [docs/server.md](docs/server.md)）：

| 类别 | 差异 |
| --- | --- |
| Web UI | 中英双语界面（i18n），生成耗时与速度显示，头部新增卸载模型权重按钮（调用 `POST /v1/unload`） |
| Server | 进度条完成行保留估算时长，不再原地改写分母 |
| API 响应 | 表单路径新增 `response_format=wav\|mp3\|pcm`（默认 `pcm` 不变）；响应头补齐 `X-Channels`，`X-Sample-Rate` 按实际编码输出率 |
| API 错误 | 原生路径统一为 `{"error":{"code":...,"message":...}}`，`code` 区分可重试（`busy`、`model_unavailable`）与不可重试（`invalid_request`、`voice_not_found`） |
| 鉴权 | 新增可选 `--api-key`（或 `BREEZE_API_KEY` 环境变量），HTTP 与 WebSocket 均校验 `Authorization: Bearer <key>`，不设则与上游一致保持开放 |
| 音色 | Voice design 支持 `save_voice` 直接保存为命名音色，后续仅传 `voice_id` 复现同一音色 |
| 观测 | `GET /health` 增加 `slots_in_use`/`slots_total`、`quant`（权重类型）与 `rtf_avg`（平均实时率） |

<div align="center">

# Breeze-TTS-2.cpp

**基于 C++ 与 GGUF 的双语指令跟随语音合成。**

音色设计、音色克隆、风格指令与实验性音色转换，在中端 GPU 上以快于实时的速度流式输出。

<a href="LICENSE"><img src="https://img.shields.io/badge/license-Apache_2.0-1f6feb?style=for-the-badge" alt="许可证"></a>
<img src="https://img.shields.io/badge/C%2B%2B-17-00599C?style=for-the-badge&logo=cplusplus&logoColor=white" alt="C++17">
<img src="https://img.shields.io/badge/Vulkan-AC162C?style=for-the-badge&logo=vulkan&logoColor=white" alt="Vulkan">
<a href="https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp"><img src="https://img.shields.io/badge/GGUF_权重-FFD21E?style=for-the-badge&logo=huggingface&logoColor=black" alt="GGUF 权重"></a>
<a href="https://github.com/zhongruan0522/my-tinker/releases/tag/Last-Breeze-TTS"><img src="https://img.shields.io/badge/预发行版-Last--Breeze--TTS-2ea043?style=for-the-badge" alt="预发行版"></a>

</div>

[BreezeBlue/Breeze-TTS-2](https://huggingface.co/BreezeBlue/Breeze-TTS-2) 的 C++ / GGUF 重新实现，运行在 [ggml](https://github.com/ggml-org/ggml) 之上。Vulkan 后端让它跨 NVIDIA、AMD 和 Intel 显卡工作，并回退到 CPU。交付一个 CLI、一个带 WebUI 的流式 HTTP 与 WebSocket 服务端，以及一个供绑定的纯 C 动态库。

英语与普通话，24 kHz，在 RTX 3060 上 Q8_0 约 2 倍实时，带引导约 1.6 倍，服务端可以同时跑几路流。

## 功能

| 模式 | 你给它 | 你得到 |
| --- | --- | --- |
| **音色设计** | 一段音色的文字描述 | 按描述发明的一个音色 |
| **音色克隆** | 一段参考音频及其转写 | 用那个音色说出的新语音 |
| **风格指令** | 一段参考音频加一条指令 | 那个音色，按语气或节奏加以引导 |
| **音色转换** | 一段要重说的录音和一个目标音色 | 同一段演绎，换了一个音色 |

## 性能

近期版本借鉴了 [BreezeRT](https://breezeblue.ai/blog/breezert-ultra-low-latency-tts)，即 Breeze TTS 2 团队的低延迟运行时：从小开始增长的分块、每帧编译成一张图的深度解码器、CUDA graph 回放、保留状态并只解码新帧的声码器，以及共用一个 GPU 批次的多路流。在此之上，声码器改用矩阵乘上采样，这不来自那篇文章，却是 CUDA 上最大的单项收益。

在 RTX 3060 12 GB 上（已解除 tensor core 限制）一路流的实时率，v0.1.5 与 v0.1.6 在同样的种子上连续运行：

| 模型 | `cfg_scale` | v0.1.5 | v0.1.6 |
| --- | --- | --- | --- |
| Q4_K | 1 | 2.15x | 2.41x |
| Q4_K | 3 | 1.53x | 1.74x |
| Q8_0 | 1 | 1.78x | 1.99x |
| Q8_0 | 3 | 1.46x | 1.58x |

这是 Vulkan 上的数字。CUDA 在 Q4_K 上测得 2.12x，`cfg_scale` 3 时 1.70x。

预热后的服务端首段音频约 80 ms，v0.1.5 时约 180 ms。

在原厂 RTX 3080 12 GB 上，未解锁，同一版本、Vulkan，4 个种子的中位数：

| 模型 | `cfg_scale` 1 | `cfg_scale` 3 |
| --- | --- | --- |
| Q4_K | 3.50x | 2.81x |
| Q6_K | 3.67x | 2.87x |
| Q8_0 搭配 Q4_K 深度解码器 | 3.72x | 2.83x |
| Q8_0 | 3.16x | 2.71x |
| F16 | 2.71x | 2.32x |

它的内存带宽远大于 3060，所以权重类型在那里重要得多：Q8_0 只比 Q4_K 慢约 10%，连 F16 也稳稳快过实时。

### 多路流

以 `--parallel 3` 启动服务端，它最多同时生成三路流，每帧共用一个 GPU 批次。在同一块卡上，客户端不做任何缓冲，流之间间隔一秒启动：

| 流数 | 模型 | 每路流的速度 | 断流 |
| --- | --- | --- | --- |
| 3 | Q8_0 | 1.24x 到 1.32x | 无 |
| 3 | Q8_0 搭配 Q4_K 深度解码器 | 1.42x 到 1.51x | 无 |
| 3 | Q4_K，CUDA | 1.38x 到 1.52x | 无 |
| 1 带引导，2 不带 | Q8_0 | 1.15x 到 1.28x | 无 |
| 2 带引导 | Q8_0 | 1.16x 到 1.19x | 无 |
| 3 带引导 | Q8_0 | 0.87x 到 0.95x | 约 3 s，跟不上 |

在 RTX 3080 上这些都跟得上，包括最后一种，三路带引导的流约 1.5x。五路 Q8_0 各 1.46x 到 1.68x 且无断流，`--parallel 6` 对任何模型都安全，见 [docs/performance.md](docs/performance.md#rtx-3080-上的多路流)。

使用引导的一路流算作两路，所以 `--parallel 4` 放得下除最后一种之外的任何组合。所有槽位占满时，HTTP 路由回答 `409`，WebSocket 会话排队等待。

### 调优

默认值就是实测最快的设置，所以大多数环境除了 `--parallel` 之外什么都不需要。选哪个模型、一块卡能装几路流、每个设置现在起什么作用、如何测自己的卡，都在 [docs/performance.md](docs/performance.md)。有一点要知道：如果在老版本上调高了 `--chunk-max`，把它去掉，它不再带来任何收益。

Vulkan 保持默认，原因和分阶段数字见 [docs/build.md](docs/build.md#vulkan-还是-cuda)。

## 文档

<div align="center">

<a href="docs/build.md"><img src="https://img.shields.io/badge/构建-2b3137?style=for-the-badge" alt="构建"></a>
<a href="docs/models.md"><img src="https://img.shields.io/badge/模型-2b3137?style=for-the-badge" alt="模型"></a>
<a href="docs/cli.md"><img src="https://img.shields.io/badge/CLI-2b3137?style=for-the-badge" alt="CLI"></a>
<a href="docs/server.md"><img src="https://img.shields.io/badge/HTTP_服务端-2b3137?style=for-the-badge" alt="服务端"></a>
<a href="docs/websocket.md"><img src="https://img.shields.io/badge/WebSocket-2b3137?style=for-the-badge" alt="WebSocket"></a>
<br>
<a href="docs/voices.md"><img src="https://img.shields.io/badge/音色库-2b3137?style=for-the-badge" alt="音色"></a>
<a href="docs/voice-conversion.md"><img src="https://img.shields.io/badge/音色转换-6e2b3a?style=for-the-badge" alt="音色转换"></a>
<a href="docs/c-api.md"><img src="https://img.shields.io/badge/C_API-2b3137?style=for-the-badge" alt="C API"></a>
<a href="docs/ctypes.md"><img src="https://img.shields.io/badge/Python-2b3137?style=for-the-badge" alt="Python"></a>
<a href="docs/performance.md"><img src="https://img.shields.io/badge/性能-2b3137?style=for-the-badge" alt="性能"></a>
<a href="docs/architecture.md"><img src="https://img.shields.io/badge/架构-2b3137?style=for-the-badge" alt="架构"></a>

</div>

## 下载

预编译的便携包在 [Last-Breeze-TTS 预发行版](https://github.com/zhongruan0522/my-tinker/releases/tag/Last-Breeze-TTS)，由云端工作流随主分支滚动更新：

| 包 | 显卡 | 说明 |
| --- | --- | --- |
| `linux-x64-vulkan` | NVIDIA、AMD、Intel | 需要系统里有 Vulkan 加载器，任何装好显卡驱动的桌面都已经有了（Debian 和 Ubuntu 上的包名是 `libvulkan1`） |
| `windows-x64-vulkan` | NVIDIA、AMD、Intel | `vulkan-1.dll` 由显卡驱动提供 |
| `windows-x64-cuda` | NVIDIA，Turing 及之后 | CUDA 运行时已静态链接，cuBLAS 的 DLL 在包内 |
| `linux-x64-cuda` | NVIDIA，Turing 及之后 | CUDA 运行库与 cuBLAS 的共享库在包内 |

四个包除了较新的显卡驱动之外都不需要安装任何东西，没有 GPU 时回退到 CPU。解包，从[权重](#权重)一节取一个模型，然后运行（Windows 上是 `breeze-server.exe`）：

```
breeze-server breeze-tts-2-q8_0.gguf --webui
```

然后打开 http://localhost:8080/。CPU 侧需要 AVX2，大约 2013 年之后的任何 x64 CPU 都有。

包内附带 `breeze-cli`、`breeze-convert`、`breeze-quantize`、`libbreeze`（Windows 上是 `breeze.dll`）、`include/` 头文件、`docs/` 与 `LICENSE`。

## 构建

构建、打包、预发行发布一律由云端工作流执行。代码改完直接 commit 并 push 到主分支，触及本目录的 push 直接触发 `Breeze TTS Latest Build`；`*.md`、`docs/`、`LICENSE` 的改动不会触发。补跑用：

```
gh workflow run breeze-tts-build.yml
```

验证构建结果看 Actions 运行与 Releases。`third_party/ggml` 与 `third_party/shine` 由工作流按 `.github/workflows/breeze-tts-build.yml` 中 `GGML_SHA` / `SHINE_SHA` 固定的提交拉取，同步上游源码时需一并核对并更新这两个值。

如需在本地做最小化编译验证，使用与云端一致的配置：

```
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF
cmake --build build -j
```

`-DBREEZE_VULKAN=OFF` 为纯 CPU 构建。产物为 `breeze-cli`、`breeze-convert`、`breeze-server`、`breeze-quantize` 与 `libbreeze`。详见 [docs/build.md](docs/build.md)。

## 权重

<div align="center">

<a href="https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp"><img src="https://huggingface.co/datasets/huggingface/badges/resolve/main/model-on-hf-lg.svg" alt="Model on Hugging Face"></a>

</div>

现成的 GGUF 在 Hub 上的 [HoppouAI/Breeze-TTS-2.cpp](https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp)，也可以自己转换。下载必须包含 `audio_tokenizer/` 目录，声码器就在那里。

```
pip install -r scripts/requirements.txt
python scripts/convert_hf_to_gguf.py /path/to/Breeze-TTS-2 -o breeze-tts-2-f16.gguf --dtype f16
build/breeze-quantize breeze-tts-2-f16.gguf breeze-tts-2-q4_k.gguf q4_k
```

| 变体 | 体积 | 显存约需 | 说明 |
| --- | --- | --- | --- |
| F16 | 5.9 GB | ~7 GB | 参考质量 |
| Q8_0 | 3.3 GB | ~4 GB | **推荐** |
| Q6_K | 2.9 GB | ~3.5 GB | |
| Q4_K | 2.4 GB | ~3 GB | 最小的安全选择 |
| Q8_0-dd4、Q8_0-dd2、Q4_K-dd2 | 2.3 到 3.4 GB | | 实验性，见下文 |

`-dd` 变体连深度解码器一起量化，其他变体让它保持更高精度。在深度解码器是瓶颈的硬件上它们能明显更快，因为它为每一帧音频跑 15 次串行步骤。问题在于深度 codes 每帧都回送到主干，所以误差随长度累积：输出在开头没问题，连续生成超过大约 45 秒之后会变得发闷、单薄。短句可以，长篇叙述不行。

## CLI

```
# 音色设计
build/breeze-cli breeze-tts-2-q8_0.gguf \
  --text "(sigh) 欢迎登机，你的旅程现在开始。" \
  --instruction "温暖细腻的年轻女声，吐字清晰，语气平静。" \
  --output design.wav

# 音色克隆
build/breeze-cli breeze-tts-2-q8_0.gguf \
  --text "隔了这么久，能再次听到你的声音真好。" \
  --ref-audio reference.wav --ref-text "这是参考音频的逐字文本。" \
  --output clone.wav

# 风格指令
build/breeze-cli breeze-tts-2-q8_0.gguf \
  --text "(clears throat) 我们需要谈谈。" \
  --instruction "放慢语速，语气克制而严肃。" \
  --ref-audio reference.wav --ref-text "这是参考音频的逐字文本。" \
  --output direction.wav
```

编码一段参考音频是克隆中最慢的部分，而且结果是确定的，所以用 `--save-voice name` 保存一次，之后用 `--voice name`。已保存的音色瞬间加载，在 CLI、服务端和 WebUI 中都能用，并把首段音频的时间从约 900 ms 降到约 280 ms。见 [docs/voices.md](docs/voices.md)。

## 语气事件

圆括号中的内联标签产生非语音的声音。`(laugh)`、`(sigh)`、`(cough)` 和 `(clears throat)` 是可靠的那几个，中文侧是 `[笑]` 和 `[叹气]`，但标签词表是**自由形式**的。模型是在描述性标签而不是固定 token 列表上训练的，所以 `(whispering)`、`(gasp)` 或 `(nervous chuckle)` 这类写法通常也能用。

问题在于，在默认的 `--cfg-scale 1.0` 下，模型把标签当作建议，通常会忽略常见集合之外的任何东西。**语气事件通常需要 `--cfg-scale 2` 到 `3` 才能真正触发**，因为正是引导把输出推离平铺直叙的朗读。在那个范围内会多一些粗糙感，所以需要事件的句子调高它，普通语音回到 1.0。

```
build/breeze-cli breeze-tts-2-q8_0.gguf \
  --text "(nervous chuckle) 我确定这没什么好担心的。" \
  --instruction "一个紧张的男人，努力装作随意。" \
  --cfg-scale 2.5 --output event.wav
```

## 音色转换（实验性）

`breeze-convert` 用另一个音色重说已有录音。与读新文本的克隆不同，这保留了原演绎：时机、断句、节奏和重音都留下来，只有说话人身份改变。这不是上游模型的一部分。它源于编解码器把语义内容与声学细节分开的方式，所以是本实现独有的，而且确实是实验性的。

```
build/breeze-convert breeze-tts-2-q8_0.gguf \
  --source recording.wav --text "录音的转写。" \
  --ref-audio target_voice.wav --ref-text "目标音频的逐字文本。" \
  --output converted.wav
```

依赖它之前值得知道的：

- 它默认接近贪心采样（`--temp 0.3 --top-k 1`），这是刻意的。放开采样会让源音色渗回结果，可测量地削弱目标身份。
- **音高是重新生成的，不是复制的。** 这一遍以目标音色自己的音域重新唱出，而不是在源音高上，所以转换后的人声可能差一个五度。曲调是否保住因片段而异，用耳朵判断。`--keep-acoustic 1` 或 `2` 从源录音直接复制最低的几个声学 codebook，把更多原始轮廓带过来，代价是目标音色出来得没那么干净。更高的值会垮掉，对普通语音连 1 都会造成颤音，所以除非源是唱的，否则保持 0。
- 大致实时运行，所以三分钟的录音大约要三分钟。
- `--text` 可选，但在这里最重要。给出源转写让主干与被强制的 codes 对齐。同一段歌唱片段不带文本时回来的是 "Does it pinch I? Send my tears"，给了歌词之后是 "drink it up, I have no fear"。

见 [docs/voice-conversion.md](docs/voice-conversion.md)。

## 服务端

```
build/breeze-server breeze-tts-2-q8_0.gguf --host 127.0.0.1 --port 8080 --webui
```

打开 http://localhost:8080/ 使用 WebUI。HTTP API 默认流式输出单声道 24 kHz 有符号 16 位小端 PCM，与参考服务端一致；`response_format=wav` 或 `mp3` 把同一条流封装成可播放的文件。

```
curl -X POST http://127.0.0.1:8080/v1/audio/speech \
  --form-string "text=(clears throat) 我们需要谈谈。" \
  --form-string "instruction=放慢语速，语气克制而严肃。" \
  --form-string "voice_id=narrator" \
  --output out.pcm
```

文本字段用 `--form-string`，不要用 `-F`。以 `(` 开头的值会让 `curl` 构造一个 multipart 分组而不是发送文本，你一用语气事件标签它就会咬你一口。

同一个端点也接受 OpenAI 风格的 JSON，所以 SillyTavern 和 OpenAI SDK 可以把它当作直接替换的 TTS 提供商，回流 MP3、WAV 或 PCM，并支持服务器发送事件。见 [docs/server.md](docs/server.md#openai-兼容请求)。

HTTP 端口加一上还会起一个 WebSocket 服务端。它接受增量文本，边产生边流式返回音频，并支持中途更改表达指令或取消，这正是用聊天模型驱动它时想要的。见 [docs/websocket.md](docs/websocket.md)。

`--talk` 在 `/talk` 增加一个语音通话演示：选一个角色，大声和它交谈。它用 [tyger-server](https://github.com/HoppouAI/tyger.cpp) 处理轮次和打断，用任意 OpenAI 兼容的聊天服务端生成回复。通话中可以共享屏幕，让角色看到它，前提是聊天模型接受图像。见 [docs/server.md](docs/server.md#语音通话演示)。

> **默认两个端口都没有鉴权。** 除非前面有东西在处理这件事，否则让它们绑定在 `127.0.0.1`，或者设置 `--api-key` 让两个端口都要求 `Authorization: Bearer <key>`（健康检查除外），见 [docs/server.md](docs/server.md#鉴权)。

## 绑定

动态库暴露纯 C ABI，所以任何有 FFI 的语言都能驱动它。

```c
breeze_context * ctx = breeze_init("breeze-tts-2-q8_0.gguf", 1);
breeze_request req = {0};
req.text = "Hello there.";
req.cfg_scale = 1.0f;
req.seed = 42;
breeze_generate_wav(ctx, &req, "out.wav");
breeze_free(ctx);
```

每个字段都把 `0` 当作"使用模型默认值"，所以对结构体零初始化是安全的，并且随着字段增加仍然安全。见 [docs/c-api.md](docs/c-api.md) 和 [docs/ctypes.md](docs/ctypes.md)。

mingw 上动态库静态链接编译器运行时，所以显卡驱动提供的 `vulkan-1.dll` 是唯一的外部依赖。

## 说明

- `--cfg-scale` 默认为 1.0，与参考实现一致。高于 1 的值让整个流水线跑两遍，并更用力地推向指令。超过约 3 会变得刺耳。
- 声码器来自随包的 `audio_tokenizer/`，而不是主检查点里的 Mimi 编解码器。参考实现在推理时从不使用那个。
- 流式分块从 80 ms 开始，增长到 2 秒。声码器在分块之间保留状态，只解码新帧，结果与单次解码除舍入外一致，在真实语音上约低 40 dB。

## 许可证

源代码采用 [Apache 2.0](LICENSE)。`third_party/shine` 中的 MP3 编码器是独立的子模块，采用 LGPL 2.0。Breeze TTS 2 模型权重受 BreezeBlue 研究与非商业许可证约束。你有责任遵守权重许可证，并为使用的任何参考音频或音色取得同意。
