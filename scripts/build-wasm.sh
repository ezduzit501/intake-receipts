#!/usr/bin/env bash
# Rebuilds both committed wasm files and rewrites artifacts/SHA256SUMS.
#   artifacts/intake_sla.wasm        soroban-sdk 30.1.0 (Protocol 30)
#   artifacts/intake_sla.sdk27.wasm  same source, soroban-sdk 27.0.6 (Protocol 27 to 29)
# Needs: stellar-cli 30.1.0 (cargo install --locked stellar-cli@30.1.0 --no-default-features)
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TARGET="${CARGO_TARGET_DIR:-$ROOT/target}"

cd "$ROOT"
stellar contract build --package intake-sla
cp "$TARGET/wasm32v1-none/release/intake_sla.wasm" artifacts/intake_sla.wasm

TMP="$(mktemp -d)"
trap 'rm -rf "$TMP"' EXIT
mkdir -p "$TMP/contracts"
cp -r contracts/intake-sla "$TMP/contracts/"
sed 's/soroban-sdk = "30.1.0"/soroban-sdk = "=27.0.6"/' Cargo.toml > "$TMP/Cargo.toml"
(cd "$TMP" && CARGO_TARGET_DIR="$TMP/target" stellar contract build --package intake-sla)
cp "$TMP/target/wasm32v1-none/release/intake_sla.wasm" artifacts/intake_sla.sdk27.wasm

sha256sum artifacts/intake_sla.wasm artifacts/intake_sla.sdk27.wasm > artifacts/SHA256SUMS
cat artifacts/SHA256SUMS
