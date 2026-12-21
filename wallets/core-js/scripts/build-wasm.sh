#!/bin/bash
# Builds nb_wasm.wasm from the node workspace (nb-wasm over nb-tx) and copies it next to this package.
set -euo pipefail
here="$(cd "$(dirname "$0")/.." && pwd)"
node="$here/../../node"
rustup target add wasm32-unknown-unknown >/dev/null
cargo build --locked --release --manifest-path "$node/Cargo.toml" -p nb-wasm --target wasm32-unknown-unknown
cp "$node/target/wasm32-unknown-unknown/release/nb_wasm.wasm" "$here/nb_wasm.wasm"
echo "nb_wasm.wasm: $(wc -c < "$here/nb_wasm.wasm") bytes"
