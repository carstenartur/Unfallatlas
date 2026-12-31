#!/usr/bin/env bash
# Rebuild the published docx browser bundle using the supplier's source and npm lock.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/.." && pwd)
commit=72ff3427646e3a156a43aa589c6c22cc60ca8912
archive_sha=7d5383599570ddafafe9ebc9b71a07228e1d43d2a169d6c0fa8e63af2babef24
lock_sha=143de5a9b5c5205ba21863de5613e2263f2890e66a04e427e131e5b8e756db63
bundle_sha=76024f20a0ae5d0db562a9f3a19dc79d2ae8f942cae71967a89f2faa409ca513
check_hash() {
  printf '%s  %s\n' "$1" "$2" | sha256sum --check --status
}
if (( $# > 1 )); then
  echo "Usage: bash scripts/verify-docx-upstream.sh [local-source-archive]" >&2
  exit 2
fi
package_bundle="$repo_root/node_modules/docx/dist/index.iife.js"
check_hash "$bundle_sha" "$package_bundle" || { echo "Installed docx browser bundle differs from the recorded release." >&2; exit 1; }
build_dir=$(mktemp -d)
trap 'rm -rf -- "$build_dir"' EXIT
archive="$build_dir/source.tar.gz"
if (( $# == 1 )); then
  cp -- "$1" "$archive"
else
  curl --fail --location --silent --show-error "https://codeload.github.com/dolanmiu/docx/tar.gz/$commit" --output "$archive"
fi
check_hash "$archive_sha" "$archive" || { echo "docx source archive checksum mismatch." >&2; exit 1; }
tar -xzf "$archive" -C "$build_dir"
cd "$build_dir/docx-$commit"
check_hash "$lock_sha" package-lock.json || { echo "docx upstream npm lock checksum mismatch." >&2; exit 1; }
gzip -dc "$repo_root/vendor/docx-build/npm-lock.json.gz" | cmp - package-lock.json
node --version
npm --version
npm ci --no-audit --no-fund
npm run build
python3 "$repo_root/scripts/verify-docx-runtime-sources.py"
cmp dist/index.iife.js "$package_bundle"
sha256sum dist/index.iife.js
