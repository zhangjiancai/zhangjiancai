# Siri 2.3 专用声学唤醒词测试

运行：

```powershell
node --test tests\kws\kws-worker.test.mjs
```

测试启动真实的 `src/main/services/kws.service.cjs` → `src/voice/kws-worker.mjs` → `sherpa-onnx-node` `KeywordSpotter`（与生产相同的 `models/kws/` 资产、阈值 0.15（2.3.1 起；原 0.20）、score 2.0、单线程 CPU），按 2048 采样点（128 ms）逐块喂 16 kHz PCM16，音频直接来自 `tests/wake/fixtures`、`tests/fixtures`、`tests/voice/fixtures` 与 `tests/kws/fixtures/upstream`。

- **正例 7 个**：`siri-hi-sapi.wav`→`siri`、`siri-open-zh.wav`→`siri`、`siri-question-zh.wav`→`siri`、`hi-siri-en.wav`→`hi_siri`、`hey-siri-open-zh.wav`→`hey_siri`、`xili-open-zh.wav`→`xili`、`active-listen-loop.wav`→`siri`。
- **负例 16 个**：静音、旧“日本”误触夹具（单个/循环）、4 段普通中英语音和上游模型自带的 9 段中文/英文测试语音（放在 `fixtures/upstream/`）。要求 0 误唤醒。
- 另测 `#` 注释检查（原生崩溃坑）、关键词 tokens 均存在于词表、`wakeStart` 重置后重复检出、非法 PCM/采样率/超大块拒绝、模型缺失时 `wakeStart` 拒绝以触发渲染层回退旧 ASR 唤醒。

阈值/关键词选型时的研究扫描见 `docs/ARCHITECTURE.md` 与 `docs/proofs/README.md`；不要提交 `.tmp/kws-research`。

`fixtures/upstream/*.wav` 来自 Apache-2.0 的 `sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20` 模型包 `test_wavs/`，只作为非 Siri 语音的负样本；模型文件许可见 `models/kws/LICENSE`。
