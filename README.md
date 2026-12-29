<p align="center"><img src="src-tauri/icons/icon.png" width="88" alt=""></p>
<h1 align="center">帧渡 FrameFerry</h1>
<p align="center">在 Mac 上剪掉口播停顿，离线生成字幕，导出横竖两版。</p>
<p align="center">
  <a href="https://github.com/MZKT89/FrameFerry/releases/download/v1.2.0/FrameFerry-1.2.0-macOS-arm64.zip"><strong>下载 Mac 版 · v1.2.0 预发行版</strong></a> ·
  <a href="https://mzkt89.github.io/FrameFerry/">官网</a> ·
  <a href="https://mzkt89.github.io/FrameFerry/#speech">新版操作演示</a> ·
  <a href="docs/USAGE.md">使用指南</a>
</p>

帧渡是一款中文视频剪辑软件。录完一段讲解，把视频拖进时间线，听一听哪些停顿值得留下。剪完可以直接识别原声，点字幕就能跳回那句话。素材、工程和语音识别都留在你的 Mac 上，无需登录，导出无水印。

[![播放实机演示，查看智能粗剪、字幕校对与成片](https://mzkt89.github.io/FrameFerry/media/speech-cover.jpg)](https://mzkt89.github.io/FrameFerry/#speech)

[看智能粗剪和自动字幕](https://mzkt89.github.io/FrameFerry/#speech) · [60 秒剪辑入门](https://mzkt89.github.io/FrameFerry/#demo) · [横竖成片对比](https://mzkt89.github.io/FrameFerry/#compare)

## 下载与安装

**[下载 v1.2.0 预发行版](https://github.com/MZKT89/FrameFerry/releases/download/v1.2.0/FrameFerry-1.2.0-macOS-arm64.zip)**　[本版更新](https://github.com/MZKT89/FrameFerry/releases/tag/v1.2.0) · [上一版 v1.1.0](https://github.com/MZKT89/FrameFerry/releases/tag/v1.1.0)

适用于 **Apple 芯片 Mac，macOS 13 或更高版本**。完整解压 ZIP，打开 `FrameFerry-Mac` 文件夹，将 `FrameFerry.app` 拖入「应用程序」。包内有 FFmpeg、ffprobe、语音识别引擎和约 547 MiB 的 Turbo Q5 多语言模型，首次识别也不用联网。

应用仅作本机签名，**尚未通过 Apple 公证**。macOS 可能拦截应用或内置工具。遇到拦截时请保留系统安全设置，可参考下方的[本机构建说明](#在-mac-上运行)。目前没有 Intel Mac 或 Windows 安装包。

## 试剪一段口播

1. **挑出要用的画面。** 拖入视频，点击素材预览，按空格播放。用 `I` 和 `O` 标出范围，按 `E` 追加到时间线。
2. **决定哪里留白。** 选中片段，点「智能粗剪」。用 ↑ ↓ 切换停顿，按 `P` 试听前后文，按 `K` 保留有用的停顿。点「应用粗剪」，核对影响后选择「移除并合拢」。`⌘ Z` 可以一次撤回。
3. **给剪好的声音加字幕。** 打开「字幕 → 自动字幕」，选人声轨或全部可听轨道，确认模型显示「Turbo Q5 · 内置」，点「开始识别」。在草稿里点时间码核对原声，尤其留意人名、地名和数字。选好样式后生成独立字幕轨。
4. **保存和交片。** 按 `⌘ S` 保存工程，按 `⌘ E` 导出带字幕的 MP4。想单独交字幕，可以另存 SRT。要继续编辑样式，请保留工程。

没有口播素材也可以点「载入示例素材」，试试分割、转场和画中画。长片播放吃力时，可切到「自动」预览画质或生成代理，导出仍使用原片。

## 一份素材，两种画幅

横版剪好后，点监看上方的画幅按钮，选 **9:16**，再选 **另存并打开副本**。在竖版里重新取景，给字幕套用「竖屏口播」样式并适配安全区，原来的横版仍然保留。

**换电脑继续剪？** `.fferry` 保存剪辑信息，原始视频仍在原处。建议把素材放进工程旁的子文件夹，移动时带上整个文件夹。已经写入时间线的字幕可以直接修改和导出，无需再加载模型。

[字幕校对和批量调时](docs/USAGE.md#字幕校对与调时) · [代理与工程恢复](docs/USAGE.md#预览恢复与排错) · [从终端导出](docs/USAGE.md#从终端导出已保存的工程)

## 在 Mac 上运行

桌面版支持本地语音识别和 SDR、H.264 视频与 AAC 双声道音频导出。浏览器版可预览和编辑，支持手动字幕与 SRT。

<details>
<summary>从源码构建</summary>

准备 Node.js 22.12 或更高版本、Xcode 命令行工具、pkg-config，以及带 H.264 和 AAC 编码器的 FFmpeg 7 和 ffprobe。在仓库根目录执行以下命令。已有 Rust 工具链时可跳过第一行。

```sh
bash scripts/bootstrap-rust.sh
npm ci
npm run speech:build
npm run desktop
```

运行 `npm run package` 生成含媒体工具和语音引擎的应用，位于 `src-tauri/target/release/bundle/macos/`。源码仓库不含模型权重。从源码运行时可以在「自动字幕」里选取[支持的本地模型](docs/DEPENDENCIES.md#本地语音识别)。要构建与预发行包相同的离线版，使用已下载的 Turbo Q5 文件。

```sh
FRAMEFERRY_BUNDLE_SPEECH_MODEL="/绝对路径/ggml-large-v3-turbo-q5_0.bin" npm run package
```

首次打包会下载并编译媒体工具，脚本会核对指定模型的大小与摘要。生成的应用仅作本机签名。只想在浏览器预览时，安装前端依赖后运行 `npm run dev`。

[第三方组件与素材来源](docs/DEPENDENCIES.md) · [依赖许可](docs/LICENSES.md)

</details>
