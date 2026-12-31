# 服务端 API

`breeze-server` 是基于 cpp-httplib 的单文件 HTTP 服务端。它加载一个模型，通过 HTTP 对外服务，并在音频生成过程中流式输出原始 PCM，而不是等整段合成完毕。

| 端点 | 用途 |
| --- | --- |
| `GET /health` | 存活探针、负载与模型信息、模型是否在 GPU 上 |
| `POST /v1/unload` | 不停止服务端的情况下把模型移出 GPU，见[释放显存](#释放显存) |
| `POST /v1/load` | 在下一个请求之前预先把模型加载回来 |
| `POST /v1/audio/speech` | 生成语音并流式返回。也接受 OpenAI 风格的 JSON，见 [OpenAI 兼容请求](#openai-兼容请求) |
| `POST /v1/audio/convert` | 用另一个音色重说录音，见 [voice-conversion.md](voice-conversion.md) |
| `POST /v1/voices` | 注册或保存参考音色，见 [voices.md](voices.md) |
| `GET /v1/voices` | 列出缓存的与已保存的音色 |
| `GET /v1/voices/<id>` | 单个音色，含描述与元数据 |
| `PATCH /v1/voices/<id>` | 修改音色的描述与元数据，见 [voices.md](voices.md#描述与元数据) |
| `DELETE /v1/voices/<id>` | 从内存中移除音色 |

另有一个独立的 WebSocket 监听器负责增量文本、流中途的指令变更与打断，文档见 [websocket.md](websocket.md)。

## 启动服务端

```
breeze-server <model.gguf> [--host H] [--port P] [--webui] [--cpu]
                           [--chunk-first N] [--chunk-max N] [--verbose]
                           [--voices-dir PATH] [--ws-port P] [--split-chars N]
                           [--cors [ORIGINS]] [--no-warmup] [--parallel N]
                           [--api-key [KEY]] [--talk] [--llm URL] [--tyger URL]
                           [--idle-unload SECONDS] [--lazy] [--before-load CMD]
```

| 参数 | 默认值 | 含义 |
| --- | --- | --- |
| `--host` | `127.0.0.1` | 绑定的网卡。用 `0.0.0.0` 接受远程连接。 |
| `--port` | `8080` | TCP 端口。 |
| `--webui` | 关 | 同时在 `/` 提供浏览器界面。 |
| `--cpu` | 关 | 强制使用 CPU 后端而非 Vulkan。 |
| `--te-cpu` | 关 | 在 CPU 上运行文本编码器并把其权重留在系统内存，约省 1 GB 显存。每段文本前约增加 0.7 s，带引导时约 1.3 s。不要与 `--parallel` 同用，它会让其他流暂停。见 [performance.md](performance.md#显存不足)。 |
| `--chunk-first` | `1` | 首个流式分块的最少帧数。GPU 忙到这几帧跟不上时，它会自行上调。 |
| `--chunk-max` | `25` | 分块增长到的最大帧数。 |
| `--verbose` | 关 | 每个请求之后追加逐阶段的耗时分解。 |
| `--voices-dir` | `voices` | 启动时加载的 `.breeze` 音色目录。见 [voices.md](voices.md)。 |
| `--ws-port` | HTTP 端口 + 1 | 流式会话的端口。`-1` 为禁用。见 [websocket.md](websocket.md)。 |
| `--split-chars` | `600` | 长文本切分的默认长度。`0` 表示整段一次通过。单个请求仍可覆盖。 |
| `--cors` | 关 | 允许其他来源的浏览器页面调用 API。单独使用时允许任意来源；给出逗号分隔的列表则只允许列出的那些。见[跨域请求](#跨域请求)。 |
| `--api-key` | 关 | 除 `GET /health` 外的每个请求都要求 `Authorization: Bearer <key>`，两个端口都生效。可直接给参数值，或不带值运行 `--api-key` 从 `BREEZE_API_KEY` 环境变量读取。见[鉴权](#鉴权)。 |
| `--no-warmup` | 关 | 跳过启动时的预热。见下文。 |
| `--parallel` | `1` | 同时生成的流数量。使用引导的流算作两路。见 [performance.md](performance.md#多流并行)。 |
| `--talk` | 关 | 在 `/talk` 提供语音通话演示。见[语音通话演示](#语音通话演示)。 |
| `--llm` | 启用 `--talk` 时为 `http://127.0.0.1:1234/v1` | 演示获取回复所用的 OpenAI 兼容服务端，经 `/llm/` 透传。 |
| `--tyger` | `ws://127.0.0.1:8765/ws` | 演示用于轮次处理的 tyger-server WebSocket。 |
| `--idle-unload` | `0` | 这么多秒内没有生成就把模型移出 GPU。`0` 为从不。见[释放显存](#释放显存)。 |
| `--lazy` | 关 | 启动时模型不进 GPU，首个请求再加载。 |
| `--before-load` | 无 | 每次加载前运行的 shell 命令，包括启动时那次。见[释放显存](#释放显存)。 |

```
breeze-server breeze-tts-2-q4_k.gguf --port 8137 --webui
```

在开始监听之前，服务端会针对 `--parallel` 允许的每一种流的组合，带引导和不带引导各一次，跑一段一次性的生成，并解码几种尺寸的音频分块。这样就把 GPU 管线提前建好，否则要由第一个真实请求来承担。启动后的第一个请求在 RTX 3060 上约 200 到 350 ms 到达首段音频，之后的约 80 ms。预热在 `--parallel 1` 时约增加 3 s 启动时间，`--parallel 4` 时约 8 s。`--no-warmup` 跳过它。

## 释放显存

只要服务端在运行，模型就一直留在 GPU 上，Q4_K 约 2.9 GB。当别的东西需要这块显存时，服务端可以不停止就把它让出来：

```
curl -X POST http://127.0.0.1:8137/v1/unload
```

```json
{"loaded":false}
```

权重、生成缓存和 Vulkan 后端都被释放，进程只剩几十 MB。其他一切都保留：监听器、已打开的 WebSocket 会话，以及所有缓存和已保存的音色，因为音色是以编码后的 codes 存在系统内存里的。下一个需要模型的请求会先把它加载回来，除非设了 `--no-warmup`，否则连预热一起，所以在音频开始前要多等约 2 到 4 s。加载期间到达的请求会等待，然后和其他请求一样拿到槽位或 `409`。

`POST /v1/load` 提前完成加载，适合客户端知道自己马上要说话的时候。两者都可以安全重复：卸载一个已卸载的模型或加载一个已加载的模型，只是报告状态。

| 状态码 | `error.code` | 原因 |
| --- | --- | --- |
| `409` | `busy` | 有东西正在生成时调用 `/v1/unload`。不会打断任何东西，等它结束再试。 |
| `503` | `model_unavailable` | 模型已移出 GPU 且加载回来失败，通常是别的进程占着显存。在加载成功之前，任何需要模型的请求都这样回答。 |

`--idle-unload SECONDS` 在这么久没有生成之后自动卸载，和在 LLM 服务端里卸载空闲模型是同一个思路。`--lazy` 让服务端启动时模型就不在 GPU 上。启动时它仍会读一次模型，获取采样率和音色格式，然后释放。

`GET /health` 在 `loaded` 字段中报告模型当前处于哪种状态，两种情况下都回答 `200`，因为服务端本身是活着的。

多个服务共用一块 GPU 时，`--before-load CMD` 在每次加载前运行一条 shell 命令，包括启动时那次，让管理 GPU 的程序先腾出空间。服务端等它结束再加载。这条命令只是建议：退出码非零会被记进日志，加载照常进行，所以它失败最多导致一个本来也会发生的 `503`。

```
breeze-server breeze-tts-2-q4_k.gguf --lazy --idle-unload 900 \
    --before-load "gpu-broker make-room --for breeze-tts"
```

## 控制台输出

每个请求打印一条随音频流式输出而填充的进度条，然后是摘要。

```
gen  design, 291 chars, cfg 1.0, seed 7
 87%|████████████████████▉   | 15.1/17.4s [00:11<00:01, 16.2 fps, 1.30x]
100%|████████████████████████| 19.4/19.4s [00:15, 16.1 fps, 1.29x]
     242 frames in 11 flushes, first audio 588 ms
```

总量是从文本估算的，因为模型自行决定何时停止，所以进度条可能提前到达 100%，也可能超出估算。最后一行用真实数字改写它。`fps` 是每秒生成的帧数，而音频每秒 12.5 帧，所以末尾那个数就是实时率，高于 `1.00x` 即快过播放。

`--parallel` 大于 1 时省去滚动进度条，因为多条流会互相覆盖。最终进度条和摘要仍会为每个请求打印。

不设 `--api-key` 时，HTTP 端口和 WebSocket 端口都没有鉴权，也没有限流。不要把它们直接暴露到互联网；放到同时处理这两者的反向代理后面，或者设置密钥，见[鉴权](#鉴权)。

## 鉴权

默认两个端口都是开放的。`--api-key` 增加一个共享密钥校验：

```
breeze-server model.gguf --api-key s3cret-value
BREEZE_API_KEY=s3cret-value breeze-server model.gguf --api-key
```

除 `GET /health` 外的每个请求都需要 `Authorization: Bearer <key>`，否则得到 `401`，附带 `WWW-Authenticate: Bearer` 头和一个结构化的错误体：

```json
{"error":{"code":"unauthorized","message":"missing or invalid api key, send Authorization: Bearer <key>"}}
```

WebSocket 监听器以同样方式校验，所以也接受该请求头。浏览器无法在 WebSocket 上设置请求头，因此也接受 `key=` 查询参数，例如 `ws://127.0.0.1:8081?key=s3cret-value`。密钥部分区分大小写，`Bearer` 方案名不区分。

`GET /health` 不带请求头也能回答，这样探针可以判断服务端是否在线；CORS 预检的 `OPTIONS` 请求也会放行，因为它们不携带凭据。HTTP 端口上的其他一切都处于校验之后，WebUI 和语音通话演示也不例外。浏览器页面无法自行发送 `Authorization` 头，所以设了密钥之后，内置界面只有在注入该请求头的反向代理后面才能工作，否则完全不可用。

该校验是单一的共享密钥，不是按客户端区分的账号，用普通的字符串相等比较。它是给暴露在 Tailscale 这类私有网络里的服务端上的一道保险，不能替代前置代理。

## 跨域请求

内置 WebUI 与 API 同源，所以它什么都不需要。从其他任何地方提供的页面，比如 Vite 开发服务器或独立前端，除非服务端发送 CORS 头，否则会被浏览器拦住。默认不发。用 `--cors` 打开：

```
breeze-server model.gguf --cors
breeze-server model.gguf --cors http://localhost:5173,https://app.example.com
```

单独使用该参数时，对所有来源都回答 `Access-Control-Allow-Origin: *`。给出列表时，只有请求的 `Origin` 与某一项完全一致（包括协议和端口）才回显，并加上 `Vary: Origin`，让缓存把不同的回答分开保存。不在列表上的来源拿不到 CORS 头，浏览器会拒绝该响应。

`X-Sample-Rate`、`X-Channels` 和 `X-Sample-Format` 列在 `Access-Control-Expose-Headers` 中，所以跨域页面可以像内置界面一样读取采样率和声道数。浏览器在 `/v1/voices/<id>` 上发 `DELETE` 和 `PATCH` 之前会先发预检 `OPTIONS` 请求，服务端以 `204` 回答并缓存一天。

WebSocket 端口不受影响。浏览器不对 WebSocket 应用 CORS，无论此参数如何，套接字都接受来自任何页面的连接，[websocket.md](websocket.md) 中有说明。

## 流式播放不卡顿

两个数字决定一条流能否干净地播放，而它们以不同的方式失效。只搞定一个救不了另一个。

### 实时率

实时率是每秒墙钟时间产出的音频秒数。高于 1.0 模型快过播放，低于它则多少缓冲都没用，因为客户端消耗得比服务端填充得快。

在自己的硬件上实测，不要假设：

```
curl -s -o out.pcm -w "%{time_total}\n" \
  --form-string "text=<一句长到需要好几秒的话>" \
  http://127.0.0.1:8137/v1/audio/speech
```

音频秒数等于 `bytes / 2 / 24000`，实时率就是它除以 `time_total`。在 RTX 3060 上，默认设置下一段长音频在 Q4_K 约 2.4x，Q8_0 约 2x。GPU 繁忙时会侵蚀这个数字，其他流也一样，见 [performance.md](performance.md#多流并行)。

引导的开支比直觉上小。`cfg_scale` 大于 1 会增加第二次前向，但深度解码器把两条分支合进一个图里，所以 16 秒的段落以 `cfg_scale` 3 在 Q4_K 实测 1.74x，Q8_0 为 1.59x，仍然稳稳快过实时。克隆还会多一次约 650 ms 的参考音频编码，它体现在首段音频的延迟上，而不是速率上。

如果落在 1.0 附近或以下，任何客户端设置都救不了。换更小的量化、降低 `--parallel`，或者换更快的设备。调高 `--chunk-max` 在这里不再有帮助。用 `--depth` 量化深度解码器也有帮助，但它会损害高频，而且损害随段落长度增长，所以要对照 [models.md](models.md) 中的数字权衡。

### 队列深度

在一台实时率看着没问题的机器上，真正导致卡顿的其实是这个。

客户端的队列持续消耗，但每个分块一次性补充，所以队列必须比生成整个分块所需的时间更深。在 `--chunk-max 40` 下，一个分块是 3.2 s 音频，大约需要 2 s 生成，所以只持有 0.5 s 音频的客户端会在等待中断流，尽管平均速率稳稳领先。

现在服务端自己处理了大部分情况。它假定每个分块一到达就开始播放，并跟踪那段音频何时播完。如果为了填满当前分块而等待会让客户端无东西可播，它会提前把手头已有的帧发出去，并保持分块尺寸不变，直到缓冲垫重新积累起来。它只在短分块的播放时长超过生成和解码所需时间时才这样做，否则一连串极小的分块会越落越远而不是追上来。它依据的时间包括共用这块 GPU 的其他流。

在 RTX 3060 上以 Q8_0 实测，早期刷出功能加入时，客户端从第一个数据包就开始播放且不做任何缓冲，朗读 21 秒的段落，`cfg_scale` 3，这是最慢的常见情形：

| `--chunk-max` | 之前 | 早期刷出 | 再加单图深度解码器 |
| --- | --- | --- | --- |
| 25 | 5 次断流，222 ms 静音 | 无 | 无 |
| 40 | 6 次断流，308 ms | 1 次断流，73 ms | 无 |
| 60 | 7 次断流，442 ms | 1 次断流，18 ms | 无 |

不带引导时，这些情形都没有断流。早期刷出在引导下损失几个百分点的吞吐，默认设置下 1.17x 对比 1.22x，而更快的深度解码器以 1.33x 远远补了回来。当前构建下，16 秒的段落这样读是 1.59x，没有断流。

老经验仍然给出最大余量：**缓冲的音频要多于最慢的分块生成所需的时间。** 内置界面预缓冲 1.25 s。只是它现在重要得多了，完全不能缓冲的客户端大多也能应付。

注意预缓冲和延迟启动的区别。把第一个分块晚半秒开始并不会创造缓冲垫，它只是推迟开始；队列里仍然只有一个分块。要积累分块直到真正持有 N 秒音频，然后连续播放。内置界面就是这么做的，并把 N 作为缓冲滑块暴露出来。

### 调整分块增长

音频按整帧分块送入声码器，每秒 12.5 帧。第一个分块决定客户端等待声音的时长，所以分块从小开始，每次刷新增长三分之一，直到达到 `--chunk-max`。

声码器在各次刷新之间保留状态，只解码新帧，所以小分块现在很便宜，调高上限不再换来任何东西。在 RTX 3060 上以 Q8_0 对一段 18 秒的音频实测：

| `--chunk-max` | 刷新次数 | 声码器每帧 |
| --- | --- | --- |
| 8 | 31 | 2.90 ms |
| 25 | 15 | 2.17 ms |
| 50 | 13 | 2.16 ms |

如果客户端想要更小的缓冲，调低它才是有用的方向。降到 8 大约损失 2% 的总速度。

`--chunk-first` 是下限，默认的 1 帧是最快的启动。GPU 忙到跟不上时，服务端会自行调大第一个分块。在 `breeze-cli` 上以 Q8_0 设为 4，首段音频从 278 ms 变为 394 ms，每帧只省了 0.14 ms。

两个参数设成同一个值会关闭增长过程，以固定尺寸流式输出。其余见 [performance.md](performance.md#调优设置)。

### 小结

- `--chunk-max` 保持默认，或者想要更小的客户端缓冲就调低。
- 客户端快断流时服务端会提前发送，所以小缓冲就够。引导下 1 s 左右仍给出最大余量。
- 按填充量预缓冲，而不是按延迟。
- 无论怎么缓冲都卡顿时，先检查实时率。

## `GET /health`

存活探针。模型加载并就绪后才会响应。

```
curl http://127.0.0.1:8137/health
```

```json
{"status":"ok","sample_rate":24000,"ws_port":8081,"loaded":true,"busy":false,
 "slots_in_use":0,"slots_total":1,"quant":"q8_0","rtf_avg":2.31,"idle_seconds":42}
```

加载完成之前服务端不接受连接，所以成功响应也意味着模型已预热。启动后轮询这里，而不是靠猜一个延迟。

`ws_port` 是流式套接字实际所在的端口，禁用时为 `0`，客户端可以据此发现它，而不是靠配置。

`loaded` 在模型不在 GPU 上时为 `false`，见[释放显存](#释放显存)。只要有东西占着生成槽位（语音、转换、编码音色），`busy` 就是 `true`；`idle_seconds` 是已经空闲了多久，忙碌时为 `0`。两者合在一起，让共用 GPU 的程序能区分空闲的服务端和正在干活的服务端，而不用要求它卸载。

`slots_in_use` 和 `slots_total` 是同一负载的数字形式：`--parallel` 个槽位中当前占了多少，调用方可以据此看出离上限有多近，在拿到 `409` 之前主动退让或排队。`quant` 是模型大部分权重所用的类型，按 ggml 的命名，例如 `q8_0` 或 `q4_K`；`rtf_avg` 是本进程完成的所有生成的平均实时率，即每秒墙钟时间产出的音频秒数，调用方可以据此判断长任务能否跟上，或者是否应该降低 `cfg_scale` 或排队。卸载后两者仍然回答，`rtf_avg` 在首次生成完成之前为 `0`。

## `POST /v1/audio/speech`

生成语音并流式返回。

接受 `multipart/form-data`（上传参考音频时需要）或 `application/x-www-form-urlencoded`。

### 字段

| 字段 | 类型 | 默认值 | 含义 |
| --- | --- | --- | --- |
| `text` | string | 必填 | 要朗读的文本，UTF-8。 |
| `instruction` | string | `Speak clearly and naturally.` | 音色描述或表达指令。 |
| `ref_audio` | file | 无 | 用于克隆的参考 WAV。任意采样率与声道数；会重采样为模型采样率的单声道。重复上传完全相同的音频（字节与文本都相同）会直接复用内存哈希缓存中的参考编码，不再重新编码；见 [voices.md](voices.md)。 |
| `ref_text` | string | 空 | `ref_audio` 的逐字文本。只要有 `ref_audio` 就必填。 |
| `voice_id` | string | 无 | 用一个已保存或已缓存的音色克隆，而不是上传音频。跳过参考编码。见 [voices.md](voices.md)。 |
| `cfg_scale` | float | `1.0` | 无分类器引导。`1.0` 为关闭。 |
| `seed` | int | `42` | 随机种子。 |
| `temperature` | float | 模型默认值 | 采样温度。`0` 表示沿用 GGUF 自带的值。 |
| `top_k` | int | 模型默认值 | 采样 top-k。`0` 表示沿用模型默认值。 |
| `top_p` | float | 模型默认值 | 采样 top-p。`0` 表示沿用模型默认值。 |
| `repetition_penalty` | float | 模型默认值 | 重复惩罚。`0` 表示沿用模型默认值。 |
| `split_chars` | int | `--split-chars` | 长文本在句子边界切成分段，每段约这么多字符，逐段生成。`0` 表示一次性生成。 |
| `max_new_tokens` | int | 模型默认值 | 每段的帧数上限，每秒 12.5 帧。`0` 使用模型默认值 750。 |
| `response_format` | string | `pcm` | `pcm` 与之前一样流式输出无头原始音频；`wav` 和 `mp3` 把同一条流封装成可播放的文件，见[响应](#响应)。 |
| `save_voice` | string | 无 | 当本次是音色设计时，把这次生成结果保存为命名音色，见[保存设计出的音色](#保存设计出的音色)。 |

所有采样字段都把 `0` 当作"使用模型默认值"，所以省略它们的行为与之前完全一致，而不是强制设成零。

`text` 没有长度限制。超出预算的部分会被切分并逐段生成，每段都以第一段为条件，这样音色不会中途改变。一次性生成几分钟就是 `split_chars 0` 做的事，而模型早在帧数耗尽之前就会丢掉文本，所以除非有理由，否则保持切分开启。以 `--split-chars 0` 启动服务端会对所有没有自行设置的请求关闭切分。

### 响应

`200 OK`，分块传输的响应体。

| 头 | 值 |
| --- | --- |
| `Content-Type` | 默认 `audio/pcm`，对应格式为 `audio/wav` 或 `audio/mpeg` |
| `Transfer-Encoding` | `chunked` |
| `X-Sample-Rate` | 字节实际播放的采样率，pcm 与 wav 为 `24000`，mp3 为 `48000` |
| `X-Channels` | `1`，始终单声道 |
| `X-Sample-Format` | pcm 与 wav 为 `s16le`，mp3 为 `mp3` |
| `Cache-Control` | `no-store` |

默认 `response_format=pcm` 时，响应体是**无头**的有符号 16 位小端单声道 PCM。它不是 WAV 文件。需要 WAV 就自己封装，用 `response_format=wav` 让服务端来做，或者用直接写 WAV 的 CLI。

`response_format=wav` 流式输出同样的音频，只是套了一层 WAV 头，长度字段设为最大值，因为此时长度未知；播放器和 ffmpeg 会读到流的末尾。`response_format=mp3` 用 [shine](https://github.com/toots/shine) 以 80 kbps 单声道编码，并先上采样到 48 kHz，因为 Chrome 和 Edge 拒绝 shine 在 24 kHz 下写出的帧，所以那里 `X-Sample-Rate` 显示 48000。不含 MP3 编码器的构建，或以 `-DBREEZE_MP3=OFF` 配置的构建，在要求 `mp3` 时也返回 WAV，每个请求的控制台行会说明实际发出的是什么。

分块大约每 2 秒生成音频到达一次，所以无论什么格式，播放都可以远在生成结束之前开始。

### 保存设计出的音色

音色设计是从一条指令和一个种子凭空生成的，所以要把同一个音色再放一遍，意味着要随身带着这两样并指望什么都不变。`save_voice` 改为给音色起个名字：设计所依据的 codes 被作为 `.breeze` 文件写进音色目录并缓存，之后的请求把名字作为 `voice_id` 传入就能得到同一个音色，与保存的克隆完全一样：

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=欢迎登机，你的旅程现在开始。" \
  --form-string "instruction=温暖细腻的年轻女声，吐字清晰，语气平静。" \
  --form-string "save_voice=harbour" \
  -o speech.pcm

# 之后的每个请求，不再需要指令和种子
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=您的餐点已经备好。" \
  --form-string "voice_id=harbour" \
  -o next.pcm
```

它只对音色设计生效：通过 `ref_audio` 或 `voice_id` 克隆或指挥的请求会得到 `400`，因为保存那些只会复制它们的参考。对长文本，保存的是第一段，也就是其余生成都以之为条件的那一段，这正是让音色在各段之间保持稳定的机制。已存在的名字会被覆盖。保存的音色和其他音色一样加载，见 [voices.md](voices.md)。

### 错误

原生路径上的错误在结构化的响应体中带有机器可读的代码，agent 可以根据 `error.code` 分支，而不必解析消息文本。`busy` 和 `model_unavailable` 值得带退避重试，其余的不值得。

| 状态码 | `error.code` | 原因 |
| --- | --- | --- |
| `400` | `invalid_request` | 字段缺失、为空或格式错误，包括 `text` 和 `response_format`。 |
| `404` | `voice_not_found` | 没有这个名字的缓存或已保存音色。 |
| `409` | `busy` | 所有生成槽位都被占用。可重试。 |
| `503` | `model_unavailable` | 模型已卸载且加载不回来，见[释放显存](#释放显存)。可重试。 |

```json
{"error":{"code":"voice_not_found","message":"unknown voice_id"}}
```

`/v1/audio/convert`、`/v1/voices` 以及加载和卸载路由返回同样结构的响应体，设了 `--api-key` 时 `401` 对应 `unauthorized`。

服务端持有一个模型，默认一次服务一个请求。`--parallel` 可以提高它，使用引导的请求占两个槽位，见 [performance.md](performance.md#多流并行)。放不下的请求立即以 `409` 拒绝而不是排队，所以客户端应带退避重试。WebSocket 端点则排队而不拒绝，这是对话类场景优先选它的原因之一。

由于响应是流式的，第一个分块**之后**发生的失败无法改变状态码。连接会被提前关闭，所以把截断的响应体当作错误处理。

### 示例

文本字段用 `--form-string` 发送，不要用 `-F`。`curl` 会把以 `(` 开头的值当作 multipart 分组的开始，所以 `-F "text=(sigh) ..."` 会发送一个空字段，模型最终会把 multipart 的边界字符串念出来。

音色设计：

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=欢迎登机，你的旅程现在开始。" \
  --form-string "instruction=温暖细腻的年轻女声，吐字清晰，语气平静。" \
  --form-string "cfg_scale=1" \
  --form-string "seed=42" \
  -o speech.pcm
```

音色克隆：

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=隔了这么久，能再次听到你的声音真好。" \
  -F "ref_audio=@reference.wav" \
  --form-string "ref_text=这是参考音频的逐字文本。" \
  -o clone.pcm
```

风格指令，即克隆加一条指令：

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=我们需要谈谈昨晚发生的事。" \
  --form-string "instruction=放慢语速，语气克制而严肃。" \
  -F "ref_audio=@reference.wav" \
  --form-string "ref_text=这是参考音频的逐字文本。" \
  --form-string "cfg_scale=1" \
  -o direction.pcm
```

把 `curl` 的原始流直接播放出来：

```
curl -sN -X POST http://127.0.0.1:8137/v1/audio/speech --form-string "text=Hello there." \
  | ffplay -f s16le -ar 24000 -ac 1 -nodisp -autoexit -
```

转换为 WAV：

```
ffmpeg -f s16le -ar 24000 -ac 1 -i speech.pcm speech.wav
```

## OpenAI 兼容请求

`POST /v1/audio/speech` 也接受 OpenAI 语音 API 的 JSON 请求体，所以为它开发的应用，比如 SillyTavern 或官方 OpenAI SDK，可以原样指向本服务端。`Content-Type` 头决定走哪条路径：`application/json` 得到这里描述的行为，表单提交得到上面的原生行为。

```
curl http://127.0.0.1:8137/v1/audio/speech \
  -H "Content-Type: application/json" \
  -d '{"model":"tts-1","input":"Hello from Breeze.","voice":"narrator","response_format":"mp3"}' \
  -o speech.mp3
```

用 Python SDK：

```python
from openai import OpenAI

client = OpenAI(base_url="http://127.0.0.1:8137/v1", api_key="unused")
with client.audio.speech.with_streaming_response.create(
    model="tts-1", voice="narrator", input="Streaming from the OpenAI SDK.",
) as r:
    r.stream_to_file("speech.mp3")
```

### 字段

| 字段 | 类型 | 默认值 | 含义 |
| --- | --- | --- | --- |
| `input` | string | 必填 | 要朗读的文本，UTF-8。 |
| `voice` | string 或 `{"id": ...}` | 无 | 一个已保存或已缓存的音色，与 `voice_id` 接受的 id 相同。省略则根据 `instructions` 设计音色。 |
| `instructions` | string | `Speak clearly and naturally.` | 设计时为音色描述，克隆时为表达指令。 |
| `response_format` | string | `mp3` | `mp3`、`wav` 或 `pcm`。`opus`、`aac` 和 `flac` 也接受，但以 WAV 发送。 |
| `stream_format` | string | `audio` | `audio` 流式发送文件本身，`sse` 把它包进服务器发送事件。 |
| `save_voice` | string | 无 | 把设计结果保存为命名音色，与上面的原生字段相同。仅在省略 `voice` 时生效。 |
| `model` | string | 忽略 | 接受它是为了那些总是会发送它的客户端能继续工作。 |
| `speed` | number | 忽略 | 模型没有语速控制。 |

原生的 `cfg_scale`、`seed`、`temperature`、`top_k`、`top_p`、`repetition_penalty`、`max_new_tokens` 和 `split_chars` 作为额外的 JSON 字段被接受，含义与默认值同上。

OpenAI 自己的音色名如 `alloy` 或 `nova` 并未内置，服务端不认识的名字会得到 `404`。如果客户端坚持使用那些名字，用 `POST /v1/voices`（见 [voices.md](voices.md)）以它们为名保存音色，就能像其他音色一样工作。

### 格式

| `response_format` | 实际发送 | `Content-Type` |
| --- | --- | --- |
| `mp3` | MP3，80 kbps 单声道，48 kHz | `audio/mpeg` |
| `wav` | 16 位单声道 WAV，24 kHz | `audio/wav` |
| `pcm` | 无头 s16le 单声道，24 kHz，与原生端点和 OpenAI 自己的 `pcm` 相同 | `audio/pcm` |
| `opus`、`aac`、`flac` | WAV | `audio/wav` |

每种格式都是边生成边流式发送，所以第一个分块就能开始播放。WAV 头最先发出，长度字段设为最大值，因为此时长度未知。浏览器和 ffmpeg 会读到流的末尾。

MP3 由 [shine](https://github.com/toots/shine) 编码，它从 `third_party/shine` 目录构建。编码前先上采样到 48 kHz，因为 Chrome 和 Edge 拒绝 shine 在 24 kHz 下写出的帧，所以 MP3 响应上 `X-Sample-Rate` 显示 48000。不含它的构建，或以 `-DBREEZE_MP3=OFF` 配置的构建，在要求 `mp3` 时也返回 WAV。每个请求的控制台行会说明实际发出的是什么，例如 `openai wav for opus`。

### 服务器发送事件

带 `"stream_format": "sse"` 时响应为 `text/event-stream`。每个分块作为 `speech.audio.delta` 事件到达，携带 `response_format` 格式文件的下一段字节，base64 编码；最后以 `speech.audio.done` 事件结束。

```
data: {"type":"speech.audio.delta","audio":"//NIxAAAAAAAAAAAAFhpbmcAAAAPAAAA..."}

data: {"type":"speech.audio.done","usage":{"input_tokens":0,"output_tokens":0,"total_tokens":0}}
```

把各个 delta 解码后拼接起来，与普通请求返回的文件完全相同。token 计数始终为零。

### 错误

这条路径上的错误使用 OpenAI 的错误结构，所以客户端能显示消息，而不是只看到一个裸状态码。

```json
{"error":{"message":"input is required","type":"invalid_request_error","param":null,"code":null}}
```

| 状态码 | 原因 |
| --- | --- |
| `400` | 请求体不是 JSON 对象、缺少 `input`，或某个字段类型错误、取值未知。 |
| `404` | `voice` 不是已保存或已缓存的音色。 |
| `409` | 所有生成槽位都被占用。OpenAI SDK 会自行重试。 |

不设 `--api-key` 时 `Authorization` 头被忽略，所以任意 API key 都能用，OpenAI SDK 原样接入即可。设了之后，这条路径和其他路由一样校验它，SDK 在构造时传入 `api_key="s3cret-value"`，见[鉴权](#鉴权)。

### SillyTavern

打开 TTS 扩展，选择 **OpenAI Compatible** 作为提供商，并填写：

| 设置 | 值 |
| --- | --- |
| Provider Endpoint | `http://127.0.0.1:8137/v1/audio/speech` |
| API Key | 任意，会被忽略。 |
| Model | 任意，会被忽略。 |
| Available Voices | 想要的音色 id，逗号分隔，例如 `narrator,harbour`。`GET /v1/voices` 的列表包含全部。 |

默认音色列表是 OpenAI 的名字，在你替换之前全部会得到 `404`。Speed 无效。SillyTavern 要求 MP3，它拿到的就是 MP3。

## 流式客户端示例

```python
import struct
import urllib.request

body, boundary = build_multipart({"text": "Streaming from python."})
req = urllib.request.Request(
    "http://127.0.0.1:8137/v1/audio/speech",
    data=body,
    headers={"Content-Type": f"multipart/form-data; boundary={boundary}"},
)

with urllib.request.urlopen(req) as r:
    rate = int(r.headers["X-Sample-Rate"])
    tail = b""
    while chunk := r.read(8192):
        chunk = tail + chunk
        n = len(chunk) // 2
        tail = chunk[n * 2:]
        samples = struct.unpack(f"<{n}h", chunk[:n * 2])
        play(samples, rate)
```

每次读取之间要保留落单的奇数个字节，因为分块边界可能落在一个采样点的中间。

## WebUI

`--webui` 挂载一个深色粗野主义风格的单页界面，对应参考实现的 Gradio 演示。

| 路由 | 提供 |
| --- | --- |
| `GET /` | `index.html` |
| `GET /style.css` | 样式表 |
| `GET /app.js` | 客户端脚本 |

界面有中英双语切换，标签页对应三种生成模式，外加音色转换与音色库；所有请求都发到同一个 `/v1/audio/speech` 端点。

**边生成边播放**默认开启。界面增量读取响应体，每个 PCM 分块一到就通过 Web Audio API 排入播放，所以播放大约一秒后就开始，而不是等整段渲染完。运行中的计数器显示已产出的音频量，队列曾断流时会附带重新缓冲次数。生成结束后，同一份 PCM 被封装成 WAV blob 供播放器和下载链接使用。

**缓冲**是界面开始播放前持有的音频量，而不是等待的时长。分块积累到这么多进入队列，然后连续播放。默认的 1.25 s 覆盖了这里的默认设置；调高了 `--chunk-max` 或看到重新缓冲就调高它，想要更快启动且实时率有余量就调低。如果队列真的断了，界面会在那一段剩余时间里自行加大缓冲，而不是反复卡顿。

关掉这个开关会先缓冲整个响应，再通过 `<audio>` 元素播放，如果你想要拖动进度条而不是尽早听到，这是更好的选择。

静态资源在构建时由 `cmake/embed_webui.cmake` 从 [webui](../webui) 目录编译进二进制，所以没有需要部署的静态目录。在那里修改文件并重新构建即可生效。

## 语音通话演示

`--talk` 在 `/talk` 提供一个语音通话页面。你选一个角色，它接听，然后你大声和它交谈。它还需要另外两样东西在运行：

- [tyger-server](https://github.com/HoppouAI/tyger.cpp) 负责语音识别和轮次处理。它判断你说完了没有、你是否在打断，以及什么时候适合来一声短短的"嗯哼"。
- 任意 OpenAI 兼容的聊天服务端，如 LM Studio、Ollama 或 llama.cpp 的 server，负责回复。页面通过本服务端的 `/llm/` 调用它，所以聊天服务端不需要 CORS。

```
tyger-server -m models/tyger-q8_0.gguf --port 8765
breeze-server breeze-tts-2-q4_k.gguf --talk --llm http://127.0.0.1:1234/v1
```

然后打开 http://127.0.0.1:8080/talk。戴耳机效果最好，因为除了浏览器自带的之外，页面本身没有回声消除。

页面通过你打开它所用的地址访问所有东西。语音套接字连到那个主机，聊天服务端经本服务端的 `/llm/` 中转，像默认值那样的回环 `--tyger` 地址也会被替换成那个主机。要从其他设备使用，把两个服务端都以 `--host 0.0.0.0` 启动。浏览器只允许在 https 或 localhost 上使用麦克风，所以从其他设备访问时页面必须通过 https 提供，比如放在反向代理后面。在 https 之下，套接字会自动切换到 `wss://`。

| 路由 | 提供 |
| --- | --- |
| `GET /talk` | 页面 |
| `GET /talk/config` | 页面所需的 WebSocket 端口、tyger 地址和采样率 |
| `GET, POST /llm/...` | 透传到 `--llm` 服务端，流式 |

回复从聊天服务端直接流进一个 [WebSocket](websocket.md) 会话。第一个子句以 `flush` 发出，这样话音在整句结束之前就开始，其余作为 `text` 跟进。当你说着话盖过角色时会话被取消，只有你真正听到的部分进入聊天历史，并以 "..." 结尾，让模型知道它被打断了。

一切都在页面上的 Settings 中设置，并保存在浏览器里：

- **角色。** 名字、颜色、性格和可选的开场白。音色要么是一个已保存的音色，要么是一段用于音色设计的描述。已保存的音色每次通话听起来都一样；设计出的音色每次会有些许变化。页面也可以从文件或录音克隆新音色，用 tyger 转写。
- **说话规则。** 追加在每个角色的性格之后。默认值让回复简短随意，用 "..." 表示停顿，并允许 `(laugh)` 或 `(sigh)` 这样的语气事件标签，让声音真的能笑出来。
- **轮次处理。** 回复前等多久、能否打断以及打断的难易程度，还有附和语。tyger 自己的打断评分会漏掉 "wait, hold on" 这样的短句，所以对着角色说大约一秒也会让它停下来。当一次打断结果只是 "嗯哼" 或者什么都没有时，角色会从停下的地方接着说。附和语是每次通话中以角色音色生成一次的短语；没有已保存音色时，它们在第一次回复之后开始，从那次回复克隆。也可以由聊天模型根据你说的话来写，更贴切，但每条大约要一秒。
- **语音。** 语音模型的引导强度与温度。
- **屏幕共享。** 通话中的 Share screen 按钮让角色看到你的屏幕，像视频通话一样。共享期间，你每说一句话都会附带一张最新的屏幕截图，而且只发送最新的那张，所以聊天历史保持为文本。它需要一个能接收图像的聊天模型。如果你的模型不支持，页面会说明，角色会在没有截图的情况下回答。截图尺寸设置在小字可读性与每次回复前的等待时间之间取舍。
- **对话。** 使用哪个聊天模型、温度、回复长度、托管服务端的 API key，以及是否跳过推理模型的思考步骤。
