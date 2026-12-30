#!/bin/sh
# Cross-repo drift guard for the LuCI menu fixture (issue #98).
#
# tests/fixtures/luci-app-wanguard.menu.json is a byte snapshot of
# luci-app-wanguard/usr/share/luci/menu.d/luci-app-wanguard.json from
# sers88/wanguard. The LuCI matrix runs against the snapshot, so a menu change
# on the wanguard side never turns this matrix red by itself. This script
# closes that gap: it fetches the menu file at a wanguard tag and compares it
# byte for byte with the fixture.
#
# usage: scripts/check-menu-fixture.sh [TAG]
#   TAG    a wanguard tag (vX.Y.Z); default = the pin in
#          tests/fixtures/luci-app-wanguard.menu.json.pin
#   TAG=latest resolves the highest vX.Y.Z tag of the wanguard repo.
# env:   WANGUARD_REPO (default sers88/wanguard)
# exit:  0 in sync, 1 drift, 2 usage/fetch error
set -eu

cd "$(dirname "$0")/.."
REPO=${WANGUARD_REPO:-sers88/wanguard}
FIXT=tests/fixtures/luci-app-wanguard.menu.json
PIN_FILE=$FIXT.pin
MENU_PATH=luci-app-wanguard/usr/share/luci/menu.d/luci-app-wanguard.json

pin=$(grep -v '^[[:space:]]*#' "$PIN_FILE" | head -n 1 | tr -d '[:space:]')
[ -n "$pin" ] || { echo "MENU-FIXTURE-ERROR: empty pin in $PIN_FILE" >&2; exit 2; }
tag=${1:-$pin}
if [ "$tag" = latest ]; then
	tag=$(git ls-remote --tags --refs "https://github.com/$REPO.git" 'v*' |
		sed 's|.*refs/tags/||' | grep -E '^v[0-9]+\.[0-9]+\.[0-9]+$' |
		sort -V | tail -n 1)
	[ -n "$tag" ] || { echo "MENU-FIXTURE-ERROR: no vX.Y.Z tags in $REPO" >&2; exit 2; }
fi

tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
curl -fsSL --retry 3 --retry-all-errors --connect-timeout 20 -o "$tmp" \
	"https://raw.githubusercontent.com/$REPO/$tag/$MENU_PATH" || {
	echo "MENU-FIXTURE-ERROR: cannot fetch $MENU_PATH at $REPO@$tag" >&2; exit 2; }

if cmp -s "$tmp" "$FIXT"; then
	echo "MENU-FIXTURE-OK: fixture == $REPO@$tag (pin $pin)"
	exit 0
fi
echo "MENU-FIXTURE-DRIFT: $FIXT differs from $REPO@$tag:$MENU_PATH (pin $pin)" >&2
diff -u "$FIXT" "$tmp" >&2 || :
cat >&2 <<EOF
The menu.d merge contract changed on the wanguard side. Before the next
release: re-copy the file byte-exact into $FIXT, update $PIN_FILE to $tag,
and run the LuCI matrix (CONTRIBUTING.md, "Cross-package contracts").
EOF
exit 1
