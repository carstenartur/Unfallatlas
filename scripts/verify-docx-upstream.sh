#!/usr/bin/env bash
# Rebuild the published docx browser bundle using the supplier's source and npm lock.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/.." && pwd)
commit=c693e08796d3397afded84938d521a1bc5f7bc52
archive_sha=33f067e66107c38e9a4519ff0436d1019ce2d6104ffd2beceb036303eaef90f1
lock_sha=262c681160112a123ce5740d4c89c8d50e2be0b9505032c9ebb91f827b75d0ee
bundle_sha=fb8c322a8823905718e832af476234396206b1d32b1b12c8ce72824eda754c9f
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
