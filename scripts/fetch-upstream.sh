#!/bin/sh
# scripts/fetch-upstream.sh - fetch the pinned upstream engine payload for
# packaging (issue #57). HOST-side script: dev stand runs it under Git Bash,
# CI runs it on the ubuntu runner; it never runs inside the OpenWrt container.
#
# Downloads the zapret2 release artifact, verifies the tarball pin (sha256
# computed from the release artifact) and EVERY binary pin of
# scripts/upstream-nfqws2.sha256 (copied from the upstream sha256sum.txt),
# then extracts ONLY the packaged members into out/upstream/:
#
#   bin/<dir>/nfqws2        binaries/<dir>/nfqws2 for every directory named
#                           in apk/arch.map (static engines, issue #143)
#   nfqws2                  copy of bin/linux-x86_64/nfqws2 (the historical
#                           x86_64 path the default build and tests consume)
#   zapret-lib.lua.gz       lua/                          (required)
#   zapret-antidpi.lua.gz   lua/                          (required)
#
# Everything else in the artifact (install_easy.sh, upstream init.d/openwrt,
# its nft mechanics, blockcheck, ip2net/mdig) is intentionally NOT packaged:
# the add-on owns the lifecycle; upstream's installer is not used.
# zapret-auto.lua.gz is deferred until the autohostlist decision.
#
# Local fast path: if every out/upstream/bin/<dir>/nfqws2 already matches its
# pin, the download is skipped (CI always downloads fresh).
set -eu
cd "$(dirname "$0")/.."

# Default pins; override via environment for local experiments only.
# ZAPRET2_VERSION_DEFAULT is the machine-readable pin: the CI tag guard and
# the container smoke read it to assert the shipped engine matches.
ZAPRET2_VERSION_DEFAULT=1.0.9
ZAPRET2_VERSION="${ZAPRET2_VERSION:-$ZAPRET2_VERSION_DEFAULT}"
ZAPRET2_TARBALL_SHA256="${ZAPRET2_TARBALL_SHA256:-7a4e11eba9ba0927581db591b5055e56bbca8376f43e7bd2b6a9fa696b753be0}"
URL="https://github.com/bol-van/zapret2/releases/download/v$ZAPRET2_VERSION/zapret2-v$ZAPRET2_VERSION-openwrt-embedded.tar.gz"
PINS=scripts/upstream-nfqws2.sha256
ARCHMAP=apk/arch.map

# the binaries/ directories the arch map needs (unique, map order)
dirs=$(grep -v '^[[:space:]]*#' "$ARCHMAP" | awk 'NF == 2 && !seen[$2]++ { print $2 }')
[ -n "$dirs" ] || { echo "ERROR: no arch entries in $ARCHMAP" >&2; exit 1; }
for d in $dirs; do
	grep -q "  binaries/$d/nfqws2\$" "$PINS" || {
		echo "ERROR: $PINS has no pin for binaries/$d/nfqws2 (needed by $ARCHMAP)" >&2
		exit 1
	}
done

# pin lines of the needed directories, rewritten to the out/upstream/bin layout
pins_for() { # pins_for <root> -> sha256sum -c input for <root>/<dir>/nfqws2
	for d in $dirs; do
		grep "  binaries/$d/nfqws2\$" "$PINS" | sed "s|  binaries/|  $1/|"
	done
}

if [ -f out/upstream/nfqws2 ] && [ -d out/upstream/bin ]; then
	if pins_for out/upstream/bin | sha256sum -c - >/dev/null 2>&1 &&
		cmp -s out/upstream/nfqws2 out/upstream/bin/linux-x86_64/nfqws2; then
		echo "== upstream payload already pinned ($ZAPRET2_VERSION): out/upstream/bin/*/nfqws2"
		exit 0
	fi
fi
if [ -e out/upstream ]; then
	echo "== out/upstream present but stale or incomplete, re-fetching" >&2
	rm -rf out/upstream
fi

mkdir -p out/upstream/bin out/upstream.unpack
trap 'rm -rf out/upstream.unpack' EXIT
tarball="out/zapret2-v$ZAPRET2_VERSION-openwrt-embedded.tar.gz"

if [ -f "$tarball" ] && printf '%s  %s\n' "$ZAPRET2_TARBALL_SHA256" "$tarball" | sha256sum -c - >/dev/null 2>&1; then
	echo "== tarball cached: $tarball"
else
	echo "== downloading zapret2 v$ZAPRET2_VERSION (openwrt-embedded artifact)"
	curl -fsSL --retry 3 --retry-all-errors --connect-timeout 20 -o "$tarball" "$URL"
fi

printf '%s  %s\n' "$ZAPRET2_TARBALL_SHA256" "$tarball" | sha256sum -c -

echo "== extracting packaged members"
base="zapret2-v$ZAPRET2_VERSION"
members="$base/lua/zapret-lib.lua.gz $base/lua/zapret-antidpi.lua.gz"
for d in $dirs; do
	members="$members $base/binaries/$d/nfqws2"
done
# shellcheck disable=SC2086 # word splitting of the member list is intended
tar -xzf "$tarball" -C out/upstream.unpack $members
for d in $dirs; do
	mkdir -p "out/upstream/bin/$d"
	mv "out/upstream.unpack/$base/binaries/$d/nfqws2" "out/upstream/bin/$d/nfqws2"
	chmod 755 "out/upstream/bin/$d/nfqws2"
done
mv "out/upstream.unpack/$base/lua/zapret-lib.lua.gz" out/upstream/zapret-lib.lua.gz
mv "out/upstream.unpack/$base/lua/zapret-antidpi.lua.gz" out/upstream/zapret-antidpi.lua.gz

echo "== verifying the binary pins ($PINS)"
pins_for out/upstream/bin | sha256sum -c -
cp out/upstream/bin/linux-x86_64/nfqws2 out/upstream/nfqws2
chmod 755 out/upstream/nfqws2
echo "== upstream payload ready: out/upstream/"
