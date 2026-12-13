#!/bin/bash
set -euo pipefail
source "$(dirname "$0")/env.sh"
exec "$root/node_modules/.bin/tauri" "$@"
