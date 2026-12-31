# 模型

## 获取权重

上游检查点位于 [BreezeBlue/Breeze-TTS-2](https://huggingface.co/BreezeBlue/Breeze-TTS-2)，约 6.5 GB，下载时必须包含 `audio_tokenizer/` 子目录，声码器就在那里。没有它转换脚本会拒绝运行。

```
huggingface-cli download BreezeBlue/Breeze-TTS-2 --local-dir ./Breeze-TTS-2
```

转换脚本期望的目录布局：

```
Breeze-TTS-2/
  config.json
  model-*.safetensors
  tokenizer.json
  audio_tokenizer/
    config.json
    model.safetensors
```

现成的 GGUF 在 [HoppouAI/Breeze-TTS-2.cpp (HF)](https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp)，可直接下载使用，同样要带上 `audio_tokenizer/` 目录。

## 转换为 GGUF

```
pip install -r scripts/requirements.txt
python scripts/convert_hf_to_gguf.py ./Breeze-TTS-2 -o breeze-tts-2-f16.gguf --dtype f16
```

只需要 `numpy` 和 `gguf`。转换脚本用内存映射读取器直接读 safetensors，并手工解码 BF16，因此不依赖 torch，内存峰值也很低。

`--dtype f32` 生成未量化的模型，体积大约翻倍。它适合作为调试时的参考，不适合日常使用；实测与 F16 的差距约为 78 dB 信噪比，听不出来。

### 转换脚本做了什么

除了直接复制张量之外，它还做了几项运行时依赖的变换：

- **Gemma RMSNorm 偏移。** `T5Gemma2RMSNorm` 计算 `x_norm * (1 + w)`，而权重是以零为中心存储的。转换脚本把 `+1` 烘焙进每个 `te.*_norm.weight`，运行时就能用普通的 RMSNorm。
- **Codebook 重建。** 量化器的 codebook 以 `embedding_sum` 和 `cluster_usage` 存储。转换脚本预先算好 `embedding_sum / max(cluster_usage, 1e-5)`。
- **深度可分离卷积核重排。** ggml 的卷积不支持分组，所以 ConvNeXt 的深度可分离卷积核以 `(K, C)` 的转置形式存储，运行时用移位相乘的方式应用，而不是展开成分块对角矩阵，那样会白白多花 59 MB。
- **输出头转置。** `codebooks_head` 从 `(15, 1024, 2051)` 转置为 `(15, 2051, 1024)`，每个切片都是可直接使用的矩阵乘权重。
- **精度固定。** 卷积核、嵌入、codebook、归一化和偏置无论 `--dtype` 为何都保持 F32。Vulkan 卷积核拒绝 F16 输入，而逐元素参数太小，不值得压缩。

检查点内的 Mimi 编解码器被完全跳过。参考实现在推理时从不使用它，而是加载 `audio_tokenizer/`。

## 量化

```
breeze-quantize breeze-tts-2-f16.gguf breeze-tts-2-q4_k.gguf q4_k
```

接受 `f16`、`q8_0`、`q6_k`、`q4_k`、`q3_k` 或 `q2_k`。

| 变体 | 体积 | 显存约需 |
| --- | --- | --- |
| F16 | 5.9 GB | ~7 GB |
| Q8_0 | 3.3 GB | ~4 GB |
| Q6_K | 2.9 GB | ~3.5 GB |
| Q4_K | 2.4 GB | ~3 GB |

量化器刻意保守：

- 已经以 F32 存储的张量原样保留，所以声码器在所有变体中逐位相同。对写出波形的网络做量化正是 TTS 模型听起来发糙的原因，这里从不对它下手。
- 词嵌入与音频嵌入最多降到 Q8_0。
- K-quant 要求行长能被 256 整除。不满足的行退回 Q8_0，再退回 F16。
- 一维张量、归一化、偏置和三维的 codebooks 头从不量化。

Q4_K 是合理的默认值。质量损失落在主干和文本编码器上，影响的是断句而非音色。

### 单独量化深度解码器

`--depth` 给深度解码器单独指定类型：

```
breeze-quantize breeze-tts-2-f16.gguf breeze-tts-2-q4_k-dd2.gguf q4_k --depth q2_k
```

这是一个便宜的吞吐提升。深度解码器每帧要跑 15 次串行的单 token 前向，是生成中最大的单项开销。下表在深度解码器改为每帧单图之前测得，当时它的大部分时间是调度开销。现在这部分开销已经消失，剩下的主要是读权重，所以每一行都比表中更快，更小的深度类型也应该比表中省得更多。当前构建下，Q8_0 搭配 Q4_K 深度解码器在深度解码上每帧花 23.86 ms。在 RTX 3060 上测得的五次中位数，改动之前：

| 模型 | 深度类型 | 体积 | 深度解码每帧 | 每帧合计 | 实时率 |
| --- | --- | --- | --- | --- | --- |
| Q8_0 | Q8_0 | 3.3 GB | 42.96 ms | 64.20 ms | 1.25x |
| Q8_0 | Q4_K | 3.2 GB | 38.92 ms | 59.28 ms | 1.35x |
| Q8_0 | Q2_K | 3.1 GB | 35.21 ms | 55.53 ms | 1.44x |
| Q4_K | Q4_K | 2.4 GB | 39.20 ms | 58.64 ms | 1.30x |
| Q4_K | Q2_K | 2.3 GB | 36.89 ms | 55.71 ms | 1.44x |

把深度解码器降到 Q2_K，约 70 MB 的代价换来约 15% 的吞吐。

### 代价要比看上去的大

短句会掩盖损害。Q2_K 深度解码器说一句话听着没问题，但连续说半分钟后就会垮掉，先是发闷，然后发尖。在同一段文字、同一个种子下测得 6 kHz 以上的平均能量，中间两行唯一的区别就是深度解码器：

| 模型 | 深度类型 | 6 kHz 以上能量 |
| --- | --- | --- |
| F16 | F16 | 2.2% |
| Q8_0 | Q8_0 | 13% |
| Q8_0 | Q2_K | 0.5% |
| Q4_K | Q2_K | 1.9% |

这里有两件事在起作用。深度解码器预测 codebook 1 到 15，也就是在主干选定的粗 codebook 之上的残差细节，所以量化它会直接削掉频谱顶端。更糟的是，它每帧的输出都会作为下一帧的输入回送到主干，误差在反馈回路里，段落越长累积越多。这就是为什么它随时间劣化而不是均匀劣化，也是为什么它在每段切分文本的开头会恢复，因为上下文在那里重新开始。

想要短句的吞吐就用 `--depth`。任何长文本、任何在意保真度的场合，让深度解码器保持基础类型。全 Q8_0 是安全的选择。

`q3_k` 和 `q2_k` 也接受用于整个模型，但几乎没理由这么做。主干受带宽限制，而且劣化是听得出来的。

## 张量命名

GGUF 张量名按阶段分组。

| 前缀 | 阶段 |
| --- | --- |
| `te.*` | T5Gemma2 文本编码器 |
| `bb.*` | Qwen3 主干 |
| `dd.*` | 深度解码器 |
| `audio_embd.weight` | 音频嵌入，主干与深度解码器共享 |
| `codec.enc.*`、`codec.enct.*` | 声码器编码器，仅用于音色克隆 |
| `codec.sq.*`、`codec.aq.*` | 编码器的语义与声学量化器 |
| `codec.dq.*` | 解码器的分割残差量化器 |
| `codec.dpre.*`、`codec.dtf.*` | 解码器的前置卷积与 transformer |
| `codec.dup.*` | ConvNeXt 上采样块 |
| `codec.dhead.*`、`codec.dblk.*`、`codec.dfin.*` | 解码器块与输出头 |

元数据键位于 `breeze.` 之下，按阶段分组，如 `breeze.te.*`、`breeze.bb.*`、`breeze.dd.*`、`breeze.codec.*` 和 `breeze.codec.dec.*`。

## 采样默认值

存储在 GGUF 元数据中，与参考实现一致：

| 键 | 值 |
| --- | --- |
| `breeze.temperature` | 0.9 |
| `breeze.top_k` | 50 |
| `breeze.top_p` | 1.0 |
| `breeze.repetition_penalty` | 1.1 |
| `breeze.depth_temperature` | 0.9 |
| `breeze.depth_top_k` | 50 |
| `breeze.depth_top_p` | 1.0 |
| `breeze.max_new_tokens` | 750 |
