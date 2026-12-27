<p align="center"><img src="src-tauri/icons/icon.png" width="88" alt=""></p>
<h1 align="center">帧渡 FrameFerry</h1>
<p align="center">在 Mac 上剪视频，加字幕，做横竖两版。</p>
<p align="center">本地剪辑 · 无需登录 · 导出无水印</p>
<p align="center">
  <a href="https://mzkt89.github.io/FrameFerry/"><strong>帧渡官网</strong></a> ·
  <a href="https://mzkt89.github.io/FrameFerry/#demo">60 秒操作演示</a> ·
  <a href="https://mzkt89.github.io/FrameFerry/#compare">横竖版对比</a>
</p>

帧渡是一款中文视频剪辑软件。把录屏、手机视频和配乐拖进同一条时间线，剪掉停顿，给重点画面加上特写，再导出 MP4。素材和工程都留在你的 Mac 上，断网也能剪。

**[下载 Mac 版 · v1.1.0 预发行版](https://github.com/MZKT89/FrameFerry/releases/download/v1.1.0/FrameFerry-1.1.0-macOS-arm64.zip)**　[本版更新](https://github.com/MZKT89/FrameFerry/releases/tag/v1.1.0) · [上一版 v1.0.0](https://github.com/MZKT89/FrameFerry/releases/tag/v1.0.0)

适用于搭载 Apple 芯片的 Mac，需要 macOS 13 或更高版本。此版本未通过 Apple 公证，系统可能拦截应用或媒体工具。遇到拦截时，请保留系统安全设置，参考下方的[本机构建说明](#在-mac-上运行)。

**v1.1.0 新增**　把预览画质调到「自动」，播放时会按负载调整画质，暂停后回到原片检查细节。拖动时间线时优先显示刚选中的位置。片头、字幕或转场只占一小段时，导出会尽量只合成这些片段。

## 剪第一条片子

打开帧渡，拖入一段视频。手边没有素材时，可以点 **载入示例素材** 试剪。

1. **选一段。** 点素材预览，按空格播放。在想保留的第一帧按 `I`，最后一帧按 `O`，按 `E` 把这段加到时间线。
2. **剪掉停顿。** 在停顿两端各按一次 `⌘ B`。选中中间那段，按 `⇧ Delete` 删除并合拢空隙。用左右方向键逐帧检查切点。
3. **加字幕和配乐。** 在「字幕」里导入 SRT，双击字幕改字。把音乐拖到音轨，拉出淡入淡出。
4. **保存和导出。** 按 `⌘ S` 保存可继续编辑的工程，按 `⌘ E` 输出可以分享的 MP4。

## 一份素材，两种画幅

横版剪好后，点监看窗口上方的画幅按钮，选 **9:16**，再选 **另存并打开副本**。在竖版里重新取景，把字幕移进安全区，原来的横版仍然保留。

- **演示录屏**　把讲解画面放到上层轨道，用关键帧放大鼠标操作的区域。
- **采访和口播**　看波形找停顿，分离原声，按段调整音量。
- **旅行短片**　用调色、变速和交叉溶解衔接镜头。播放吃力时可以生成代理，导出仍使用原片。

**换电脑继续剪？** `.fferry` 保存剪辑信息，不包含原始视频。建议把素材放进工程旁的子文件夹，移动时带上整个文件夹。

[查看完整使用指南](docs/USAGE.md) · [代理与工程恢复](docs/USAGE.md#预览恢复与排错)

## 在 Mac 上运行

当前支持 Apple Silicon Mac，系统最低为 macOS 13。桌面版可导出 SDR、H.264 视频和 AAC 双声道音频。浏览器版可预览和编辑，暂未提供 Windows 安装包。

完整解压下载的 ZIP，打开 `FrameFerry-Mac` 文件夹，将 `FrameFerry.app` 拖到「应用程序」。安装包已包含 FFmpeg 和 ffprobe。

<details>
<summary>从源码运行或构建 Mac 应用</summary>

准备 Node.js 22.12 或更高版本、Xcode 命令行工具、pkg-config，以及带 H.264 和 AAC 编码器的 FFmpeg 7 和 ffprobe。以下命令在仓库根目录执行。若尚未安装 Rust，第一条命令会把工具链装到项目内。

```sh
bash scripts/bootstrap-rust.sh
npm ci
npm run desktop
```

退出开发窗口后运行 `npm run package`，在 `src-tauri/target/release/bundle/macos/` 取得包含媒体工具的应用。首次打包需要下载并编译媒体工具。生成的应用仅作本机签名，未经 Apple 公证。

若只想在浏览器试用，运行 `npm run dev` 并打开终端显示的本地地址。

[第三方组件与素材来源](docs/DEPENDENCIES.md) · [依赖许可](docs/LICENSES.md)

</details>
