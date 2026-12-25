#!/bin/sh
# tests/test-lists.sh - bulk whitelist groundwork (issue #136, phase 1).
# Runs INSIDE an OpenWrt container, no capabilities needed:
#
#   docker run --rm -v <out>:/out:ro -v <tests>:/tests:ro \
#     openwrt/rootfs:x86_64-25.12.6 sh /tests/test-lists.sh
#
# Matrix:
#   [1] engine-cmdline byte-golden: default config and a manual whitelist
#       config render exactly tests/fixtures/golden-cmdline-*.txt
#   [2] hostname classifier parity: the SHIPPED valid_hostname() (character
#       scan) agrees with the former regex on a fixed corpus (punycode, case,
#       CRLF, spaces, label/name length limits, hyphen and dot placement)
#       and on a seeded random corpus
#   [3] classifier speed: 10k hostnames, scan vs regex (the scan must be at
#       least 10x faster; spike #71 measured ~100x)
#   [4] atomic list write: whitelist-refresh swaps the file by rename (new
#       inode), leaves no temp file, keeps 0644, line count == configured
#       domains; a reader looping during repeated refreshes only ever sees
#       a complete old or new list
#   [5] policy list files take the same atomic path
# Phase 2 (file domain sources, /etc/wanguard-antidpi/lists.d/*.list):
#   [6] normalisation (CRLF, case, trailing dot, comments) + per-source
#       counters + merged render with the UCI core
#   [7] file sources never change the engine argv (golden)
#   [8] 10k source gate: hostlist lines == merged == whitelist-status
#   [9] guard: junk-heavy / empty sources are rejected loudly and left out,
#       the shared hostlist is untouched; max_reject_pct tunes the limit;
#       removing a source file is the rollback
#   [10] lists-status --json / status --json: counters, no domain arrays
set -u

CLI=/usr/bin/wanguard-antidpi
BASE=/usr/share/wanguard-antidpi
HOSTLIST=$BASE/whitelist.hosts
FIX=/tests/fixtures
W=/tmp/lists136
mkdir -p "$W"

fail() {
	echo "LISTS-TEST-FAIL: $1"
	exit 1
}

set -- /out/wanguard-antidpi-*.apk
[ -f "$1" ] || fail "no package in /out"
apk add --allow-untrusted "$@" >/dev/null || fail "package install failed"
echo "== package installed: $("$CLI" version)"

# ---- [1] engine-cmdline byte-golden ----
"$CLI" engine-cmdline > "$W/cl-default.txt" 2>"$W/err.txt" || fail "engine-cmdline (default) exited nonzero: $(cat "$W/err.txt")"
cmp -s "$W/cl-default.txt" "$FIX/golden-cmdline-default.txt" \
	|| fail "default engine-cmdline differs from the golden:
$(diff "$FIX/golden-cmdline-default.txt" "$W/cl-default.txt")"

uci set wanguard-antidpi.whitelist=whitelist
uci set wanguard-antidpi.whitelist.enabled='1'
uci add_list wanguard-antidpi.whitelist.domains='example.com'
uci add_list wanguard-antidpi.whitelist.domains='example.org'
uci add_list wanguard-antidpi.engine.nfqws2_opt='--filter-tcp=443'
uci add_list wanguard-antidpi.engine.nfqws2_opt='--payload=tls_client_hello'
uci add_list wanguard-antidpi.engine.nfqws2_opt='--lua-desync=multisplit:pos=2'
uci commit wanguard-antidpi
"$CLI" engine-cmdline > "$W/cl-manual.txt" 2>"$W/err.txt" || fail "engine-cmdline (manual whitelist) exited nonzero: $(cat "$W/err.txt")"
cmp -s "$W/cl-manual.txt" "$FIX/golden-cmdline-whitelist.txt" \
	|| fail "manual whitelist engine-cmdline differs from the golden:
$(diff "$FIX/golden-cmdline-whitelist.txt" "$W/cl-manual.txt")"
echo "GOLDEN-OK (default + manual whitelist argv byte-identical)"

# ---- [2]/[3] classifier parity + speed against the shipped function ----
# the function is cut out of the installed CLI so the test exercises the
# exact shipped code, not a copy
sed -n '/^function valid_hostname(h) {$/,/^}$/p' "$CLI" > "$W/scan.uc"
[ -s "$W/scan.uc" ] || fail "valid_hostname() not found in $CLI"

cat > "$W/parity.uc" <<'EOF'
function regex_hostname(h) {
	if (h == null || length(h) == 0 || length(h) > 253)
		return false;
	return match(h, /^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/) != null;
}

function rep(s, n) {
	let o = '';
	for (let i = 0; i < n; i++)
		o = o + s;
	return o;
}

let l63 = rep('a', 63);
let l64 = rep('a', 64);
// 253 = four labels: 63+1+63+1+63+1+61
let n253 = l63 + '.' + l63 + '.' + l63 + '.' + rep('b', 61);
let fixed = [
	'example.com', 'EXAMPLE.COM', 'Ex-Ample.CoM', 'a.b', 'a1.b2', '1.2',
	'xn--d1acufc.xn--p1ai', 'xn--80ak6aa92e.com', 'sub.domain.example.co.uk',
	'a--b.com', 'a-b-c.d-e', '0-0.0-0',
	'', 'com', 'localhost', '.example.com', 'example.com.', 'example..com',
	'-example.com', 'example-.com', 'example.-com', 'example.com-',
	'exa mple.com', ' example.com', 'example.com ', 'example.com\r',
	'example.com\n', 'example.com\r\n', '\texample.com', 'ex_ample.com',
	'example.com/', 'example.com:443', '*.example.com', 'пример.рф',
	'exämple.com', '-', '.', '..', 'a.', '.a', 'a..b',
	l63 + '.com', l64 + '.com', 'com.' + l63, 'com.' + l64,
	n253, n253 + 'b', 'x' + n253,
	rep('a.', 126) + 'a', rep('a.', 127) + 'a'
];

let bad = 0;
function check(h) {
	let a = valid_hostname(h);
	let b = regex_hostname(h);
	if (a !== b) {
		bad++;
		if (bad <= 10)
			print(sprintf('MISMATCH %J scan=%J regex=%J\n', h, a, b));
	}
}
for (let i = 0; i < length(fixed); i++)
	check(fixed[i]);

// deliberate deviation: the C regex engine stops at a NUL byte, so the
// old check accepted 'example.c<NUL>m' (it only saw 'example.c'); the scan
// rejects any NUL - stricter, and the file render can never carry one
let nul = ['example.c\u0000m', 'example.com\u0000', '\u0000example.com'];
for (let i = 0; i < length(nul); i++)
	if (valid_hostname(nul[i]) !== false) {
		bad++;
		print(sprintf('NUL ACCEPTED %J\n', nul[i]));
	}

// seeded random corpus over the interesting alphabet
// seeded LCG (base ucode has no srand/rand without the math module)
let seed = 136;
function rand() { seed = (seed * 1103515245 + 12345) % 2147483648; return seed >> 8; }
let alpha = 'aZ09-.._ \r\nx';
for (let i = 0; i < 5000; i++) {
	let n = 1 + (rand() % 12);
	let s = '';
	for (let j = 0; j < n; j++) {
		let k = rand() % length(alpha);
		s = s + substr(alpha, k, 1);
	}
	check(s);
}
print(sprintf('PARITY corpus=%d mismatches=%d\n', length(fixed) + length(nul) + 5000, bad));
if (bad > 0)
	exit(1);

// speed: 10k realistic hostnames
let hosts = [];
for (let i = 0; i < 10000; i++)
	push(hosts, sprintf('host%d-cdn.region%d.example%d.com', i, i % 50, i % 7));
let t0 = clock(true);
for (let i = 0; i < length(hosts); i++)
	if (!valid_hostname(hosts[i]))
		exit(2);
let t1 = clock(true);
for (let i = 0; i < length(hosts); i++)
	if (!regex_hostname(hosts[i]))
		exit(3);
let t2 = clock(true);
function ms(a, b) { return (b[0] - a[0]) * 1000 + (b[1] - a[1]) / 1000000; }
let scan = ms(t0, t1), rx = ms(t1, t2);
print(sprintf('SPEED 10k scan=%dms regex=%dms ratio=%.1fx\n', scan, rx, rx / (scan > 0 ? scan : 1)));
if (rx < scan * 10)
	exit(4);
EOF
cat "$W/scan.uc" "$W/parity.uc" > "$W/run.uc"
out=$(ucode "$W/run.uc" 2>&1); rc=$?
printf '%s\n' "$out"
case $rc in
	0) ;;
	1) fail "classifier parity broken" ;;
	2|3) fail "a valid hostname of the speed corpus was rejected" ;;
	4) fail "the character scan is not 10x faster than the regex" ;;
	*) fail "classifier harness crashed (rc $rc)" ;;
esac
echo "CLASSIFIER-OK"

# ---- [4] atomic whitelist write ----
gen_domains() { # gen_domains <n> <tag>
	i=0
	while [ "$i" -lt "$1" ]; do
		echo "add_list wanguard-antidpi.whitelist.domains='h$i.$2.example.com'"
		i=$((i + 1))
	done
}
set_whitelist() { # set_whitelist <n> <tag>
	{
		echo "delete wanguard-antidpi.whitelist.domains"
		gen_domains "$1" "$2"
	} | uci batch >/dev/null
	uci commit wanguard-antidpi
}

N1=2000
N2=3000
set_whitelist "$N1" one
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "whitelist-refresh failed: $(cat "$W/err.txt")"
[ "$(grep -c . "$HOSTLIST")" = "$N1" ] || fail "hostlist holds $(grep -c . "$HOSTLIST") lines, want $N1"
ino1=$(ls -i "$HOSTLIST" | awk '{print $1}')
mode=$(ls -l "$HOSTLIST" | cut -c1-10)
[ "$mode" = "-rw-r--r--" ] || fail "hostlist mode $mode, want -rw-r--r--"
ls "$BASE"/*.tmp >/dev/null 2>&1 && fail "temp file left behind: $(ls "$BASE"/*.tmp)"

set_whitelist "$N2" two
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "whitelist-refresh failed: $(cat "$W/err.txt")"
[ "$(grep -c . "$HOSTLIST")" = "$N2" ] || fail "hostlist holds $(grep -c . "$HOSTLIST") lines, want $N2"
ino2=$(ls -i "$HOSTLIST" | awk '{print $1}')
[ "$ino1" != "$ino2" ] || fail "hostlist inode unchanged ($ino1) - file was rewritten in place, not swapped"
echo "ATOMIC-SWAP-OK (inode $ino1 -> $ino2, 0644, no temp file)"

# reader race: refresh alternates N1/N2 while a reader counts lines; every
# observation must be a complete list
"$CLI" whitelist-refresh >/dev/null 2>&1
rm -f "$W/seen" "$W/stop"
(
	while [ ! -f "$W/stop" ]; do
		grep -c . "$HOSTLIST" 2>/dev/null >> "$W/seen"
	done
) &
reader=$!
round=0
while [ "$round" -lt 6 ]; do
	if [ $((round % 2)) = 0 ]; then set_whitelist "$N1" one; else set_whitelist "$N2" two; fi
	"$CLI" whitelist-refresh >/dev/null 2>&1 || fail "whitelist-refresh failed in race round $round"
	round=$((round + 1))
done
touch "$W/stop"
wait "$reader"
obs=$(grep -c . "$W/seen")
torn=$(grep -v -x -e "$N1" -e "$N2" "$W/seen" | sort -u | tr '\n' ' ')
[ "$obs" -gt 0 ] || fail "the race reader made no observations"
[ -z "$torn" ] || fail "reader saw torn lists (line counts: $torn)"
echo "ATOMIC-RACE-OK ($obs reads, only $N1/$N2 observed)"

# ---- [5] policy list files: same atomic path ----
uci batch >/dev/null <<'EOF'
set wanguard-antidpi.list_media=domainlist
set wanguard-antidpi.list_media.name='media'
add_list wanguard-antidpi.list_media.domains='video.example.com'
add_list wanguard-antidpi.list_media.domains='cdn.example.net'
set wanguard-antidpi.pol_media=policy
set wanguard-antidpi.pol_media.priority='10'
set wanguard-antidpi.pol_media.domainlist='list_media'
set wanguard-antidpi.pol_media.action='bypass'
set wanguard-antidpi.pol_media.proto='tcp'
EOF
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "whitelist-refresh (policy) failed: $(cat "$W/err.txt")"
PL=$BASE/lists/list_media.hosts
[ -f "$PL" ] || fail "policy list file not rendered: $PL"
printf 'cdn.example.net\nvideo.example.com\n' | cmp -s - "$PL" || fail "policy list content: $(cat "$PL")"
[ "$(ls -l "$PL" | cut -c1-10)" = "-rw-r--r--" ] || fail "policy list mode $(ls -l "$PL" | cut -c1-10), want -rw-r--r--"
pino1=$(ls -i "$PL" | awk '{print $1}')
uci add_list wanguard-antidpi.list_media.domains='img.example.org'
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null 2>&1 || fail "whitelist-refresh (policy, 2nd) failed"
pino2=$(ls -i "$PL" | awk '{print $1}')
[ "$pino1" != "$pino2" ] || fail "policy list rewritten in place (inode $pino1)"
ls "$BASE"/lists/*.tmp >/dev/null 2>&1 && fail "policy temp file left behind"
echo "POLICY-ATOMIC-OK (inode $pino1 -> $pino2)"

# ======== phase 2: file domain sources (lists.d) ========
LD=/etc/wanguard-antidpi/lists.d
[ -d "$LD" ] || fail "package does not ship $LD"
[ "$(ls -ld "$LD" | cut -c1-10)" = "drwxr-xr-x" ] || fail "$LD mode $(ls -ld "$LD" | cut -c1-10), want drwxr-xr-x"

# back to the manual whitelist of [1]: no policy, two UCI domains
uci -q delete wanguard-antidpi.pol_media
uci -q delete wanguard-antidpi.list_media
{
	echo "delete wanguard-antidpi.whitelist.domains"
	echo "add_list wanguard-antidpi.whitelist.domains='example.com'"
	echo "add_list wanguard-antidpi.whitelist.domains='example.org'"
} | uci batch >/dev/null
uci commit wanguard-antidpi

# ---- [6] normalisation + counters + merged render ----
printf '%s\r\n' '# media sources' 'Video.Example.NET' 'cdn.example.net.' '' \
	'  img.example.net  # inline comment' 'video.example.net' \
	'0.0.0.0 ads.example.net' > "$LD/media.list"
printf '%s\n' 'shop.example.io' 'pay.example.io' '*.wild.example.io' > "$LD/shop.list"
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "whitelist-refresh with sources failed: $(cat "$W/err.txt")"
printf '%s\n' cdn.example.net example.com example.org img.example.net pay.example.io shop.example.io video.example.net \
	| cmp -s - "$HOSTLIST" || fail "merged hostlist with sources:
$(cat "$HOSTLIST")"
grep -q 'lists.d/media.list rejected e.g.: 0.0.0.0 ads.example.net' "$W/err.txt" \
	|| fail "refresh did not report the rejected hosts-format line: $(cat "$W/err.txt")"
"$CLI" lists-status > "$W/ls.txt" || fail "lists-status exited nonzero"
grep -q '^media.list: ok lines=5 accepted=3 rejected=1 duplicates=1 ' "$W/ls.txt" || fail "media.list counters: $(cat "$W/ls.txt")"
grep -q '^shop.list: ok lines=3 accepted=2 rejected=1 duplicates=0 ' "$W/ls.txt" || fail "shop.list counters: $(cat "$W/ls.txt")"
echo "SOURCES-MERGE-OK (CRLF/case/trailing dot/comments normalised, junk counted)"

# ---- [7] golden: file sources never touch the argv ----
"$CLI" engine-cmdline > "$W/cl-files.txt" 2>"$W/err.txt" || fail "engine-cmdline with sources exited nonzero"
cmp -s "$W/cl-files.txt" "$FIX/golden-cmdline-whitelist.txt" \
	|| fail "engine-cmdline changed with file sources:
$(diff "$FIX/golden-cmdline-whitelist.txt" "$W/cl-files.txt")"
echo "GOLDEN-FILES-OK"

# ---- [8] gate: 10k source -> file lines == merged == status ----
awk 'BEGIN { for (i = 0; i < 10000; i++) printf "n%d.bulk%d.example.com\n", i, i % 97 }' > "$LD/bulk.list"
t0=$(date +%s)
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "whitelist-refresh (10k) failed: $(cat "$W/err.txt")"
t1=$(date +%s)
want=$((10000 + 7))
got=$(grep -c . "$HOSTLIST")
[ "$got" = "$want" ] || fail "10k gate: hostlist has $got lines, want $want"
"$CLI" whitelist-status > "$W/ws.txt"
grep -qx "merged: $want unique host(s)" "$W/ws.txt" || fail "10k gate: whitelist-status merged: $(grep merged "$W/ws.txt")"
grep -qx "file: present ($want hosts)" "$W/ws.txt" || fail "10k gate: whitelist-status file: $(grep '^file' "$W/ws.txt")"
grep -q "^files: 3 source(s) in $LD, 3 accepted, 0 rejected" "$W/ws.txt" || fail "whitelist-status files line: $(grep '^files' "$W/ws.txt")"
echo "GATE-10K-OK (file == merged == status == $want, refresh $((t1 - t0))s)"

# ---- [9] guard: a broken source is left out, the rest stays ----
cp "$HOSTLIST" "$W/before.hosts"
printf '%s\n' 'good.example.dev' '0.0.0.0 a.example.dev' '0.0.0.0 b.example.dev' 'http://c.example.dev/' > "$LD/junk.list"
: > "$LD/empty.list"
"$CLI" whitelist-refresh >/dev/null 2>"$W/err.txt" || fail "a broken source must not fail the refresh: $(cat "$W/err.txt")"
cmp -s "$W/before.hosts" "$HOSTLIST" || fail "a rejected source changed the shared hostlist"
grep -q 'lists.d/junk.list: 1 accepted, 3 rejected.*SOURCE REJECTED (75% of entries rejected (limit 50%))' "$W/err.txt" \
	|| fail "junk source not rejected loudly: $(cat "$W/err.txt")"
grep -q 'lists.d/empty.list: .*SOURCE REJECTED (no entries)' "$W/err.txt" || fail "empty source not rejected loudly"
uci set wanguard-antidpi.whitelist.max_reject_pct='80'
uci commit wanguard-antidpi
"$CLI" whitelist-refresh >/dev/null 2>&1 || fail "refresh with max_reject_pct=80 failed"
grep -qx 'good.example.dev' "$HOSTLIST" || fail "max_reject_pct=80 must accept junk.list (75% rejected)"
uci delete wanguard-antidpi.whitelist.max_reject_pct
uci commit wanguard-antidpi
rm -f "$LD/junk.list" "$LD/empty.list"
"$CLI" whitelist-refresh >/dev/null 2>&1
cmp -s "$W/before.hosts" "$HOSTLIST" || fail "removing the sources did not restore the hostlist (rollback path)"
echo "SOURCE-GUARD-OK (rejected sources isolated, threshold tunable, rollback by rm)"

# ---- [10] machine surfaces: counters, never domain arrays ----
"$CLI" lists-status --json > "$W/ls.json" || fail "lists-status --json exited nonzero"
ucode -e "import { readfile } from 'fs'; let s = json(readfile('$W/ls.json'));
	if (s.max_reject_pct != 50 || length(s.sources) != 3) exit(1);
	for (let x in s.sources) if (x.domains != null) exit(2);
	let b = filter(s.sources, (x) => x.name == 'bulk.list')[0];
	if (b.accepted != 10000 || b.state != 'ok') exit(3);" || fail "lists-status --json shape (rc $?)"
"$CLI" status --json > "$W/st.json" 2>/dev/null || :
ucode -e "import { readfile } from 'fs'; let s = json(readfile('$W/st.json'));
	let w = s.whitelist; if (w == null || length(w.sources) != 3) exit(1);
	for (let x in w.sources) if (x.domains != null) exit(2);
	if (length(readfile('$W/st.json')) > 200000) exit(3);" || fail "status --json whitelist.sources (rc $?)"
echo "SURFACES-OK (lists-status/status --json carry counters only)"
rm -f "$LD"/*.list
echo "LISTS-TEST-OK"
