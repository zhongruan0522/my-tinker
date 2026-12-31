# 音色

克隆需要先把参考音频过一遍编解码器，才能从中生成任何东西。那次编码是首段音频到来之前等待时间中最大的单项，而且每次结果都一样，所以值得做一次然后留着。

在 RTX 3060 上以 Q8_0 对一段 5.4 s 的参考音频实测：

| 参考的提供方式 | 参考编码 | 首段音频 |
| --- | --- | --- |
| 上传 WAV | 548 ms | 906 ms |
| 缓存的音色 | 0 ms | 276 ms |

请求的其他部分没有任何变化。同一个种子在两种方式下产生逐字节相同的音频，所以这只是省掉了重复劳动。

## 两种音色

**缓存的**音色存在于内存中。它们在不带名字上传音频时出现，以音频及其文本的哈希为键，服务端重启即消失。同一段音频上传两次返回同一个 id 并跳过编码，所以每次启动都注册一遍的客户端在第一次之后不花任何代价。上传到 `/v1/audio/speech` 的原始音频也会进入这个缓存：处理程序把上传内容与其文本一起哈希，命中时复用已存的 codes，所以普通的重复上传每段音频只付一次编码。

**已保存的**音色是文件。它们以一个名字创建，作为 `<name>.breeze` 写入音色目录，启动时加载，永不淘汰。CLI、服务端和 WebUI 读的是同一个目录，在一个地方做的音色会出现在其他地方。

## 制作已保存的音色

从 CLI：

```
breeze-cli model.gguf \
  --ref-audio reference.wav \
  --ref-text "这是参考音频的逐字文本。" \
  --save-voice harbour
```

```
wrote voices/harbour.breeze (67 frames, 5.36 s)
```

通过 HTTP，在注册时加一个 `name`：

```
curl -X POST http://127.0.0.1:8137/v1/voices \
  -F "ref_audio=@reference.wav" \
  --form-string "ref_text=这是参考音频的逐字文本。" \
  --form-string "name=harbour"
```

音色设计可以直接从语音端点保存，请求中不需要任何音频片段。在 `/v1/audio/speech` 的音色设计中加上 `save_voice`，会把设计所依据的 codes 以该名字存储，之后的请求只传 `voice_id`，指令和种子都不再需要：

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=欢迎登机，你的旅程现在开始。" \
  --form-string "instruction=温暖细腻的年轻女声，吐字清晰，语气平静。" \
  --form-string "save_voice=harbour"
```

OpenAI JSON 路径接受同样的字段。保存只对音色设计生效，长文本保留的是第一段。细节见 [server.md](server.md#保存设计出的音色)。

在 WebUI 中，填好参考音频各字段，在"保存为"旁边输入一个名字，点击"保存音色"。它会立刻出现在每个面板的下拉列表里。

设计出的音色每次生成都是一个新的人，所以值得留下的那种必须保存。在**音色设计**标签页，生成到有一段听起来满意为止，在"将上次生成保存为"旁边输入名字，点击"保存音色"。这一段会成为参考音频，它的文本成为转写，音色描述成为描述，之后的请求克隆的就是同一个人。中途停止的那一段不会被保留，而开始新生成会忘掉上一段，所以保存下来的永远是刚刚完整听到的那一段。

三种方式都可以同时附上描述，见[描述与元数据](#描述与元数据)。

名字允许字母、数字、短横线和下划线，最长 64 个字符。它们会成为文件名，更宽松的规则会让请求写到目录之外。

## 使用音色

任何接受参考音频的地方，都接受用音色 id 代替。

```
breeze-cli model.gguf --voice harbour --text "隔了这么久，能再次听到你的声音真好。"
```

```
curl -X POST http://127.0.0.1:8137/v1/audio/speech \
  --form-string "text=隔了这么久，能再次听到你的声音真好。" \
  --form-string "voice_id=harbour" \
  -o clone.pcm
```

转写随音色一起保存，所以不需要 `ref_text`。仍然发送的话，会为那次请求覆盖已存储的版本。

未知的 id 是 `404`，而不是静默回退到音色设计。否则音色 id 里的一个笔误会产出一个完全不同的音色，看起来像是模型的问题。

## 列出与移除

```
breeze-cli model.gguf --list-voices
```

```
harbour                    5.36 s  The harbour lights came on one by one as the evening tide began to turn.
                                   平静的年长旁白，缓慢而温暖。
young_woman                4.00 s  The harbour lights came on one by one as the evening tide began to turn.
```

带描述的音色会把它显示在第二行。

这个命令不加载模型，所以立即返回。

`GET /v1/voices` 以 JSON 返回同样的信息，包括缓存的音色：

```json
[{"id":"harbour","frames":67,"seconds":5.36,"encode_ms":0,"saved":true,"ref_text":"...",
  "description":"平静的年长旁白，缓慢而温暖。","metadata":{"accent":"british"}}]
```

`GET /v1/voices/<id>` 返回单个音色，结构相同，或者 `404`。

`DELETE /v1/voices/<id>` 从内存中移除音色并回答 `{"deleted":"harbour","file_kept":true}`。它刻意**不**删除文件，所以已保存的音色会在下次重启时回来。要永久移除一个音色，自己删掉那个 `.breeze` 文件。

## 描述与元数据

每个音色都可以带一个可选的描述，纯文本最长 4096 字节，外加最多 32 个自定义的名称与值字段。它们都不影响生成。它们的作用是让你能分清自己的音色，并让其他工具能按它们筛选。

保存时设置描述：

```
breeze-cli model.gguf --ref-audio reference.wav --ref-text "..." \
  --save-voice harbour --description "平静的年长旁白，缓慢而温暖。"
```

```
curl -X POST http://127.0.0.1:8137/v1/voices \
  -F "ref_audio=@reference.wav" \
  --form-string "ref_text=这是参考音频的逐字文本。" \
  --form-string "name=harbour" \
  --form-string "description=平静的年长旁白，缓慢而温暖。" \
  --form-string 'metadata={"accent":"british","source":"audiobook sample"}'
```

覆盖已有名字保存时，除非新请求自带，否则保留原有的描述与字段。

之后用 `PATCH /v1/voices/<id>` 修改，接受 JSON：

```
curl -X PATCH http://127.0.0.1:8137/v1/voices/harbour \
  -H "Content-Type: application/json" \
  -d '{"description":"平静的年长旁白。","metadata":{"accent":"scottish","source":null}}'
```

只有你发送的部分会改变。`metadata` 合并进已有字段，设为 `null` 或空字符串的字段被移除。`"description": null` 或 `""` 清空描述。响应是更新后的音色，结构与 `GET` 相同。表单字段也可以，`metadata` 以 JSON 字符串发送。

字段名允许字母、数字、点、短横线和下划线，最长 64 个字符，`description` 为保留名。值为最长 1024 字节的字符串。违反任一限制的请求得到 `400`，且什么都不改变。

对已保存的音色，`.breeze` 文件会立即重写。缓存的音色只把描述留在内存中，所以它随音色本身一起在重启后丢失。

在 WebUI 中，**音色库**标签页列出每个音色及其转写。编辑描述，用 **+ 字段** 和 **X** 增删字段，然后点击**保存修改**（或在描述框中按 Ctrl+Enter）。**使用**会在克隆标签页选中该音色。选中某个音色时，描述也会显示在"已保存音色"下拉框下方，每个面板的保存行都有一个可选的描述框。

## `.breeze` 文件

一个小的二进制容器，存放编码后的 codes 和转写。每秒参考音频约 800 字节，所以正常的一段只有几 KB。

| 偏移 | 大小 | 内容 |
| --- | --- | --- |
| 0 | 4 | 魔数 `BRZV` |
| 4 | 4 | 格式版本，1 或 2 |
| 8 | 4 | 生成这些 codes 时的采样率 |
| 12 | 4 | codebook 数量 |
| 16 | 4 | 帧数 |
| 20 | 4 | 转写长度，字节 |
| 24 | n | 转写，UTF-8 |
| 24+n | | 仅版本 2：描述与字段，见下文 |
| | 帧 × codebook × 4 | codes，小端 int32，以帧为主序 |

版本 2 在转写之后插入一个 4 字节的描述长度和描述，一个 4 字节的字段计数，然后每个字段依次是 4 字节名称长度、名称、4 字节值长度和值。所有字符串都是 UTF-8，所有长度都是小端。

没有描述也没有字段的音色仍以版本 1 写出，所以不使用元数据的文件在 v0.1.2 及更早版本中保持可读。版本 2 的文件需要本构建或更新的版本。编辑先写入临时文件再替换原文件，所以保存失败不会损坏已有音色。

codebook 数量会在启动时与已加载的模型核对。为另一个模型制作的音色会被跳过并给出警告，而不是加载成垃圾数据。

这些是 codes，不是音频。它们无法播放，并且与模型所用的编解码器绑定，所以把它们当作可以从原始 WAV 重建的缓存，而不是归档格式。保留好 WAV。

## 存放位置

默认目录是工作目录旁的 `voices`。两个二进制都接受 `--voices-dir <path>` 指向别处。保存第一个音色时按需创建目录。
