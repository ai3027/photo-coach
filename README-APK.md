# 取景教练 · 原生 APK（Capacitor）

同一套 Web 代码（`public/`）包进 Android WebView，**零重写**。和浏览器版的区别：

| | 浏览器版（Node 后端） | APK |
|---|---|---|
| 模型调用 | 经 `server.js` 代理 | App 内直连 OpenAI 兼容接口（CapacitorHttp 原生网络栈，无 CORS 问题） |
| API Key | 存服务端 `config.json` | 存手机本机（设置面板里填，localStorage） |
| 依赖 | 手机上要跑着 DSH + Node | 无，独立运行 |
| 拍照保存 | 浏览器下载目录 | 系统相册 `Pictures/PhotoCoach`（`PhotoSaverPlugin`） |
| 启动 | 要连服务端 | 本地资源秒开 |

技术栈：Capacitor 9 · AGP 9.4 · Gradle 9.8 · compileSdk 37 · minSdk 26（Android 8.0+）· JDK 21。

## 方式一：GitHub Actions（推荐，什么都不用装）

1. 把这个目录推到一个 GitHub 仓库（见文末"推送"）。
2. 推送后 Actions 自动跑 **Build APK**；也可以在 Actions 页手动点 **Run workflow**。
3. 跑完在该次运行的 **Artifacts** 里下载 `photo-coach-apk`，解压得到 `photo-coach-debug.apk`。

工作流文件：`.github/workflows/build-apk.yml`，流程就是 `npm ci → npx cap sync android → ./gradlew assembleDebug`。

## 方式二：Linux 服务器命令行（比如服务端的 DSH / 任意 Ubuntu）

```bash
# 1. JDK 21
sudo apt-get update && sudo apt-get install -y openjdk-21-jdk-headless unzip
# 2. Android SDK 命令行工具（版本号按官网最新改）
cd /opt && sudo curl -o cmdtools.zip https://dl.google.com/android/repository/commandlinetools-linux-11076708_latest.zip
sudo mkdir -p android-sdk/cmdline-tools && sudo unzip -q cmdtools.zip -d android-sdk/cmdline-tools && sudo mv android-sdk/cmdline-tools/cmdline-tools android-sdk/cmdline-tools/latest
export ANDROID_HOME=/opt/android-sdk ANDROID_SDK_ROOT=/opt/android-sdk PATH=$PATH:$ANDROID_HOME/cmdline-tools/latest/bin:$ANDROID_HOME/platform-tools
yes | sdkmanager --licenses
sdkmanager "platform-tools" "platforms;android-37" "build-tools;37.0.0"
# 3. 构建
cd photo-coach
npm ci && npx cap sync android
cd android && chmod +x gradlew && ./gradlew assembleDebug --no-daemon
# 产物：android/app/build/outputs/apk/debug/app-debug.apk
```

内存建议 ≥ 4GB（Gradle + AGP）；首次会下载约 500MB 依赖。

## 方式三：Windows / macOS 本机

装 Android Studio（自带 SDK 和 JDK），然后：

```bash
npm ci && npx cap sync android
npm run open        # 等于 cap open android，用 Android Studio 打开 android/
```

在 Android Studio 里 **Build → Build App Bundle(s) / APK(s) → Build APK(s)**。

## 安装到手机

把 APK 传到手机（微信文件传输助手 / 数据线 / `adb install app-debug.apk`），点安装，允许"安装未知来源应用"。debug 包用的是调试签名，自用没问题；要上架或发给别人长期用，见下面"正式签名"。

## 首次使用

1. 第一次打开会弹**相机权限**，必须允许——取景器就是相机。
2. 首次加载要编译 13.8MB 的 WASM，3–20 秒（取决于手机），之后有缓存。
3. 点右侧 **⚙️** 配置模型：Base URL 填 OpenAI 兼容接口地址（如 `http://192.168.1.10:8080/v1`）；本地 llama.cpp / vLLM 勾「本地部署模型」不用填 Key，云端填 API Key；模型名按服务填，llama.cpp 单模型可留空 → **测试连接** → **保存**。三个都打 ✓ 才算通（第三个是识图测试，模型要答对随机纯色图的颜色）。
4. 快门上方的倍率按钮 / 双指捏合是变焦。预览流按 4:3、1920×1440 请求，和原生相机默认画幅一致（16:9 只是 4:3 的居中裁切，视野窄一截）；右侧 **▭**（或按 A）切换「整幅 4:3，上下留黑边」和「全屏铺满、裁两侧」，拍下的就是取景框里看到的那块。手机把广角和长焦列成两个摄像头时，放大到 **2x 及以上会自动切到长焦镜头**（状态栏显示「长焦」），缩回 1.2x 以下自动切回广角；右侧 🔭 在手机暴露多个摄像头时出现，用于手动循环切换。

## 常见问题

- **卡在"加载姿态模型"**：Android System WebView 太旧。去应用商店更新 **Android System WebView** 和 **Chrome**，MediaPipe 的 WASM 需要 SIMD 支持（WebView 91+）。
- **黑屏但没报错**：某机型 GPU 不可用，App 会在 25 秒后自动切 CPU，再等一下即可。
- **没有倍率按钮 / 只有一档**：手机没向 WebView 开放 `zoom` 能力，App 自动退回数字变焦。
- **只认出 2 个摄像头 / 没切到长焦**：小米等机型只向 WebView 开放一个"后置"逻辑摄像头，三颗物理镜头由系统在硬件变焦内部自动切换，网页拿不到独立的长焦；此时放大到 3x 左右系统会自己换镜头。
- **放大后画面糊**：状态栏带「数字」字样说明是数字变焦（纯裁切放大，没有长焦镜头可用）；能走硬件变焦或自动切到长焦时会清楚很多。只有一颗摄像头的手机，放大后糊是物理限制。
- **拍照没保存**：Android 9 及以下要在权限弹窗里同时允许存储；Android 10+ 直接进相册。
- **报 401**：key 不对或过期；报 400 且提示 `thinking`/`response_format`：代码会自动降级重试，若仍失败，把设置面板里"思考"关掉再试。
- **请求超时**：本地模型慢，把设置里的「超时时间」调大（5–600 秒）。

## 修改代码后的流程

改 `public/` 下任何文件 → `npx cap sync android` → 重新打包。Android 原生代码（权限、插件）在 `android/app/src/main/java/app/photocoach/app/`。

## 正式签名（可选）

```bash
keytool -genkeypair -v -keystore release.keystore -alias photo-coach -keyalg RSA -keysize 2048 -validity 10000
```

在 `android/app/build.gradle` 的 `android {}` 里加：

```groovy
signingConfigs {
    release {
        storeFile file('../../release.keystore')   // 路径按实际位置
        storePassword System.getenv("KEYSTORE_PASSWORD")
        keyAlias System.getenv("KEY_ALIAS")
        keyPassword System.getenv("KEY_PASSWORD")
    }
}
buildTypes {
    release {
        minifyEnabled true
        proguardFiles getDefaultProguardFile('proguard-android-optimize.txt'), 'proguard-rules.pro'
        signingConfig signingConfigs.release
    }
}
```

再把工作流末尾注释掉的 release 步骤打开，并在仓库 **Settings → Secrets** 放 `KEYSTORE_BASE64`（`base64 -w0 release.keystore`）、`KEYSTORE_PASSWORD`、`KEY_ALIAS`、`KEY_PASSWORD`。

## 推送到 GitHub

```bash
cd photo-coach
git init && git add -A && git commit -m "Photo Coach: web + Capacitor Android"
git branch -M main
git remote add origin git@github.com:<你的用户名>/photo-coach.git
git push -u origin main
```

仓库里不含 `config.json`、`node_modules/` 和同步生成的 `android/app/src/main/assets/public/`（构建时由 `cap sync` 重新生成）。`public/vendor/` 的 51MB 模型文件会进仓库——单个文件都小于 50MB，符合 GitHub 限制。
