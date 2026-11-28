#!/usr/bin/env bash
# Rebuild the published docx browser bundle using the supplier's source and npm lock.
set -euo pipefail
repo_root=$(cd "$(dirname "$0")/.." && pwd)
commit=8fed97ef529a6e467fc23cf07d41c07f15823df7
archive_sha=fdec609da233ac73dd2117295773e94aac45e870c5c6d50e12ab37723c9ee10e
lock_sha=c294e545661f1a5739767a411995768ff5df42735e46bc844b09eabe8b953e33
bundle_sha=1280b200b7384c883a64e524ec9281c09e92d3e0016d459d1f58a2c30b62ec0a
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
