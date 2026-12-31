# C API

动态库暴露一个小型 C ABI，声明在 [include/breeze/breeze.h](../include/breeze/breeze.h)。它是任何语言做绑定的推荐入口。

用 `-DBREEZE_BUILD_SHARED=ON`（默认）构建。产物在 MSVC 上是 `breeze.dll`，mingw 上是 `libbreeze.dll`，Linux 上是 `libbreeze.so`，macOS 上是 `libbreeze.dylib`。

mingw 构建静态链接编译器运行时，所以唯一的非系统依赖是 `vulkan-1.dll`，它随显卡驱动提供。

## 头文件

```c
#include "breeze/breeze.h"
```

一切都是 `extern "C"`，从 C 或 C++ 引入都安全。

## 类型

### `breeze_context`

一个不透明句柄，持有已加载的模型、计算后端和分词器。创建一个要分配数 GB 内存，所以创建一次，在进程的生命周期内一直持有。

### `breeze_audio_cb`

```c
typedef int (*breeze_audio_cb)(const float * samples, int n_samples, void * user);
```

每当一块音频就绪，就在调用线程上被调用。`samples` 指向 `n_samples` 个单声道 float，范围 -1 到 1，采样率为模型采样率。该缓冲区只在调用期间有效，需要保留就复制它。

返回 `0` 继续生成。返回其他任何值提前停止；正在处理的那一帧会完成，`breeze_generate` 正常返回。

`user` 从 `breeze_generate` 原样透传。

### `breeze_request`

```c
typedef struct {
    const char * text;
    const char * instruction;
    const char * ref_text;
    const float * ref_audio;
    int   ref_audio_len;
    float cfg_scale;
    int   seed;
    int   max_new_tokens;
    int   split_chars;
    float temperature;
    int   top_k;
    float top_p;
    float repetition_penalty;
} breeze_request;
```

| 字段 | 含义 |
| --- | --- |
| `text` | 要朗读的文本。必填。UTF-8。 |
| `instruction` | 音色描述或表达指令。`NULL` 使用 `Speak clearly and naturally.`。 |
| `ref_text` | `ref_audio` 的逐字文本。克隆时必填，否则为 `NULL`。 |
| `ref_audio` | 模型采样率的单声道参考采样，或 `NULL`。 |
| `ref_audio_len` | `ref_audio` 中的 float 数量。 |
| `cfg_scale` | 无分类器引导。`1.0` 关闭它并跳过第二次前向。 |
| `seed` | 随机种子。同样的种子与输入复现同样的音频。 |
| `max_new_tokens` | 每段的帧数上限。`0` 使用模型默认的 750 帧，约 60 秒。 |
| `split_chars` | 长文本切分的段大小。`0` 使用默认的 600。负数表示一次性生成，这会把上限压到 `max_new_tokens`，并且大约一分钟之后会劣化。 |
| `temperature` | 采样温度。`0` 沿用 GGUF 自带的值。 |
| `top_k` | 采样 top-k。`0` 沿用模型默认值。 |
| `top_p` | 采样 top-p。`0` 沿用模型默认值。 |
| `repetition_penalty` | 重复惩罚。`0` 沿用模型默认值。 |

填充前先把结构体零初始化，这样将来的字段也会有合理的默认值：

```c
breeze_request req = {0};
req.text = "Hello there.";
req.cfg_scale = 1.0f;
req.seed = 42;
```

提供 `ref_audio` 而没有 `ref_text`（或反过来）会被拒绝。

## 函数

### `breeze_init`

```c
breeze_context * breeze_init(const char * gguf_path, int use_gpu);
```

加载一个 GGUF 模型。`use_gpu` 传 `1` 先尝试 Vulkan，没有可用设备时回退到 CPU；传 `0` 强制 CPU。

失败时返回 `NULL`；调用 `breeze_last_error` 获取原因。

### `breeze_free`

```c
void breeze_free(breeze_context * ctx);
```

释放模型和后端。传 `NULL` 也安全。

### `breeze_sample_rate`

```c
int breeze_sample_rate(breeze_context * ctx);
```

输出采样率，单位 Hz，从模型元数据读取。目前是 24000。用这个而不是硬编码，并在传入前把参考音频重采样到一致。

### `breeze_generate`

```c
int breeze_generate(breeze_context * ctx, const breeze_request * req,
                    breeze_audio_cb cb, void * user);
```

运行完整流水线，音频边产生边流式送到 `cb`。成功返回 `0`，失败返回非零。

调用阻塞直到生成结束。音频按从 1 帧（80 ms）开始、增长到 25 帧（2 秒）的分块到达，最后一个分块除外，它装的是剩余部分。

### `breeze_generate_wav`

```c
int breeze_generate_wav(breeze_context * ctx, const breeze_request * req,
                        const char * out_path);
```

与 `breeze_generate` 相同，但把一切缓冲起来并写出一个 16 位 PCM WAV。成功返回 `0`。

### `breeze_last_error`

```c
const char * breeze_last_error(void);
```

当前线程最近一次失败的消息。该指针直到该线程下一次失败调用之前都有效。

## 线程安全

`breeze_context` **不可**重入。每个上下文一次只能生成一路。用互斥锁保护它，或者如果内存够用，每个工作线程各建一个上下文，因为每个都持有自己的一份权重。

`breeze_init` 和 `breeze_free` 对不同的上下文可以并发调用。`breeze_last_error` 是线程局部的。

## 流式输出到实时设备

`breeze_generate` 在每块音频声码化之后就回调，所以它可以直接驱动音频设备。如果这么做，有两件事要注意。

回调在调用线程上运行，生成在它返回之前一直阻塞，所以不要在回调里做任何慢的事。复制到环形缓冲区，让音频设备在自己的线程上排空它。

环形缓冲区按生成时间而不是分块数来定尺寸。分块以递增的尺寸到达，而队列在下一个分块生成期间持续消耗，所以它要装得下比一个分块生成时间更多的音频。在 RTX 3060 上以 Q8_0，那是一秒以上。推理过程和测量数据在 [server.md](server.md#流式播放不卡顿)，它们对任何客户端都适用，不只是浏览器那一个。

分块尺寸在这里是库的默认值。`breeze_request` 没有对应的字段，所以 C 使用者无法像 `breeze-cli` 和 `breeze-server` 那样调整增长过程；改为在客户端缓冲区上补偿。

## 完整示例

```c
#include "breeze/breeze.h"
#include <stdio.h>

static int on_audio(const float * s, int n, void * user) {
    FILE * f = (FILE *) user;
    for (int i = 0; i < n; i++) {
        float v = s[i] < -1.0f ? -1.0f : (s[i] > 1.0f ? 1.0f : s[i]);
        short pcm = (short) (v * 32767.0f);
        fwrite(&pcm, sizeof pcm, 1, f);
    }
    return 0;
}

int main(void) {
    breeze_context * ctx = breeze_init("breeze-tts-2-q4_k.gguf", 1);
    if (!ctx) {
        fprintf(stderr, "%s\n", breeze_last_error());
        return 1;
    }

    breeze_request req = {0};
    req.text = "构建完成，没有一条警告。";
    req.instruction = "平静温暖的旁白。";
    req.cfg_scale = 1.0f;
    req.seed = 42;

    FILE * raw = fopen("out.pcm", "wb");
    int rc = breeze_generate(ctx, &req, on_audio, raw);
    fclose(raw);

    if (rc != 0) fprintf(stderr, "%s\n", breeze_last_error());
    breeze_free(ctx);
    return rc;
}
```

如果不想随程序分发 DLL，可以改为链接静态核心库：

```
gcc example.c -Iinclude -Lbuild -lbreeze_core -lggml -lstdc++ -o example
```
