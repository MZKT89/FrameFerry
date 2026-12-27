# 帧渡依赖与素材来源

## 来源与锁定

- [npm 官方仓库](https://registry.npmjs.org/) 提供前端和本地构建依赖。直接依赖固定版本，完整性校验值见 package-lock.json。使用 npm ci。
- Rust 由 [rustup](https://rustup.rs/) 的 minimal 配置安装。项目脚本将安装器、工具链、注册表和缓存放在 .tools 下。Cargo.lock 固定 [crates.io](https://crates.io/) 来源、版本和校验值。构建用 cargo --locked。
- [逐包清单](LICENSES.md) 由 node scripts/licenses.mjs --manifest 生成，列出 npm 锁定项和本机 Rust 解析树。npm 清单包括其他平台的可选依赖。只统计名称和版本不同的包。node scripts/licenses.mjs 在 .build/license-notices 中按本机安装结果生成清单和 NOTICES.txt，合并相同的许可证正文并保留包名。一些包只在源码或元数据里声明许可，没有放在包根目录的独立许可文本。
- 以下记录供本地开发、测试和使用。没有外部发布或商业分发许可审计。

## 直接依赖

| 组件 | 版本 | 许可与用途 |
|---|---|---|
| React、React DOM | 19.3.1 | MIT，编辑器界面 |
| TypeScript、Vite | 5.9.3、7.3.8 | Apache-2.0、MIT，类型检查与前端构建 |
| Tauri API、CLI | 2.13.0 | MIT 或 Apache-2.0，桌面桥接与打包 |
| Tauri plugin-dialog 前端 | 2.9.0 | MIT 或 Apache-2.0，本地选择和确认 |
| Tauri、tauri-build、tauri-plugin-dialog | 见 Cargo.lock 与逐包清单 | Rust 宿主与系统对话框 |
| Tokio | 1.54.2 | MIT，在 Tauri 多线程运行时内借用合成画面并向编码器写入 |
| serde、serde_json、sha2、uuid、base64、fs2、same-file | 见 Cargo.lock 与逐包清单 | 数据校验与保存、指纹、任务标识、传输、磁盘检查与硬链接识别 |
| Immer、Zod | 10.2.0、4.6.7 | MIT，事务历史和工程结构 |
| MP4Box.js | 2.6.0 | BSD-3-Clause，压缩视频索引 |
| Lucide React | 0.562.0 | [Lucide 许可](https://lucide.dev/license)，包含 Feather 的 MIT 来源说明和 ISC 许可 |
| Vitest | 3.2.6 | MIT，单元测试 |
| Prettier | 3.10.2 | MIT，仅用于本地源码格式检查和整理 |

## 媒体可执行文件

Mac 包中单独携带本地编译的 ffmpeg 和 ffprobe，Rust 通过子进程、标准管道和本地文件调用。媒体工具不链接 Homebrew 的第三方动态库。关闭网络协议，输入另有限定的本地协议和容器白名单。

| 上游代码 | 锁定来源 | SHA-256 |
|---|---|---|
| FFmpeg 7.1.6 | [发行源包](https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz) · [分离签名](https://ffmpeg.org/releases/ffmpeg-7.1.6.tar.xz.asc) | d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f |
| x264 b35605ace3ddf7c1a5d67a2eb553f034aef41d55 | [VideoLAN 仓库快照](https://code.videolan.org/videolan/x264/-/archive/b35605ace3ddf7c1a5d67a2eb553f034aef41d55/x264-b35605ace3ddf7c1a5d67a2eb553f034aef41d55.tar.gz) | cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9 |

对本次使用的 FFmpeg 源包，已按 [上游 PGP 校验说明](https://ffmpeg.org/download.html) 确认发布密钥指纹 FCF986EA15E6E293A5644F10B4322F04D67658D8，并用隔离密钥环运行 gpgv 验证发行签名。可重复构建脚本通过 SHA-256 检查两个下载。脚本不修改源码，开启 GPL 和静态 libx264，启用 VideoToolbox、AudioToolbox。具体编译参数、上游 GPL 文本和 FFmpeg 许可说明位于应用 Contents/Resources/licenses。源包保留在 .tools/media-src 内。

## 本地内容

帧渡标识、界面排版、文字模板、着色程序、工程格式和测试代码均为项目内实现。图标调用 Lucide 或来自项目 SVG。样片 A、B、短音、字幕均为合成测试输入。字体由操作系统提供，没有将系统字体文件、用户素材、云端资源或其他剪辑软件的私有模板打包。
