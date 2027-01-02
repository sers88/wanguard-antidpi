#!/bin/sh
. "$(dirname "$0")/lib-apk.sh"
# tests/test-luci.sh - luci-app-wanguard-antidpi menu + ACL matrix (issue #78).
#
# ONE script for the local dev stand (scripts/dev-test.sh step 9) and CI
# (feed.yml luci-test job): mount /out (ro) with the built *.apk and /tests
# (ro) with this script + the harness + the fixture, then:
#
#   [1] install core + luci packages (the luci-base dependency resolves from
#       the image feeds - the only matrix step that needs the network)
#   [2] dispatcher fidelity guard: the harness replicates the installed
#       dispatcher's merge/ACL logic verbatim, the pinned lines must exist
#   [3] golden guards: parent node vs the luci-app-wanguard fixture,
#       child node completeness (per-field merge protection, #75)
#   [4] sort-order probes: the #75 A_fixed/A_default lessons, executable
#   [5] tree scenarios: merged / standalone / read-only / ACL-negative
#   [6] byte-identical-parent proof: a parent carrying the luci-app-wanguard
#       ACL group is HIDDEN in standalone mode (dispatcher apply_tree_acls)
#       - which is why the shipped parent carries OUR group (deviation from
#       the issue's literal byte-identity, documented in the issue comment)
#   [7] the #89 install matrix on the LIVE menu.d: antidpi-only (standalone
#       Wanguard menu, one real tab) -> both installed (the real node wins
#       the placeholder; luci-app-wanguard = byte-snapshot fixture)
#   [8] the #80 page scaffold in the package: view/wanguard/antidpi.js +
#       wanguard-antidpi/core.js land at the /www LuCI paths with the
#       structural anchors (core require, status --json exec, the seven
#       sub-tabs, #103 sources pins); the placeholder view stays
#       luci-app-wanguard's file
#   [9] apk del removes the real tab AND the page files, keeps the simulated
#       luci-app-wanguard file and the core package - the Anti-DPI tab falls
#       back to the luci-app-wanguard placeholder (#79 fixture sync); this
#       is the wanguard-only combo of the #89 install matrix (the stub tab,
#       no real page files)
#
# Usage: test-luci.sh <version>
set -eu

VER="${1:?missing version}"

fail() {
	echo "LUCI-FAIL: $1"
	exit 1
}

expect() { # expect <what> <expected-line> <actual-output>
	printf '%s\n' "$3" | grep -Fqx "$2" \
		|| fail "$1: expected [$2], got: $(printf '%s\n' "$3" | head -n 5)"
}

MENU=/usr/share/luci/menu.d/wanguard-antidpi.json
ACL=/usr/share/rpcd/acl.d/luci-app-wanguard-antidpi.json
FIXT=/tests/fixtures/luci-app-wanguard.menu.json
UC=/tests/luci-menu-test.uc
DISP=/usr/share/ucode/luci/dispatcher.uc

mkdir -p /tmp/luci
printf '%s\n' '{ "access-group": { "luci-app-wanguard": { "read": {}, "write": {} }, "luci-app-wanguard-antidpi": { "read": {}, "write": {} } } }' > /tmp/luci/acl-both.json
printf '%s\n' '{ "access-group": { "luci-app-wanguard-antidpi": { "read": {}, "write": {} } } }' > /tmp/luci/acl-ours.json
printf '%s\n' '{ "access-group": { "luci-app-wanguard-antidpi": { "read": {} } } }' > /tmp/luci/acl-ours-ro.json
printf '%s\n' '{ "access-group": {} }' > /tmp/luci/acl-none.json

echo "== [1] install core + luci packages (luci-base resolves from the image feed)"
apk update >/dev/null
apk add --allow-untrusted /out/*.apk
apk list --installed 2>/dev/null | grep -q "^wanguard-antidpi-$VER " \
	|| fail "core package not registered as wanguard-antidpi-$VER"
apk list --installed 2>/dev/null | grep -q "^luci-app-wanguard-antidpi-$VER " \
	|| fail "luci package not registered as luci-app-wanguard-antidpi-$VER"
apk list --installed 2>/dev/null | grep -q "^luci-base-" \
	|| fail "luci-base dependency did not resolve"
[ -f "$MENU" ] || fail "menu file missing"
[ -f "$ACL" ] || fail "acl file missing"
ls -l "$MENU" | grep -q '^-rw-r--r--' || fail "menu file must be 0644"
ls -l "$ACL" | grep -q '^-rw-r--r--' || fail "acl file must be 0644"

echo "== [2] dispatcher fidelity guard"
[ -f "$DISP" ] || fail "dispatcher.uc not found - luci-base missing?"
while IFS= read -r line; do
	case "$line" in ''|'#'*) continue ;; esac
	grep -qF -- "$line" "$DISP" \
		|| fail "dispatcher line drifted - re-derive tests/luci-menu-test.uc: $line"
done < /tests/luci-dispatcher-lines.txt
echo "DISPATCHER-FIDELITY-OK"

echo "== [3] golden guards (fixture + child completeness)"
out=$(ucode "$UC" parentguard "$FIXT" "$MENU" luci-app-wanguard-antidpi) \
	|| fail "parentguard exited non-zero: $out"
printf '%s\n' "$out" | grep -q '^PARENT-GUARD-OK' || fail "parentguard: $out"
out=$(ucode "$UC" childguard "$MENU") || fail "childguard exited non-zero: $out"
printf '%s\n' "$out" | grep -q '^CHILD-GUARD-OK' || fail "childguard: $out"
echo "GUARDS-OK"

echo "== [4] sort-order probes (#75 A_fixed / A_default, executable)"
mkdir -p /tmp/luci/sort-ok /tmp/luci/sort-bad
# the fixture IS the shipped luci-app-wanguard.json (synced at #79/#93, carries
# the placeholder child at the real tab position); correct name: ours sorts
# after luci-app-wanguard.json
# -> the real node wins
cp "$FIXT" /tmp/luci/sort-ok/luci-app-wanguard.json
cp "$MENU" /tmp/luci/sort-ok/wanguard-antidpi.json
out=$(ucode "$UC" tree /tmp/luci/sort-ok /tmp/luci/acl-both.json)
expect 'sort-order: wanguard-antidpi.json wins' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"
# the default name (luci-app-wanguard-antidpi.json) sorts BEFORE
# luci-app-wanguard.json ('-' < '.'), the placeholder wins - the filename is
# part of the contract
cp "$FIXT" /tmp/luci/sort-bad/luci-app-wanguard.json
cp "$MENU" /tmp/luci/sort-bad/luci-app-wanguard-antidpi.json
out=$(ucode "$UC" tree /tmp/luci/sort-bad /tmp/luci/acl-both.json)
expect 'sort-order: default filename loses to the placeholder' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI placeholder acl=luci-app-wanguard order=35 path=wanguard/antidpi-placeholder' \
	"$out"
echo "SORTORDER-OK"

echo "== [5] tree scenarios (merged / standalone / read-only / acl-negative)"
mkdir -p /tmp/luci/merged /tmp/luci/standalone /tmp/luci/byteparent
cp "$FIXT" /tmp/luci/merged/luci-app-wanguard.json
cp "$MENU" /tmp/luci/merged/wanguard-antidpi.json
out=$(ucode "$UC" tree /tmp/luci/merged /tmp/luci/acl-both.json)
expect 'merged: parent' \
	'wanguard.parent: satisfied=1 readonly=0 title=WAN Guard acl=luci-app-wanguard-antidpi children=antidpi,devices,diagnostics,groups,overview' \
	"$out"
expect 'merged: antidpi' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"

cp "$MENU" /tmp/luci/standalone/wanguard-antidpi.json
out=$(ucode "$UC" tree /tmp/luci/standalone /tmp/luci/acl-ours.json)
expect 'standalone: parent (one tab)' \
	'wanguard.parent: satisfied=1 readonly=0 title=WAN Guard acl=luci-app-wanguard-antidpi children=antidpi' \
	"$out"
expect 'standalone: antidpi' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"

out=$(ucode "$UC" tree /tmp/luci/standalone /tmp/luci/acl-ours-ro.json)
expect 'read-only session: readonly flag on antidpi' \
	'wanguard.antidpi: satisfied=1 readonly=1 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"

out=$(ucode "$UC" tree /tmp/luci/standalone /tmp/luci/acl-none.json)
expect 'acl-negative: parent hidden' \
	'wanguard.parent: satisfied=0 readonly=0 title=WAN Guard acl=luci-app-wanguard-antidpi children=antidpi' \
	"$out"
expect 'acl-negative: antidpi hidden' \
	'wanguard.antidpi: satisfied=0 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"
echo "TREE-OK"

echo "== [6] byte-identical parent would hide the standalone menu (deviation proof)"
# The issue's literal byte-identity (parent acl = luci-app-wanguard) cannot
# ship: in standalone mode that ACL group does not exist, apply_tree_acls()
# marks the parent unsatisfied and the WHOLE Wanguard menu disappears - the
# very scenario the parent duplication exists for. The shipped parent carries
# our own group instead (everything else identical); this scenario pins the
# proof. See the dispatcher apply_tree_acls/check_acl_depends verbatim
# functions in tests/luci-menu-test.uc.
printf '%s\n' \
	'{' \
	'	"admin/network/wanguard": { "title": "WAN Guard", "order": 60, "action": { "type": "firstchild" }, "depends": { "acl": [ "luci-app-wanguard" ] } },' \
	'	"admin/network/wanguard/antidpi": { "title": "Anti-DPI", "order": 35, "action": { "type": "view", "path": "wanguard/antidpi" }, "depends": { "acl": [ "luci-app-wanguard-antidpi" ] } }' \
	'}' > /tmp/luci/byteparent/wanguard-antidpi.json
out=$(ucode "$UC" tree /tmp/luci/byteparent /tmp/luci/acl-ours.json)
expect 'byte-identical parent hidden in standalone (deviation is load-bearing)' \
	'wanguard.parent: satisfied=0 readonly=0 title=WAN Guard acl=luci-app-wanguard children=antidpi' \
	"$out"
echo "BYTEPARENT-PROOF-OK"

echo "== [7] live menu.d - antidpi-only combo, then both (#89 install matrix)"
# the live menu.d right after our install carries ONLY our file (luci-app
# -wanguard is not installed): the standalone Wanguard menu is one real tab
out=$(ucode "$UC" tree /usr/share/luci/menu.d /tmp/luci/acl-ours.json)
expect 'antidpi-only live: parent (one tab)' \
	'wanguard.parent: satisfied=1 readonly=0 title=WAN Guard acl=luci-app-wanguard-antidpi children=antidpi' \
	"$out"
expect 'antidpi-only live: antidpi (real page, no placeholder)' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"
echo "COMBO-ANTIDPI-ONLY-OK"
# installing luci-app-wanguard (the byte-snapshot fixture) merges both files:
# the real node wins over the placeholder (file sort-order contract)
cp "$FIXT" /usr/share/luci/menu.d/luci-app-wanguard.json
out=$(ucode "$UC" tree /usr/share/luci/menu.d /tmp/luci/acl-both.json)
expect 'live: parent' \
	'wanguard.parent: satisfied=1 readonly=0 title=WAN Guard acl=luci-app-wanguard-antidpi children=antidpi,devices,diagnostics,groups,overview' \
	"$out"
expect 'live: antidpi' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI acl=luci-app-wanguard-antidpi order=35 path=wanguard/antidpi' \
	"$out"
echo "LIVE-MENU-OK"

echo "== [8] page scaffold + all seven tabs (issues #80-#88, #103)"
# #168: what the tabs DO (CLI argv, uci verbs, rpcd revert scope, the
# user-facing captions, the export file) is asserted on behavior by the view
# suite - tests/luci/run-tests.js, CONTRACT ledger at the end of the run.
# This container stage keeps only what needs the real LuCI/OpenWrt side:
# file layout + modes, the module loader contract, menu/ACL, the catalog CLI.
VIEW=/www/luci-static/resources/view/wanguard/antidpi.js
CORE=/www/luci-static/resources/wanguard-antidpi/core.js
CLI=/usr/bin/wanguard-antidpi
[ -f "$VIEW" ] || fail "view missing: $VIEW"
[ -f "$CORE" ] || fail "core module missing: $CORE"
[ ! -f /www/luci-static/resources/view/wanguard/antidpi-placeholder.js ] \
	|| fail "the placeholder view must stay in luci-app-wanguard (wanguard-public)"
ls -l "$VIEW" | grep -q '^-rw-r--r--' || fail "view must be 0644"
ls -l "$CORE" | grep -q '^-rw-r--r--' || fail "core module must be 0644"
grep -qF "'require wanguard-antidpi.core as" "$VIEW" \
	|| fail "view does not require the shared core module"
grep -qF "'require rpc'" "$CORE" || fail "core module lost the rpc dependency"
grep -qF "'require uci'" "$CORE" || fail "core module lost the uci dependency (pending bar)"
grep -qF "'require ui'" "$CORE" || fail "core module lost the ui dependency (notifications)"
grep -qF "'/usr/bin/wanguard-antidpi'" "$CORE" || fail "core module lost the CLI path"
grep -qF "L.Class.extend" "$CORE" \
	|| fail "core module must yield a LuCI class (module loader contract)"
# the ACL carries the bar's uci verbs (read-side badge re-query + write-side
# revert/apply/confirm - rpcd checks method AND config against the ACL) plus
# the #82 editor's staging grants (uci save() sends add/set/delete/order)
grep -qF '"uci": [ "get", "changes" ]' /usr/share/rpcd/acl.d/luci-app-wanguard-antidpi.json \
	|| fail "ACL read class lost the uci get/changes grant"
grep -qF '"uci": [ "add", "apply", "confirm", "delete", "order", "revert", "set" ]' /usr/share/rpcd/acl.d/luci-app-wanguard-antidpi.json \
	|| fail "ACL write class lost the uci staging/apply grants (#82)"
# the #127 strategy library: the catalog file + `presets --json` are the
# canonical preset source now (test-profiles [10] engine-proves EVERY word
# entry generated straight from it). The drawer's tier-0 copy of the two
# generic presets is asserted by the view suite CONTRACT (#168); the catalog
# output below is the byte-exact bridge between them
[ -f /usr/share/wanguard-antidpi/strategies.json ] \
	|| fail "the package must ship strategies.json (the #127 catalog)"
LJSON=/tmp/luci-presets.json
"$CLI" presets --json > "$LJSON" \
	|| fail "presets --json exited nonzero on the shipped catalog"
grep -qF -- "--lua-desync=multisplit:pos=midsld" "$LJSON" \
	|| fail "the catalog lost the TLS preset words (presets --json)"
grep -qF -- "--lua-desync=fake:repeats=2" "$LJSON" \
	|| fail "the catalog lost the QUIC preset words (presets --json)"
grep -qF '"tls-split"' "$LJSON" || fail "the catalog lost the tls-split id"
grep -qF '"quic-fake"' "$LJSON" || fail "the catalog lost the quic-fake id"
grep -qF '"hostfakedisorder"' "$LJSON" \
	|| fail "the catalog lost the informational entries"
# a broken catalog must fail loudly naming the violation (issue criterion)
cp /usr/share/wanguard-antidpi/strategies.json /tmp/luci-strategies.bak
cat > /usr/share/wanguard-antidpi/strategies.json <<'EOF'
{
	"schema": 1,
	"symptoms": [ { "id": "s1", "label": "S one" } ],
	"strategies": [
		{ "id": "dup-entry", "label": "a", "title": "t", "family": "f", "proto": "tcp", "risk": "low", "use_when": [], "summary": "s", "words": null },
		{ "id": "dup-entry", "label": "b", "title": "t", "family": "f", "proto": "tcp", "risk": "low", "use_when": [], "summary": "s", "words": null }
	]
}
EOF
if "$CLI" presets >/tmp/luci-presets.out 2>&1; then
	fail "presets must exit 1 on a duplicate catalog id"
fi
grep -qF 'duplicate strategy id' /tmp/luci-presets.out \
	|| fail "presets must name the lint violation (got: $(tail -1 /tmp/luci-presets.out))"
grep -qF '"dup-entry"' /tmp/luci-presets.out \
	|| fail "presets must name the offending entry (got: $(tail -1 /tmp/luci-presets.out))"
cp /tmp/luci-strategies.bak /usr/share/wanguard-antidpi/strategies.json
"$CLI" presets >/dev/null \
	|| fail "presets must go green again on the restored catalog"
echo "VIEW-OK"

echo "== [9] apk del removes the real tab, keeps the simulated luci-app-wanguard + core"
apk del luci-app-wanguard-antidpi >/dev/null
[ ! -f "$MENU" ] || fail "apk del left the menu file"
[ ! -f "$ACL" ] || fail "apk del left the acl file"
[ ! -f "$VIEW" ] || fail "apk del left the view file (#80/#81)"
[ ! -f "$CORE" ] || fail "apk del left the core module (#80/#81)"
[ -f /usr/share/luci/menu.d/luci-app-wanguard.json ] \
	|| fail "apk del touched the simulated luci-app-wanguard menu file"
apk list --installed 2>/dev/null | grep -q "^wanguard-antidpi-$VER " \
	|| fail "apk del removed the core package (must stay)"
# #79: the fixture now carries the placeholder child, so the Anti-DPI tab
# FALLS BACK to the luci-app-wanguard stub instead of disappearing - the
# uninstall criterion of the placeholder issue
out=$(ucode "$UC" tree /usr/share/luci/menu.d /tmp/luci/acl-both.json)
expect 'uninstall: luci tabs remain (placeholder child included)' \
	'wanguard.parent: satisfied=1 readonly=0 title=WAN Guard acl=luci-app-wanguard children=antidpi,devices,diagnostics,groups,overview' \
	"$out"
expect 'uninstall: antidpi tab = the #79 placeholder (at the real tab position, #93)' \
	'wanguard.antidpi: satisfied=1 readonly=0 title=Anti-DPI placeholder acl=luci-app-wanguard order=35 path=wanguard/antidpi-placeholder' \
	"$out"
echo "UNINSTALL-OK"

echo "LUCI-OK ($VER)"
