# 文档索引

| 文档 | 内容 |
| --- | --- |
| [build.md](build.md) | 工具链要求、CMake 选项、后端选择、故障排查 |
| [models.md](models.md) | 权重下载、GGUF 转换、量化、张量布局 |
| [cli.md](cli.md) | `breeze-cli` 参数与使用示例 |
| [server.md](server.md) | HTTP 端点、请求与响应格式、流式传输、WebUI |
| [websocket.md](websocket.md) | 流式会话、增量文本、实时指令变更、打断 |
| [voices.md](voices.md) | 参考音色的缓存与保存、`.breeze` 格式 |
| [voice-conversion.md](voice-conversion.md) | 用另一个音色重说录音、`breeze-convert` |
| [performance.md](performance.md) | 近期变化、模型选择、多流并行、调优与测量 |
| [c-api.md](c-api.md) | `breeze.h` C API、生命周期、回调、线程安全 |
| [ctypes.md](ctypes.md) | 用 Python `ctypes` 绑定动态库 |
| [architecture.md](architecture.md) | 四个模型阶段及 C++ 实现与参考实现的关系 |

## 快速了解

Breeze-TTS-2 分四个阶段生成语音：

1. T5Gemma2 **文本编码器**把提示词转为条件序列。
2. Qwen3 **主干**以每秒 12.5 帧的速率逐帧自回归预测 codebook 0。
3. 小型**深度解码器**为每一帧补齐 codebook 1 到 15。
4. **声码器**把 16 个 codebook 还原为 24 kHz 波形。

每帧 1920 个采样点，所以一帧编码对应 80 ms 音频。

## 三种生成模式

| 模式 | 参考音频 | 指令 | 模板 |
| --- | --- | --- | --- |
| 音色设计 | 不需要 | 描述音色 | `tts_instruction` |
| 音色克隆 | 需要 | `Speak clearly and naturally.` | `ref_edit_tata` |
| 风格指令 | 需要 | 描述表达方式 | `ref_edit_tata` |

模式由是否提供参考音频自动判定，API 中没有任何模式开关。

另有**音色转换**，它是另一种操作而非第四种模式：输入是已有录音而非文本，保留原词句与节奏，只替换说话人。详见 [voice-conversion.md](voice-conversion.md)。
