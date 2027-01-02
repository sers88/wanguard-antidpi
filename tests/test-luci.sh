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
grep -qF "'status', '--json'" "$CORE" \
	|| fail "core module must exec status --json (the #76 surface)"
grep -qF "L.Class.extend" "$CORE" \
	|| fail "core module must yield a LuCI class (module loader contract)"
for tab in overview profiles policies domains sources tunnel tests; do
	grep -qF "'$tab'" "$CORE" || fail "tab '$tab' missing from the core tab table"
done
# the #81 overview: the on-demand surfaces and the bar's verbs are pinned
# structurally - the strategy words come from engine-cmdline, validation
# from apply --check --json, Review & Apply drives the #77 apply, Discard
# reverts the staged UCI of THIS config only (rpcd uci revert)
grep -qF "'engine-cmdline'" "$CORE" \
	|| fail "overview strategy words must come from engine-cmdline"
grep -qF "'apply', '--check', '--json'" "$CORE" \
	|| fail "validation must run apply --check --json (the #77 preflight)"
grep -qF "'apply', '--json'" "$CORE" \
	|| fail "Review & Apply must run the #77 apply"
grep -qF "method: 'revert'" "$CORE" \
	|| fail "Discard must go through rpcd uci revert (config-scoped)"
grep -qF "'wanguard-antidpi'" "$CORE" \
	|| fail "uci verbs must target the wanguard-antidpi config only"
grep -qF "uci.apply(5)" "$CORE" \
	|| fail "Review & Apply must commit staged UCI (the CLI reads committed only)"
# the ACL carries the bar's uci verbs (read-side badge re-query + write-side
# revert/apply/confirm - rpcd checks method AND config against the ACL) plus
# the #82 editor's staging grants (uci save() sends add/set/delete/order)
grep -qF '"uci": [ "get", "changes" ]' /usr/share/rpcd/acl.d/luci-app-wanguard-antidpi.json \
	|| fail "ACL read class lost the uci get/changes grant"
grep -qF '"uci": [ "add", "apply", "confirm", "delete", "order", "revert", "set" ]' /usr/share/rpcd/acl.d/luci-app-wanguard-antidpi.json \
	|| fail "ACL write class lost the uci staging/apply grants (#82)"
# the #82 Domain lists tab: the section type and the strict-DNS guard are
# pinned structurally - the editor stages client-side and applies through
# the shared save -> apply(5) -> CLI apply pipeline
grep -qF "'domainlist'" "$CORE" \
	|| fail "the domains tab lost the domainlist section type"
grep -qF "domainsModel" "$CORE" \
	|| fail "the domains tab lost its view model (legacy + named lists)"
# the #103 Sources tab (forward-source scope, the #102 CLI mirror): the
# section type, the view model, the strict validator reuse, the blanket-LAN
# guard and the render entry point are pinned structurally - the editor
# stages client-side; the application badge is table-re-render-only (the
# engine argv stays source-free until phase D)
grep -qF "'source'" "$CORE" \
	|| fail "the sources tab lost the source section type"
grep -qF "sourcesModel" "$CORE" \
	|| fail "the sources tab lost its view model (sections + status marks)"
grep -qF "sourcesAddNetwork" "$CORE" \
	|| fail "the sources tab lost the network staging path"
grep -qF "sourcesSetEnabled" "$CORE" \
	|| fail "the sources tab lost the enable toggle path"
grep -qF "renderSources" "$CORE" \
	|| fail "the sources tab lost its render entry point"
grep -qF "0.0.0.0/0 is rejected by design" "$CORE" \
	|| fail "the sources tab lost the blanket-LAN guard (the #102 owner decision)"
grep -qF "Group mark %s" "$CORE" \
	|| fail "the sources tab lost the read-only auto-mark surface"
# the #83 Tunnel protection tab: the strict address validator (the exact
# valid_addr_entry mirror), the view model and the render entry point are
# pinned structurally - the editor stages client-side and applies through
# the shared save -> apply(5) -> CLI apply pipeline
grep -qF "validAddrEntry" "$CORE" \
	|| fail "the tunnel tab lost the strict IPv4/CIDR validator (#83)"
grep -qF "tunnelModel" "$CORE" \
	|| fail "the tunnel tab lost its view model (pins/hosts/status)"
grep -qF "renderTunnel" "$CORE" \
	|| fail "the tunnel tab lost its render entry point"
# the #84 Profiles tab: the view model (sections + legacy shadowing), the
# derived strategy key (the CLI profile_strategy_words mirror behind the
# honest restart badge), the words parser (whitespace can never be staged -
# the #61-family render contract) and the editor surfaces are pinned
# structurally
grep -qF "profilesModel" "$CORE" \
	|| fail "the profiles tab lost its view model (sections + legacy)"
grep -qF "profilesStrategyKey" "$CORE" \
	|| fail "the profiles tab lost the derived strategy key (restart-badge detect)"
grep -qF "profilesParseWords" "$CORE" \
	|| fail "the profiles tab lost the one-word-per-line parser"
grep -qF "renderProfiles" "$CORE" \
	|| fail "the profiles tab lost its render entry point"
grep -qF "uci.move" "$CORE" \
	|| fail "the profiles tab lost the section reorder path (order = render order)"
grep -qF "profile_sections" "$CORE" \
	|| fail "the Overview card lost the named-profiles enrichment (#84 status surface)"
# the #85 profiles page: list row (color dot / badges / policy counter),
# the New/Edit drawer, the generic presets and the delete guard are pinned
# structurally - plus the PRESET WORDS sync guard: tests/test-profiles.sh
# [10] starts the engine on these exact words, so the test and the shipped
# presets cannot drift apart silently
grep -qF "PROFILE_PRESETS" "$CORE" \
	|| fail "the profiles drawer lost the generic presets"
grep -qF "PROFILE_COLORS" "$CORE" \
	|| fail "the profiles list lost the color-dot palette (design contract)"
grep -qF "profilesPolicyUse" "$CORE" \
	|| fail "the profiles list lost the policy counter (#86 refs)"
grep -qF "profilesProtoOfWords" "$CORE" \
	|| fail "the profiles badges must derive from the words (engine truth)"
grep -qF "profilesOpenEditor" "$CORE" \
	|| fail "the profiles drawer lost its open path"
grep -qF "profilesApplyPreset" "$CORE" \
	|| fail "the profiles drawer lost the preset application"
grep -qF "wg-ad-profrow" "$CORE" \
	|| fail "the profiles list row lost its style hooks"
grep -qF -- "--lua-desync=multisplit:pos=midsld" "$CORE" \
	|| fail "the TLS preset words drifted from the engine-tested set (test-profiles [10])"
grep -qF -- "--lua-desync=fake:repeats=2" "$CORE" \
	|| fail "the QUIC preset words drifted from the engine-tested set (test-profiles [10])"
# the #132 library export/import: client-side only (uci.add/set staging, no
# new CLI, no ACL extension), the honest #64 caption, and the per-row
# last-check chip derived from status.probe
grep -qF "profilesExportDoc" "$CORE" \
	|| fail "the library export lost its pure doc builder (#132)"
grep -qF "profilesImportDoc" "$CORE" \
	|| fail "the library import lost its pure staging consumer (#132)"
grep -qF "uci.add('wanguard-antidpi', 'profile'" "$CORE" \
	|| fail "the import must stage through the uci client (no direct writes)"
grep -qF "Stays on this router - nothing is published" "$CORE" \
	|| fail "the export/import card lost the honest #64 privacy caption"
grep -qF "wanguard-antidpi-library.json" "$CORE" \
	|| fail "the export lost its download filename"
grep -qF "profilesCheckChip" "$CORE" \
	|| fail "the profile rows lost the status.probe last-check chip (#132)"
grep -qF "saved - not applied to the strategy" "$CORE" \
	|| fail "the disabled profile row lost the saved/not-applied phrasing (#132)"
# the #127 strategy library: the catalog file + `presets --json` are the
# canonical preset source now (test-profiles [10] engine-proves EVERY word
# entry generated straight from it). The two core.js greps above stay: the
# drawer still ships its tier-0 copy of the two generic presets, and the
# catalog output below is the byte-exact bridge between them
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
# the #128 library picker: the drawer pulls the catalog on demand through
# the presets surface, degrades to the tier-0 presets + the raw editor on
# an old CLI, and stages the note/preset metadata with the words
grep -qF "'presets', '--json'" "$CORE" \
	|| fail "the library picker lost the on-demand presets surface (#128)"
grep -qF "profilesLibraryFetch" "$CORE" \
	|| fail "the library picker lost its fetch path (#128)"
grep -qF "profilesLibraryEntry" "$CORE" \
	|| fail "the library picker lost the entry lookup (cards + tier-0 fallback) (#128)"
grep -qF "profilesNewFromHeader" "$CORE" \
	|| fail "the header + New profile button lost its navigation path (#128)"
! grep -qF "profilesNewFromHeader" "$VIEW" \
	|| fail "the header + New profile button is back - Profiles owns it (#160)"
grep -qF "Library unavailable - update the package" "$CORE" \
	|| fail "the library degradation hint is gone (#128)"
grep -qF "Advanced: strategy words" "$CORE" \
	|| fail "the advanced words collapse is gone (#128)"
grep -qF "'wanguard-antidpi', sid, 'note'" "$CORE" \
	|| fail "the note metadata staging is gone (#128)"
grep -qF "'wanguard-antidpi', sid, 'preset'" "$CORE" \
	|| fail "the preset bookmark staging is gone (#128)"
grep -qF "Open profiles" "$CORE" \
	|| fail "the Overview strategy card lost the Open profiles affordance (#85)"
# the #87 policies page: table (priority/match/strategy/state/menu), the
# drawer with ref validation, the honest restart/reload badges, the drag
# reorder with the up/down fallback - all pinned structurally
grep -qF "policiesModel" "$CORE" \
	|| fail "the policies tab lost its model"
grep -qF "policiesArgvKey" "$CORE" \
	|| fail "the policies apply badge lost the argv-key mirror (restart detect)"
grep -qF "renderPolicies" "$CORE" \
	|| fail "the policies tab lost its render path"
grep -qF "policiesOpenEditor" "$CORE" \
	|| fail "the policies drawer lost its open path"
grep -qF "policiesValidateDraft" "$CORE" \
	|| fail "the policies drawer lost the pre-staging ref validation (issue criterion)"
grep -qF "POLICY_ACTIONS" "$CORE" \
	|| fail "the policy action enum is gone"
grep -qF "'policy'" "$CORE" \
	|| fail "the policies tab must read config policy sections"
grep -qF "engine.policies" "$CORE" \
	|| fail "the policies table must surface the committed render count from status"
grep -qF "'draggable'" "$CORE" \
	|| fail "the policies table lost the drag-priority rows"
grep -qF "wg-ad-rowmenu" "$CORE" \
	|| fail "the policies row menu lost its style hook"
grep -qF "Only mihomo DIRECT traffic is eligible" "$CORE" \
	|| fail "the policies tab lost the standing notice"
grep -qF "A device group targets the policy at one source group forward traffic" "$CORE" \
	|| fail "the policies tab lost the device-group foot-note (#104)"
grep -qF "Group targeted - apply restarts the engine" "$CORE" \
	|| fail "the drawer lost the device-group restart badge (#104)"
grep -qF -- "--filter-mark" "$CORE" \
	|| fail "the policies tab lost the --filter-mark surface (#104)"
grep -qF "Domain list edits apply via reload - live connections stay up" "$CORE" \
	|| fail "the apply card lost the honest reload chip"
grep -qF "Referenced by %d policy(s) - unlink them first." "$CORE" \
	|| fail "the domains tab lost the policy-ref delete guard (#87)"
# the #88 tests & logs tab: counters with the per-tick delta, the
# validation reuse, the debug toggle and the log viewer (CLI-side bound)
grep -qF "renderTests" "$CORE" \
	|| fail "the tests & logs tab lost its render path"
grep -qF "testsUpdateCounters" "$CORE" \
	|| fail "the counters card lost its per-tick patch (log snapshot must survive)"
grep -qF "LOG_FILTERS" "$CORE" \
	|| fail "the log viewer lost its filter options"
grep -qF "'events', '--json'" "$CORE" \
	|| fail "the log viewer must fetch through the events --json CLI surface (#88)"
grep -qF "copyFallback" "$CORE" \
	|| fail "the copy button lost the execCommand degradation (the router's http:// LuCI)"
grep -qF "Turn on verbose logging" "$CORE" \
	|| fail "the debug toggle lost its entry point"
grep -qF "rides the engine argv - apply restarts the engine" "$CORE" \
	|| fail "the debug flip lost the honest restart badge"
grep -qF "Diagnostic surface, not a resting state" "$CORE" \
	|| fail "the debug card lost the turn-it-off warning (#88)"
grep -qF "logread is unavailable on this system" "$CORE" \
	|| fail "the log viewer lost the honest degraded card"
grep -qF "Strategy effectiveness" "$CORE" \
	|| fail "the Strategy effectiveness validation row must stay (issue #130)"
grep -qF "Not tested - run a domain check" "$CORE" \
	|| fail "the idle effectiveness row must point at the check (issue #130)"
grep -qF "Not tested for the current strategy" "$CORE" \
	|| fail "the stale-strategy effectiveness state must stay (issue #130)"
grep -qF "Not testable on this device" "$CORE" \
	|| fail "the not-testable effectiveness state must stay (issue #130)"
grep -qF "Check a domain" "$CORE" \
	|| fail "the domain check card lost its entry point (issue #130)"
grep -qF "'probe', 'report', '--json'" "$CORE" \
	|| fail "the check progress must poll through probe report --json (issue #130)"
grep -qF "poll.remove" "$CORE" \
	|| fail "the fast probe poll must remove itself when the job ends (issue #130)"
grep -qF "strategy_warnings" "$CORE" \
	|| fail "the Strategy warnings chip lost its status surface (issue #130)"
grep -qF "'probe', 'start'" "$CORE" \
	|| fail "the check card must start through the probe start CLI (issue #130)"
grep -qF "What doesn't work?" "$CORE" \
	|| fail "the fix wizard lost its entry point (issue #131)"
grep -qF "WIZARD_SYMPTOMS" "$CORE" \
	|| fail "the fix wizard symptom catalog must stay (issue #131)"
grep -qF "'explain', domain, '--json'" "$CORE" \
	|| fail "the fix wizard triage must read the coverage precheck (issue #131)"
grep -qF "wizardFixApply" "$CORE" \
	|| fail "the wizard candidate fix must stage through the uci verbs (issue #131)"
grep -qF "wizardAdoptLegacy" "$CORE" \
	|| fail "the legacy-mode adopt step (F2) must stay (issue #131)"
grep -qF "probeStartCall" "$CORE" \
	|| fail "the check card and the wizard must share one probe-start path (issue #131)"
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
