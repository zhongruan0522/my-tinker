# WebSocket API

HTTP 端点已经能流式输出音频，也已经在客户端断开时停止生成，所以套接字的存在是为了那些分块 HTTP 做不到的事：文本到了就喂进去、中途调整表达方式、不拆连接就打断，以及让一个会话跨越许多句话保持打开。

cpp-httplib 没有 WebSocket 支持，也不在 upgrade 之后交出套接字，所以这是在它自己的监听器上直接实现的 RFC 6455。这就是它是一个独立端口而不是一条路由的原因。

## 连接

端口默认为 HTTP 端口加一。`--ws-port` 可以移动它，`--ws-port -1` 关闭它。`GET /health` 会报告它最终所在的端口，客户端无需被告知就能找到它：

```json
{"status":"ok","sample_rate":24000,"ws_port":8081}
```

```
ws://127.0.0.1:8081
```

服务端以 `--api-key` 运行时，升级请求必须携带密钥，否则得到 `401` 并被关闭。常规的请求头有效：`Authorization: Bearer <key>`。浏览器无法在 WebSocket 上设置请求头，所以也接受 `key=` 查询参数，`ws://127.0.0.1:8081?key=<key>`。关于该参数的作用，见 HTTP 文档中的[鉴权](server.md#鉴权)。

**文本帧是 JSON 控制消息，二进制帧是音频。** WebSocket 本来就在分帧层区分这两者，所以音频不需要信封，也不需要 base64。音频是无头的有符号 16 位小端单声道 PCM，采样率为 `ready` 消息中给出的那个，与 HTTP 响应体完全一样。

## 你发送的消息

| `type` | 字段 | 含义 |
| --- | --- | --- |
| `start` | `voice_id`、`instruction`、`ref_text`、`cfg_scale`、`seed`、`temperature`、`top_k`、`split_chars` | 打开一个会话。参考音频只为整个会话编码一次。 |
| `text` | `text` | 追加文本。整句完成时即朗读，其余等待。 |
| `flush` | `text` | 把缓冲的全部内容加上这段文本作为一段朗读，不管句子是否结束。客户端已经自己切分好文本时用它。 |
| `instruction` | `instruction` | 改变此后每一段排队文本的表达方式。 |
| `cancel` | | 句中停止并丢弃缓冲的一切。 |
| `end` | `text` | 追加最后一段文本，朗读全部内容，然后报告 `done`。 |

`start` 接受的是 `voice_id`，不是文件。参考音频通过 HTTP 上传到 `POST /v1/voices`，由它返回一个 id。见 [voices.md](voices.md)。省略 `voice_id` 则得到由 `instruction` 驱动的音色设计。

## 你收到的消息

| `type` | 字段 | 含义 |
| --- | --- | --- |
| `ready` | `sample_rate`、`format` | 连接已建立。发送 `start`。 |
| `started` | `voice_id` | 会话已打开。 |
| `speaking` | `text` | 即将生成的那一段。 |
| `queued` | | 所有生成槽位都被占用。等待中，不是拒绝。 |
| `instruction_set` | | 新的表达方式从此刻起发送的文本开始生效。 |
| `cancelled` | | 生成被打断。 |
| `done` | | 缓冲的一切都已朗读。 |
| `error` | `message` | 请求有问题，或者模型不在 GPU 上且加载不回来（`the model could not be loaded`），此时那一段被跳过。 |

## 一次会话

```json
-> {"type":"start","voice_id":"harbour","seed":7}
<- {"type":"started","voice_id":"harbour"}
-> {"type":"text","text":"那天早晨港口很安静。 "}
<- {"type":"speaking","text":"那天早晨港口很安静。"}
<- <二进制音频>
-> {"type":"instruction","instruction":"用急促、惊慌的耳语说。"}
<- {"type":"instruction_set"}
-> {"type":"end","text":"然后警报响了。"}
<- {"type":"speaking","text":"然后警报响了。"}
<- <二进制音频>
<- {"type":"done"}
```

## 文本到了就喂

文本被缓冲并在句子边界处排空，所以一个没有完成句子的片段会被暂存而不朗读。把 LLM 的输出在流式到达时原样发过来，不需要额外处理就会每句一段。

如果缓冲区增长超过 `split_chars` 仍未出现句尾，它会改为在空格处断开，所以没有标点的文字也能被朗读。`flush` 强制朗读等待中的一切。它默认取服务端的 `--split-chars`，但与 HTTP 端点不同，它不能关闭，因为排空需要一个目标尺寸。这里 `0` 回退为 600。

没有参考音频时，开头那一段会兼作其后一切内容的参考，所以它被限制在正常音频片段的长度附近。过长的第一段会让模型之后开始跳过句子。

## 中途改变表达方式

一条 `instruction` 消息作用于**此后**排队的每一段。每一段都记得它排队时生效的指令，所以已经在等待的段和正在生成的那一段，会以它们被发送时的表达方式完成。这意味着在两句话之间投下的一条指令正好落在紧随其后的那一句话上，即使文本到达得比 GPU 朗读得快、队列里已经积了好几段。

效果是真实的，但它是一种微调，而不是脱胎换骨。同一句话、同一个种子，在隔离的那一段上测得：

| 指令 | RMS | 频谱质心 |
| --- | --- | --- |
| `Speak clearly and naturally.` | 0.1438 | 1733 Hz |
| `Speak in a breathy, hushed whisper.` | 0.1126 | 1895 Hz |

更轻、更亮，耳语就该是这样。有克隆参考时，模型会有意保护参考的音色，所以指令改变的是表达方式而不是重建音色。没有参考的音色设计会话反应更强。

## 打断

`cancel` 在当前那一段的中途而不是结束后停止，并清空仍在缓冲的一切。已经发出的音频仍然有效，客户端可以保留并播放它收到的内容。

会话保持打开。再发文本，它会以同一个音色继续。

## 并发

服务端同时生成的流数量由 `--parallel` 设置决定，默认为一，使用引导的会话算作两路。与 HTTP 端点满了就回答 `409` 不同，套接字会话**排队等待**，并在等待期间报告 `queued`。每一段各自占用槽位，所以各个连接在段与段之间交替，而不是一个连接阻塞其他连接整整一段。见 [performance.md](performance.md#多流并行)。

每个连接在独立的线程上读取和生成，这才让 `cancel` 和 `instruction` 能在音频仍在生成时到达。

## 安全

套接字本身没有鉴权、没有来源检查、没有限流。它绑定到 `--host`，默认为 `127.0.0.1`。绑定到 `0.0.0.0` 等于把 GPU 的无限制使用权交给网络上的任何人。暴露之前放到终止 TLS 并处理鉴权的反向代理后面。`--api-key` 的校验对 WebSocket 同样生效，见 [server.md](server.md#鉴权)。

## 客户端示例

```python
import asyncio, json, websockets

async def speak(lines):
    async with websockets.connect("ws://127.0.0.1:8081", max_size=None) as ws:
        await ws.recv()  # ready
        await ws.send(json.dumps({"type": "start", "voice_id": "harbour", "seed": 7}))

        async def send():
            for line in lines:
                await ws.send(json.dumps({"type": "text", "text": line}))
            await ws.send(json.dumps({"type": "end", "text": ""}))

        asyncio.create_task(send())
        audio = bytearray()
        async for msg in ws:
            if isinstance(msg, bytes):
                audio.extend(msg)
            elif json.loads(msg)["type"] in ("done", "error"):
                break
        return bytes(audio)
```
