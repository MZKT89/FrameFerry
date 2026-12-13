#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."
if [[ -x .tools/cargo/bin/cargo ]] || command -v cargo >/dev/null 2>&1; then
  scripts/cargo.sh --version
  exit 0
fi
case "$(uname -sm)" in
  'Darwin arm64') host=aarch64-apple-darwin ;;
  'Darwin x86_64') host=x86_64-apple-darwin ;;
  'Linux x86_64') host=x86_64-unknown-linux-gnu ;;
  *) echo "请通过 https://rustup.rs 安装 minimal profile"; exit 1 ;;
esac
mkdir -p .tools/install
export CARGO_HOME="$PWD/.tools/cargo" RUSTUP_HOME="$PWD/.tools/rustup"
cd .tools/install
origin="https://static.rust-lang.org/rustup/dist/$host"
for file in rustup-init.sha256 rustup-init; do
  curl --proto '=https' --tlsv1.2 --retry 2 -fLsS "$origin/$file" -o "$file"
done
shasum -a 256 -c rustup-init.sha256
chmod +x rustup-init
./rustup-init -y --profile minimal --no-modify-path --default-toolchain stable
