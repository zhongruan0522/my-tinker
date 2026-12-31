# Breeze-TTS-2.cpp

Breeze TTS 2（英中双语 TTS）的 C++17 / ggml 推理实现：文本经 T5Gemma2 编码、Qwen3 主干预测 codebook 0、深度解码器补齐 codebook 1–15、声码器还原为 24 kHz 波形；交付 CLI、流式 HTTP/WebSocket 服务端（内嵌 WebUI）与纯 C ABI 动态库。源码按上游 [HoppouAI/Breeze-TTS-2.cpp](https://github.com/HoppouAI/Breeze-TTS-2.cpp) 平铺收录，上游对齐的提交记录在本目录 `README.md` 首行。

## 收录方式

- 本目录是融合仓库的平铺子树而非独立仓库，`third_party/ggml`、`third_party/shine` 没有登记为子模块 gitlink，`third_party/httplib.h` 以单头文件入库。上游文档中 `git submodule update --init --recursive` 的做法在这里不适用。
- `ggml` 与 `shine` 由云端工作流按根目录 `.github/workflows/breeze-tts-build.yml` 中 `GGML_SHA` / `SHINE_SHA` 固定的 commit 拉取；同步上游源码时需一并核对并更新这两个值。
- 模型权重不在仓库内，GGUF 在 [HoppouAI/Breeze-TTS-2.cpp (HF)](https://huggingface.co/HoppouAI/Breeze-TTS-2.cpp)，下载须包含 `audio_tokenizer/` 目录。

## 构建与发布

构建、打包、预发行发布一律由云端工作流执行，本地不要跑完整构建，验证看 Actions 与 `Last-Breeze-TTS` 预发行版。主分支上触及本目录的 push 直接触发；`*.md`、`docs/`、`LICENSE` 的改动不会触发构建。补跑用 `gh workflow run breeze-tts-build.yml`。

工作流产出四个便携包：Windows 与 Linux 各有 Vulkan 和 CUDA 包。Windows Vulkan 包用 winlibs mingw-w64 构建，产物为 `libbreeze.dll`；CUDA 包的构建参数（`-DBREEZE_CUDA=ON -DBREEZE_VULKAN=OFF` 等）由工作流传入，四者统一用 `scripts/package_release.sh` 打包，Windows CUDA 包通过 `BREEZE_CUDA_BIN_DIR` 带上 cuBLAS 的 DLL。

如需在本地做最小化编译验证，使用与云端一致的配置：

```bash
cmake -B build -G Ninja -DCMAKE_BUILD_TYPE=Release -DBUILD_SHARED_LIBS=OFF -DGGML_NATIVE=OFF -DGGML_OPENMP=OFF
cmake --build build -j
```

Vulkan 为默认后端（`-DBREEZE_VULKAN=OFF` 为纯 CPU 构建，`-DBREEZE_CUDA=ON -DBREEZE_VULKAN=OFF` 为 CUDA 后端），产物为 `breeze-cli`、`breeze-convert`、`breeze-server`、`breeze-quantize` 与 `libbreeze`。新增 `webui/` 静态文件时，需同步登记到根 `CMakeLists.txt` 中 `embed_webui.cmake` 的 `DEPENDS` 列表，否则改动不会触发重新嵌入。CMake 选项与故障排查见 [docs/build.md](docs/build.md)。

## 测试

推理回归测试默认关闭，需显式开启后通过 `ctest` 运行：

```bash
cmake -B build -DBREEZE_BUILD_TESTS=ON
cmake --build build -j
ctest --test-dir build --output-on-failure
```

GPU 用例在无可用 GPU 时以返回码 77 跳过而非失败。测试以随机小权重构造真实层布局的 Fixture 来覆盖状态与图复用路径，不依赖模型文件。改动 `src/` 下图构建、`VocoderStream` 状态或调度逻辑后，至少在本地跑对应用例。

## 代码风格

对齐上游手写风格：4 空格缩进，`namespace breeze`，成员 `m_` 前缀，`ggml_tensor *` 指针左侧带空格，注释只用单行 `//` 讲"为什么"（协议陷阱、边界情况、反直觉假设），不复述代码在做什么。本仓库没有 `.clang-format`，以周边代码为准。

改动图代码前先读 [docs/architecture.md](docs/architecture.md) 的「ggml 注意事项」一节（输入须在 `ggml_gallocr_alloc_graph` 之后写入、卷积核固定 F32、卷积阶段与 Transformer 阶段的张量布局差异）。

## 文档

模块级说明在 [docs/README.md](docs/README.md) 有索引：架构、构建、模型与量化、CLI、HTTP 服务端、WebSocket、声音库、声音转换、C API、性能调优。改动对应模块时同步更新该文档；`scripts/package_release.sh` 会把 `docs/*.md` 随发布包一起分发。
