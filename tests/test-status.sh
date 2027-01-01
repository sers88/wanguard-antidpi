#!/bin/sh
. "$(dirname "$0")/lib-apk.sh"
# tests/test-status.sh - the read-only status surface behind the LuCI page
# (issue #76). Runs INSIDE an OpenWrt container with --cap-add NET_ADMIN:
#
#   docker run --rm --cap-add NET_ADMIN \
#     -v <out>:/out:ro -v <tests>:/tests:ro \
#     openwrt/rootfs:x86_64-25.12.6 sh /tests/test-status.sh
#
# Every assertion reads ONE JSON document produced by `status --json` (parsed
# with the container's own ucode; printf %J is the only JSON serializer this
# build has - %j does not exist). Degraded surfaces (no table, no mihomo, no
# syslogd) are expected values, not errors: the CLI never throws, the UI
# renders "unavailable" from the same keys.
#
# Matrix:
#   [1] bare default config: parse + structural goldens (no-op state)
#   [2] staged UCI delta -> pending count + section names
#   [3] whitelist mode: refresh -> mode/domains/file.mtime; hostlist NOT in
#       argv without strategy words
#   [3b] domainlist sections (#82): merged into the same hostlist file
#       (dedupe across sources), status.domains stays the legacy list,
#       per-source loud fails (invalid entry names the section; half-enable)
#   [4] tunnel: pins + resolved + state file -> per-entry source/expires_h,
#       cron line -> cron.ok
#   [5] strategy words -> profile count (1; with --new -> 2), hostlist enters
#       the rendered argv (whitelist still enabled)
#   [5b] named profile sections (#84): listed in the status document
#       (id/name/proto/enabled/words); profiles REPLACE the legacy opt on the
#       render while sections exist; delete reverts to the legacy strategy
#   [6] live table: apply -> table_present + counter objects (structural)
#   [7] engine-cmdline byte-parity guard over the refactored argv builder
#       (default 6-word golden + ipset emission on a populated set)
#   [8] live engine: pid/uptime/running_argv captured (NFQUEUE hosts only)
#   [9] probe key (issue #129): idle / done + verdicts + strategy_current /
#       interrupted (dead worker) / unreadable report degradation
set -eu

CLI=/usr/bin/wanguard-antidpi
TABLE=wanguard_antidpi
CONF=/etc/config/wanguard-antidpi
HOSTLIST=/usr/share/wanguard-antidpi/whitelist.hosts
STATE=/usr/share/wanguard-antidpi/tunnel-resolved.state
JS=/tmp/status.json

fail() {
	echo "STATUS-TEST-FAIL: $1"
	exit 1
}

grab() {
	"$CLI" status --json > "$JS" || fail "status --json exited nonzero"
	ucode -e "import { open } from 'fs'; let s = json(open('$JS').read('all'));
		if (type(s) != 'object') { warn('not an object\n'); exit(1); }" \
		|| fail "status --json is not a JSON object"
}

# jp '<ucode expr over s>' -> JSON rendering of the value (%J)
jp() {
	ucode -e "import { open } from 'fs'; let s = json(open('$JS').read('all')); printf('%J\n', ($1));"
}

jp_str() { # unquoted string value (for string comparisons)
	ucode -e "import { open } from 'fs'; let s = json(open('$JS').read('all')); printf('%s\n', ($1));"
}

# ---- setup: package + pristine config snapshot ----
set -- /out/wanguard-antidpi-*.apk
[ -f "$1" ] || fail "no package in /out"
apk add --allow-untrusted "$@" >/dev/null
echo "== package installed: $("$CLI" version)"
cp "$CONF" /tmp/conf.default

# ---- [1] bare default config ----
echo "== [1] bare default config"
grab
[ "$(jp 's.service.enabled')" = "false" ] || fail "expected disabled on a fresh install (got $(jp 's.service.enabled'))"
[ "$(jp 's.service.pid')" = "null" ] || fail "expected no engine pid"
[ "$(jp 's.engine.pid')" = "null" ] || fail "expected engine.pid null"
jp_str 's.engine.version' | grep -q . || fail "engine.version empty (binary ships in the package)"
[ "$(jp 's.engine.profiles')" = "0" ] || fail "expected 0 profiles with an empty strategy"
[ "$(jp 'length(s.engine.hostlists)')" = "0" ] || fail "expected no hostlists with an empty strategy"
[ "$(jp 'length(s.engine.profile_sections)')" = "0" ] || fail "expected no profile sections on a bare config"
[ "$(jp 's.engine.running_argv')" = "null" ] || fail "expected running_argv null"
[ "$(jp 's.nft.table_present')" = "false" ] || fail "expected table absent"
[ "$(jp 's.nft.counters')" = "null" ] || fail "expected counters null"
[ "$(jp 's.scope.enabled')" = "false" ] || fail "expected scope disabled without source sections"
[ "$(jp 'length(s.scope.sources)')" = "0" ] || fail "expected an empty scope.sources list"
[ "$(jp 'length(s.tunnel.entries)')" = "0" ] || fail "expected no tunnel entries"
[ "$(jp 'length(s.tunnel.hosts)')" = "0" ] || fail "expected no tunnel hosts"
[ "$(jp 's.tunnel.cron.ok')" = "false" ] || fail "expected cron absent"
[ "$(jp_str 's.whitelist.mode')" = "blanket" ] || fail "expected blanket mode"
[ "$(jp 's.whitelist.file.exists')" = "false" ] || fail "expected no hostlist file"
[ "$(jp 's.mihomo.config_missing')" = "true" ] || fail "expected mihomo config missing in the container"
[ "$(jp 's.mihomo.state')" = "null" ] || fail "expected mihomo state null"
[ "$(jp 's.pending.count')" = "0" ] || fail "expected zero pending changes"
[ "$(jp 'length(s.events)')" != "" ] || fail "events must always be an array"
v="$(jp 'type(s.strategy_warnings)')"
[ "$v" = "null" ] || [ "$v" = "array" ] \
	|| fail "strategy_warnings must be an array (live lint) or null (engine stopped), got $v"
[ "$(jp 'length(keys(s.degraded))')" != "0" ] || fail "expected degraded entries (no table, no mihomo)"
jp 's.degraded' | grep -q nft || fail "degraded must mention nft"
jp 's.degraded' | grep -q mihomo || fail "degraded must mention mihomo"
echo "BARE-OK (no-op state, structural goldens)"

# ---- [2] staged UCI delta -> pending ----
echo "== [2] pending (staged delta)"
uci set wanguard-antidpi.engine.debug=1
grab
[ "$(jp 's.pending.count')" = "1" ] || fail "expected 1 staged change (got $(jp 's.pending.count'))"
[ "$(jp_str 's.pending.sections[0]')" = "engine" ] || fail "expected the engine section named"
uci -q revert wanguard-antidpi || true
grab
[ "$(jp 's.pending.count')" = "0" ] || fail "revert did not clear pending"
echo "PENDING-OK (staged delta counted and cleared)"

# ---- [3] whitelist mode ----
echo "== [3] whitelist mode"
uci set wanguard-antidpi.whitelist=whitelist
uci set wanguard-antidpi.whitelist.enabled=1
uci add_list wanguard-antidpi.whitelist.domains='alpha.example'
uci add_list wanguard-antidpi.whitelist.domains='beta.example'
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null
[ -f "$HOSTLIST" ] || fail "whitelist-refresh did not produce the file"
grab
[ "$(jp_str 's.whitelist.mode')" = "whitelist" ] || fail "expected whitelist mode"
[ "$(jp 'length(s.whitelist.domains)')" = "2" ] || fail "expected 2 domains"
[ "$(jp 's.whitelist.file.exists')" = "true" ] || fail "expected hostlist file present"
[ "$(jp 's.whitelist.file.mtime')" != "null" ] || fail "expected a file mtime"
[ "$(jp 'length(s.engine.hostlists)')" = "0" ] || fail "hostlist must NOT enter the argv without strategy words"
echo "WHITELIST-OK (mode, domains, file mtime; argv untouched without words)"

# ---- [3b] domainlist sections merge into the same hostlist (issue #82) ----
echo "== [3b] domainlist sections"
uci set wanguard-antidpi.list_media=domainlist
uci set wanguard-antidpi.list_media.name='Video domains'
uci add_list wanguard-antidpi.list_media.domains='zeta.example'
uci add_list wanguard-antidpi.list_media.domains='beta.example'
uci set wanguard-antidpi.list_empty=domainlist
uci set wanguard-antidpi.list_empty.name='Empty section'
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null
grep -q 'zeta.example' "$HOSTLIST" || fail "domainlist section did not reach the hostlist"
grep -q 'beta.example' "$HOSTLIST" || fail "legacy domain lost from the merged file"
[ "$(grep -c . "$HOSTLIST")" = "3" ] || fail "expected 3 unique hosts after the merge (dedupe across sources)"
grab
[ "$(jp 'length(s.whitelist.domains)')" = "2" ] || fail "status domains must stay the legacy list (the #76 contract)"
# a broken section fails the render LOUDLY, naming the section
uci add_list wanguard-antidpi.list_media.domains='*.bad.example'
uci commit wanguard-antidpi
if "$CLI" engine-cmdline >/dev/null 2>/tmp/dl.err; then
	fail "invalid domainlist entry must fail the render"
fi
grep -q 'domainlist "list_media"' /tmp/dl.err || fail "render failure must name the section"
# half-enabled (whitelist on, every source empty) stays a loud fail
uci delete wanguard-antidpi.list_media.domains
uci delete wanguard-antidpi.whitelist.domains
uci commit wanguard-antidpi
if "$CLI" engine-cmdline >/dev/null 2>/tmp/dl.err; then
	fail "enabled mode with an empty source set must fail the render"
fi
grep -q 'no domains are configured' /tmp/dl.err || fail "half-enable failure message lost"
echo "DOMAINLIST-OK (merged into the hostlist, per-source loud fails)"
# cleanup: back to the legacy-only whitelist for the following blocks
uci delete wanguard-antidpi.list_media
uci delete wanguard-antidpi.list_empty
uci add_list wanguard-antidpi.whitelist.domains='alpha.example'
uci add_list wanguard-antidpi.whitelist.domains='beta.example'
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null
[ "$(grep -c . "$HOSTLIST")" = "2" ] || fail "cleanup did not restore the legacy-only file"

# ---- [4] tunnel entries ----
echo "== [4] tunnel entries"
uci set wanguard-antidpi.tunnel=tunnel
uci add_list wanguard-antidpi.tunnel.proxy_servers='203.0.113.1'
uci add_list wanguard-antidpi.tunnel.proxy_resolved='198.51.100.7'
uci commit wanguard-antidpi
printf '%s\n' '# spike' "198.51.100.7 $(date +%s)" > "$STATE"
grab
[ "$(jp 'length(s.tunnel.entries)')" = "2" ] || fail "expected 2 merged entries"
[ "$(jp_str 's.tunnel.entries[0].ip')" = "198.51.100.7" ] || fail "canonical order broken"
[ "$(jp_str 's.tunnel.entries[0].source')" = "resolved" ] || fail "198.51.100.7 must be resolved"
[ "$(jp_str 's.tunnel.entries[1].ip')" = "203.0.113.1" ] || fail "canonical order broken"
[ "$(jp_str 's.tunnel.entries[1].source')" = "pin" ] || fail "203.0.113.1 must be a pin"
[ "$(jp 's.tunnel.entries[1].expires_h')" = "null" ] || fail "pins never expire"
[ "$(jp '(s.tunnel.entries[0].expires_h >= 20 && s.tunnel.entries[0].expires_h <= 24)')" = "true" ] \
	|| fail "fresh resolved entry must show ~24h left (got $(jp 's.tunnel.entries[0].expires_h'))"
echo "TUNNEL-OK (per-entry source + expiry; cron absent -> ok=false)"

# ---- [5] strategy words -> profiles ----
echo "== [5] profiles from strategy words"
uci add_list wanguard-antidpi.engine.nfqws2_opt='--filter-tcp=443'
uci add_list wanguard-antidpi.engine.nfqws2_opt='--payload=tls_client_hello'
uci commit wanguard-antidpi
grab
[ "$(jp 's.engine.profiles')" = "1" ] || fail "expected 1 profile"
[ "$(jp 'length(s.engine.hostlists)')" = "1" ] || fail "whitelist+words must emit the hostlist"
jp_str 's.engine.hostlists[0]' | grep -q "$HOSTLIST" || fail "unexpected hostlist path"
uci add_list wanguard-antidpi.engine.nfqws2_opt='--new'
uci add_list wanguard-antidpi.engine.nfqws2_opt='--filter-udp=443'
uci commit wanguard-antidpi
grab
[ "$(jp 's.engine.profiles')" = "2" ] || fail "expected 2 profiles after --new"
echo "PROFILES-OK (1 word set -> 1; --new -> 2; hostlist per-profile present)"

# ---- [5b] named profile sections (#84) ----
echo "== [5b] profile sections in the status document"
uci set wanguard-antidpi.prof_x=profile
uci set wanguard-antidpi.prof_x.name='Status profile'
uci set wanguard-antidpi.prof_x.proto='tcp quic'
uci add_list wanguard-antidpi.prof_x.strategy_words='--filter-tcp=443'
uci commit wanguard-antidpi
grab
[ "$(jp 'length(s.engine.profile_sections)')" = "1" ] || fail "expected the profile section listed"
[ "$(jp_str 's.engine.profile_sections[0].id')" = "prof_x" ] || fail "section id"
[ "$(jp_str 's.engine.profile_sections[0].name')" = "Status profile" ] || fail "section label"
[ "$(jp 'length(s.engine.profile_sections[0].proto)')" = "2" ] || fail "proto tokens"
[ "$(jp 's.engine.profile_sections[0].enabled')" = "true" ] || fail "default enabled"
[ "$(jp 's.engine.profile_sections[0].words')" = "1" ] || fail "word count"
[ "$(jp 's.engine.profiles')" = "1" ] || fail "profiles must REPLACE the legacy opt while sections exist (got $(jp 's.engine.profiles'))"
uci delete wanguard-antidpi.prof_x
uci commit wanguard-antidpi
grab
[ "$(jp 'length(s.engine.profile_sections)')" = "0" ] && [ "$(jp 's.engine.profiles')" = "2" ] \
	|| fail "deleting the section must restore the legacy strategy"
echo "STATUS-PROFILES-OK (sections listed; profiles replace the legacy opt; delete reverts)"

# ---- [5c] forward-source scope surface (issue #102) ----
echo "== [5c] source sections in the status document"
uci set wanguard-antidpi.lan_s=source
uci set wanguard-antidpi.lan_s.name='Scope test'
uci set wanguard-antidpi.lan_s.enabled='1'
uci add_list wanguard-antidpi.lan_s.networks='198.51.100.0/24'
uci set wanguard-antidpi.lan_d=source
uci set wanguard-antidpi.lan_d.enabled='0'
uci add_list wanguard-antidpi.lan_d.networks='203.0.113.0/24'
uci commit wanguard-antidpi
grab
[ "$(jp 's.scope.enabled')" = "true" ] || fail "expected scope.enabled with source sections"
[ "$(jp 'length(s.scope.sources)')" = "2" ] || fail "expected both source sections listed (incl. the disabled one)"
[ "$(jp_str 's.scope.sources[0].id')" = "lan_s" ] || fail "scope sources keep section file order"
[ "$(jp_str 's.scope.sources[0].name')" = "Scope test" ] || fail "scope label"
[ "$(jp_str 's.scope.sources[0].mark')" = "0x01000000" ] || fail "expected the auto group mark for the enabled section"
[ "$(jp 's.scope.sources[0].counters.tcp')" = "null" ] || fail "expected null counters while the table is absent"
[ "$(jp 's.scope.sources[1].enabled')" = "false" ] || fail "the disabled section must be listed"
[ "$(jp 's.scope.sources[1].mark')" = "null" ] || fail "a disabled section must not carry a mark"
# degradation contract: a BROKEN source config must not kill the status
# (the render paths fail loudly instead)
uci add_list wanguard-antidpi.lan_s.networks='0.0.0.0/0'
uci commit wanguard-antidpi
grab
[ "$(jp 'length(s.scope.sources)')" = "2" ] || fail "a broken source config must not kill the status call"
if "$CLI" nft-render >/dev/null 2>/tmp/scope.err; then
	fail "nft-render must reject a blanket source"
fi
grep -q 'rejected by design' /tmp/scope.err || fail "the blanket guard message lost"
# cleanup
uci del_list wanguard-antidpi.lan_s.networks='0.0.0.0/0'
uci delete wanguard-antidpi.lan_s
uci delete wanguard-antidpi.lan_d
uci commit wanguard-antidpi
echo "SCOPE-OK (sources listed with auto marks, no-table degradation, status never dies)"

# ---- [6] live table ----
echo "== [6] live nft table"
LIVE=1
nft add table inet devprobe76 2>/dev/null || LIVE=0
if [ "$LIVE" = 1 ]; then
	nft add chain inet devprobe76 e '{ type filter hook postrouting priority 400; }' 2>/dev/null || LIVE=0
fi
if [ "$LIVE" = 1 ]; then
	nft add rule inet devprobe76 e ip daddr 192.0.2.1 counter queue num 301 bypass 2>/dev/null || LIVE=0
fi
nft delete table inet devprobe76 2>/dev/null || true
if [ "$LIVE" != 1 ]; then
	echo "STATUS-LIVE-SKIP (host kernel lacks NFQUEUE - live parts are router acceptance only)"
	echo "STATUS-TEST-OK (structural)"
	exit 0
fi
"$CLI" nft-apply >/dev/null
grab
[ "$(jp 's.nft.table_present')" = "true" ] || fail "expected the live table"
[ "$(jp 's.nft.counters.tcp.packets')" = "0" ] || fail "expected a tcp counter object"
[ "$(jp 's.nft.counters.udp.bytes')" = "0" ] || fail "expected a udp counter object"
[ "$(jp 'length(keys(s.degraded))')" != "0" ] || fail "degraded must still mention mihomo (config absent)"
echo "NFT-OK (live table + counter objects)"
# issue #102: with a source section rendered, the scope counters become live
# objects attributed by the rendered set reference (0 = rules found, unread)
uci set wanguard-antidpi.lan_s=source
uci set wanguard-antidpi.lan_s.enabled='1'
uci add_list wanguard-antidpi.lan_s.networks='198.51.100.0/24'
uci commit wanguard-antidpi
"$CLI" nft-apply >/dev/null
grab
[ "$(jp_str 's.scope.sources[0].mark')" = "0x01000000" ] || fail "expected the auto mark on the live scope"
[ "$(jp 's.scope.sources[0].counters.tcp.packets')" = "0" ] \
	|| fail "expected a live tcp counter object attributed via src_lan_s (got $(jp 's.scope.sources[0].counters.tcp'))"
[ "$(jp 's.scope.sources[0].counters.udp.bytes')" = "0" ] \
	|| fail "expected a live udp counter object attributed via src_lan_s"
uci delete wanguard-antidpi.lan_s
uci commit wanguard-antidpi
"$CLI" nft-apply >/dev/null
grab
[ "$(jp 's.scope.enabled')" = "false" ] || fail "scope must drop out of the status after cleanup"
echo "SCOPE-LIVE-OK (auto mark + live counter objects via the set reference)"

# ---- [7] engine-cmdline byte-parity over the refactored builder ----
echo "== [7] engine-cmdline parity"
# default first: restore the pristine config
cp /tmp/conf.default "$CONF"
cl=$("$CLI" engine-cmdline)
[ "$(printf '%s\n' "$cl" | wc -w)" = "6" ] || fail "default golden broken (expected 6 words): $cl"
printf '%s\n' "$cl" | grep -q -- '--qnum=300' || fail "golden lost --qnum=300"
printf '%s\n' "$cl" | grep -q -- '--fwmark=0x40000000' || fail "golden lost --fwmark"
printf '%s\n' "$cl" | grep -q -- '--user=daemon' || fail "golden lost --user"
[ "$(printf '%s\n' "$cl" | grep -c -- '--lua-init=@')" = "2" ] || fail "golden lost the lua inits"
# populated set: the exclude-ip CSV appears as ONE argv word
uci set wanguard-antidpi.tunnel=tunnel
uci add_list wanguard-antidpi.tunnel.proxy_servers='203.0.113.1'
uci add_list wanguard-antidpi.tunnel.proxy_resolved='198.51.100.7'
uci commit wanguard-antidpi
cl=$("$CLI" engine-cmdline)
printf '%s\n' "$cl" | grep -q -- '--ipset-exclude-ip=198.51.100.7,203.0.113.1' \
	|| fail "exclude-ip CSV missing or malformed: $cl"
echo "PARITY-OK (default golden + exclude-ip CSV)"

# ---- [8] live engine ----
echo "== [8] live engine (running process surface)"
uci delete wanguard-antidpi.tunnel
uci commit wanguard-antidpi
cp /tmp/conf.default "$CONF"
set -- $(/usr/bin/wanguard-antidpi engine-cmdline)
prog=$1
shift
"$prog" "$@" >/tmp/status-engine.log 2>&1 &
EPID=$!
sleep 3
kill -0 "$EPID" 2>/dev/null || { echo "STATUS-LIVE-SKIP (engine refused to start: $(cat /tmp/status-engine.log))"; echo "STATUS-TEST-OK (structural)"; exit 0; }
grab
[ "$(jp 's.service.pid')" != "null" ] || fail "expected a running engine pid"
[ "$(jp 's.engine.pid')" = "$(jp 's.service.pid')" ] || fail "pid surfaces disagree"
[ "$(jp 's.service.uptime_s')" != "null" ] || fail "expected a numeric uptime"
[ "$(jp 'length(s.engine.running_argv)')" = "6" ] || fail "expected 6 cmdline entries captured incl. the binary (got $(jp 'length(s.engine.running_argv)'))"
jp_str 's.engine.running_argv[0]' | grep -q nfqws2 || fail "running argv must start with the binary"
kill "$EPID" 2>/dev/null
for i in 1 2 3 4 5; do kill -0 "$EPID" 2>/dev/null || break; sleep 1; done
echo "ENGINE-OK (pid, uptime, running argv)"

# ---- [9] probe key (issue #129) ----
echo "== [9] probe key"
cp /tmp/conf.default "$CONF"
# idle: no report on tmpfs
grab
[ "$(jp_str 's.probe.state')" = "idle" ] || fail "expected probe.state idle without a report"
[ "$(jp 's.probe.tested_at')" = "null" ] || fail "expected tested_at null"
[ "$(jp 's.probe.verdicts')" = "null" ] || fail "expected verdicts null"
[ "$(jp 's.probe.strategy_current')" = "null" ] || fail "expected strategy_current null"
# a done report with a stale strategy argv -> strategy_current false
mkdir -p /var/run/wanguard-antidpi
printf '%s\n' '{"schema":1,"state":"done","pid":99,"started_at":1700000000,"finished_at":1700000042,"domains":["x.example"],"attempts":1,"timeout":6,"strategy_argv":["--filter-tcp=443"],"warnings":[],"results":[{"domain":"x.example","route":null,"plain":null,"desync":null,"verdict":"helps","reason":"stub"}],"error":null}' \
	> /var/run/wanguard-antidpi/probe.json
grab
[ "$(jp_str 's.probe.state')" = "done" ] || fail "expected probe.state done"
[ "$(jp_str 's.probe.verdicts[0].domain')" = "x.example" ] || fail "verdicts must mirror the report"
[ "$(jp_str 's.probe.verdicts[0].verdict')" = "helps" ] || fail "verdicts must mirror the report"
[ "$(jp 's.probe.tested_at')" = "1700000042" ] || fail "tested_at must carry finished_at"
[ "$(jp 's.probe.strategy_current')" = "false" ] || fail "a foreign strategy argv must read strategy_current false"
# the same argv as the current render -> strategy_current true
printf '%s\n' '{"schema":1,"state":"done","pid":99,"started_at":1700000000,"finished_at":1700000042,"domains":["x.example"],"attempts":1,"timeout":6,"strategy_argv":["--qnum=300","--fwmark=0x40000000","--user=daemon","--lua-init=@/usr/share/wanguard-antidpi/lua/zapret-lib.lua.gz","--lua-init=@/usr/share/wanguard-antidpi/lua/zapret-antidpi.lua.gz"],"warnings":[],"results":[],"error":null}' \
	> /var/run/wanguard-antidpi/probe.json
grab
[ "$(jp 's.probe.strategy_current')" = "true" ] || fail "the matching strategy argv must read strategy_current true"
# running with a live pid -> progress; dead pid -> corrected to interrupted
printf '%s\n' '{"schema":1,"state":"running","pid":99,"started_at":1700000000,"finished_at":null,"domains":["x.example","y.example"],"attempts":1,"timeout":6,"strategy_argv":[],"warnings":[],"results":[],"error":null}' \
	> /var/run/wanguard-antidpi/probe.json
true & DEADPID=$!
wait $DEADPID 2>/dev/null || :
echo "$DEADPID" > /var/run/wanguard-antidpi/probe.pid
grab
[ "$(jp_str 's.probe.state')" = "interrupted" ] || fail "a dead worker must read interrupted, got $(jp_str 's.probe.state')"
# an unreadable report degrades, never dies
printf 'not-json-at-all' > /var/run/wanguard-antidpi/probe.json
grab
[ "$(jp_str 's.probe.state')" = "unknown" ] || fail "an unreadable report must read unknown"
jp 's.probe.degraded' | grep -q "unreadable" || fail "the unreadable report must degrade explicitly"
jp 's.degraded' | grep -q probe || fail "the degraded map must mention probe"
rm -rf /var/run/wanguard-antidpi
grab
[ "$(jp_str 's.probe.state')" = "idle" ] || fail "removing the report returns the key to idle"
echo "PROBE-KEY-OK (idle/done/verdicts/strategy_current/interrupted/degraded)"

# ---- cleanup ----
"$CLI" nft-flush >/dev/null
cp /tmp/conf.default "$CONF"

echo "STATUS-TEST-OK"
