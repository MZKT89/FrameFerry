#!/bin/bash
# Build a self-contained local macOS app. No Developer ID, publishing or notary step.
set -euo pipefail
source "$(dirname "$0")/env.sh"
[[ $(uname -s) == Darwin ]] || { echo '请在 macOS 执行此打包脚本。' >&2; exit 1; }
unset APPLE_ID APPLE_PASSWORD APPLE_TEAM_ID APPLE_SIGNING_IDENTITY APPLE_CERTIFICATE APPLE_CERTIFICATE_PASSWORD APPLE_API_KEY APPLE_API_ISSUER APPLE_API_KEY_PATH
# Respect a separate target directory for clean builds and side-by-side tests.
export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/src-tauri/target}"
if [[ "$CARGO_TARGET_DIR" != /* ]]; then export CARGO_TARGET_DIR="$root/$CARGO_TARGET_DIR"; fi
bash scripts/build-media.sh
"$root/node_modules/.bin/tauri" build --bundles app -- --locked
bundle="$CARGO_TARGET_DIR/release/bundle/macos/FrameFerry.app"
resources="$bundle/Contents/Resources"
[[ -x "$bundle/Contents/MacOS/frameferry" && -f "$resources/fixtures/A.mp4" ]]
mkdir -p "$resources/bin" "$resources/licenses"
for name in ffmpeg ffprobe; do
  install -m 755 "$root/.tools/media-local/bin/$name" "$resources/bin/$name"
  codesign --force --sign - --timestamp=none "$resources/bin/$name"
done
cp "$root"/.tools/media-local/licenses/* "$resources/licenses/"
node scripts/licenses.mjs
cp "$root"/.build/license-notices/{LICENSES.md,NOTICES.txt} "$resources/licenses/"
cp "$root/docs/DEPENDENCIES.md" "$resources/licenses/"
cp "$root"/scripts/build-media.sh "$resources/licenses/"
cp "$root"/docs/USAGE.md "$resources/"
codesign --force --sign - --timestamp=none "$bundle"
codesign --verify --deep --strict "$bundle"
"$resources/bin/ffprobe" -v error -show_entries stream=codec_name -of csv=p=0 "$resources/fixtures/A.mp4"
echo "本地开发包已通过本机 ad hoc 签名检查。无公证。"
echo "$bundle"
