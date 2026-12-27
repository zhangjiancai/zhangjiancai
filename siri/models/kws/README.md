# Siri 专用声学唤醒词模型

本目录是 Siri 的**本地声学关键词检测（KWS）**运行时资产，只用于从麦克风音频里检测“Siri”的发音，不做文字识别。

- 模型：`sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20`（Chinese & English keyword spotting，含英文 CMU 音素与中文声母/带调韵母）
- 来源：<https://github.com/k2-fsa/sherpa-onnx/releases/tag/kws-models>（`sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20.tar.bz2`）
- 许可：sherpa-onnx 项目 Apache License 2.0（见 `LICENSE`）
- 选用文件：chunk-8 版本的 int8 encoder（约 4.6 MB）、decoder、int8 joiner、`tokens.txt`。共约 5.5 MB，随 Siri 安装包离线携带，不需要联网下载模型。
- `keywords.txt`：Siri 自定的关键词 tokens 与标签，覆盖 `Siri` 的五种英语音素写法、`hi Siri` / `hey Siri`，以及“西里/西礼/希里/熙里”“思瑞/斯瑞/丝瑞/思睿”“思丽/斯丽/丝莉”“西瑞/希瑞”等中文近音（按音素/拼音片段匹配，不是先转写成汉字再正则匹配）。
- 运行时由 `src/voice/kws-worker.mjs` 在独立进程中加载 `sherpa-onnx-node` 的 `KeywordSpotter`，默认阈值 0.15（2.3.1 起；原 0.20，2026-12-28 按用户真实「Siri」录音校准）、关键词 boost 2.0、单线程 CPU。可在 `tests/kws/` 用固定 WAV 复跑正/负样本。SenseVoice ASR 仍在另一个 worker 中用于唤醒之后的命令转写；两者不能在同一进程里创建，否则本机 sherpa-onnx-node 原生绑定会以 0xC0000409 崩溃。
- `keywords.txt` **不能有 `#` 注释行或空行以外的任何非关键词行**（原生 KeywordSpotter 会崩溃）。每行必须是 `<token ...> @<label>`，token 必须存在于 `tokens.txt`；同一 label 可以有多个发音变体。修改后运行 `node --test tests\kws\kws-worker.test.mjs` 校验。
