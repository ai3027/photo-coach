# 取景教练 · Photo Coach

手机取景器里的 AI 摄影教练：**端侧视觉**（MediaPipe 姿态 + 场景分类 + 像素分析）→ **规则层秒回** → **大模型实时建议** → **灵感方案**。视觉部分不用 GPU；建议部分接任何 OpenAI 兼容接口（云端 API 或本地 llama.cpp / vLLM）。

```
手机浏览器                          Node 后端 (server.js)
┌──────────────────────────┐        ┌──────────────────────┐
│ 相机 → MediaPipe 姿态     │        │ /api/advice  → 建议模型     (JSON 进 JSON 出)
│      → EfficientNet 场景  │ ─────► │ /api/inspire → 方案模型     (拍摄方案)
│      → 像素分析*          │  JSON  │ /api/look    → 直接发截图让模型看 (两个模型都支持图片)
│ 规则层 (rules.js) 0 延迟   │        │ 静态文件 + 密钥只在服务端   │
│ 叠加层：网格/地平线/骨架/幽灵姿势│        └──────────────────────┘
└──────────────────────────┘
* 亮度九宫格→光向、主色、天空/绿色/暖色占比、地平线位置与倾斜
```

## 跑起来

```bash
cd ~/workspace/photo-coach
node server.js            # 或 ./start.sh；MOCK=1 node server.js 可不填 key 先看 UI
```

手机 Chrome 打开 **http://127.0.0.1:8787** → 允许相机。`127.0.0.1` 是安全上下文，相机能用；换别的地址就得 https。

然后配置模型：把 `config.example.json` 复制为 `config.json` 再编辑——云端模型填 `apiKey`；本地 llama.cpp / vLLM 之类把 `noKey` 设为 `true`；`baseUrl` 填 OpenAI 兼容接口地址，`flashModel` / `proModel` 填模型名（llama.cpp 单模型可留空）。保存后**刷新页面**即可，不用重启。
环境变量 `MODEL_API_KEY` 优先级更高。

## 用法

| 操作 | 作用 |
|---|---|
| 顶部场景条 | 默认"自动"（分类标签 + 像素推断），也可手动指定，影响 AI 建议和推荐的姿势 |
| 🔄 / `F` | 前后镜头。前置是自拍练习，后置拍别人 |
| ⊞ 🦴 〰 / `G` `S` `H` | 三分网格 / 骨骼 / 地平线 |
| 🧍 姿势库 | 13 套模板，取景器里出现虚线人，关节贴合变绿，底部有贴合度条 |
| 👁 | 把当前取景截图发给模型直接看，建议模型快速看，可再让方案模型细看 |
| 💡 灵感 | 方案模型出一套 5 分钟拍摄方案：机位、用光、3 个姿势、3 个镜头、坑 |
| 💬 静音 | 关掉 AI 实时建议，只留规则提示 |
| 快门 / `空格` | 保存到「下载」 |

实时建议的触发：画面结构（人物位置/大小/朝向/场景/曝光/地平线）稳定 2.5 秒且距上次 ≥7 秒；换场景或换姿势模板后 1.2 秒内立即问一次。

## 文件

- `server.js` 后端：静态服务 + 模型代理（OpenAI 兼容接口，`response_format`/`thinking` 被拒时自动降级）
- `public/prompts.js` 三个提示词：实时建议 / 灵感方案 / 看一眼（服务端和 APK 共用）
- `public/api.js` 双模式接口层：浏览器经 Node 代理，APK 直连模型接口；`public/model.js` 原生直连实现
- `android/` Capacitor Android 工程；`capacitor.config.json`；`.github/workflows/build-apk.yml` 自动打包
- `public/cv.js` MediaPipe 加载、场景分类、像素分析（`analyzeFrame`、`regionLum`）
- `public/poses.js` 姿势模板（髋中心为原点、躯干长为 1 单位）、四组合匹配（原样/翻面/换手/换手+翻面）、幽灵人坐标
- `public/rules.js` 规则层 + 场景推断
- `public/overlay.js` 叠加层绘制
- `public/app.js` 主循环、UI、模型调用
- `public/vendor/` MediaPipe WASM + 模型（约 51MB，离线可用）
- `test/poses.test.mjs` 姿势匹配 / 规则 / 场景推断单测：`node test/poses.test.mjs`

## 原生 APK

同一套代码可以用 Capacitor 打成独立 APK（不需要 DSH / Node 在手机上跑），模型直连、key 存本机、照片进相册。
构建方式（GitHub Actions 一键 / Linux 服务器 / Android Studio）、安装、常见问题全部在 **[README-APK.md](README-APK.md)**。

## 已知限制

- 姿势匹配是引导不是分类：只差一只手的姿势（插兜/站立/叉腰）分数接近，以虚线人和关节颜色为准。
- 地平线靠边缘能量 + 覆盖率，室内杂物多时可能误判，可按 `H` 关掉。
- 场景分类用的是 ImageNet 标签映射，不是专门的摄影场景分类器。
- 实时建议给的是"对的建议"（构图/曝光/姿势 mechanics），"有品味的建议"靠 👁 看一眼或 💡 灵感。
