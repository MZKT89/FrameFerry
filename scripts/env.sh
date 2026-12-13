#!/bin/bash
root=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
cd "$root"
if [ -x "$root/.tools/cargo/bin/cargo" ]; then
  export CARGO_HOME="$root/.tools/cargo"
  export RUSTUP_HOME="$root/.tools/rustup"
  export PATH="$CARGO_HOME/bin:$PATH"
elif [ -d "$HOME/.cargo/bin" ]; then
  export PATH="$HOME/.cargo/bin:$PATH"
fi
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-6}"
export CARGO_INCREMENTAL=0
export CARGO_NET_RETRY=3
