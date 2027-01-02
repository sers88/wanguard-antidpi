#!/bin/sh
. "$(dirname "$0")/lib-apk.sh"
# tests/test-probe.sh - the effectiveness probe CLI (issue #129, spike-96
# design §5.2). Runs INSIDE an OpenWrt container with --cap-add NET_ADMIN:
#
#   docker run --rm --cap-add NET_ADMIN \
#     -v <out>:/out:ro -v <tests>:/tests:ro \
#     openwrt/rootfs:x86_64-25.12.6 sh /tests/test-probe.sh
#
# The zero-mutation contract under test: the probe never touches UCI, nft
# or the engine. Every classification rides a PATH-stub curl (exit code +
# canned METRICS, never error-string parsing), the live plumbing rides a
# real pinned mihomo + a local TLS sink (uhttpd with the committed test
# certificate for sink.test) + the real engine behind the scope table.
#
# Matrix:
#   [0] status probe key idle on a fresh install
#   [1] explain: blanket / strategy / bare-IP / whitelist hit+miss /
#       policy bypass + strategy / device-group fall-through / broken
#       render / hostname validation
#   [2] boundaries: domain count, hostname, attempts, timeout, budget,
#       unknown option, mihomo config without mixed-port
#   [3] DRYRUN: prints the plan, spawns nothing, writes no files
#   [4] classification matrix on the PATH-stub curl: every class and
#       verdict of the spike-96 §5.2 table + attempt disagreement
#   [5] lifecycle: start -> running -> cancel -> cancelled; double start
#       refused; stale pidfile swept -> interrupted
#   [6] status --json probe key: progress, verdicts, strategy_current flip
#   [7] live plumbing: both legs ok -> not_needed, route direct / proxy /
#       no_connection, the queue counter ticks on the mihomo leg and stays
#       flat on a plain curl, engine pid and UCI untouched
set -eu

CLI=/usr/bin/wanguard-antidpi
CONF=/etc/config/wanguard-antidpi
MIHOMO_CONF=/etc/mihomo/config.yaml
RUNDIR=/var/run/wanguard-antidpi
JS=/tmp/probe-status.json
RJ=/tmp/probe-report.json
MIHOMO_VERSION=1.19.33
MIHOMO_SHA256=132f6f3edf9a65e62f04853aed3358472e0b2b7666daa8419edfa2ddf5bb6323
MPORT=17890
APIPORT=19090
ENG_PID=
M_PID=
UH_PID=

fail() {
	echo "PROBE-TEST-FAIL: $1"
	exit 1
}

cleanup() {
	[ -n "$ENG_PID" ] && kill -9 "$ENG_PID" 2>/dev/null
	[ -n "$M_PID" ] && kill "$M_PID" 2>/dev/null
	[ -n "$UH_PID" ] && kill "$UH_PID" 2>/dev/null
	return 0
}
trap cleanup EXIT

grab() { # status --json -> $JS
	"$CLI" status --json > "$JS" || fail "status --json exited nonzero"
}

preport() { # probe report --json -> $RJ
	"$CLI" probe report --json > "$RJ" || fail "probe report --json exited nonzero"
}

# jp '<ucode expr over s>' over $JS (status document)
jp() {
	ucode -e "import { open } from 'fs'; let s = json(open('$JS').read('all')); printf('%J\n', ($1));"
}
jp_str() {
	ucode -e "import { open } from 'fs'; let s = json(open('$JS').read('all')); printf('%s\n', ($1));"
}

# rjp '<ucode expr over r>' over $RJ (probe report document)
rjp() {
	ucode -e "import { open } from 'fs'; let r = json(open('$RJ').read('all')); printf('%J\n', ($1));"
}
rjp_str() {
	ucode -e "import { open } from 'fs'; let r = json(open('$RJ').read('all')); printf('%s\n', ($1));"
}

wait_probe() { # poll probe report until a terminal state (<= 90 s)
	i=0
	while [ $i -lt 90 ]; do
		preport
		st=$(rjp_str 'r.state')
		[ "$st" = "done" ] && return 0
		[ "$st" = "error" ] || [ "$st" = "cancelled" ] || [ "$st" = "interrupted" ] && return 1
		i=$((i + 1))
		sleep 1
	done
	fail "probe did not reach a terminal state in 90s"
}

# the canned metrics one-liner for the PATH stub:
#   rc http_code remote_ip time_connect time_appconnect time_total
stub_spec() { # stub_spec <host> <leg> <spec>
	mkdir -p /tmp/probe-stub
	printf '%s\n' "$3" > "/tmp/probe-stub/$1.$2"
	rm -f "/tmp/probe-stub/$1.$2.n"
}

# ---- setup ----
set -- /out/wanguard-antidpi-*.apk
[ -f "$1" ] || fail "no package in /out"
apk add --allow-untrusted "$@" >/dev/null
apk add curl >/dev/null 2>&1 || true
echo "== package installed: $("$CLI" version)"
cp "$CONF" /tmp/probe-conf.default

# ---- [0] status probe key: idle on a fresh install ----
echo "== [0] probe key idle on a fresh install"
grab
[ "$(jp_str 's.probe.state')" = "idle" ] || fail "expected probe.state idle on a fresh install, got $(jp_str 's.probe.state')"
[ "$(jp 's.probe.verdicts')" = "null" ] || fail "expected probe.verdicts null on a fresh install"
[ "$(jp 's.probe.strategy_current')" = "null" ] || fail "expected strategy_current null on a fresh install"
echo "PROBE-IDLE-OK"

# ---- [1] explain matrix ----
echo "== [1] explain coverage matrix"
# a. pristine default: blanket mode, no strategy -> nothing desyncs
grab_ex() { # grab_ex <host> <jsonfile>
	"$CLI" explain "$1" --json > "$2" || fail "explain $1 exited nonzero"
}
grep_ex() { # grep_ex <jsonfile> '<ucode expr over e>'
	ucode -e "import { open } from 'fs'; let e = json(open('$1').read('all')); printf('%s\n', ($2));"
}
grab_ex sub.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "false" ] || fail "blanket without strategy must not cover"
[ "$(grep_ex /tmp/ex.json 'e.source')" = "none" ] || fail "expected source none, got $(grep_ex /tmp/ex.json 'e.source')"
# b. legacy strategy words -> blanket catch-all covers
uci add_list "$CONF.engine.nfqws2_opt=--filter-tcp=443"
uci add_list "$CONF.engine.nfqws2_opt=--payload=tls_client_hello"
uci add_list "$CONF.engine.nfqws2_opt=--lua-desync=multisplit:pos=midsld"
uci commit "$CONF"
grab_ex sub.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "true" ] || fail "blanket with strategy must cover"
[ "$(grep_ex /tmp/ex.json 'e.source')" = "catch-all" ] || fail "expected source catch-all"
# c. bare IP: covered by the unscoped catch-all, with the SNI note
grab_ex 192.0.2.99 /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "true" ] || fail "bare IP must be covered by the unscoped catch-all"
grep_ex /tmp/ex.json 'e.note' | grep -q "no SNI" || fail "bare-IP answer must explain the SNI limitation"
# d. whitelist mode: suffix hit vs outside-every-list miss
uci set "$CONF.whitelist=whitelist"
uci set "$CONF.whitelist.enabled=1"
uci add_list "$CONF.whitelist.domains=beta.example"
uci add_list "$CONF.whitelist.domains=sub.alpha.example"
uci commit "$CONF"
grab_ex sub.alpha.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "true" ] || fail "whitelist suffix hit must cover"
[ "$(grep_ex /tmp/ex.json 'e.source')" = "whitelist" ] || fail "expected source whitelist"
grab_ex alpha.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "false" ] || fail "the parent of a whitelist entry must NOT suffix-match"
grab_ex beta.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "true" ] || fail "exact whitelist entry must match"
# e. bypass policy wins first-match and does NOT cover
uci set "$CONF.dl_bypass=domainlist"
uci add_list "$CONF.dl_bypass.domains=bypass.example"
uci commit "$CONF"
uci set "$CONF.pol_bypass=policy"
uci set "$CONF.pol_bypass.domainlist=dl_bypass"
uci set "$CONF.pol_bypass.proto=tcp"
uci set "$CONF.pol_bypass.action=bypass"
uci commit "$CONF"
grab_ex bypass.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "false" ] || fail "bypass policy must not cover"
[ "$(grep_ex /tmp/ex.json 'e.source')" = "policy" ] || fail "expected source policy"
[ "$(grep_ex /tmp/ex.json 'e.policy.action')" = "bypass" ] || fail "expected the bypass policy named"
# f. strategy policy covers
uci set "$CONF.prof_str=profile"
uci set "$CONF.prof_str.enabled=1"
uci set "$CONF.prof_str.proto=tcp"
uci add_list "$CONF.prof_str.strategy_words=--filter-tcp=443"
uci add_list "$CONF.prof_str.strategy_words=--payload=tls_client_hello"
uci add_list "$CONF.prof_str.strategy_words=--lua-desync=multisplit:pos=midsld"
uci commit "$CONF"
uci set "$CONF.pol_str=policy"
uci set "$CONF.pol_str.domainlist=dl_bypass"
uci set "$CONF.pol_str.proto=tcp"
uci set "$CONF.pol_str.action=strategy"
uci set "$CONF.pol_str.profile=prof_str"
uci set "$CONF.pol_bypass.enabled=0"
uci commit "$CONF"
grab_ex bypass.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.covered')" = "true" ] || fail "strategy policy must cover"
[ "$(grep_ex /tmp/ex.json 'e.source')" = "policy" ] || fail "expected source policy (strategy)"
# g. device_group policy: matches the list but falls through on the
#    router path (filter-mark never matches router-origin traffic)
uci set "$CONF.src_grp=source"
uci set "$CONF.src_grp.name=Group G"
uci set "$CONF.src_grp.enabled=1"
uci add_list "$CONF.src_grp.networks=192.168.50.0/24"
uci commit "$CONF"
uci set "$CONF.pol_grp=policy"
uci set "$CONF.pol_grp.domainlist=dl_bypass"
uci set "$CONF.pol_grp.proto=tcp"
uci set "$CONF.pol_grp.action=strategy"
uci set "$CONF.pol_grp.profile=prof_str"
uci set "$CONF.pol_grp.device_group=src_grp"
uci set "$CONF.pol_str.enabled=0"
uci commit "$CONF"
grab_ex bypass.example /tmp/ex.json
grep_ex /tmp/ex.json 'e.note' | grep -q "device group" || fail "a group-scoped match must explain the fall-through"
grep_ex /tmp/ex.json 'e.covered' | grep -q "true" || fail "the fall-through must still land on the blanket catch-all"
# h. broken render: diagnostic-safe error entry, no crash
uci set "$CONF.pol_bad=policy"
uci set "$CONF.pol_bad.domainlist=no_such_list"
uci set "$CONF.pol_bad.proto=tcp"
uci set "$CONF.pol_bad.action=bypass"
uci set "$CONF.pol_grp.enabled=0"
uci commit "$CONF"
grab_ex bypass.example /tmp/ex.json
[ "$(grep_ex /tmp/ex.json 'e.source')" = "error" ] || fail "a broken config must answer source=error"
grep_ex /tmp/ex.json 'e.note' | grep -q "does not render" || fail "a broken config must explain itself"
# i. hostname validation
RC=0
"$CLI" explain "bad_host!!" >/dev/null 2>&1 || RC=$?
[ "$RC" != 0 ] || fail "explain must reject an invalid hostname"
# reset
cp /tmp/probe-conf.default "$CONF"
uci commit "$CONF"
echo "EXPLAIN-MATRIX-OK (9 cases)"

# ---- [2] boundaries ----
echo "== [2] boundaries"
mkdir -p /etc/mihomo
cat > "$MIHOMO_CONF" <<EOF
mixed-port: $MPORT
external-controller: 127.0.0.1:$APIPORT
secret: probe-secret
mode: rule
EOF
expect_fail() { # expect_fail <desc> <message-pattern> <probe-start args...>
	local desc="$1" pat="$2"
	shift 2
	local rc=0
	"$CLI" probe start "$@" >/dev/null 2>/tmp/probe-err.log || rc=$?
	[ "$rc" != 0 ] || fail "$desc: expected a nonzero exit"
	grep -q "$pat" /tmp/probe-err.log || fail "$desc: expected '$pat' in the refusal (got: $(cat /tmp/probe-err.log))"
}
expect_fail "no domains" "at least one" --attempts 2
expect_fail "six domains" "too many domains" --domain a.example --domain b.example --domain c.example \
	--domain d.example --domain e.example --domain f.example
expect_fail "bad hostname" "not a valid DNS hostname" --domain not_ok.example
expect_fail "attempts 0" "must be 1-3" --domain a.example --attempts 0
expect_fail "attempts 4" "must be 1-3" --domain a.example --attempts 4
expect_fail "timeout 2" "must be 3-10" --domain a.example --timeout 2
expect_fail "timeout 11" "must be 3-10" --domain a.example --timeout 11
expect_fail "budget exceeded" "120s budget" --domain a.example --domain b.example --domain c.example \
	--domain d.example --domain e.example --attempts 3 --timeout 10
expect_fail "unknown option" "unknown option" --domain a.example --frobnicate
# mihomo config without mixed-port
mv "$MIHOMO_CONF" /tmp/mihomo-conf.saved
printf 'mode: rule\n' > "$MIHOMO_CONF"
"$CLI" probe start --domain a.example 2>/tmp/probe-err.log || true
grep -q "no mixed-port" /tmp/probe-err.log || fail "a mihomo config without mixed-port must refuse the start"
# missing mihomo config
rm -f "$MIHOMO_CONF"
"$CLI" probe start --domain a.example 2>/tmp/probe-err.log || true
grep -q "mihomo config missing" /tmp/probe-err.log || fail "a missing mihomo config must refuse the start"
mv /tmp/mihomo-conf.saved "$MIHOMO_CONF"
echo "BOUNDARIES-OK (10 refusals)"

# ---- [3] DRYRUN ----
echo "== [3] DRYRUN prints the plan, spawns nothing"
rm -rf "$RUNDIR"
WANGUARD_ANTIDPI_DRYRUN=1 "$CLI" probe start --domain dry.example --attempts 2 --timeout 5 >/tmp/probe-dry.log 2>&1
grep -q "DRYRUN: probe plan" /tmp/probe-dry.log || fail "DRYRUN must print the plan header"
grep -q "dry.example" /tmp/probe-dry.log || fail "DRYRUN must list the domains"
grep -q "mixed-port: $MPORT" /tmp/probe-dry.log || fail "DRYRUN must name the mixed-port"
grep -q "__probe-run" /tmp/probe-dry.log || fail "DRYRUN must show the worker command"
[ ! -d "$RUNDIR" ] || fail "DRYRUN must not create $RUNDIR"
preport
[ "$(rjp_str 'r.state')" = "idle" ] || fail "DRYRUN must not write a report"
echo "DRYRUN-OK"

# ---- PATH stub curl for the classification matrix ----
mkdir -p /tmp/probebin
cat > /tmp/probebin/curl <<'STUB'
#!/bin/sh
# PATH-stub curl: https URLs get canned attempts from
# /tmp/probe-stub/<host>.<leg> (one line per attempt; the last line
# repeats), every other URL passes through to the real curl.
url=
proxy=
prev=
for a in "$@"; do
	[ "$prev" = "-x" ] && proxy=1
	case "$a" in
		https://*) url="$a" ;;
	esac
	prev="$a"
done
[ -n "$url" ] || exec /usr/bin/curl "$@"
host=$(printf '%s' "$url" | sed 's|^https://||; s|/.*$||')
leg=plain
[ -n "$proxy" ] && leg=desync
f="/tmp/probe-stub/${host}.${leg}"
if [ ! -f "$f" ]; then
	printf 'METRICS 000 0.0.0.0 0.000000 0.000000 0.000000\n'
	exit 6
fi
n=$(cat "/tmp/probe-stub/${host}.${leg}.n" 2>/dev/null || echo 0)
n=$((n + 1))
echo "$n" > "/tmp/probe-stub/${host}.${leg}.n"
spec=$(sed -n "${n}p" "$f")
[ -n "$spec" ] || spec=$(tail -n 1 "$f")
if [ "${spec%% *}" = "SLEEP" ]; then
	sleep "${spec#SLEEP }"
	spec="0 200 93.184.216.34 0.010000 0.120000 0.300000"
fi
set -- $spec
printf 'METRICS %s %s %s %s %s\n' "$2" "$3" "$4" "$5" "$6"
# the canned rc rides the exit status: the worker's `echo RC:$?` wrapper
# is the single RC source for both the real curl and this stub
exit "$1"
STUB
chmod 755 /tmp/probebin/curl
STUB_PATH="/tmp/probebin:$PATH"

OK="0 200 93.184.216.34 0.010000 0.120000 0.300000"
RESET="35 000 93.184.216.34 0.010000 0.000000 0.050000"
DROP_HANG="28 000 93.184.216.34 0.010000 0.000000 6.000000"
DROP_STALL="28 000 93.184.216.34 0.010000 0.120000 6.000000"
UNREACH="28 000 93.184.216.34 0.000000 0.000000 6.000000"
REFUSED="7 000 93.184.216.34 0.000000 0.000000 0.001000"
DNSNULL="7 000 0.0.0.0 0.000000 0.000000 0.001000"
CERTBAD="60 000 93.184.216.34 0.010000 0.000000 0.100000"
PROXYREF="7 000 127.0.0.1 0.000000 0.000000 0.001000"

probe_case() { # probe_case <name> <expect-verdict> [extra rjp assertion expr...]
	local name="$1" want="$2"
	shift 2
	preport
	local got
	got=$(rjp_str 'r.results[0].verdict')
	[ "$got" = "$want" ] || fail "$name: expected verdict $want, got $got"
	while [ $# -gt 0 ]; do
		local expr="$1"
		shift
		rjp "$expr"
	done
	echo "  $name -> $want"
}

# ---- [4] classification matrix (PATH-stub curl) ----
echo "== [4] classification matrix on the stub curl"
rm -rf "$RUNDIR"
# batch 1 (verdict table): helps x2, no_effect, breaks
stub_spec helps-reset.example plain "$RESET"
stub_spec helps-reset.example desync "$OK"
stub_spec helps-drop.example plain "$DROP_HANG"
stub_spec helps-drop.example desync "$OK"
stub_spec no-effect.example plain "$RESET"
stub_spec no-effect.example desync "$RESET"
stub_spec breaks.example plain "$OK"
stub_spec breaks.example desync "$DROP_STALL"
PATH="$STUB_PATH" "$CLI" probe start --domain helps-reset.example --domain helps-drop.example \
	--domain no-effect.example --domain breaks.example --attempts 1 --timeout 3 >/dev/null
wait_probe || fail "classification batch 1 did not finish"
rjp_str 'length(r.results)' | grep -q '^4$' || fail "expected 4 results in batch 1"
rjp_str 'r.results[0].verdict' | grep -qx 'helps' || fail "helps-reset must be helps"
rjp_str 'r.results[0].plain.class' | grep -qx 'tls_reset' || fail "plain class must be tls_reset"
rjp_str 'r.results[0].desync.class' | grep -qx 'ok' || fail "desync class must be ok"
rjp_str 'r.results[1].plain.class' | grep -qx 'tls_drop' || fail "handshake hang must classify tls_drop"
rjp_str 'r.results[1].verdict' | grep -qx 'helps' || fail "helps-drop must be helps"
rjp_str 'r.results[2].verdict' | grep -qx 'no_effect' || fail "reset on both legs must be no_effect"
rjp_str 'r.results[3].verdict' | grep -qx 'breaks' || fail "ok plain + drop desync must be breaks"
echo "  verdict table batch 1 ok (helps x2, no_effect, breaks)"
# batch 2 (path layers + odd classes): not_applicable x2, refused, cert,
# not_needed
stub_spec nap-dns.example plain "$DNSNULL"
stub_spec nap-dns.example desync "6 000 :: 0.000000 0.000000 0.001000"
stub_spec nap-unreach.example plain "$UNREACH"
stub_spec nap-unreach.example desync "$UNREACH"
stub_spec refused.example plain "$REFUSED"
stub_spec refused.example desync "$REFUSED"
stub_spec cert.example plain "$CERTBAD"
stub_spec cert.example desync "$OK"
stub_spec notneeded.example plain "$OK"
stub_spec notneeded.example desync "$OK"
PATH="$STUB_PATH" "$CLI" probe start --domain nap-dns.example --domain nap-unreach.example \
	--domain refused.example --domain cert.example \
	--domain notneeded.example --attempts 1 --timeout 3 >/dev/null
wait_probe || fail "classification batch 2 did not finish"
rjp_str 'r.results[0].verdict' | grep -qx 'not_applicable' || fail "dns null-ip on both legs must be not_applicable"
rjp_str 'r.results[0].plain.class' | grep -qx 'dns_block' || fail "0.0.0.0 must classify dns_block"
rjp_str 'r.results[1].verdict' | grep -qx 'not_applicable' || fail "syn-timeout on both legs must be not_applicable"
rjp_str 'r.results[1].plain.class' | grep -qx 'tcp_unreachable' || fail "connect timeout without TCP must be tcp_unreachable"
rjp_str 'r.results[2].verdict' | grep -qx 'inconclusive' || fail "refused on both legs must stay inconclusive"
rjp_str 'r.results[3].plain.class' | grep -qx 'tls_cert' || fail "exit 60 must classify tls_cert"
rjp_str 'r.results[3].verdict' | grep -qx 'inconclusive' || fail "cert mismatch must stay inconclusive"
rjp_str 'r.results[4].verdict' | grep -qx 'not_needed' || fail "ok on both legs must be not_needed"
echo "  classification batch 2 ok (nap x2, refused, cert, not_needed)"
# batch 3: a dead mixed-port + attempt disagreement -> inconclusive
stub_spec proxydead.example plain "$OK"
stub_spec proxydead.example desync "$PROXYREF"
stub_spec flaky.example plain "$RESET"
printf '%s\n' "$OK" >> "/tmp/probe-stub/flaky.example.plain"
stub_spec flaky.example desync "$OK"
PATH="$STUB_PATH" "$CLI" probe start --domain proxydead.example --domain flaky.example \
	--attempts 2 --timeout 3 >/dev/null
wait_probe || fail "classification batch 3 did not finish"
rjp_str 'r.results[0].desync.class' | grep -qx 'proxy_unavailable' || fail "refused loopback on the desync leg must be proxy_unavailable"
rjp_str 'r.results[0].verdict' | grep -qx 'inconclusive' || fail "a dead mixed-port must stay inconclusive"
rjp_str 'r.results[1].verdict' | grep -qx 'inconclusive' || fail "attempt disagreement must be inconclusive"
rjp_str 'r.results[1].reason' | grep -q "disagree" || fail "the disagreement must be named in the reason"
echo "  proxy_unavailable + attempt disagreement ok"
# the strategy argv lands in the report and status agrees it is current
rjp_str 'length(r.strategy_argv)' | grep -q '^5$' || fail "the report must carry the 5 base words as the strategy argv"
grab
[ "$(jp_str 's.probe.state')" = "done" ] || fail "status must see the done report"
[ "$(jp 's.probe.strategy_current')" = "true" ] || fail "strategy_current must be true for the untouched config"
[ "$(jp 'length(s.probe.verdicts)')" = "2" ] || fail "status verdicts must mirror the report"
echo "CLASSIFICATION-MATRIX-OK (12 domains, every class + every verdict)"

# ---- [5] lifecycle ----
echo "== [5] lifecycle: start / double-start / cancel / stale"
rm -rf "$RUNDIR" /tmp/probe-stub
stub_spec slow.example plain "SLEEP 25"
stub_spec slow.example desync "SLEEP 25"
PATH="$STUB_PATH" "$CLI" probe start --domain slow.example --attempts 1 --timeout 3 >/dev/null
sleep 2
preport
[ "$(rjp_str 'r.state')" = "running" ] || fail "expected running right after the start"
[ "$(rjp_str 'length(r.results)')" = "0" ] || fail "expected no results yet"
grab
[ "$(jp_str 's.probe.state')" = "running" ] || fail "status must see running"
[ "$(jp_str 's.probe.progress.done')" = "0" ] || fail "expected progress 0/N"
[ "$(jp_str 's.probe.progress.total')" = "1" ] || fail "expected progress total 1"
# double start refused
RC=0
PATH="$STUB_PATH" "$CLI" probe start --domain slow.example --attempts 1 --timeout 3 >/dev/null 2>/tmp/probe-err.log || RC=$?
[ "$RC" != 0 ] || fail "a second start must be refused while one is running"
grep -q "already running" /tmp/probe-err.log || fail "the refusal must say 'already running'"
# cancel
"$CLI" probe cancel >/dev/null
sleep 1
preport
[ "$(rjp_str 'r.state')" = "cancelled" ] || fail "cancel must leave state cancelled"
grab
[ "$(jp_str 's.probe.state')" = "cancelled" ] || fail "status must see cancelled"
# cancel with nothing running
RC=0
"$CLI" probe cancel >/dev/null 2>&1 || RC=$?
[ "$RC" != 0 ] || fail "cancel without a running probe must fail"
# a worker that died hard (kill -9, crash) leaves a running report behind:
# the next reader must sweep the pidfile and correct the state
rm -rf "$RUNDIR"
rm -f /tmp/probe-stub/slow.example.plain.n /tmp/probe-stub/slow.example.desync.n
PATH="$STUB_PATH" "$CLI" probe start --domain slow.example --attempts 1 --timeout 3 >/dev/null
sleep 2
preport
WPID=$(rjp_str 'r.pid')
[ "$WPID" != "null" ] && [ -n "$WPID" ] || fail "the running report must carry the worker pid"
kill -9 "$WPID" 2>/dev/null
sleep 1
preport
[ "$(rjp_str 'r.state')" = "interrupted" ] || fail "a dead worker must correct the report to interrupted (got $(rjp_str 'r.state'))"
grab
[ "$(jp_str 's.probe.state')" = "interrupted" ] || fail "status must see interrupted"
echo "LIFECYCLE-OK (start/double/cancel/crash-corrected)"

# ---- [6] status probe key: strategy_current flip ----
echo "== [6] status probe key (strategy_current)"
uci add_list "$CONF.engine.nfqws2_opt=--filter-tcp=443"
uci commit "$CONF"
grab
[ "$(jp 's.probe.strategy_current')" = "false" ] || fail "a strategy change must flip strategy_current to false"
jp 's.probe' | grep -q "STALE" || : # JSON has no banner; the human line is checked below
"$CLI" status 2>/dev/null | grep -q "STALE strategy" || fail "the human status must mark a stale strategy"
uci delete "$CONF.engine.nfqws2_opt"
uci commit "$CONF"
grab
[ "$(jp 's.probe.strategy_current')" = "true" ] || fail "reverting the strategy must restore strategy_current"
echo "STATUS-PROBE-OK (verdicts, strategy_current flip, human STALE banner)"

# ---- [7] live plumbing (real mihomo + TLS sink + engine) ----
echo "== [7] live plumbing"
LIVE=1
nft add table inet devprobe129 2>/dev/null || LIVE=0
if [ "$LIVE" = 1 ]; then
	nft add chain inet devprobe129 e '{ type filter hook postrouting priority 400; }' 2>/dev/null || LIVE=0
	nft add rule inet devprobe129 e ip daddr 192.0.2.1 counter queue num 305 bypass 2>/dev/null || LIVE=0
	nft delete table inet devprobe129 2>/dev/null || true
fi
if [ "$LIVE" != 1 ]; then
	echo "PROBE-LIVE-SKIP (host kernel lacks NFQUEUE - live matrix is router acceptance only)"
	echo "PROBE-TEST-OK (structural)"
	exit 0
fi
# sink: uhttpd with the committed test certificate (CN=sink.test), on 443.
# The sink alias rides 192.0.2.7 on lo: mihomo skips SO_MARK on 127/8
# dials (verified: the mark never reaches postrouting for loopback), and
# 192.168/10/172.16 sit in the scope table's local_v4 set - TEST-NET-1 is
# neither, so the desync leg carries the routing mark and ticks the queue.
SINKDIR=/tmp/probe-sink
mkdir -p "$SINKDIR/www"
echo "hello-sink" > "$SINKDIR/www/index.html"
cp /tests/fixtures/probe-sink/sink.crt "$SINKDIR/sink.crt"
cp /tests/fixtures/probe-sink/sink.key "$SINKDIR/sink.key"
ip addr add 192.0.2.7/32 dev lo 2>/dev/null || true
uhttpd -s 0.0.0.0:443 -C "$SINKDIR/sink.crt" -K "$SINKDIR/sink.key" -h "$SINKDIR/www" -r sink >/tmp/probe-uh.log 2>&1 &
UH_PID=$!
sleep 1
netstat -lnt 2>/dev/null | grep -q ':443 ' || fail "the TLS sink did not come up (log: $(tail -2 /tmp/probe-uh.log))"
echo "192.0.2.7 sink.test proxy.test" >> /etc/hosts
curl -s -m 6 --cacert "$SINKDIR/sink.crt" -o /dev/null -w '%{http_code}' https://sink.test/ | grep -q 200 \
	|| fail "plain curl to the sink must succeed before the probe"
# real pinned mihomo: mixed-port + controller + routing-mark + rules
curl -sSL --retry 5 --retry-all-errors --retry-delay 3 -o /tmp/probe-mihomo.gz \
	"https://github.com/MetaCubeX/mihomo/releases/download/v${MIHOMO_VERSION}/mihomo-linux-amd64-v${MIHOMO_VERSION}.gz" >/dev/null
echo "${MIHOMO_SHA256}  /tmp/probe-mihomo.gz" | sha256sum -c - >/dev/null || fail "mihomo.gz sha256 mismatch"
gzip -dc /tmp/probe-mihomo.gz > /usr/bin/mihomo
chmod 755 /usr/bin/mihomo
mkdir -p /etc/mihomo /usr/share/mihomo
cat > "$MIHOMO_CONF" <<EOF
mixed-port: $MPORT
external-controller: 127.0.0.1:$APIPORT
secret: probe-secret
routing-mark: 268435456
mode: rule
log-level: warning
hosts:
  sink.test: 192.0.2.7
  proxy.test: 192.0.2.7
dns:
  use-hosts: true
  nameserver:
    - 8.8.8.8
proxies:
  - name: alt
    type: direct
rules:
  - DOMAIN,proxy.test,alt
  - MATCH,DIRECT
EOF
mihomo -f "$MIHOMO_CONF" -d /usr/share/mihomo >/tmp/probe-mihomo.log 2>&1 &
M_PID=$!
i=0
while [ $i -lt 30 ]; do
	netstat -lnt 2>/dev/null | grep -q ":$MPORT " && break
	i=$((i + 1))
	sleep 1
done
netstat -lnt 2>/dev/null | grep -q ":$MPORT " || fail "mihomo mixed-port did not come up (log: $(tail -2 /tmp/probe-mihomo.log))"
# the real engine behind the scope table (a real strategy word so the
# sink also proves it tolerates a desynced hello)
uci add_list "$CONF.engine.nfqws2_opt=--filter-tcp=443"
uci add_list "$CONF.engine.nfqws2_opt=--payload=tls_client_hello"
uci add_list "$CONF.engine.nfqws2_opt=--lua-desync=multisplit:pos=midsld"
uci commit "$CONF"
"$CLI" nft-apply >/dev/null
set -- $("$CLI" engine-cmdline)
prog=$1
shift
"$prog" "$@" >/tmp/probe-engine.log 2>&1 &
ENG_PID=$!
sleep 3
kill -0 "$ENG_PID" 2>/dev/null || fail "engine died on the argv (log: $(tail -3 /tmp/probe-engine.log))"
ENGINE_PID0=$ENG_PID
UCI_BEFORE=$(uci -q show "$CONF" 2>/dev/null | sort)
# counter flat on a plain curl (unmarked traffic never enters the queue)
grab
PKT0=$(jp 's.nft.counters.tcp.packets')
curl -s -m 8 --cacert "$SINKDIR/sink.crt" -o /dev/null https://sink.test/ || fail "plain curl failed"
grab
PKT1=$(jp 's.nft.counters.tcp.packets')
[ "$PKT0" = "$PKT1" ] || fail "a plain curl must not tick the queue counter ($PKT0 -> $PKT1)"
# the probe: sink.test -> route direct, both legs ok -> not_needed
# (CURL_CA_BUNDLE rides into the worker env: the committed test certificate
# is the trust anchor for the sink on both legs)
rm -rf "$RUNDIR"
export CURL_CA_BUNDLE="$SINKDIR/sink.crt"
"$CLI" probe start --domain sink.test --attempts 1 --timeout 8 >/dev/null
wait_probe || fail "the sink.test probe did not finish"
rjp_str 'r.results[0].verdict' | grep -qx 'not_needed' || fail "both legs ok on the sink must be not_needed (got $(rjp_str 'r.results[0].verdict'))"
rjp_str 'r.results[0].route.state' | grep -qx 'direct' || fail "sink.test must route DIRECT (got $(rjp_str 'r.results[0].route.state'))"
rjp_str 'r.results[0].plain.class' | grep -qx 'ok' || fail "the plain leg must be ok on the sink"
rjp_str 'r.results[0].desync.class' | grep -qx 'ok' || fail "the desync leg must be ok on the sink"
# #163: the desync leg must really ride mihomo - its curl talks to the
# mixed port, so remote_ip is the loopback proxy, never the sink itself
# (--noproxy '*' once overrode -x and both legs went direct)
rjp_str 'r.results[0].desync.attempts[0].remote_ip' | grep -qx '127.0.0.1' \
	|| fail "the desync leg must connect through the mihomo mixed port (remote_ip $(rjp_str 'r.results[0].desync.attempts[0].remote_ip'))"
rjp_str 'r.results[0].plain.attempts[0].remote_ip' | grep -qvx '127.0.0.1' \
	|| fail "the plain leg must go direct, not through the proxy"
grab
PKT2=$(jp 's.nft.counters.tcp.packets')
[ "$PKT2" -gt "$PKT1" ] 2>/dev/null || fail "the mihomo leg must tick the queue counter ($PKT1 -> $PKT2)"
[ "$ENGINE_PID0" = "$ENG_PID" ] || fail "the probe must not touch the engine"
UCI_AFTER=$(uci -q show "$CONF" 2>/dev/null | sort)
[ "$UCI_BEFORE" = "$UCI_AFTER" ] || fail "the probe must not mutate UCI"
echo "  sink.test -> not_needed, route direct, counter $PKT1 -> $PKT2"
# proxy.test -> routes through the named direct outbound 'alt' -> inconclusive
"$CLI" probe start --domain proxy.test --attempts 1 --timeout 5 >/dev/null
wait_probe || fail "the proxy.test probe did not finish"
rjp_str 'r.results[0].route.state' | grep -qx 'proxy' || fail "proxy.test must route through 'alt' (got $(rjp_str 'r.results[0].route.state'))"
rjp_str 'r.results[0].verdict' | grep -qx 'inconclusive' || fail "a proxied domain must stay inconclusive"
rjp_str 'r.results[0].reason' | grep -q "proxy chain" || fail "the reason must name the proxy chain"
rjp_str 'r.results[0].desync' | grep -q "null" || fail "the desync leg must be skipped on a proxy route"
echo "  proxy.test -> inconclusive (proxy chain named, desync skipped)"
# missing.test -> mihomo cannot connect -> plain still answers -> not_applicable
"$CLI" probe start --domain missing.test --attempts 1 --timeout 5 >/dev/null
wait_probe || fail "the missing.test probe did not finish"
rjp_str 'r.results[0].route.state' | grep -qx 'no_connection' || fail "missing.test must show no_connection (got $(rjp_str 'r.results[0].route.state'))"
rjp_str 'r.results[0].verdict' | grep -qx 'not_applicable' || fail "a dead route + plain dns_block must be not_applicable"
echo "  missing.test -> not_applicable (no_connection + plain dns_block)"
# zero mutations, final: engine still alive, table still present
kill -0 "$ENG_PID" 2>/dev/null || fail "the engine must survive the whole probe session"
grab
[ "$(jp 's.nft.table_present')" = "true" ] || fail "the scope table must survive"
echo "LIVE-PLUMBING-OK (not_needed/direct/proxy/no_connection, counter ticks, zero mutations)"

# ---- cleanup ----
kill "$ENG_PID" 2>/dev/null || true
kill "$M_PID" 2>/dev/null || true
kill "$UH_PID" 2>/dev/null || true
ENG_PID=
M_PID=
UH_PID=
"$CLI" nft-flush >/dev/null 2>&1 || true
cp /tmp/probe-conf.default "$CONF"
uci commit "$CONF" 2>/dev/null || true

echo "PROBE-TEST-OK"
