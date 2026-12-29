#!/bin/bash
# Reproducible local speech worker. No model downloads and no system install.
set -euo pipefail
cd "$(dirname "$0")/.."
cache="$PWD/.tools/speech-src"
prefix="$PWD/.tools/speech-local"
version=1.9.6
sha=7ab15dc88022d2425ad94dcffd8abbf1b6d7018089b4e48d6b40780738e0b445
platform=$(uname -s)
mkdir -p "$cache" "$prefix/bin" "$prefix/licenses" .build
stamp="$version $platform $(uname -m) $(shasum -a 256 "$0" | cut -d' ' -f1)"
binary="$prefix/bin/whisper-cli"
if [[ -f "$prefix/.complete" && $(cat "$prefix/.complete") == "$stamp" &&
      -x "$binary" && -f "$prefix/licenses/whisper.cpp.txt" ]] &&
   (cd "$prefix" && shasum -a 256 -c CHECKSUMS); then
  echo "本地语音引擎已就绪。"
  exit 0
fi

work=$(mktemp -d "$PWD/.build/speech.XXXXXXXX")
trap 'rm -rf -- "$work"' EXIT
get_verified() {
  local dest="$cache/$1" url="$2" hash="$3"
  if [[ ! -f "$dest" ]]; then
    curl -qfsSL --proto '=https' --proto-redir '=https' --tlsv1.2 --connect-timeout 15 \
      --retry 2 --max-time 1200 "$url" -o "$work/$1"
    printf '%s  %s\n' "$hash" "$work/$1" | shasum -a 256 -c -
    mv -n "$work/$1" "$dest"
  fi
  printf '%s  %s\n' "$hash" "$dest" | shasum -a 256 -c -
}

get_verified "whisper-$version.tar.gz" "https://codeload.github.com/ggml-org/whisper.cpp/tar.gz/refs/tags/v$version" "$sha"
mkdir "$work/upstream"
tar -xzf "$cache/whisper-$version.tar.gz" -C "$work/upstream" --strip-components=1
metal=OFF
if [[ "$platform" == Darwin ]]; then
  export MACOSX_DEPLOYMENT_TARGET=13.0
  metal=ON
  if ! command -v cmake >/dev/null; then
    get_verified "cmake-3.31.6.whl" \
      'https://files.pythonhosted.org/packages/7f/09/516b0d709672bc430eb13278f0316acd34869269447744f5d136daeef689/cmake-3.31.6-py3-none-macosx_10_10_universal2.whl' \
      da9d4fd9abd571fd016ddb27da0428b10277010b23bb21e3678f8b9e96e1686e
    unzip -q "$cache/cmake-3.31.6.whl" -d "$work/kit"
    export PATH="$work/kit/cmake/data/bin:$PATH"
  fi
fi
cmake -S "$work/upstream" -B "$work/build" -DCMAKE_BUILD_TYPE=Release \
  -DBUILD_SHARED_LIBS=OFF -DWHISPER_BUILD_TESTS=OFF -DWHISPER_BUILD_EXAMPLES=ON \
  -DWHISPER_BUILD_SERVER=OFF -DGGML_METAL="$metal" -DGGML_METAL_EMBED_LIBRARY=ON \
  -DGGML_NATIVE=OFF -DGGML_BLAS=OFF -DGGML_ACCELERATE="$metal" -DGGML_OPENMP=OFF -DGGML_CCACHE=OFF
cmake --build "$work/build" --config Release --target whisper-cli -j "${FRAMEFERRY_MEDIA_JOBS:-4}"
tool="$work/build/bin/whisper-cli"
"$tool" --help >"$work/help" 2>&1
grep -q -- '--output-json-full' "$work/help"
if [[ "$platform" == Darwin ]] && otool -L "$tool" | tail -n +2 | grep -Ev '^[[:space:]]+(/System/Library/|/usr/lib/)'; then
  echo '语音引擎依赖外部动态库。' >&2
  exit 1
fi
install -m 755 "$tool" "$binary"
install -m 644 "$work/upstream/LICENSE" "$prefix/licenses/whisper.cpp.txt"
(cd "$prefix" && shasum -a 256 bin/whisper-cli licenses/whisper.cpp.txt >CHECKSUMS)
printf '%s\n' "$stamp" >"$prefix/.complete"
