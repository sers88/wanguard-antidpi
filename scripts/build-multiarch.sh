#!/bin/sh
# scripts/build-multiarch.sh - build the core package for every NON-x86_64
# arch of apk/arch.map into out/multiarch/<arch>/ (issue #143).
#
# Usage: build-multiarch.sh <apk.static> <version>
#
# The x86_64 core and the single noarch LuCI package stay at the top of out/
# (built by the regular apk/build.sh call), so the x86_64 test matrix and
# scripts/dev-test.sh keep reading out/*.apk unchanged. Run after
# scripts/fetch-upstream.sh.
set -eu
cd "$(dirname "$0")/.."

APK="${1:?usage: build-multiarch.sh <apk.static> <version>}"
VER="${2:?missing version}"

rm -rf out/multiarch
for arch in $(grep -v '^[[:space:]]*#' apk/arch.map | awk 'NF == 2 && $1 != "x86_64" { print $1 }'); do
	WANGUARD_ANTIDPI_BUILD=core sh apk/build.sh "$PWD" "$APK" "$VER" "out/multiarch/$arch" "$arch" >/dev/null
	echo "built out/multiarch/$arch/wanguard-antidpi-$VER.apk"
done
