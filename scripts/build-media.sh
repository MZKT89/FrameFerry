#!/bin/bash
# Build the macOS media tools from pinned upstream sources in this checkout.
set -euo pipefail
cd "$(dirname "$0")/.."
root="$PWD"
[[ $(uname -s) == Darwin ]] || { echo '本脚本用于 macOS 本机打包，其他平台开发可在 PATH 中提供 FFmpeg 和 ffprobe。' >&2; exit 1; }
version=7.1.6
revision=b35605ace3ddf7c1a5d67a2eb553f034aef41d55
ff_sha=d1406dea139dba8b99409d78222272fe25fe30cc5dad7e11c70874f45e4ed17f
x_sha=cd71a7515b0e9a012e1ac9b1f8415bebcaf6fc97d4db32286642ac4c0fbe24f9
source_dir="$root/.tools/media-src"
build_dir="$root/.build/media"
prefix="$root/.tools/media-local"
mkdir -p "$source_dir" "$build_dir" "$prefix"
jobs="${FRAMEFERRY_MEDIA_JOBS:-4}"
export MACOSX_DEPLOYMENT_TARGET=13.0
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"
export PKG_CONFIG_LIBDIR="$prefix/lib/pkgconfig"

verify_tools() {
  for name in ffmpeg ffprobe; do
    local binary="$prefix/bin/$name"
    [[ -x "$binary" ]] || return 1
    "$binary" -version | head -n 1
    local other
    other=$(otool -L "$binary" | tail -n +2 | grep -Ev '^[[:space:]]+(/System/Library/|/usr/lib/)' || true)
    if [[ -n "$other" ]]; then
      echo "$name 存在额外动态库依赖" >&2
      echo "$other" >&2
      return 1
    fi
  done
  local encoders
  encoders=$("$prefix/bin/ffmpeg" -hide_banner -encoders)
  for encoder in libx264 h264_videotoolbox aac png rawvideo; do
    [[ "$encoders" == *" $encoder "* ]] || { echo "缺少编码器 $encoder" >&2; return 1; }
  done
}
stamp="$version $revision $(uname -m) $MACOSX_DEPLOYMENT_TARGET $(shasum -a 256 "$0" | cut -d' ' -f1)"
if [[ -f "$prefix/.complete" ]] && [[ "$(cat "$prefix/.complete")" == "$stamp" ]] && verify_tools; then
  echo '本地媒体工具已就绪。'
  exit 0
fi

fetch() {
  local url="$1" file="$source_dir/$2" sha="$3"
  if [[ ! -f "$file" ]]; then
    local part
    part=$(mktemp "$source_dir/download.XXXXXXXX")
    if ! curl -qfsSL --retry 3 --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 15 --max-time 3600 "$url" -o "$part"; then
      rm -f "$part"
      return 1
    fi
    if [[ "$(shasum -a 256 "$part" | cut -d' ' -f1)" != "$sha" ]]; then
      rm -f "$part"
      echo "下载校验未通过 $2" >&2
      return 1
    fi
    mv -n "$part" "$file"
  fi
  printf '%s  %s\n' "$sha" "$file" | shasum -a 256 -c -
}

command -v pkg-config >/dev/null || { echo '构建媒体工具需要 pkg-config。' >&2; exit 1; }
fetch "https://code.videolan.org/videolan/x264/-/archive/$revision/x264-$revision.tar.gz" "x264-$revision.tar.gz" "$x_sha"
fetch "https://ffmpeg.org/releases/ffmpeg-$version.tar.xz" "ffmpeg-$version.tar.xz" "$ff_sha"
work=$(mktemp -d "$build_dir/build.XXXXXXXX")
echo "在项目的 .build/media 构建 x264 和 FFmpeg"
mkdir -p "$work/x264" "$work/ffmpeg" "$prefix/licenses"
tar -xf "$source_dir/x264-$revision.tar.gz" -C "$work/x264" --strip-components=1
tar -xf "$source_dir/ffmpeg-$version.tar.xz" -C "$work/ffmpeg" --strip-components=1
(
  cd "$work/x264"
  ./configure --prefix="$prefix" --disable-cli --disable-opencl --enable-static --enable-pic
  make -j"$jobs"
  make install
  cp COPYING "$prefix/licenses/x264-COPYING.txt"
)
(
  cd "$work/ffmpeg"
  ./configure --prefix="$prefix" --pkg-config-flags=--static \
    --disable-shared --enable-static --disable-debug --disable-doc --disable-ffplay \
    --disable-network --disable-avdevice --disable-autodetect \
    --enable-gpl --enable-libx264 --enable-videotoolbox --enable-audiotoolbox \
    --enable-zlib --enable-pthreads --enable-iconv \
    --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib"
  # With --disable-autodetect, macOS still needs the system libiconv at link time.
  make -j"$jobs" EXTRALIBS=-liconv ffmpeg ffprobe
  make EXTRALIBS=-liconv install-progs
  cp COPYING.GPLv2 "$prefix/licenses/FFmpeg-COPYING.GPLv2.txt"
  cp LICENSE.md "$prefix/licenses/FFmpeg-LICENSE.md"
)
verify_tools
printf '%s\n' "$stamp" >"$prefix/.complete"
# Only remove our unique successful build directory. A failed build keeps logs.
if [[ "$work" == "$build_dir"/build.???????? && ! -L "$work" ]]; then rm -rf "$work"; fi
