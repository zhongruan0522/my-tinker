# 构建

## 依赖

| 工具 | 说明 |
| --- | --- |
| CMake | 3.19 及以上 |
| C++17 编译器 | mingw-w64（winlibs UCRT）、MSVC、gcc 或 clang |
| Vulkan SDK | 仅 GPU 后端需要，提供编译着色器的 `glslc` |
| CUDA 工具包 12.x | 仅 `-DBREEZE_CUDA=ON` 需要，Windows 上还要 MSVC |
| Ninja | 可选，但比默认生成器快得多 |
| Python 3.9+ | 仅用于把权重转换为 GGUF |

Vulkan 后端在任何支持 Vulkan 1.2 的驱动上都能工作，覆盖 Windows 与 Linux 上的 NVIDIA、AMD 和 Intel 显卡。

## 获取源码

本仓库是融合项目的平铺子树，`third_party/ggml` 与 `third_party/shine` 没有登记为子模块，克隆时不需要 `--recursive`，也不需要 `git submodule update`。两份依赖由云端工作流按 `.github/workflows/breeze-tts-build.yml` 中 `GGML_SHA` / `SHINE_SHA` 固定的提交拉取；本地做最小化编译验证时，需要自行把这两个目录准备到对应提交：

```bash
git clone https://github.com/zhongruan0522/my-tinker
cd my-tinker/Breeze-TTS-2.cpp

git clone https://github.com/ggml-org/ggml third_party/ggml
git -C third_party/ggml checkout --detach <GGML_SHA>
git clone https://github.com/toots/shine third_party/shine
git -C third_party/shine checkout --detach <SHINE_SHA>
```

`<GGML_SHA>` 与 `<SHINE_SHA>` 以工作流文件中的当前值为准。

## 正式构建与发布

构建、打包、预发行发布一律由云端工作流执行，不要在本地跑完整构建。主分支上触及本目录的 push 直接触发，`*.md`、`docs/`、`LICENSE` 的改动不会触发；补跑用 `gh workflow run breeze-tts-build.yml`。产物在 `Last-Breeze-TTS` 预发行版中，都是解包即用的便携包：

| 包 | 后端 | 显卡 | 运行需要 |
| --- | --- | --- | --- |
| `linux-x64-vulkan` | Vulkan | NVIDIA、AMD、Intel | 较新的显卡驱动，Linux 上还需 Vulkan 加载器 |
| `windows-x64-vulkan` | Vulkan | NVIDIA、AMD、Intel | 较新的显卡驱动，`vulkan-1.dll` 由驱动提供 |
| `windows-x64-cuda` | CUDA | NVIDIA，Turing 及之后 | 较新的 NVIDIA 驱动；CUDA 运行时已静态链接，cuBLAS 的两个 DLL 在包内 |
| `linux-x64-cuda` | CUDA | NVIDIA，Turing 及之后 | 较新的 NVIDIA 驱动；CUDA 运行库与 cuBLAS 的共享库在包内 |

两个 CUDA 包面向 Turing 及之后的架构编译（sm_75 及以上），覆盖 RTX 20 系到 RTX 50 系，更早的 NVIDIA 显卡用 Vulkan 包。CUDA 包要附带 cuBLAS，压缩后约 1.2 GB，Vulkan 包约 70 MB。某个后端的构建失败不影响其余包发布。

## 本地最小化验证

GPU（Vulkan），与云端一致的配置：

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF
cmake --build build -j
```

纯 CPU：

```bash
cmake -B build-cpu -G Ninja -DCMAKE_BUILD_TYPE=Release -DBREEZE_VULKAN=OFF -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF
cmake --build build-cpu -j
```

## CMake 选项

| 选项 | 默认值 | 作用 |
| --- | --- | --- |
| `BREEZE_VULKAN` | `ON` | 以 Vulkan 后端构建 ggml。 |
| `BREEZE_CUDA` | `OFF` | 以 CUDA 后端构建 ggml。需要 CUDA 工具包，Windows 上还需要 MSVC。 |
| `BREEZE_BUILD_CLI` | `ON` | 构建 `breeze-cli`。 |
| `BREEZE_BUILD_SERVER` | `ON` | 构建 `breeze-server`。 |
| `BREEZE_BUILD_SHARED` | `ON` | 构建 C 动态库。 |
| `BREEZE_MP3` | `ON` | 让服务端为 OpenAI 风格请求编码 MP3，使用 `third_party/shine`。关闭或该目录缺失时，这类请求改为返回 WAV。 |

### Vulkan 还是 CUDA

Vulkan 保持默认。它在 Q4_K 上略快，F16 上持平，而且不需要任何工具包。下表在解除了 tensor core 限制的 RTX 3060 12 GB 上测得，按每帧音频（80 ms）计。Q4_K 与 Q8_0 两行为 4 个种子的平均值：

| 模型 | `cfg_scale` | 后端 | 主干 | 深度解码 | 声码器 | 每帧合计 | 实时率 |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Q4_K | 1 | Vulkan | 7.12 ms | 23.66 ms | 2.38 ms | 33.16 ms | 2.41x |
| Q4_K | 1 | CUDA | 10.23 ms | 24.20 ms | 3.37 ms | 37.80 ms | 2.12x |
| Q4_K | 3 | Vulkan | 10.91 ms | 32.65 ms | 2.42 ms | 45.98 ms | 1.74x |
| Q4_K | 3 | CUDA | 16.44 ms | 27.33 ms | 3.41 ms | 47.18 ms | 1.70x |
| Q8_0 | 1 | Vulkan | 9.06 ms | 28.83 ms | 2.39 ms | 40.28 ms | 1.99x |
| Q8_0 | 3 | Vulkan | 13.07 ms | 35.10 ms | 2.56 ms | 50.74 ms | 1.58x |
| F16 | 1 | Vulkan | 13.06 ms | 40.95 ms | 2.41 ms | 56.42 ms | 1.42x |
| F16 | 1 | CUDA | 12.86 ms | 42.12 ms | 3.03 ms | 58.01 ms | 1.38x |

CUDA 过去远远落后，只有约 0.6x，原因有两个，现在都已修复：

- **CUDA graph 从未被编入。** ggml 只在被 llama.cpp 构建时才默认开启它，所以 `BREEZE_CUDA` 现在会把它打开。深度解码器每帧回放一个固定图，耗时从 55 ms 降到 23 ms。要对比，把根 `CMakeLists.txt` 里的 `GGML_CUDA_GRAPHS` 改为 `OFF` 重新构建。
- **CUDA 的 `conv_transpose_1d` 核是逐采样点循环。** 100 帧解码要花约 1.6 s。声码器现在用矩阵乘加重叠相加来上采样，在 CUDA 上从每帧 62 ms 降到 7 ms，在 Vulkan 上从 12 ms 降到 6 ms。再让它在各次刷新之间保留状态，又进一步降到约 3.5 ms 和 2.3 ms。

主干仍然是两者的差距所在，因为它每帧都要构建新图，CUDA 无法回放。目前只有深度解码器完整享受到了 graph 的好处。

Tensor core 的速度，包括解锁后的显卡，也只作用于大批量的矩阵乘：主干预填充和声码器。深度解码与主干解码每次只乘一到两行，走的是跳过 tensor core 的路径，受限于从显存读取权重的速度。这就是为什么无论哪个后端，更小的深度解码器类型都是最快的选项：F16 在深度解码上每帧约花 42 ms，而 F16 搭配 Q4_K 深度解码器只要约 25 ms。

RTX 4050 Laptop 6 GB 上，两个后端在 Q8_0 上速度相当：用 `windows-x64-vulkan` 与 `windows-x64-cuda` 两个包交错各测三次，每帧合计的中位数分别是 56.9 ms 和 57.9 ms，深度解码同为约 40 ms，CUDA 多出的时间全在声码器（5.1 ms 对 3.5 ms）。

模型选择、多流并行与调优见 [performance.md](performance.md)。

### Vulkan 显存分配

ggml-vulkan 申请显存时优先选择 host-visible 的显存类型，好处是 CPU 可以直接写入这类缓冲区。Windows 在显存紧张的显卡上会把其中较大的分配悄悄放进系统内存，进程的专用显存计数看起来仍然正常，但权重每次读取都要经过 PCIe。RTX 4050 Laptop 6 GB 上，Q8_0 因此每帧深度解码约 550 ms，整帧只有约 0.12x 实时，`GGML_VK_PERF_LOGGER` 显示单次矩阵向量乘从正常的约 30 µs 变成约 780 µs；同一台机器上的 Q4_K 则不受影响。

所以 `Backend::init` 在环境里没有 `GGML_VK_DISABLE_HOST_VISIBLE_VIDMEM` 时把它设为 `1`，让所有缓冲区只从显存分配。权重只在加载时写入一次，KV 缓存从不由 CPU 读写，所以这不损失任何速度：同一张卡上 Q8_0 的深度解码降到每帧 37.5 ms，整帧 1.56x。需要恢复 ggml 上游的行为时设 `GGML_VK_DISABLE_HOST_VISIBLE_VIDMEM=0`。显存确实放不下时，换更小的量化或用 `--te-cpu`。

## 产物

| 目标 | 说明 |
| --- | --- |
| `breeze-cli` | 一次性合成并写出 WAV |
| `breeze-server` | HTTP 服务端，可选 WebUI |
| `breeze-convert` | 用另一个音色重说录音 |
| `breeze-quantize` | 把 F16 GGUF 转为 Q8_0、Q6_K、Q4_K、Q3_K 或 Q2_K |
| `libbreeze` | C 动态库，见 [c-api.md](c-api.md) |
| `libbreeze_core` | 静态库，适合直接链接 |

WebUI 在构建时由 `cmake/embed_webui.cmake` 编译进 `breeze-server`，该脚本把 [webui](../webui) 下的文件转成一个生成的头文件。修改源码后重新构建即可生效。新增 `webui/` 静态文件时，需同步登记到根 `CMakeLists.txt` 中 `embed_webui.cmake` 的 `DEPENDS` 列表，否则改动不会触发重新嵌入。

## 运行时选择后端

两个程序都会向 ggml 询问构建时包含的 GPU 后端，没有则回退到 CPU。传 `--cpu` 可完全跳过 GPU。启动行会标明选中的后端：

```
backend: Vulkan0, sample rate: 24000
```

## mingw 细节

mingw 构建静态链接编译器运行时，二进制只依赖系统 DLL 加 `vulkan-1.dll`。复制到没装 mingw 的机器上也能直接运行。

mingw 构建禁用了 OpenMP，因为没有静态的 `libgomp`，而动态链接会让动态库多出一个 `libgomp-1.dll` 依赖。ggml 的 CPU 后端会退回自己的线程池，仍然是多线程运行。

## 故障排查

**`third_party/ggml is missing`** 表示 `third_party/ggml` 目录不存在或为空。本地验证时按上面"获取源码"一节把 ggml 和 shine 准备到工作流固定的提交。

**`third_party/shine is missing so mp3 requests will get wav`** 同理，是 MP3 编码器目录缺失。此时 MP3 请求会返回 WAV，补齐 `third_party/shine` 即可恢复。

**Vulkan 着色器生成以 `0xC0000139` 崩溃**，在 Windows 上通常是别的程序把不兼容的 `libstdc++-6.dll` 放在了 `PATH` 更靠前的位置，Tesseract OCR 是常见原因。把 mingw 的 `bin` 目录放到最前面：

```powershell
$env:PATH = "C:\path\to\mingw64\bin;" + $env:PATH
```

**找不到 Vulkan 设备**通常是显卡驱动过旧，或在容器、远程会话里没有 GPU 直通。这不会致命，模型会改为在 CPU 上加载，只是很慢。

**Windows 上慢得离谱，每帧深度解码几百毫秒，显存占用看起来却正常**，是 host-visible 显存被放进了系统内存，见 [Vulkan 显存分配](#vulkan-显存分配)。确认环境里没有把 `GGML_VK_DISABLE_HOST_VISIBLE_VIDMEM` 设成 `0`，旧的构建则手动设为 `1`。

**生成时显存不足**：换更小的量化。Q4_K 约需 3 GB 显存，F16 约需 7 GB。见 [models.md](models.md)。

如果仍然不够，比如在 6 GB 显卡上还要同时跑本地 LLM，可用 `--te-cpu`（C API 与 Python 绑定用 `BREEZE_TE_CPU=1`）把 T5Gemma2 文本编码器留在系统内存中，在 CPU 上运行。它对每段文本只运行一次，代价是每段文本前多一段等待，而不是流本身变慢。在 RTX 2060 上以 Q4_K 搭配 Q2_K 深度解码器测试，显存峰值从 2725 MB 降到 1811 MB，首段音频从约 0.2 s 延后到 0.75 s（编码器在 6 线程下约花 0.5 s）。不要与 `--parallel` 同用，每次编码都会让其他流暂停。3060 上的数据和细节见 [performance.md](performance.md#显存不足)。
