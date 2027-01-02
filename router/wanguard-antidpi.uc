#!/usr/bin/ucode
// wanguard-antidpi - control CLI (ucode-first base, issue #67).
// Single control surface for the nfqws2 engine: the init script (a thin sh
// shim - the rc.common contract forces sh there) drives it, the container
// test matrix (#63) asserts against it, blockcheck sessions read the exact
// engine command line.
//
// Language policy: all router-side logic lives here, in ucode (see
// docs/ARCHITECTURE.md). POSIX sh remains only in the init shim and in the
// host/CI tooling that never runs on the router.
//
// Subcommands (ARGV):
//   version         package version stamp (default action)
//   engine-version  first line of `nfqws2 --version`
//   engine-cmdline  full nfqws2 argv, one argument per line (frozen contract:
//                   exactly what the init shim starts, byte-for-byte)
//   nft-render      print the rendered nft ruleset (template + UCI engine/
//                   tunnel options: qnum, fwmark, proxy_servers set elements)
//                   plus the forward-source scope (config source sections,
//                   issue #102 - empty render without any)
//   nft-apply       apply the table (idempotent; DRYRUN-aware)
//   nft-flush       delete the table (idempotent; DRYRUN-aware)
//   mark-install    inject routing-mark into the mihomo config (issue #60):
//                   backup -> one root-level line -> mihomo -t -> live REST
//                   reload when mihomo is running; idempotent; DRYRUN-aware
//   mark-ensure     non-fatal mark-install used by the init shim (respects
//                   the no-mark disarm stamp)
//   mark-remove     restore the config (backup default, surgical line removal
//                   when no backup) + live reload; arms the disarm stamp so
//                   the next start does not re-inject; DRYRUN-aware
//   mark-status     machine-readable state: mark / install-on-start / backup /
//                   mihomo / config / api (one `key: value` per line)
//   tunnel-update   resolve tunnel.hosts (nslookup), refresh the resolver-
//                   managed proxy_resolved UCI list with per-IP expiry
//                   (state file), re-apply the table only when the set really
//                   changed and the table lives (issue #62); DRYRUN-aware
//   tunnel-status   machine-readable tunnel state (hosts/resolved/cron/table)
//   cron-install    ensure the periodic tunnel-update line in /etc/crontabs/
//                   root (busybox crond reloads changed files itself)
//   cron-remove     drop the cron line (service stop)
//   whitelist-refresh  render the merged domain set (whitelist.domains +
//                      domainlist sections, #82, lists.d/*.list, #136) into
//                   the engine hostlist file and whitelist.networks +
//                   lists.d/*.nets into whitelist.ips (atomic swaps)
//                   (issue #70); whitelist mode off -> removes the file
//                   (blanket mode); DRYRUN-aware
//   whitelist-reload   whitelist-refresh + SIGHUP to a running engine (nfqws2
//                   re-reads its lists on HUP - no restart, no dropped
//                   connections; verified against the pinned binary)
//   whitelist-status   machine-readable whitelist state
//   lists-status [--json]  per-file domain sources under lists.d (issue
//                   #136): name / mtime / lines / accepted / rejected /
//                   state + rejected-line samples; counters only, never
//                   the domain arrays
//   apply [--check]  idempotent orchestration behind the LuCI page (issue
//                   #77): mark-ensure -> tunnel-update -> nft-apply ->
//                   whitelist-refresh -> engine (restart-vs-SIGHUP per the
//                   #70 evidence: list content = HUP, strategy words =
//                   restart through the init script). Before every restart
//                   the exact new argv is preflighted in validate-only mode
//                   (`nfqws2 --intercept=0`, issue #126: no queue is bound);
//                   a rejected argv never restarts the engine - exit 1 with
//                   the engine's own reason, the old engine keeps running.
//                   A --lua-desync= without --payload= in its block is
//                   warned (legal but inert). Exit codes: 0 ok,
//                   1 validation failure, 2 partial (a non-fatal step kept
//                   a fallback). --check = read-only preflight (human or
//                   --json report); repeated apply without config changes
//                   = no-op
//   status [--json]  read-only state surface for the LuCI page (issue #76):
//                   service/engine/nft/scope/tunnel/whitelist/mihomo/
//                   pending/events in one call; --json = one JSON document
//                   (stable keys), default = human key: value lines. Every
//                   surface degrades explicitly (null/false + a "degraded"
//                   reason in JSON) - the page renders "unavailable" from
//                   the same keys
//   events [--filter=F] [--tail=N]
//                    read-only syslog tail for the Tests & Logs tab (#88):
//                   F = engine|nfqws2|antidpi|mihomo (default engine =
//                   the status events contract), N clamped to [1, 200]
//                   (default 50); filtering and the tail bound run on the
//                   router, the browser never pulls the raw ring. Degraded
//                   (available=false) when no syslogd is running
//   presets [--json]  the strategy library as package data (issue #127):
//                   loads the shipped strategies.json catalog, lints it
//                   (schema, unique ids, single argv words, --payload=
//                   before --lua-desync= per block, proto matching the
//                   filter words, risk enum, use_when within symptoms)
//                   and prints it - human list by default, the whole
//                   validated document with --json. Any lint violation
//                   exits 1 naming the entry; a missing file exits 1
//                   asking for the package. Read-only: words live in UCI,
//                   the catalog only DESCRIBES what the engine can do
//   explain <host> [--json]
//                   coverage precheck for the probe (issue #129, spike-96
//                   §5.2 precheck 1): is this host under desync on the
//                   router path, and through which policy / whitelist /
//                   catch-all? Instant, pure function of the rendered
//                   config, diagnostic-safe (a broken config answers with
//                   an error note instead of dying)
//   probe start --domain D [--domain D...] [--attempts N] [--timeout S]
//   probe report [--json] | probe cancel
//                   the effectiveness probe (#129, spike-96 §5.2): an
//                   honest A/B of whether the current strategy helps a
//                   domain - plain curl vs the same curl through the
//                   mihomo mixed-port (the real LAN path) - zero
//                   mutations. Runs as a DETACHED worker (a LuCI rpc call
//                   is cut at ~20 s, the budget is up to 120 s): start
//                   spawns it and returns, report polls the tmpfs JSON,
//                   cancel kills it. One job at a time (pidfile with
//                   stale cleanup + a spawn guard), <= 5 domains,
//                   1-3 attempts, 3-10 s per attempt, budget <= 120 s.
//                   Per-attempt classification: ok / tls_reset / tls_drop
//                   / tcp_unreachable / dns_block / tcp_refused / tls_cert
//                   / proxy_unavailable / inconclusive. Per-domain
//                   verdict: helps / no_effect / breaks / not_needed /
//                   not_applicable / inconclusive - valid for the reported
//                   hostlist-normalized strategy argv only (status carries
//                   it as probe.strategy_current). A route precheck
//                   (held CONNECT + GET /connections) marks domains that
//                   leave through a proxy or fail at the mihomo leg.
//                   DRYRUN prints the plan and spawns nothing
//
// DRYRUN contract: WANGUARD_ANTIDPI_DRYRUN=1 makes every state-changing
// command print what it would do, touch nothing, exit 0. This is how the
// container matrix tests the CLI without live nft/queue state.
//
// Config: UCI /etc/config/wanguard-antidpi, sections engine and mihomo (see
// the shipped template). Unknown/missing options fall back to the published
// defaults. The mihomo REST secret is parsed from the mihomo config itself
// and passed to curl via a header file - never through argv.

'use strict';

import { access, lsdir, popen, readfile, rename, stat, writefile, unlink } from 'fs';
import * as uci from 'uci';

const BASE = '/usr/share/wanguard-antidpi';
const NFT_TEMPLATE = BASE + '/wanguard-antidpi.nft';
const TABLE = 'wanguard_antidpi';
const CONF = 'wanguard-antidpi';
const ENGINE = '/usr/bin/nfqws2';
const STAMP = BASE + '/version';

// Strategy library (issue #127): the catalog ships as package DATA and
// updates with the package - never user state, never in /etc. The UI pulls
// it on demand; UCI stays the only place the user's words live in.
const STRATEGIES = BASE + '/strategies.json';

// mihomo routing-mark integration (issue #60): the scope mark is a frozen
// contract (docs/ARCHITECTURE.md) - it belongs to wanguard-antidpi and is
// not claimed by anything else on the system
const MIHOMO_BIN = '/usr/bin/mihomo';
const MARK_HEX = '0x10000000';
const MARK_DEC = '268435456';
const MARK_LINE = 'routing-mark: ' + MARK_DEC;
const BACKUP_SUFFIX = '.bak-wanguard-antidpi';
const NOSTAMP = BASE + '/no-mark';
const AUTH_TMP = '/tmp/wanguard-antidpi.auth';

// tunnel resolver updater (issue #62): the state file keeps a per-IP
// last-seen timestamp so entries that stop appearing in DNS answers age
// out (the tunnel daddr ROTATES - issue #61 finding), while the UCI list
// stays the single render source
const STATE = BASE + '/tunnel-resolved.state';
const CRONTAB = '/etc/crontabs/root';
const CRON_TAG = 'wanguard-antidpi-tunnel-update';

// SNI whitelist (issue #70): the engine refuses to start when the hostlist
// file is missing, and re-reads its lists on SIGHUP only (no mtime auto-
// reload) - both verified in the container against the pinned binary. The
// file must stay world-readable: the HUP-time reload happens under the
// dropped engine user.
const HOSTLIST = BASE + '/whitelist.hosts';
// network whitelist (issue #136 phase 3): engine --ipset file rendered from
// whitelist.networks UNION lists.d/*.nets
const IPSET = BASE + '/whitelist.ips';
const INIT = '/etc/init.d/wanguard-antidpi';
const CLI_SELF = '/usr/bin/wanguard-antidpi';

// Forward-source scope (spike #95 phase B, issue #102): every enabled
// `config source` section pulls an explicit LAN CIDR group into the queue.
// Group marks are assigned automatically by enabled-section file order in
// the free nibble 0x01000000..0x0F000000 (15 groups, mark map:
// docs/ARCHITECTURE.md §5) - mihomo 0x10000000, the engine fwmark and the
// core policy marks stay clear. There is no user-facing mark knob.
const SOURCE_MARK_STEP = 0x01000000;
const SOURCE_MARK_MAX = 15;
// the nibble mask for per-group engine targeting (issue #104, spike-95
// phase D): a policy bound to a source group renders
// --filter-mark=<mark>/0x1F000000 (probe P4). The mihomo scope mark
// 0x10000000 falls OUTSIDE the mask, so a group-filtered profile never
// touches mihomo DIRECT traffic - the catch-all keeps serving it.
const SOURCE_MARK_MASK = '0x1F000000';

function die(msg) {
	warn('wanguard-antidpi: ' + msg + '\n');
	exit(1);
}

function dryrun() {
	return getenv('WANGUARD_ANTIDPI_DRYRUN') == '1';
}

function load_config() {
	let s = uci.cursor().get_all(CONF, 'engine');
	if (type(s) != 'object')
		die('uci config section missing: ' + CONF + '.engine (is /etc/config/' + CONF + ' installed?)');
	let c = {
		qnum: (s.qnum == null) ? '300' : s.qnum,
		fwmark: (s.fwmark == null) ? '0x40000000' : s.fwmark,
		user: (s.user == null) ? 'daemon' : s.user,
		debug: (s.debug == null) ? '0' : s.debug,
		local_output: (s.local_output == '1'), // issue #105 opt-in, default off
		opt: (type(s.nfqws2_opt) == 'array') ? s.nfqws2_opt : []
	};
	// qnum is substituted into the nft ruleset and into shell commands - keep
	// it strictly numeric; fwmark goes into both the engine argv and the nft
	// anti-loop match, keep it a strict hex word (render-injection safety)
	if (!match(c.qnum, /^[0-9]+$/))
		die('config qnum must be numeric, got: ' + c.qnum);
	if (!match(c.fwmark, /^0x[0-9a-fA-F]+$/))
		die('config fwmark must be hex (0x...), got: ' + c.fwmark);
	return c;
}

function load_tunnel() {
	// soft section (issues #61/#62 contract): missing section/options render an
	// empty proxy set; entries are validated at render/update time
	let s = uci.cursor().get_all(CONF, 'tunnel');
	// numeric option with a published default; garbage falls back loudly
	let num = function(orig, def, name) {
		if (orig == null)
			return def;
		if (type(orig) != 'string' || match(orig, /^[0-9]+$/) == null) {
			warn('wanguard-antidpi: tunnel.' + name + ' is not numeric ("' +
				orig + '") - using the default ' + def + '\n');
			return def;
		}
		return orig;
	};
	return {
		proxy_servers: (s == null || type(s.proxy_servers) != 'array') ? [] : s.proxy_servers,
		proxy_resolved: (s == null || type(s.proxy_resolved) != 'array') ? [] : s.proxy_resolved,
		tunnel_hosts: (s == null || type(s.tunnel_hosts) != 'array') ? [] : s.tunnel_hosts,
		update_interval: num((s == null) ? null : s.update_interval, '6', 'update_interval'),
		expire_hours: num((s == null) ? null : s.expire_hours, '24', 'expire_hours')
	};
}

function load_profiles() {
	// named strategy profile sections (issue #84): refs go by the section
	// name (stable id), the label is editable; render order = section file
	// order (uci foreach). Missing section/options degrade softly - an empty
	// list means "no profiles" and keeps the legacy nfqws2_opt contract.
	let out = [];
	uci.cursor().foreach(CONF, 'profile', function(s) {
		// proto is UI metadata (tcp/udp/quic); the strategy words themselves
		// carry the --filter-tcp/--filter-udp flags on the render
		let proto = [];
		if (type(s.proto) == 'string') {
			let toks = split(s.proto, ' ');
			if (type(toks) == 'array') {
				for (let i = 0; i < length(toks); i++)
					if (length(toks[i]) > 0)
						push(proto, toks[i]);
			}
		}
		push(out, {
			id: s['.name'],
			name: (type(s.name) == 'string' && length(s.name) > 0) ? s.name : s['.name'],
			proto: proto,
			words: (type(s.strategy_words) == 'array') ? s.strategy_words : [],
			enabled: (s.enabled == null || s.enabled != '0') ? true : false
		});
	});
	return out;
}

function profile_strategy_words() {
	// the profile-driven strategy (issue #84): enabled sections in file
	// order, joined with --new separators; null = NO profile sections at all
	// (the legacy engine.nfqws2_opt renders verbatim - the r9 byte-golden
	// contract). Each word lands in the engine argv, so it must be a single
	// argv word: anything containing whitespace fails the render loudly
	// (named section in the message), not silently.
	let ps = load_profiles();
	if (length(ps) == 0)
		return null;
	let words = [];
	let any_words = false;
	for (let i = 0; i < length(ps); i++) {
		let p = ps[i];
		if (!p.enabled)
			continue;
		if (length(p.words) == 0) {
			warn('wanguard-antidpi: profile "' + p.id + '" is enabled but has no strategy words - skipped\n');
			continue;
		}
		if (any_words)
			push(words, '--new');
		any_words = true;
		for (let j = 0; j < length(p.words); j++) {
			let w = p.words[j];
			if (type(w) != 'string' || length(w) == 0 ||
			    index(w, ' ') >= 0 || index(w, '\t') >= 0)
				die('profile "' + p.id + '": strategy word "' + w +
					'" must be a single argv word (no whitespace)');
			push(words, w);
		}
	}
	if (!any_words) {
		warn('wanguard-antidpi: profile sections present but none renders strategy words - no-op strategy\n');
		return [];
	}
	return words;
}

function load_whitelist() {
	// soft section (issue #70, same contract as tunnel): a missing section is
	// the blanket mode (desync for every queued target). Only the literal '1'
	// enables whitelist mode - anything else is off, loudly when it is not
	// '0' either
	let s = uci.cursor().get_all(CONF, 'whitelist');
	let enabled = (s == null) ? null : s.enabled;
	if (enabled != null && enabled != '0' && enabled != '1') {
		warn('wanguard-antidpi: whitelist.enabled is not 0/1 ("' + enabled + '") - treating as disabled\n');
		enabled = '0';
	}
	return {
		enabled: enabled,
		domains: (s == null || type(s.domains) != 'array') ? [] : s.domains
	};
}

function valid_hostname(h) {
	// strict DNS hostname for shell exec via nslookup: letters/digits/hyphen
	// labels, at least two labels (single labels cannot resolve via DNS
	// anyway), 253-octet presentation limit. Character scan instead of a
	// regex (issue #136): match() costs ~3 ms per call, which turns bulk
	// lists into minutes; the scan is ~100x faster. Semantics are pinned to
	// the former regex
	//   ^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.<same label>)+$
	// by the parity corpus in tests/test-lists.sh.
	if (type(h) != 'string')
		return false;
	let n = length(h);
	if (n == 0 || n > 253)
		return false;
	let labels = 1;
	let llen = 0;   // length of the current label
	let last = 0;   // previous char code inside the label (45 = hyphen)
	for (let i = 0; i < n; i++) {
		let c = ord(h, i);
		if (c == 46) { // '.'
			if (llen == 0 || last == 45)
				return false;
			labels++;
			llen = 0;
			last = 0;
			continue;
		}
		let alnum = (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122);
		if (!alnum && c != 45)
			return false;
		if (c == 45 && llen == 0)
			return false; // a label cannot start with a hyphen
		llen++;
		if (llen > 63)
			return false;
		last = c;
	}
	return llen > 0 && last != 45 && labels >= 2;
}

function valid_addr_entry(e) {
	// strict 'a.b.c.d' or 'a.b.c.d/nn' - entries land inside a generated nft
	// file, so anything unusual must be rejected, not escaped. Character
	// scan (issue #136): bulk network lists cannot afford ~3 ms per match()
	// call; semantics pinned to the former regex version by the parity
	// corpus in tests/test-lists.sh (mask = digits only, <= 32; four
	// decimal octets <= 255, no leading zeros - keeps the render canonical)
	if (type(e) != 'string')
		return false;
	let n = length(e);
	if (n == 0)
		return false;
	let hostlen = n;
	let sl = index(e, '/');
	if (sl != null && sl >= 0) {
		if (sl + 1 >= n)
			return false;
		let mv = 0;
		for (let i = sl + 1; i < n; i++) {
			let c = ord(e, i);
			if (c < 48 || c > 57)
				return false;
			mv = mv * 10 + (c - 48);
			if (mv > 32)
				return false;
		}
		hostlen = sl;
	}
	let parts = 0, plen = 0, val = 0, first = 0;
	for (let i = 0; i < hostlen; i++) {
		let c = ord(e, i);
		if (c == 46) {
			if (plen == 0)
				return false;
			parts++;
			plen = 0;
			val = 0;
			continue;
		}
		if (c < 48 || c > 57)
			return false;
		if (plen == 0)
			first = c;
		else if (first == 48)
			return false; // no leading zeros
		plen++;
		if (plen > 3)
			return false;
		val = val * 10 + (c - 48);
		if (val > 255)
			return false;
	}
	if (plen == 0)
		return false;
	return parts + 1 == 4;
}

function load_domainlists() {
	// named domainlist sections (issue #82, design §2): `config domainlist`
	// with an editable `name` label + a `domains` list. Soft: no sections =
	// the legacy-only whitelist of #70 (byte-identical render). The section
	// NAME is the stable id (policies reference it per design §2), `name` is
	// just the label.
	let lists = [];
	uci.cursor().foreach(CONF, 'domainlist', function(s) {
		push(lists, {
			sid: s['.name'],
			name: (s.name == null) ? '' : '' + s.name,
			domains: (type(s.domains) == 'array') ? s.domains : []
		});
	});
	return lists;
}

// ---------------------------------------------------------------------------
// File domain sources (issue #136, spike #71 verdict A): bulk lists live in
// /etc/wanguard-antidpi/lists.d/*.list next to the UCI core. One hostname
// per line; '#' starts a comment, blank lines are skipped, CR/whitespace
// are stripped, names are lowercased and a single trailing dot dropped.
// Anything still not a strict DNS hostname (hosts-file '0.0.0.0 x' lines,
// wildcards, URLs) is rejected and counted. A source is REJECTED as a whole
// (left out of the merge, loudly) when it has no valid entry or when the
// rejected share exceeds whitelist.max_reject_pct (default 50) - a broken
// file can neither empty nor poison the shared hostlist, and one bad file
// never blocks the others. The engine argv does not change: files feed the
// same merged whitelist.hosts (golden-neutral, reload stays SIGHUP).
// ---------------------------------------------------------------------------

const LISTS_D = '/etc/wanguard-antidpi/lists.d';
const LIST_SAMPLES = 3;
let list_files_cache = null;

function max_reject_pct() {
	let v = uci.cursor().get(CONF, 'whitelist', 'max_reject_pct');
	if (v == null || v == '')
		return 50;
	if (!match('' + v, /^[0-9]+$/) || int(v) > 100) {
		warn('wanguard-antidpi: whitelist.max_reject_pct is not 0..100 ("' + v + '") - using 50\n');
		return 50;
	}
	return int(v);
}

function parse_list_file(name, path, pct, kind) {
	// kind 'domains' (*.list) or 'networks' (*.nets: strict IPv4 / CIDR,
	// one per line, no case folding)
	let st = stat(path);
	let r = {
		name: name, kind: kind, path: path, mtime: (st != null) ? st.mtime : null,
		lines: 0, accepted: 0, rejected: 0, duplicates: 0, samples: [],
		state: 'ok', reason: null, domains: []
	};
	let text = readfile(path);
	if (text == null) {
		r.state = 'rejected';
		r.reason = 'unreadable';
		return r;
	}
	let seen = {};
	let lines = split(text, '\n');
	for (let i = 0; i < length(lines); i++) {
		let l = lines[i];
		let h = index(l, '#');
		if (h >= 0)
			l = substr(l, 0, h);
		l = trim(l);
		if (length(l) == 0)
			continue;
		r.lines++;
		let d = l;
		if (kind == 'domains') {
			d = lc(l);
			if (length(d) > 1 && substr(d, -1) == '.')
				d = substr(d, 0, length(d) - 1);
		}
		if (!((kind == 'domains') ? valid_hostname(d) : valid_addr_entry(d))) {
			r.rejected++;
			if (length(r.samples) < LIST_SAMPLES)
				push(r.samples, l);
			continue;
		}
		if (seen[d]) {
			r.duplicates++;
			continue;
		}
		seen[d] = true;
		r.accepted++;
		push(r.domains, d);
	}
	if (r.accepted == 0) {
		r.state = 'rejected';
		r.reason = (r.lines == 0) ? 'no entries' : 'no valid entries';
	} else if (r.rejected * 100 > pct * (r.accepted + r.rejected)) {
		r.state = 'rejected';
		r.reason = sprintf('%d%% of entries rejected (limit %d%%)',
			int(r.rejected * 100 / (r.accepted + r.rejected)), pct);
	}
	return r;
}

function load_list_files() {
	// cached per process: every render/status surface in one run sees the
	// same snapshot of the directory
	if (list_files_cache != null)
		return list_files_cache;
	let out = [];
	let names = lsdir(LISTS_D);
	if (type(names) == 'array') {
		sort(names);
		let pct = max_reject_pct();
		for (let i = 0; i < length(names); i++) {
			let n = names[i];
			if (length(n) > 5 && substr(n, -5) == '.list')
				push(out, parse_list_file(n, LISTS_D + '/' + n, pct, 'domains'));
			else if (length(n) > 5 && substr(n, -5) == '.nets')
				push(out, parse_list_file(n, LISTS_D + '/' + n, pct, 'networks'));
		}
	}
	list_files_cache = out;
	return out;
}

function report_list_files(files) {
	// fail-loudly surface of a refresh: counters per source, a warning with
	// samples for every rejected source or rejected line
	for (let i = 0; i < length(files); i++) {
		let f = files[i];
		let line = sprintf('lists.d/%s: %d accepted, %d rejected, %d duplicate(s)',
			f.name, f.accepted, f.rejected, f.duplicates);
		if (f.state != 'ok') {
			warn('wanguard-antidpi: ' + line + ' - SOURCE REJECTED (' + f.reason + '), left out of the hostlist\n');
		} else {
			// print, not log(): log() is declared further down (ucode does not
			// hoist function declarations) and syslog gets the summary line
			print('wanguard-antidpi: ' + line + '\n');
		}
		if (length(f.samples) > 0)
			warn('wanguard-antidpi: lists.d/' + f.name + ' rejected e.g.: ' + join(' | ', f.samples) + '\n');
	}
}

function whitelist_sources() {
	// the unmerged hostlist source set (diagnostic-safe: NO validation here,
	// so status surfaces can display broken configs without dying)
	let w = load_whitelist();
	let nets = uci.cursor().get(CONF, 'whitelist', 'networks');
	return {
		enabled: w.enabled, legacy: w.domains, lists: load_domainlists(), files: load_list_files(),
		networks: (type(nets) == 'array') ? nets : []
	};
}

function whitelist_nets_merged(src) {
	// network whitelist (phase 3): whitelist.networks UNION accepted *.nets
	// sources, deduped, sorted - the content of the engine --ipset file
	let seen = {};
	let out = [];
	let sets = [src.networks];
	for (let fi = 0; fi < length(src.files); fi++)
		if (src.files[fi].kind == 'networks' && src.files[fi].state == 'ok')
			push(sets, src.files[fi].domains);
	for (let si = 0; si < length(sets); si++)
		for (let i = 0; i < length(sets[si]); i++) {
			let e = sets[si][i];
			if (seen[e] == null) {
				seen[e] = true;
				push(out, e);
			}
		}
	sort(out);
	return out;
}

function whitelist_merged(src) {
	// legacy whitelist.domains UNION every domainlist section (#82), deduped,
	// canonical order - one pipeline shared by the render (engine_argv), the
	// hostlist file render (whitelist_refresh_run / apply_hostlist_wouldbe)
	// and the human whitelist-status surface
	let seen = {};
	let doms = [];
	let sets = [src.legacy];
	for (let li = 0; li < length(src.lists); li++)
		push(sets, src.lists[li].domains);
	// file sources (#136): only accepted sources contribute
	let files = (type(src.files) == 'array') ? src.files : [];
	for (let fi = 0; fi < length(files); fi++)
		if (files[fi].kind == 'domains' && files[fi].state == 'ok')
			push(sets, files[fi].domains);
	for (let si = 0; si < length(sets); si++) {
		let list = sets[si];
		for (let i = 0; i < length(list); i++) {
			let d = list[i];
			if (seen[d] == null) {
				seen[d] = true;
				push(doms, d);
			}
		}
	}
	sort(doms);
	return doms;
}

function validate_whitelist_sources(src) {
	for (let i = 0; i < length(src.networks); i++)
		if (!valid_addr_entry(src.networks[i]))
			die('whitelist.networks entry is not a strict IPv4 address or CIDR: "' + src.networks[i] + '"');
	// loud per-source validation for the whitelist mode (render-injection
	// safety net behind the UI's inline checks); the die message carries the
	// source so a broken config names its list
	for (let i = 0; i < length(src.legacy); i++)
		if (!valid_hostname(src.legacy[i]))
			die('whitelist.domains entry is not a valid DNS hostname: "' + src.legacy[i] + '"');
	for (let li = 0; li < length(src.lists); li++)
		for (let i = 0; i < length(src.lists[li].domains); i++)
			if (!valid_hostname(src.lists[li].domains[i]))
				die('domainlist "' + src.lists[li].sid + '" entry is not a valid DNS hostname: "' + src.lists[li].domains[i] + '"');
}

// ---------------------------------------------------------------------------
// Policies (issue #86, design §1.2/§2/§3): ordered match -> action rules.
// `config policy` sections reference a domainlist (match scope) and render
// as FIRST nfqws2 profile blocks, before the global strategy catch-all;
// first match wins (nfqws2 profile semantics, verified in spike-75 §1.2).
//   action=strategy: the block carries the referenced profile's desync
//     words (the --filter-*/--payload words are EXCLUDED - the policy's own
//     proto drives the filters of the block, one filter source per block);
//   action=bypass: filters + hostlist and NO desync words - the engine
//     passes matching traffic unmodified (spike-75 §1.2 verdict);
//   action=none: the policy renders no block (falls through to the global
//     strategy like a disabled rule, but stays validated loudly).
// The order = `option priority` ascending (UCI section order is unstable
// under editing, design §2), ties keep the section file order. Tunnel/
// proxy exclusions stay ABOVE any policy: the nft set and the engine
// --ipset-exclude-ip are independent of the profile blocks ("only mihomo
// DIRECT eligible" - issue contract).
// ---------------------------------------------------------------------------

const POLICY_LISTS_DIR = BASE + '/lists';


function load_sources() {
	// forward-source opt-in sections (issue #102): the section NAME is the
	// stable id (device_group refs, issue #104), `name` is the editable
	// label. Soft loader - missing sections/options render nothing (the
	// golden contract); strict validation happens in source_scope() at
	// render time, so a broken section fails nft-render/apply loudly and
	// stays invisible to the read-only status (which degrades instead).
	let out = [];
	uci.cursor().foreach(CONF, 'source', function(s) {
		push(out, {
			id: s['.name'],
			name: (type(s.name) == 'string' && length(s.name) > 0) ? s.name : s['.name'],
			networks: (type(s.networks) == 'array') ? s.networks : [],
			enabled: (s.enabled == null || s.enabled != '0') ? true : false
		});
	});
	return out;
}

function source_mark_map() {
	// the SOFT mark assignment for the read-only surfaces (status never
	// dies on a broken config, the #76 contract): enabled file order over
	// RENDERED sections (enabled + non-empty), capped at the nibble budget.
	// The render (source_scope) is the authority - this map must mirror it
	// exactly; test-status pins the parity.
	let out = {};
	let srcs = load_sources();
	let n = 0;
	for (let i = 0; i < length(srcs); i++) {
		if (!srcs[i].enabled || length(srcs[i].networks) == 0)
			continue;
		n++;
		if (n > SOURCE_MARK_MAX)
			break;
		out[srcs[i].id] = sprintf('0x%08x', n * SOURCE_MARK_STEP);
	}
	return out;
}

function source_scope() {
	// the render model for the forward-source scope (issue #102): validate
	// every enabled section loudly, assign the group marks by enabled file
	// order, render the per-source nft sets + egress rule pairs. Returns
	// null when nothing renders (no sections / all disabled / all empty) -
	// the template tokens render empty and the table stays byte-identical
	// to the issue #61/#68 golden.
	//
	// Guard rails (owner decisions, spike #95 verdict §8): 0.0.0.0/0 is
	// rejected by design - a blanket source would desync every LAN service
	// including the packet-modification-incompatible ones; duplicate
	// networks across enabled sections are rejected (ambiguous first-match);
	// the group-mark budget caps the enabled count.
	let srcs = load_sources();
	let claimed = {};
	let n = 0;
	let sets = '';
	let rules = '';
	let list = [];
	for (let i = 0; i < length(srcs); i++) {
		let sc = srcs[i];
		if (!sc.enabled)
			continue;
		// the section id lands inside the generated nft file (set names) -
		// strict charset, no escaping (render-injection safety, same rule
		// as every address that reaches the render)
		if (match(sc.id, /^[A-Za-z0-9_]+$/) == null)
			die('source "' + sc.id + '": section name must be [A-Za-z0-9_] (it names the nft set)');
		if (length(sc.networks) == 0) {
			warn('wanguard-antidpi: source "' + sc.id + '" is enabled but has no networks - skipped\n');
			continue;
		}
		let els = [];
		for (let j = 0; j < length(sc.networks); j++) {
			let e = sc.networks[j];
			if (!valid_addr_entry(e))
				die('source "' + sc.id + '": network is not a canonical IPv4/CIDR: "' + e + '"');
			if (e == '0.0.0.0/0')
				die('source "' + sc.id + '": 0.0.0.0/0 is rejected by design - a blanket source would desync every LAN service including the packet-modification-incompatible ones (spike #95 owner decision); list explicit CIDR groups');
			if (claimed[e] != null)
				die('source "' + sc.id + '": network ' + e + ' is already claimed by source "' + claimed[e] + '" (overlapping scope is ambiguous - the first match would silently win)');
			claimed[e] = sc.id;
			push(els, e);
		}
		n++;
		if (n > SOURCE_MARK_MAX)
			die('more than ' + SOURCE_MARK_MAX + ' enabled source sections (the group-mark nibble 0x01000000..0x0F000000 holds ' + SOURCE_MARK_MAX + ' groups - docs/ARCHITECTURE.md §5)');
		let elsline = '';
		for (let j = 0; j < length(els); j++)
			elsline += ((j > 0) ? ', ' : '') + els[j];
		let mark = sprintf('0x%08x', n * SOURCE_MARK_STEP);
		push(list, { id: sc.id, name: sc.name, mark: mark });
		sets += '\tset src_' + sc.id + ' {\n' +
			'\t\ttype ipv4_addr\n' +
			'\t\tflags interval\n' +
			'\t\telements = { ' + elsline + ' }\n' +
			'\t}\n';
		// per-source rule pair AFTER the mihomo rules (a queue verdict is
		// terminal, so the mihomo scope can never be pre-empted). The group
		// mark rides on the SAME rule as the queue verdict - the engine's
		// --filter-mark (device_group, issue #104) reads it off the queued
		// packet copy. Same daddr exclusions and connbytes caps as the
		// mihomo scope; queue bypass = fail open. The label is NOT rendered
		// (free text, injection safety) - only the charset-checked id is.
		//
		// The source match reads the conntrack ORIGINAL tuple, not the
		// packet header: this chain sits at postrouting priority srcnat+1
		// (#61), where fw4 srcnat (priority srcnat) has already MASQUERADE'd
		// forward traffic - a plain `ip saddr` would only ever see the
		// router's WAN address, and the whole source scope stayed inert on
		// the live router (issue #107, caught by the 20.11 live test after
		// the docker probes missed it: forward traffic without masquerade
		// keeps its LAN source, so the flaw is invisible there).
		// `ct original ip saddr` sees the pre-NAT LAN address on forwarded
		// packets and the router's own address on local output (local
		// traffic is never SNAT'ed) - LAN CIDRs select forward traffic by
		// construction, which is the documented scope.
		for (let k = 0; k < 2; k++) {
			let proto = (k == 0) ? 'tcp' : 'udp';
			let cap = (k == 0) ? '1-20' : '1-5';
			rules += '\t\t# source ' + sc.id + ' (group mark ' + mark +
				'): LAN-forward ' + proto + ' 443, packets ' + cap + ' (issues #102 #107)\n' +
				'\t\tct original ip saddr @src_' + sc.id + ' \\\n' +
				'\t\tmeta mark & @FWMARK@ == 0 \\\n' +
				'\t\tip daddr != @proxy_servers \\\n' +
				'\t\tip daddr != @local_v4 \\\n' +
				'\t\t' + proto + ' dport 443 ct original packets ' + cap + ' \\\n' +
				'\t\tcounter \\\n' +
				'\t\tmeta mark set ' + mark + ' \\\n' +
				'\t\tqueue num @QNUM@ bypass\n';
		}
	}
	if (n == 0)
		return null;
	return { list: list, sets: sets, rules: rules };
}

function policy_hostlist_path(list_sid) {
	// one hostlist file per referenced domainlist section (design §3):
	// rendered by whitelist-refresh, consumed by the engine argv. The path
	// rides in argv, so the sid must be a safe argv word - section names
	// are UCI identifiers (letters/digits/underscore), but validate anyway:
	// anything unusual dies the render loudly instead of reaching argv.
	if (!match(list_sid, /^[A-Za-z0-9_]+$/))
		die('policy domainlist ref is not a safe section name: "' + list_sid + '"');
	return POLICY_LISTS_DIR + '/' + list_sid + '.hosts';
}

function load_policies() {
	// raw policy sections (diagnostic-safe: NO validation - status surfaces
	// display broken configs; validation happens at render time). Missing/
	// garbage priority falls back to the documented default (design §2:
	// step 10, UI renumbers; 100 = late) with a loud warn on garbage.
	let out = [];
	uci.cursor().foreach(CONF, 'policy', function(s) {
		let priority = '100';
		if (s.priority != null) {
			if (type(s.priority) == 'string' && match(s.priority, /^[0-9]+$/) != null)
				priority = s.priority;
			else
				warn('wanguard-antidpi: policy "' + s['.name'] + '" priority is not numeric ("' +
					s.priority + '") - using the default 100\n');
		}
		let proto = [];
		if (type(s.proto) == 'string') {
			let toks = split(s.proto, ' ');
			if (type(toks) == 'array') {
				for (let i = 0; i < length(toks); i++)
					if (length(toks[i]) > 0)
						push(proto, toks[i]);
			}
		}
		push(out, {
			id: s['.name'],
			name: (type(s.name) == 'string' && length(s.name) > 0) ? s.name : s['.name'],
			priority: priority,
			domainlist: (type(s.domainlist) == 'string') ? s.domainlist : '',
			proto: proto,
			device_group: (type(s.device_group) == 'string') ? s.device_group : '',
			action: (type(s.action) == 'string') ? s.action : '',
			profile: (type(s.profile) == 'string') ? s.profile : '',
			enabled: (s.enabled == null || s.enabled != '0') ? true : false
		});
	});
	return out;
}

function policy_proto_filters(proto) {
	// the proto tokens drive the block filters (design §3.1: one filter
	// source per block - the profile's own --filter words are excluded from
	// the strategy embedding). tcp -> the TLS path, udp|quic -> the QUIC
	// path (both ride UDP/443); the payload declarations follow the #64
	// canon types so the engine can parse the ClientHello for SNI matching.
	let words = [];
	let tcp = false, udp = false;
	for (let i = 0; i < length(proto); i++) {
		let t = proto[i];
		if (t == 'tcp')
			tcp = true;
		else if (t == 'udp' || t == 'quic')
			udp = true;
		else
			die('policy proto token must be tcp, udp or quic, got: "' + t + '"');
	}
	if (tcp) {
		push(words, '--filter-tcp=443');
		push(words, '--payload=tls_client_hello');
	}
	if (udp) {
		push(words, '--filter-udp=443');
		push(words, '--payload=quic_initial');
	}
	return words;
}

function policy_render() {
	// the ordered policy blocks for the engine argv (design §3): null when
	// NO enabled policy section exists (the pure profiles render of #84,
	// byte-identical contract). Enabled policies are validated loudly even
	// when they render no block (action=none): a broken ref must fail the
	// render with the policy named, never silently disappear.
	let ps = load_policies();
	let visible = [];
	for (let i = 0; i < length(ps); i++)
		if (ps[i].enabled)
			push(visible, ps[i]);
	if (length(visible) == 0)
		return null;
	// stable priority sort: ascending `priority`, ties keep the section
	// file order (a tiny insertion sort - ucode sort() is ASCII-only over
	// strings, no comparator contract to lean on)
	for (let i = 1; i < length(visible); i++) {
		let p = visible[i];
		let j = i - 1;
		while (j >= 0 && int(visible[j].priority) > int(p.priority)) {
			visible[j + 1] = visible[j];
			j--;
		}
		visible[j + 1] = p;
	}
	let lists = load_domainlists();
	let profiles = load_profiles();
	// device_group refs (issue #104, spike-95 phase D): an OPTIONAL ref to
	// a forward-source section (#102). When set, the block gains
	// --filter-mark=<mark>/0x1F000000 so the engine applies the policy ONLY
	// to that group's queued packets - the nft source rule stamps the group
	// mark on the SAME rule that issues the queue verdict (probe P4). The
	// mihomo scope mark 0x10000000 is outside the nibble mask: group-bound
	// policies never touch mihomo DIRECT traffic, the catch-all keeps
	// serving it. The mark map is computed once per render when any visible
	// policy carries a ref (source_scope validates the map's inputs loudly).
	let need_scope = false;
	for (let i = 0; i < length(visible); i++)
		if (length(visible[i].device_group) > 0) {
			need_scope = true;
			break;
		}
	let scope = need_scope ? source_scope() : null;
	let blocks = [];
	let refd = {};
	let refd_order = [];
	for (let i = 0; i < length(visible); i++) {
		let p = visible[i];
		// match scope: the referenced domainlist must exist (refs go by the
		// SECTION name, design §2) - a policy without a scope would match
		// every packet of its proto and silently override the global order
		let dl = null;
		for (let li = 0; li < length(lists); li++)
			if (lists[li].sid == p.domainlist)
				dl = lists[li];
		if (dl == null)
			die('policy "' + p.id + '": domainlist ref "' + p.domainlist +
				'" does not exist (refs go by the section name)');
		if (refd[dl.sid] == null) {
			refd[dl.sid] = true;
			push(refd_order, dl);
		}
		// device_group ref validation (issue #104): loud and named like
		// every ref - the section must RENDER (enabled + non-empty), or the
		// policy could never match and would silently disappear from the
		// engine behavior. Runs BEFORE the action dispatch: none-policies
		// validate their refs too (the #86 contract).
		let grp = null;
		if (length(p.device_group) > 0) {
			if (scope != null)
				for (let si = 0; si < length(scope.list); si++)
					if (scope.list[si].id == p.device_group)
						grp = scope.list[si];
			if (grp == null) {
				let all = load_sources();
				let found = null;
				for (let si = 0; si < length(all); si++)
					if (all[si].id == p.device_group)
						found = all[si];
				if (found == null)
					die('policy "' + p.id + '": device_group ref "' + p.device_group +
						'" does not exist (refs go by the source section name)');
				if (!found.enabled)
					die('policy "' + p.id + '": device_group ref "' + p.device_group +
						'" is disabled - enable the source section or unlink the policy');
				die('policy "' + p.id + '": device_group ref "' + p.device_group +
					'" has no networks - it renders no group mark');
			}
		}
		// action: strategy | bypass | none; anything else is a broken
		// config that must fail the render loudly (issue contract)
		if (p.action != 'strategy' && p.action != 'bypass' && p.action != 'none')
			die('policy "' + p.id + '": action must be strategy, bypass or none, got: "' +
				((p.action == '') ? '(empty)' : p.action) + '"');
		let prof = null;
		if (p.action == 'strategy') {
			for (let pi = 0; pi < length(profiles); pi++)
				if (profiles[pi].id == p.profile)
					prof = profiles[pi];
			if (prof == null)
				die('policy "' + p.id + '": action=strategy but profile ref "' + p.profile +
					'" does not exist (refs go by the section name)');
		}
		if (p.action == 'none')
			continue; // validated above; renders no block (falls through)
		if (length(p.proto) == 0)
			die('policy "' + p.id + '": proto is empty - at least one of tcp/udp/quic is required');
		// the block: proto filters + payload, then the group filter (issue
		// #104 - filters cluster together), then the hostlist (block start,
		// the same position the whitelist binding uses), then the desync
		// part for strategy actions
		let words = policy_proto_filters(p.proto);
		if (grp != null)
			push(words, '--filter-mark=' + grp.mark + '/' + SOURCE_MARK_MASK);
		push(words, '--hostlist=' + policy_hostlist_path(dl.sid));
		if (p.action == 'strategy') {
			for (let wi = 0; wi < length(prof.words); wi++) {
				let w = prof.words[wi];
				// the profile's own --filter-*/--payload words are excluded:
				// the block's filters come from the policy proto (one filter
				// source per block, design §3.1); every other word (desync
				// functions, wssize, ...) rides verbatim and stays a single
				// argv word (the #84 contract)
				if (index(w, '--filter-tcp=') == 0 || index(w, '--filter-udp=') == 0 ||
				    index(w, '--payload=') == 0 || index(w, '--filter-mark=') == 0)
					continue;
				if (type(w) != 'string' || length(w) == 0 ||
				    index(w, ' ') >= 0 || index(w, '\t') >= 0)
					die('policy "' + p.id + '" (profile "' + prof.id + '"): strategy word "' + w +
						'" must be a single argv word (no whitespace)');
				push(words, w);
			}
		}
		push(blocks, { policy: p.id, list: dl.sid, words: words });
	}
	return { blocks: blocks, lists: refd_order };
}

function policy_list_canonical(raw) {
	// the canonical file content source for one list: dedupe + ASCII sort
	// (the whitelist_merged convention, per-list instead of merged)
	let seen = {};
	let doms = [];
	for (let i = 0; i < length(raw); i++)
		if (seen[raw[i]] == null) {
			seen[raw[i]] = true;
			push(doms, raw[i]);
		}
	sort(doms);
	return doms;
}

function merge_proxy_entries(t) {
	// the rendered set = manual pins (tunnel.proxy_servers) UNION resolver-
	// managed answers (tunnel.proxy_resolved, issue #62); strict validation
	// on every entry (render-injection safety), dedupe, canonical order
	let seen = {};
	let els = [];
	let lists = [t.proxy_servers, t.proxy_resolved];
	for (let li = 0; li < length(lists); li++) {
		for (let i = 0; i < length(lists[li]); i++) {
			let e = lists[li][i];
			if (!valid_addr_entry(e))
				die('tunnel proxy entry is not a canonical IPv4/CIDR: "' + e + '"');
			if (seen[e] == null) {
				seen[e] = true;
				push(els, e);
			}
		}
	}
	sort(els);
	return els;
}

function cmd_version() {
	let v = readfile(STAMP);
	if (v == null)
		die('no version stamp installed: ' + STAMP);
	print('wanguard-antidpi ' + v);
}

function cmd_engine_version() {
	if (!access(ENGINE, 'x'))
		die('engine not installed: ' + ENGINE);
	let fp = popen(ENGINE + ' --version 2>/dev/null', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	fp.close();
	let line = split(out, '\n')[0];
	if (length(line) == 0)
		die('engine produced no version output');
	print(line + '\n');
}

function engine_argv() {
	// the exact nfqws2 argv (without the binary path) the init shim starts;
	// cmd_engine_cmdline prints it one word per line (frozen contract), the
	// status surface re-reads it (issue #76)
	let c = load_config();
	// whitelist mode (issue #70/#82): strict validation at render time - the
	// hostlist file is a hard engine dependency (nfqws2 refuses to start
	// without it), and a half-enabled config must fail loudly here instead
	// of silently falling back to the blanket desync
	let src = whitelist_sources();
	let merged = [];
	let nets = [];
	if (src.enabled == '1') {
		validate_whitelist_sources(src);
		merged = whitelist_merged(src);
		nets = whitelist_nets_merged(src);
		if (length(merged) == 0 && length(nets) == 0)
			die('whitelist.enabled=1 but no domains are configured (whitelist.domains, every domainlist section and every accepted lists.d source are empty) - add domains or set whitelist.enabled to 0');
	}
	// gzipped lua is supported natively by nfqws2 (--lua-init=@<file>)
	let a = [
		'--qnum=' + c.qnum,
		'--fwmark=' + c.fwmark,
		'--user=' + c.user,
		'--lua-init=@' + BASE + '/lua/zapret-lib.lua.gz',
		'--lua-init=@' + BASE + '/lua/zapret-antidpi.lua.gz'
	];
	if (c.debug == '1')
		push(a, '--debug=1');
	// defense in depth (issues #62/#64): tunnel destinations are excluded at
	// the nft level (primary control) AND at the engine level - desync must
	// never touch tunnel traffic even when a rotated daddr reaches the queue
	// before the nft set is updated. Same merged set as the nft render
	// (validated, deduped, sorted); the CSV is a single safe argv word
	// (strict IPv4/CIDR entries cannot contain commas). Emitted only when the
	// set is non-empty: the default-config golden stays a 6-word no-op.
	let els = merge_proxy_entries(load_tunnel());
	if (length(els) > 0) {
		let csv = els[0];
		for (let i = 1; i < length(els); i++)
			csv = csv + ',' + els[i];
		push(a, '--ipset-exclude-ip=' + csv);
	}
	// whitelist mode emission (issue #70): --hostlist constrains desync to
	// the listed hosts (suffix match, subdomains auto apply). Needs strategy
	// words to make sense (nothing to constrain otherwise) - with an empty
	// strategy the default golden stays untouched. The hostlist binds PER
	// PROFILE (verified in the container: "profile N include hostlist"), so
	// it is re-emitted after every --new profile separator. The FILE content
	// is the merged source set (#82); the binding rides on the mode alone.
	// Strategy source (issue #84): profile sections REPLACE the legacy
	// engine.nfqws2_opt when present; with no profile sections the legacy
	// list renders verbatim and the r9 byte-golden contract stays untouched.
	let strategy = profile_strategy_words();
	if (strategy == null) {
		strategy = c.opt;
	}
	else if (length(c.opt) > 0) {
		warn('wanguard-antidpi: profile sections present - engine.nfqws2_opt (' +
			length(c.opt) + ' words) is IGNORED\n');
	}
	// Policies (issue #86): ordered match -> action blocks BEFORE the global
	// strategy catch-all (design §3; first match wins per nfqws2 profile
	// semantics). Each block scopes itself with its own --hostlist.
	// Whitelist binding (issue #125): the binding SURVIVES policy blocks -
	// it rides the catch-all segment only (emitted right after the --new
	// that separates the last block, and after every catch-all-internal
	// --new, per-profile binding). Policy lists win first-match for their
	// hosts; the catch-all still desyncs whitelist hosts outside every
	// policy list; hosts outside both pass unmodified again. With no
	// rendered blocks the word sits before the strategy words - configs
	// without policies keep the #70/#82 render byte-identical.
	let pol = policy_render();
	let wl_emit = (src.enabled == '1' && length(strategy) > 0);
	// the catch-all words. Whitelist mode binds every strategy profile to
	// the whitelist (the binding is per profile, re-emitted after each
	// internal --new). Network whitelist (issue #136 phase 3, spike #71 P5):
	// ipset and hostlist in ONE profile are AND, so networks get their own
	// copy of the strategy profiles bound to --ipset, emitted BEFORE the
	// hostlist copy - first match gives the OR, and the ipset copy also
	// reaches SNI-less flows. No networks = the #70/#82 render, byte-identical.
	let bind = function(word) {
		let w = [word];
		for (let i = 0; i < length(strategy); i++) {
			push(w, strategy[i]);
			if (strategy[i] == '--new' && i + 1 < length(strategy))
				push(w, word);
		}
		return w;
	};
	let ca = strategy;
	if (wl_emit) {
		ca = [];
		if (length(nets) > 0)
			ca = bind('--ipset=' + IPSET);
		if (length(merged) > 0) {
			if (length(ca) > 0)
				push(ca, '--new');
			let hw = bind('--hostlist=' + HOSTLIST);
			for (let i = 0; i < length(hw); i++)
				push(ca, hw[i]);
		}
	}
	// the policy blocks, then the catch-all, joined with --new separators.
	// The FIRST block continues the base segment (base words carry no
	// desync/filter words of their own - the spike-75 §1.2 and the #70
	// whitelist render both start the first profile right after the base
	// words): an empty leading segment would count as a filterless profile
	// that matches everything and wins first-match over every policy.
	// A separator is only emitted BETWEEN segments (no dangling --new).
	if (pol != null) {
		for (let bi = 0; bi < length(pol.blocks); bi++) {
			if (bi > 0)
				push(a, '--new');
			let bw = pol.blocks[bi].words;
			for (let wi = 0; wi < length(bw); wi++)
				push(a, bw[wi]);
		}
	}
	// catch-all words verbatim: one word = one argv word (the shell
	// word-split contract is gone with the ucode base); after policy blocks
	// the catch-all starts its own segment
	if (length(ca) > 0 && pol != null && length(pol.blocks) > 0)
		push(a, '--new');
	for (let i = 0; i < length(ca); i++)
		push(a, ca[i]);
	return a;
}

function cmd_engine_cmdline() {
	print(ENGINE + '\n');
	let a = engine_argv();
	for (let i = 0; i < length(a); i++)
		print(a[i] + '\n');
}

function local_chain() {
	// issue #105: router-originated traffic into the same queue (opt-in).
	// Same guards as `egress` (engine anti-loop fwmark, proxy endpoints,
	// local destinations, first packets only) plus the mihomo mark EXCLUDED:
	// mihomo's own egress is queued by `egress` in postrouting. Carries
	// @FWMARK@/@QNUM@ - substituted before the value replacements.
	let rule = function(l4, pk) {
		return '\t\tmeta mark & ' + MARK_HEX + ' == 0 \\\n' +
			'\t\tmeta mark & @FWMARK@ == 0 \\\n' +
			'\t\tip daddr != @proxy_servers \\\n' +
			'\t\tip daddr != @local_v4 \\\n' +
			'\t\t' + l4 + ' dport 443 ct original packets 1-' + pk + ' \\\n' +
			'\t\tcounter \\\n' +
			'\t\tqueue num @QNUM@ bypass\n';
	};
	return '\tchain local_out {\n' +
		'\t\ttype filter hook output priority 101; policy accept;\n' +
		rule('tcp', 20) + rule('udp', 5) +
		'\t}\n';
}

function render_nft() {
	// substitutions (issue #61): @QNUM@ queue number, @FWMARK@ the desync
	// anti-loop mark (must equal the engine's --fwmark), @PROXY_ELEMENTS@
	// the rendered set elements for the tunnel exclusion (#62 fills them);
	// @SOURCE_SETS@/@SOURCE_RULES@ the forward-source scope (issue #102).
	// The source tokens are substituted FIRST: the rendered source text
	// carries @FWMARK@/@QNUM@ itself (same engine anti-loop guard, same
	// queue), so the value substitutions must run after it is in place.
	let c = load_config();
	let t = load_tunnel();
	let tpl = readfile(NFT_TEMPLATE);
	if (tpl == null)
		die('nft template missing: ' + NFT_TEMPLATE);
	let sc = source_scope();
	let els = merge_proxy_entries(t);
	// manual join: ucode join() returns null (2026.01.16)
	let elsline = '';
	for (let i = 0; i < length(els); i++)
		elsline += ((i > 0) ? ', ' : '') + els[i];
	let r = replace(tpl, /@SOURCE_SETS@/g, (sc != null) ? sc.sets : '');
	r = replace(r, /@SOURCE_RULES@/g, (sc != null) ? sc.rules : '');
	r = replace(r, /@LOCAL_CHAIN@/g, c.local_output ? local_chain() : '');
	r = replace(r, /@QNUM@/g, c.qnum);
	r = replace(r, /@FWMARK@/g, c.fwmark);
	r = replace(r, /@PROXY_ELEMENTS@/g, (length(els) > 0) ? '\t\telements = { ' + elsline + ' }\n' : '');
	return r;
}

function cmd_nft_render() {
	print(render_nft());
}

function apply_table() {
	// render + apply; returns the nft exit code (0 = applied). Fixed tmp
	// name: the engine lifecycle is single-instance (procd) and the file is
	// unlinked right after nft -f consumed it. Callers decide logging/exit.
	let tmp = '/tmp/wanguard-antidpi.nft';
	writefile(tmp, render_nft());
	let rc = system('nft -f ' + tmp);
	unlink(tmp);
	return rc;
}

function cmd_nft_apply() {
	let c = load_config();
	if (dryrun()) {
		print('DRYRUN: would apply nft table inet ' + TABLE + ':\n');
		print(render_nft());
		return;
	}
	let rc = apply_table();
	if (rc == 0)
		system('logger -t wanguard-antidpi "nft table inet ' + TABLE + ' applied (queue ' + c.qnum + ')"');
	else
		system('logger -t wanguard-antidpi "nft apply FAILED for table inet ' + TABLE + ' (rc ' + rc + ')"');
	exit((rc == 0) ? 0 : 1);
}

function cmd_nft_flush() {
	let c = load_config();
	if (dryrun()) {
		print('DRYRUN: would delete nft table inet ' + TABLE + '\n');
		return;
	}
	// idempotent: a missing table is not an error on stop
	system('nft delete table inet ' + TABLE + ' 2>/dev/null');
	system('logger -t wanguard-antidpi "nft table inet ' + TABLE + ' flushed"');
}

// ---------------------------------------------------------------------------
// mihomo routing-mark integration (issue #60)
//
// The mark makes ALL mihomo egress (DIRECT relay and tunnel) visible to nft -
// the add-on's scope is built around it. Install: backup -> one root-level
// line in the mihomo YAML (never a rewrite) -> `mihomo -t` -> live reload via
// the mihomo REST API when mihomo is up. The reload recipe follows the
// SAFE_PATHS convention: PUT /configs?force=true only accepts paths under the
// mihomo workdir, so the edited config is copied there first and the copy is
// kept in sync for the next reload. Uninstall: apk has no uninstall scripts
// (verified: apk3 mkpkg rejects pre/post-uninstall), so mark-remove is the
// documented rollback step and arms a stamp file that keeps init's
// mark-ensure from re-injecting.
// ---------------------------------------------------------------------------

function load_mihomo() {
	// soft section: missing UCI section/options fall back to the published
	// defaults (the engine section above is the strict one)
	let s = uci.cursor().get_all(CONF, 'mihomo');
	return {
		conffile: (s == null || s.conffile == null) ? '/etc/mihomo/config.yaml' : s.conffile,
		workdir: (s == null || s.workdir == null) ? '/usr/share/mihomo' : s.workdir
	};
}

function sh_quote(s) {
	// POSIX single-quote escaping for shell exec'd via system()/popen()
	return "'" + replace(replace(s, /\\/g, '\\\\'), /'/g, "'\\''") + "'";
}

function json_str(s) {
	return '"' + replace(replace(s, /\\/g, '\\\\'), /"/g, '\\"') + '"';
}

function log(msg) {
	print('wanguard-antidpi: ' + msg + '\n');
	system('logger -t wanguard-antidpi ' + sh_quote(msg));
}

function root_key_of(line) {
	// 'routing-mark: 268435456' -> 'routing-mark'; null when the line is not
	// a root-level YAML mapping entry (indented, commented, empty, flow...)
	if (line == null || length(line) == 0)
		return null;
	let c0 = substr(line, 0, 1);
	if (c0 == ' ' || c0 == '\t' || c0 == '#')
		return null;
	let i = index(line, ':');
	if (i == null || i < 1)
		return null;
	let key = trim(substr(line, 0, i));
	return (match(key, /^[A-Za-z0-9_-]+$/) != null) ? key : null;
}

function find_root_opt(text, key) {
	// first root-level line defining `key`, or null
	let lines = split(text, '\n');
	for (let i = 0; i < length(lines); i++) {
		if (root_key_of(lines[i]) == key)
			return { idx: i, line: lines[i] };
	}
	return null;
}

function opt_value(line) {
	// scalar value of a mapping line with YAML quoting stripped
	let i = index(line, ':');
	if (i == null || i < 0)
		return null;
	let v = trim(substr(line, i + 1));
	if (length(v) >= 2) {
		let a = substr(v, 0, 1);
		let b = substr(v, length(v) - 1);
		if (a == b && (a == '"' || a == "'"))
			v = substr(v, 1, length(v) - 2);
	}
	return v;
}

function value_is_ours(v) {
	if (v == null)
		return false;
	return v == MARK_DEC || lc(v) == MARK_HEX;
}

function mark_state(text) {
	// returns { state: 'absent'|'installed'|'conflict', value }
	let cur = find_root_opt(text, 'routing-mark');
	if (cur == null)
		return { state: 'absent', value: null };
	let v = opt_value(cur.line);
	return { state: value_is_ours(v) ? 'installed' : 'conflict', value: v };
}

function mihomo_running() {
	return system('pidof mihomo >/dev/null 2>&1') == 0;
}

function api_endpoint(text) {
	// 'host:port' from the mihomo config's external-controller, normalized to
	// the loopback endpoint this CLI reloads; null when unusable for HTTP PUT
	let r = find_root_opt(text, 'external-controller');
	if (r == null)
		return null;
	let v = opt_value(r.line);
	if (v == null || length(v) == 0)
		return null;
	let slash = index(v, '/');
	if (slash != null && slash >= 0)
		return null; // unix-socket controllers are not supported here
	let i = rindex(v, ':');
	if (i == null)
		return null;
	let port = substr(v, i + 1);
	if (match(port, /^[0-9]+$/) == null)
		return null;
	return '127.0.0.1:' + port;
}

function check_write(path, res) {
	// writefile() returns null on failure silently - make it loud
	if (res == null)
		die('write failed: ' + path + ' (permissions? disk full?)');
	return res;
}

function atomic_write(path, txt, what) {
	// engine-consumed list files (issue #136): the engine re-reads lists on
	// mtime change / SIGHUP and an in-place write is observed half-done
	// (spike #71: 59k/69k/81k/95k of 100k lines loaded from one write).
	// Write a sibling temp file, verify it, make it readable for the
	// dropped engine user, then rename() over the target - same directory,
	// so the swap is atomic and the engine sees the old or the new list.
	let tmp = path + '.tmp';
	check_write(tmp, writefile(tmp, txt));
	if (readfile(tmp) != txt) {
		unlink(tmp);
		die(what + ' write verification failed: ' + tmp);
	}
	if (system('chmod 644 ' + sh_quote(tmp)) != 0) {
		unlink(tmp);
		die('chmod 644 failed on ' + tmp + ' (the engine user must be able to re-read it on SIGHUP)');
	}
	if (!rename(tmp, path)) {
		unlink(tmp);
		die('rename failed: ' + tmp + ' -> ' + path);
	}
}

function validate_mihomo(m) {
	// `mihomo -t` with the real binary; on hosts without mihomo (test
	// containers, package-only setups) the single-line inject is structurally
	// trivial and validation is skipped - loudly
	if (!access(MIHOMO_BIN, 'x')) {
		log('mihomo binary not found - validation skipped (single root-level line inject)');
		return true;
	}
	let rc = system('mihomo -t -d ' + sh_quote(m.workdir) + ' -f ' + sh_quote(m.conffile) + ' >/dev/null 2>&1');
	if (rc == 0) {
		log('mihomo -t ok');
		return true;
	}
	log('mihomo -t FAILED (rc ' + rc + ')');
	return false;
}

function reload_mihomo(text, workdir) {
	// live reload via the REST API; the secret goes through a header FILE,
	// never through argv/ps. Returns true when mihomo confirmed the reload.
	let ep = api_endpoint(text);
	if (ep == null) {
		log('no usable external-controller in the mihomo config - reload skipped (mark applies on next mihomo restart)');
		return false;
	}
	system('mkdir -p ' + sh_quote(workdir));
	// SAFE_PATHS: PUT accepts only paths under the workdir - sync the copy
	// (kept there for the next reload, same as the manual recipe)
	check_write(workdir + '/config.yaml', writefile(workdir + '/config.yaml', text));
	let hdr = [];
	let sec = find_root_opt(text, 'secret');
	if (sec != null) {
		let sv = opt_value(sec.line);
		if (sv != null && length(sv) > 0)
			push(hdr, 'Authorization: Bearer ' + sv);
	}
	let body = sh_quote('{"path":' + json_str(workdir + '/config.yaml') + '}');
	let base = 'curl -sS -f -m 10 --connect-timeout 3 -X PUT ';
	if (length(hdr) > 0) {
		check_write(AUTH_TMP, writefile(AUTH_TMP, hdr[0] + '\n'));
		base += '-H @' + sh_quote(AUTH_TMP) + ' ';
	}
	// plain PUT first: applies the config and does not disturb live
	// connections (verified live: connections survive, mihomo logs
	// "Initial configuration complete"); force=true as the fallback for
	// cores that refuse a plain path reload
	let out = '';
	let rc = 1;
	let variant = 0;
	let f;
	for (f = 0; f < 2; f++) {
		variant = f;
		let url = 'http://' + ep + '/configs' + ((f == 1) ? '?force=true' : '');
		let fp = popen(base + '-d ' + body + ' ' + sh_quote(url) + ' 2>&1', 'r');
		out = (fp != null) ? fp.read('all') : '';
		rc = (fp != null) ? fp.close() : 1;
		if (rc == 0)
			break;
	}
	unlink(AUTH_TMP);
	if (rc == 0) {
		log('mihomo reloaded via REST (' + ep + ((variant == 1) ? ', force fallback' : '') + ((out == '') ? '' : ': ' + trim(out)) + ') - routing-mark active');
		return true;
	}
	log('mihomo reload FAILED (rc ' + rc + ')' + ((length(out) > 0) ? ': ' + trim(out) : '') + ' - mark applies on next mihomo restart');
	return false;
}

function join_lines(lines) {
	// ucode join() returns null here (2026.01.16) - join manually
	let out = '';
	for (let i = 0; i < length(lines); i++) {
		if (i > 0)
			out += '\n';
		out += lines[i];
	}
	return out;
}

function without_line(text, idx) {
	let lines = split(text, '\n');
	let out = [];
	for (let i = 0; i < length(lines); i++)
		if (i != idx)
			push(out, lines[i]);
	return join_lines(out);
}

function mark_dryrun(action, m) {
	let text = readfile(m.conffile);
	print('DRYRUN: mark-' + action + ' on ' + m.conffile + '\n');
	if (text == null) {
		print('DRYRUN: mihomo config missing - nothing to do (graceful no-op)\n');
		return;
	}
	let st = mark_state(text);
	print('DRYRUN: current routing-mark state: ' + st.state + ((st.value != null) ? ' (' + st.value + ')' : '') + '\n');
	if (action == 'install') {
		if (st.state == 'absent') {
			print('DRYRUN: would back up to ' + m.conffile + BACKUP_SUFFIX + ' (never overwriting an existing backup)\n');
			print('DRYRUN: would prepend ' + json_str(MARK_LINE) + ' as a root-level line\n');
			print('DRYRUN: would run mihomo -t' + (access(MIHOMO_BIN, 'x') ? '' : ' (skipped: no mihomo binary here)') + '\n');
			print('DRYRUN: would reload via REST ' + (mihomo_running() ? ('(mihomo running: ' + ((api_endpoint(text) != null) ? api_endpoint(text) : 'endpoint unknown') + ')') : '(skipped: mihomo not running)') + '\n');
		} else {
			print('DRYRUN: nothing to do (idempotent no-op for state ' + st.state + ')\n');
		}
	} else {
		print('DRYRUN: would restore from backup or surgically remove the injected line\n');
		print('DRYRUN: would validate + reload, and arm ' + NOSTAMP + ' (init stops re-injecting)\n');
	}
}

function cmd_mark_install(strict) {
	let m = load_mihomo();
	if (dryrun())
		return mark_dryrun('install', m);
	let text = readfile(m.conffile);
	if (text == null) {
		// graceful per contract: the add-on stays a no-op without mihomo
		log('mihomo config missing (' + m.conffile + ') - mark integration skipped (graceful no-op)');
		exit(0);
	}
	let st = mark_state(text);
	if (st.state == 'installed') {
		unlink(NOSTAMP); // explicit install re-arms auto-install
		log('routing-mark already installed - nothing to do');
		exit(0);
	}
	if (st.state == 'conflict') {
		let msg = 'routing-mark conflict: ' + m.conffile + ' already has "' + st.value + '" - the add-on needs ' + MARK_LINE + ' and never touches foreign values';
		if (strict)
			die(msg);
		warn('wanguard-antidpi: ' + msg + '\n');
		exit(0);
	}
	let backup = m.conffile + BACKUP_SUFFIX;
	if (!access(backup, 'r'))
		check_write(backup, writefile(backup, text)); // pre-inject original; never overwritten once present
	// root-level key order is free in YAML: prepending is the minimal,
	// deterministic one-line diff
	let newtext = MARK_LINE + '\n' + text;
	check_write(m.conffile, writefile(m.conffile, newtext));
	unlink(NOSTAMP);
	log('routing-mark ' + MARK_HEX + ' injected into ' + m.conffile + ' (backup: ' + backup + ')');
	if (!validate_mihomo(m)) {
		check_write(m.conffile, writefile(m.conffile, text)); // roll back the inject
		log('inject rolled back - config restored to the pre-inject content');
		exit(1);
	}
	if (mihomo_running()) {
		if (!reload_mihomo(newtext, m.workdir)) {
			if (strict)
				exit(1);
			return; // mark-ensure: non-fatal, applies on next mihomo restart
		}
	} else {
		log('mihomo not running - it will start with the mark (config already updated)');
	}
	exit(0);
}

function cmd_mark_ensure() {
	// init shim hook: non-fatal variant, respects the disarm stamp
	if (access(NOSTAMP, 'r')) {
		log('mark integration disabled (' + NOSTAMP + ' present - re-enable with mark-install) - skipped');
		exit(0);
	}
	cmd_mark_install(false);
}

function cmd_mark_remove() {
	let m = load_mihomo();
	if (dryrun())
		return mark_dryrun('remove', m);
	// removal always disarms auto-install (sticky rollback: a plain service
	// restart must not re-inject after an explicit remove)
	system('mkdir -p ' + sh_quote(BASE));
	check_write(NOSTAMP, writefile(NOSTAMP, 'disarmed by mark-remove\n'));
	let text = readfile(m.conffile);
	if (text == null) {
		log('mihomo config missing - nothing to remove (auto-install stays disarmed)');
		exit(0);
	}
	let st = mark_state(text);
	if (st.state == 'absent') {
		log('routing-mark not present - nothing to remove (auto-install stays disarmed)');
		exit(0);
	}
	let backup = m.conffile + BACKUP_SUFFIX;
	let btext = access(backup, 'r') ? readfile(backup) : null;
	let newtext;
	if (btext != null) {
		// spec default: the backup taken at install time is the pre-inject
		// original - restoring it reproduces that config byte-for-byte
		// (user edits made between install and remove are reverted by design;
		// documented in the README rollback section)
		newtext = btext;
		log('restoring ' + backup + ' (pre-install original)');
	} else {
		// fallback: drop exactly the injected root line
		newtext = without_line(text, find_root_opt(text, 'routing-mark').idx);
		log('no backup found - removing the injected line surgically');
	}
	check_write(m.conffile, writefile(m.conffile, newtext));
	log('routing-mark removed from ' + m.conffile);
	if (!validate_mihomo(m)) {
		check_write(m.conffile, writefile(m.conffile, text)); // roll back the removal
		log('removal rolled back - config restored to the pre-remove content');
		exit(1);
	}
	if (mihomo_running()) {
		if (!reload_mihomo(newtext, m.workdir))
			exit(1);
	} else {
		log('mihomo not running - the restored config applies on next start');
	}
	exit(0);
}

function cmd_mark_status() {
	let m = load_mihomo();
	let text = readfile(m.conffile);
	let st = { state: 'no-config', value: null };
	if (text != null)
		st = mark_state(text);
	print('mark: ' + st.state + ((st.state == 'conflict' && st.value != null) ? ' (' + st.value + ')' : '') + '\n');
	print('install-on-start: ' + (access(NOSTAMP, 'r') ? 'disabled' : 'enabled') + '\n');
	print('backup: ' + (access(m.conffile + BACKUP_SUFFIX, 'r') ? 'present' : 'absent') + '\n');
	print('mihomo: ' + (mihomo_running() ? 'running' : 'stopped') + '\n');
	print('config: ' + m.conffile + '\n');
	let ep = (text != null) ? api_endpoint(text) : null;
	print('api: ' + (ep != null ? ep : 'unknown') + '\n');
}


// ---------------------------------------------------------------------------
// tunnel exclusion resolver updater (issue #62)
//
// The nft set proxy_servers is rendered from UCI on every apply (#61
// contract) - the updater therefore maintains the UCI list, never the live
// set. The tunnel daddr ROTATES (issue #61 router finding: one hostname,
// different answers over time), so fresh answers REFRESH a per-IP timestamp
// in a state file and entries that stop appearing in DNS answers age out
// after tunnel.expire_hours. Resilience: when no host resolves, the last
// known set is kept untouched (exit 1, cron/init treat it as non-fatal).
// Triggers: every service start (init shim, best-effort) and periodically
// via cron (cron-install/cron-remove manage one tagged line in
// /etc/crontabs/root; busybox crond reloads changed crontab files itself).
// ---------------------------------------------------------------------------

function resolve_host(host) {
	// busybox nslookup output -> array of IPv4 answers; null on failure or
	// when the answer carries no IPv4 (NXDOMAIN goes to stderr, hence 2>&1;
	// the server header line 'Address:\t<ip>:53' is rejected by the strict
	// IPv4 check, CNAME tails are split off)
	let fp = popen('nslookup ' + sh_quote(host) + ' 2>&1', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	let rc = (fp != null) ? fp.close() : -1;
	if (rc != 0)
		return null;
	let ips = [];
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = lines[i];
		if (substr(ln, 0, 7) != 'Address')
			continue;
		let c = index(ln, ':');
		if (c == null || c < 0)
			continue;
		let rest = trim(substr(ln, c + 1));
		// first whitespace token only ('Address 1: ip cname'); busybox 1.30+
		// numbers the answers, older builds do not - both shapes parse
		let sp = index(rest, ' ');
		if (sp != null && sp > 0)
			rest = substr(rest, 0, sp);
		// plain A answers only - no CIDR can come out of DNS
		if (valid_addr_entry(rest) && index(rest, '/') < 0)
			push(ips, rest);
	}
	return (length(ips) > 0) ? ips : null;
}

function load_state() {
	// '<ip> <epoch>' lines -> { ip: epoch }; garbage lines ignored
	let m = {};
	let txt = readfile(STATE);
	if (txt == null)
		return m;
	let lines = split(txt, '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (length(ln) == 0 || substr(ln, 0, 1) == '#')
			continue;
		let sp = index(ln, ' ');
		if (sp == null || sp < 1)
			continue;
		let ip = substr(ln, 0, sp);
		let ts = trim(substr(ln, sp + 1));
		if (valid_addr_entry(ip) && index(ip, '/') < 0 && match(ts, /^[0-9]+$/) != null)
			m[ip] = int(ts);
	}
	return m;
}

function save_state(m) {
	// sorted '<ip> <epoch>' lines (deterministic; small file, single writer)
	let ips = [];
	for (let k in m)
		push(ips, k);
	sort(ips);
	let txt = '';
	for (let i = 0; i < length(ips); i++)
		txt += ips[i] + ' ' + m[ips[i]] + '\n';
	check_write(STATE, writefile(STATE, txt));
}

function index_of(arr, v) {
	for (let i = 0; i < length(arr); i++)
		if (arr[i] == v)
			return i;
	return -1;
}

function write_resolved_list(ips) {
	// persist the resolver-managed UCI list. The ucode cursor.add() of this
	// build cannot create NAMED sections (verified 2026-11-02: it returns
	// null and creates nothing) - when the user deleted the tunnel section,
	// the uci CLI binary recreates it first. Empty list -> delete the option.
	if (uci.cursor().get_all(CONF, 'tunnel') == null) {
		system('uci set ' + sh_quote(CONF) + '.tunnel=tunnel');
		system('uci commit ' + sh_quote(CONF));
	}
	let ctx = uci.cursor();
	if (length(ips) > 0)
		ctx.set(CONF, 'tunnel', 'proxy_resolved', ips);
	else
		ctx.delete(CONF, 'tunnel', 'proxy_resolved');
	ctx.save(CONF);
	ctx.commit(CONF);
	// verify-after-write: ucode uci failures are silent (null returns)
	let chk = uci.cursor().get_all(CONF, 'tunnel');
	let got = (chk == null || type(chk.proxy_resolved) != 'array') ? [] : chk.proxy_resolved;
	if (length(got) != length(ips))
		die('tunnel.proxy_resolved write verification failed');
	for (let i = 0; i < length(ips); i++)
		if (got[i] != ips[i])
			die('tunnel.proxy_resolved write verification failed');
}

function cmd_tunnel_update() {
	let t = load_tunnel();
	if (length(t.tunnel_hosts) == 0) {
		print('wanguard-antidpi: no tunnel hosts configured - nothing to resolve\n');
		exit(0);
	}
	for (let i = 0; i < length(t.tunnel_hosts); i++)
		if (!valid_hostname(t.tunnel_hosts[i]))
			die('tunnel.tunnel_hosts entry is not a valid DNS hostname: "' + t.tunnel_hosts[i] + '"');
	let now = time();
	let expire = int(t.expire_hours) * 3600;

	// resolve every host; a fresh answer refreshes that IP's timestamp
	let fresh = {};
	let failed = 0;
	for (let i = 0; i < length(t.tunnel_hosts); i++) {
		let h = t.tunnel_hosts[i];
		let ips = resolve_host(h);
		if (ips == null) {
			warn('wanguard-antidpi: tunnel host did not resolve: ' + h + '\n');
			failed++;
			continue;
		}
		for (let j = 0; j < length(ips); j++)
			fresh[ips[j]] = true;
	}
	if (failed == length(t.tunnel_hosts)) {
		if (dryrun()) {
			print('DRYRUN: no tunnel host resolved - would keep the last known set (exit 1)\n');
			exit(0);
		}
		warn('wanguard-antidpi: no tunnel host resolved - keeping the last known set\n');
		system('logger -t wanguard-antidpi "tunnel-update: no host resolved - keeping the last known set"');
		exit(1);
	}

	let st = load_state();
	// adopt entries already in UCI but missing from the state (first run,
	// state file removed): they expire one window after adoption
	for (let i = 0; i < length(t.proxy_resolved); i++)
		if (valid_addr_entry(t.proxy_resolved[i]) && st[t.proxy_resolved[i]] == null)
			st[t.proxy_resolved[i]] = now;
	for (let k in fresh)
		st[k] = now;
	// expiry: entries not re-observed within the window drop out
	let surv = [];
	for (let k in st)
		if (expire == 0 || now - st[k] < expire)
			push(surv, k);
	sort(surv);

	// compare against the current UCI list (garbage entries cannot come back:
	// the render would die on them, so they are treated as absent here)
	let cur = [];
	for (let i = 0; i < length(t.proxy_resolved); i++)
		if (valid_addr_entry(t.proxy_resolved[i]))
			push(cur, t.proxy_resolved[i]);
	sort(cur);
	let changed = length(surv) != length(cur);
	if (!changed)
		for (let i = 0; i < length(surv); i++)
			if (surv[i] != cur[i]) {
				changed = true;
				break;
			}

	if (dryrun()) {
		print('DRYRUN: hosts=' + length(t.tunnel_hosts) + ' failed=' + failed +
			' fresh=' + length(fresh) + ' survivors=' + length(surv) +
			' current=' + length(cur) + '\n');
		if (changed)
			print('DRYRUN: would write tunnel.proxy_resolved (' + length(surv) + ' entries) and re-apply the table when it lives\n');
		else
			print('DRYRUN: set unchanged - nothing to write\n');
		exit(0);
	}

	// the state file is refreshed on every run (timestamps), set or not -
	// but only with the surviving entries (expired ones must not accumulate
	// forever)
	let st2 = {};
	for (let i = 0; i < length(surv); i++)
		st2[surv[i]] = st[surv[i]];
	save_state(st2);
	if (!changed) {
		print('wanguard-antidpi: tunnel set unchanged (' + length(cur) + ' entries) - nothing to do\n');
		exit(0);
	}

	let added = 0;
	let dropped = 0;
	for (let i = 0; i < length(surv); i++)
		if (index_of(cur, surv[i]) < 0)
			added++;
	for (let i = 0; i < length(cur); i++)
		if (index_of(surv, cur[i]) < 0)
			dropped++;
	write_resolved_list(surv);
	let msg = 'tunnel set updated (+' + added + '/-' + dropped + ' -> ' + length(surv) + ' entries)';
	if (system('nft list table inet ' + TABLE + ' >/dev/null 2>&1') == 0) {
		let rc = apply_table();
		msg += (rc == 0) ? ' - table re-applied' : ' - TABLE APPLY FAILED (rc ' + rc + ')';
		system('logger -t wanguard-antidpi ' + sh_quote(msg));
		print('wanguard-antidpi: ' + msg + '\n');
		if (rc != 0)
			exit(1);
	} else {
		msg += ' - table absent, applies on next start';
		system('logger -t wanguard-antidpi ' + sh_quote(msg));
		print('wanguard-antidpi: ' + msg + '\n');
	}
	exit(0);
}

// ---- cron trigger ----

function cron_line(interval) {
	// busybox crond rereads changed /etc/crontabs/* files itself; stdout is
	// discarded - the updater reports via syslog (logger) on its own
	return '0 */' + interval + ' * * * /usr/bin/wanguard-antidpi tunnel-update >/dev/null 2>&1 # ' + CRON_TAG;
}

function read_crontab_lines() {
	let txt = readfile(CRONTAB);
	return (txt == null) ? [] : split(txt, '\n');
}

function split_cron_lines(lines) {
	// ours (tagged) vs everything else - foreign lines are never touched
	let ours = [];
	let kept = [];
	for (let i = 0; i < length(lines); i++) {
		if (index(lines[i], CRON_TAG) >= 0)
			push(ours, lines[i]);
		else
			push(kept, lines[i]);
	}
	return { kept: kept, ours: ours };
}

function write_crontab_lines(lines) {
	// drop trailing empty lines, single trailing newline
	let n = length(lines);
	while (n > 0 && length(trim(lines[n - 1])) == 0)
		n--;
	let txt = '';
	for (let i = 0; i < n; i++)
		txt += lines[i] + '\n';
	check_write(CRONTAB, writefile(CRONTAB, txt));
}

function cmd_cron_install() {
	let t = load_tunnel();
	let want = cron_line(t.update_interval);
	let parts = split_cron_lines(read_crontab_lines());
	if (dryrun()) {
		if (length(t.tunnel_hosts) == 0 || t.update_interval == '0')
			print('DRYRUN: would remove the ' + CRON_TAG + ' cron line if present (' + length(parts.ours) + ' found)\n');
		else
			print('DRYRUN: would ensure the cron line: ' + want + '\n');
		exit(0);
	}
	// nothing to schedule (no hosts, or periodic updates disabled by config):
	// make sure no stale line survives
	if (length(t.tunnel_hosts) == 0) {
		if (length(parts.ours) == 0) {
			print('wanguard-antidpi: no tunnel hosts - no cron entry\n');
			exit(0);
		}
		write_crontab_lines(parts.kept);
		log('no tunnel hosts configured - removed the stale cron entry');
		exit(0);
	}
	if (t.update_interval == '0') {
		if (length(parts.ours) == 0) {
			print('wanguard-antidpi: periodic updates disabled (update_interval=0) - no cron entry\n');
			exit(0);
		}
		write_crontab_lines(parts.kept);
		log('periodic updates disabled (update_interval=0) - removed the cron entry');
		exit(0);
	}
	if (length(parts.ours) == 1 && parts.ours[0] == want) {
		print('wanguard-antidpi: cron entry already up to date\n');
		exit(0);
	}
	push(parts.kept, want);
	write_crontab_lines(parts.kept);
	log('cron schedule ensured: tunnel-update every ' + t.update_interval + 'h');
	exit(0);
}

function cmd_cron_remove() {
	if (dryrun()) {
		print('DRYRUN: would remove ' + CRON_TAG + ' cron lines from ' + CRONTAB + '\n');
		exit(0);
	}
	let parts = split_cron_lines(read_crontab_lines());
	if (length(parts.ours) == 0) {
		print('wanguard-antidpi: no cron entry - nothing to remove\n');
		exit(0);
	}
	write_crontab_lines(parts.kept);
	system('logger -t wanguard-antidpi "cron entry removed"');
	print('wanguard-antidpi: cron entry removed\n');
	exit(0);
}

function cmd_tunnel_status() {
	let t = load_tunnel();
	let j = function(list) {
		let out = '';
		for (let i = 0; i < length(list); i++)
			out += ((i > 0) ? ', ' : '') + list[i];
		return (length(list) > 0) ? out : 'none';
	};
	let parts = split_cron_lines(read_crontab_lines());
	print('hosts: ' + j(t.tunnel_hosts) + '\n');
	print('static pins: ' + j(t.proxy_servers) + '\n');
	print('resolved: ' + j(t.proxy_resolved) + '\n');
	print('update interval: ' + t.update_interval + 'h\n');
	print('expire: ' + t.expire_hours + 'h\n');
	let crondesc = 'absent';
	if (length(parts.ours) > 0) {
		let h = index(parts.ours[0], '#');
		crondesc = (h != null && h > 0) ? trim(substr(parts.ours[0], 0, h)) : parts.ours[0];
	}
	print('cron: ' + crondesc + '\n');
	print('table: ' + ((system('nft list table inet ' + TABLE + ' >/dev/null 2>&1') == 0) ? 'present' : 'absent') + '\n');
	let st = load_state();
	let n = 0;
	for (let k in st)
		n++;
	print('state entries: ' + n + '\n');
	print('state file: ' + STATE + '\n');
}


// ---------------------------------------------------------------------------
// SNI whitelist (issue #70)
//
// Desync is applied ONLY to the listed hosts (SNI-based, suffix match with
// subdomains auto apply) instead of every queued target. Config is UCI
// `whitelist` (soft section, same contract as tunnel) PLUS named
// `domainlist` sections (issue #82, design §2) - the rendered file
// /usr/share/wanguard-antidpi/whitelist.hosts (the engine's --hostlist)
// holds the merged set: legacy whitelist.domains UNION every domainlist.
// Facts verified in the container against the pinned binary:
//   - a MISSING hostlist file keeps the engine from starting (the init shim
//     therefore refreshes the file before the engine start; a failed refresh
//     keeps the previous file, and a truly absent file fails the start
//     loudly instead of silently desyncing everything)
//   - there is no mtime auto-reload: list changes reach a running engine via
//     SIGHUP ("Lists will be reloaded", queue and connections untouched);
//     the reload happens under the dropped engine user, so the file must
//     stay world-readable
//   - an empty hostlist file starts fine but matches nothing (never produced
//     here: enabled+empty is rejected at render time, disabled removes the
//     file)
// ---------------------------------------------------------------------------

function whitelist_ipset_refresh(src) {
	// network whitelist file (#136 phase 3): rendered while whitelist mode
	// is on and the merged network set is non-empty, removed otherwise (the
	// argv binds --ipset only in that case - a stale file is never read)
	let nets = (src.enabled == '1') ? whitelist_nets_merged(src) : [];
	if (length(nets) == 0) {
		if (dryrun()) {
			if (access(IPSET, 'r'))
				print('DRYRUN: would remove ' + IPSET + ' (no network whitelist)\n');
			return;
		}
		if (access(IPSET, 'r')) {
			unlink(IPSET);
			log('no network whitelist - removed ' + IPSET);
		}
		return;
	}
	if (dryrun()) {
		print('DRYRUN: would write ' + IPSET + ' (' + length(nets) + ' networks)\n');
		return;
	}
	system('mkdir -p ' + sh_quote(BASE));
	atomic_write(IPSET, join_lines(nets) + '\n', 'network list');
	log('whitelist.ips written (' + length(nets) + ' networks)');
}

function whitelist_file_refresh() {
	let src = whitelist_sources();
	if (src.enabled == '1') {
		validate_whitelist_sources(src);
		report_list_files(src.files);
	}
	whitelist_ipset_refresh(src);
	if (src.enabled != '1') {
		if (dryrun()) {
			print('DRYRUN: whitelist mode off (enabled=' + ((src.enabled == null) ? '0' : src.enabled) +
				') - would remove ' + HOSTLIST + ' if present (blanket mode)\n');
			return;
		}
		if (access(HOSTLIST, 'r')) {
			unlink(HOSTLIST);
			log('whitelist mode off - removed ' + HOSTLIST + ' (blanket mode)');
		} else {
			print('wanguard-antidpi: whitelist mode off - no hostlist file\n');
		}
		return;
	}
	// whitelist mode (#82): validate every source loudly, then render the
	// merged set (legacy whitelist.domains UNION domainlist sections)
	let doms = whitelist_merged(src);
	if (length(doms) == 0) {
		// enabled with an empty source set: the rendered argv still carries
		// --hostlist (engine_argv dies on this config, so a restart fails
		// loudly); removing the file keeps that failure honest instead of
		// desyncing with a stale list
		if (dryrun()) {
			print('DRYRUN: whitelist mode on but no domains configured - would remove ' + HOSTLIST + '\n');
			return;
		}
		if (access(HOSTLIST, 'r')) {
			unlink(HOSTLIST);
			log('no domains configured - removed ' + HOSTLIST + ' (the engine refuses to start until domains are added or the mode is set to 0)');
		} else {
			print('wanguard-antidpi: no domains configured - no hostlist file\n');
		}
		return;
	}
	// dedupe + canonical order: the file content is deterministic (already
	// merged by whitelist_merged)
	let txt = join_lines(doms) + '\n';
	if (dryrun()) {
		print('DRYRUN: would write ' + HOSTLIST + ' (' + length(doms) + ' hosts):\n');
		for (let i = 0; i < length(doms); i++)
			print('DRYRUN:   ' + doms[i] + '\n');
		return;
	}
	system('mkdir -p ' + sh_quote(BASE));
	// atomic swap: verify + chmod 644 on the temp file, then rename (#136)
	atomic_write(HOSTLIST, txt, 'hostlist');
	log('whitelist.hosts written (' + length(doms) + ' hosts)');
}

function policy_lists_wouldbe_state() {
	// the snapshot policy_lists_refresh would leave on disk right now
	// (canonical content per referenced list) - the DRYRUN counterpart of
	// policy_lists_disk_state
	let pol = policy_render();
	if (pol == null || length(pol.lists) == 0)
		return '';
	let parts = [];
	for (let i = 0; i < length(pol.lists); i++) {
		let doms = policy_list_canonical(pol.lists[i].domains);
		let txt = join_lines(doms) + '\n';
		push(parts, policy_hostlist_path(pol.lists[i].sid) + '\x00' + txt);
	}
	// manual join: ucode join() returns null (2026.01.16)
	let out = '';
	for (let i = 0; i < length(parts); i++) {
		if (i > 0)
			out += '\x01';
		out += parts[i];
	}
	return out;
}

function policy_lists_disk_state() {
	// a change-detection snapshot of every referenced policy list file
	// (apply compares before/after the refresh to pick reload vs restart);
	// an absent file carries an explicit marker so a created/deleted file
	// registers as a change
	let pol = policy_render();
	if (pol == null || length(pol.lists) == 0)
		return '';
	let parts = [];
	for (let i = 0; i < length(pol.lists); i++) {
		let path = policy_hostlist_path(pol.lists[i].sid);
		let content = access(path, 'r') ? readfile(path) : '<absent>';
		push(parts, path + '\x00' + content);
	}
	// manual join: ucode join() returns null (2026.01.16)
	let out = '';
	for (let i = 0; i < length(parts); i++) {
		if (i > 0)
			out += '\x01';
		out += parts[i];
	}
	return out;
}

function policy_lists_refresh() {
	// per-policy hostlist files (issue #86, design §3): one file per
	// REFERENCED domainlist section under BASE/lists, content = that list's
	// domains only (dedupe + canonical order + LF, 0644 + verify-after-
	// write - the whitelist.hosts conventions). The engine consumes the
	// paths from the policy argv, so a missing file keeps it from starting
	// (the #70 loud-fail contract); this refresh runs before every engine
	// start through the init shim. A broken enabled policy dies HERE loudly
	// (validation before any write). No enabled policies = silent no-op
	// (the no-policy config keeps its byte-identical behavior surface).
	let pol = policy_render();
	if (pol == null || length(pol.lists) == 0)
		return;
	for (let li = 0; li < length(pol.lists); li++) {
		let list = pol.lists[li];
		let doms = (type(list.domains) == 'array') ? list.domains : [];
		for (let i = 0; i < length(doms); i++)
			if (!valid_hostname(doms[i]))
				die('policy list "' + list.sid + '" entry is not a valid DNS hostname: "' + doms[i] + '"');
	}
	if (dryrun()) {
		for (let li = 0; li < length(pol.lists); li++) {
			let doms = policy_list_canonical(pol.lists[li].domains);
			print('DRYRUN: would write ' + policy_hostlist_path(pol.lists[li].sid) +
				' (' + length(doms) + ' hosts)\n');
		}
		return;
	}
	system('mkdir -p ' + sh_quote(POLICY_LISTS_DIR));
	for (let li = 0; li < length(pol.lists); li++) {
		let doms = policy_list_canonical(pol.lists[li].domains);
		let path = policy_hostlist_path(pol.lists[li].sid);
		let txt = join_lines(doms) + '\n';
		atomic_write(path, txt, 'policy list');
		log('policy list ' + pol.lists[li].sid + '.hosts written (' + length(doms) + ' hosts)');
	}
}

function whitelist_refresh_run() {
	whitelist_file_refresh();
	policy_lists_refresh();
}

function cmd_whitelist_refresh() {
	whitelist_refresh_run();
	exit(0);
}

function engine_pid() {
	let fp = popen('pidof nfqws2 2>/dev/null', 'r');
	let out = trim((fp != null) ? fp.read('all') : '');
	if (fp != null)
		fp.close();
	return out;
}

function cmd_whitelist_reload() {
	whitelist_refresh_run();
	if (dryrun()) {
		print('DRYRUN: would signal a running engine (kill -HUP) to reload its lists\n');
		exit(0);
	}
	let pid = engine_pid();
	if (length(pid) == 0) {
		log('whitelist list updated - engine not running, applies on next start');
		exit(0);
	}
	// SIGHUP: nfqws2 re-reads its hostlist/ipset files without dropping the
	// queue or live connections (verified against the pinned binary)
	if (system('kill -HUP ' + pid) != 0)
		die('failed to signal the engine (' + pid + ')');
	log('whitelist list updated - SIGHUP sent to the engine (pid ' + pid + ') to reload lists');
	exit(0);
}

function cmd_whitelist_status() {
	let src = whitelist_sources();
	let merged = whitelist_merged(src);
	let j = function(list) {
		let out = '';
		for (let i = 0; i < length(list); i++)
			out += ((i > 0) ? ', ' : '') + list[i];
		return (length(list) > 0) ? out : 'none';
	};
	print('enabled: ' + ((src.enabled == '1') ? '1' : '0') + '\n');
	print('domains: ' + j(src.legacy) + '\n');
	// named domainlist sections (issue #82): the rest of the merged set
	let list_total = 0;
	for (let li = 0; li < length(src.lists); li++)
		list_total += length(src.lists[li].domains);
	print('domainlists: ' + length(src.lists) + ' section(s), ' + list_total + ' entr(ies)\n');
	let fa = 0, fr = 0;
	for (let fi = 0; fi < length(src.files); fi++)
		if (src.files[fi].state == 'ok') fa++; else fr++;
	print('files: ' + length(src.files) + ' source(s) in ' + LISTS_D + ', ' + fa + ' accepted, ' + fr + ' rejected\n');
	print('merged: ' + length(merged) + ' unique host(s)\n');
	print('networks: ' + length(whitelist_nets_merged(src)) + ' unique network(s)' +
		(access(IPSET, 'r') ? ', file present' : ', file absent') + '\n');
	if (access(HOSTLIST, 'r')) {
		let lines = split(readfile(HOSTLIST), '\n');
		let n = 0;
		for (let i = 0; i < length(lines); i++)
			if (length(trim(lines[i])) > 0)
				n++;
		print('file: present (' + n + ' hosts)\n');
	} else {
		print('file: absent\n');
	}
	let c = load_config();
	let wl_argv = (src.enabled == '1' && length(merged) > 0 && length(c.opt) > 0);
	print('engine argv: ' + (wl_argv ? '--hostlist included' : 'not included') + '\n');
	let pid = engine_pid();
	print('engine: ' + ((length(pid) > 0) ? 'running (pid ' + pid + ')' : 'not running') + '\n');
}


// ---------------------------------------------------------------------------
// status (issue #76): the read-only state surface behind the LuCI page.
// ONE subcommand instead of a pile of exec calls from the browser. Every
// surface degrades explicitly - null/false data plus an entry in the
// "degraded" map - and nothing throws on missing surfaces: the page renders
// its "unavailable" states from the same stable keys. Read-only by design:
// no DRYRUN interaction, no config writes, no signaling.
//
// The JSON document (one line, printf %J) mirrors the DESIGN.md contract
// (private tracker, spike-75): service/engine/nft/tunnel/whitelist/mihomo/
// pending/events. The default (non-JSON) output is a human key: value view
// for ops - mark-status style.
// ---------------------------------------------------------------------------

function status_pidof(bin) {
	let fp = popen('pidof ' + sh_quote(bin) + ' 2>/dev/null', 'r');
	let out = trim((fp != null) ? fp.read('all') : '');
	if (fp != null)
		fp.close();
	return (length(out) > 0) ? out : null;
}

function status_proc_cmdline(pid) {
	let txt = readfile('/proc/' + pid + '/cmdline');
	if (txt == null)
		return null;
	let parts = split(txt, '\0');
	let argv = [];
	for (let i = 0; i < length(parts); i++)
		if (length(parts[i]) > 0)
			push(argv, parts[i]);
	return (length(argv) > 0) ? argv : null;
}

function status_proc_uptime(pid, sysup) {
	// seconds since the process started, from /proc/<pid>/stat field 22
	// (starttime, jiffies). Jiffies-per-second is not detectable portably -
	// HZ=100 is the OpenWrt default; a nonsensical result (negative or larger
	// than the system uptime) degrades to null instead of lying to the UI.
	let st = readfile('/proc/' + pid + '/stat');
	if (st == null || sysup == null)
		return null;
	let fields = split(st, ' ');
	if (length(fields) < 22 || match(fields[21], /^[0-9]+$/) == null)
		return null;
	let up = sysup - int(fields[21]) / 100;
	if (up < 0 || up > sysup + 5)
		return null;
	return int(up);
}

function status_service_info() {
	let enabled = false;
	let fp = popen('ls /etc/rc.d/ 2>/dev/null', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	if (fp != null)
		fp.close();
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++)
		if (match(lines[i], /^S[0-9]+wanguard-antidpi$/) != null)
			enabled = true;
	let pid = status_pidof('nfqws2');
	let sysup = null;
	let uptxt = readfile('/proc/uptime');
	if (uptxt != null) {
		let u = trim(split(trim(uptxt), ' ')[0]);
		let dot = index(u, '.');
		if (dot != null && dot > 0)
			u = substr(u, 0, dot);
		if (match(u, /^[0-9]+$/) != null)
			sysup = int(u);
	}
	return {
		enabled: enabled,
		pid: pid,
		uptime_s: (pid != null) ? status_proc_uptime(pid, sysup) : null
	};
}

function status_engine_info() {
	// the RENDERED argv (engine_argv) is the source of truth for what the
	// init shim starts; the running process cmdline is captured alongside so
	// the UI can show a drift between configured and live
	let c = load_config();
	let argv = engine_argv();
	let newc = 0;
	let lists = [];
	let ipsets = [];
	let seen = {};
	for (let i = 0; i < length(argv); i++) {
		if (argv[i] == '--new')
			newc++;
		if (substr(argv[i], 0, 11) == '--hostlist=' && seen[argv[i]] == null) {
			seen[argv[i]] = true;
			push(lists, substr(argv[i], 11));
		}
		if (substr(argv[i], 0, 8) == '--ipset=' && seen[argv[i]] == null) {
			seen[argv[i]] = true;
			push(ipsets, substr(argv[i], 8));
		}
	}
	// no strategy words at all = the graceful no-op (zero profiles); each
	// --new starts the next profile set. The word count comes from the
	// STRATEGY SOURCE (profiles replace the legacy opt, issue #84), not
	// from c.opt alone.
	let psecs = load_profiles();
	let strategy = profile_strategy_words();
	if (strategy == null)
		strategy = c.opt;
	let profiles = (length(strategy) == 0) ? 0 : newc + 1;
	let ver = null;
	if (access(ENGINE, 'x')) {
		let fp = popen(ENGINE + ' --version 2>/dev/null', 'r');
		let out = (fp != null) ? fp.read('all') : '';
		if (fp != null)
			fp.close();
		ver = trim(split(out, '\n')[0]);
		if (length(ver) == 0)
			ver = null;
	}
	let pid = status_pidof('nfqws2');
	let sections = [];
	for (let i = 0; i < length(psecs); i++)
		push(sections, {
			id: psecs[i].id,
			name: psecs[i].name,
			proto: psecs[i].proto,
			enabled: psecs[i].enabled,
			words: length(psecs[i].words)
		});
	// policy surfaces (issue #86): the raw sections (UI table) + the count
	// of RENDERED policy blocks (first-match blocks ahead of the catch-all).
	// The render validates loudly (a broken policy dies like a broken
	// profile word does) - status stays consistent with the argv it reports.
	let polsecs = load_policies();
	let pol = policy_render();
	// the device_group display marks (issue #104): the soft assignment
	// mirrors the render (source_mark_map) - status never validates
	let smarks = source_mark_map();
	let psections = [];
	for (let i = 0; i < length(polsecs); i++)
		push(psections, {
			id: polsecs[i].id,
			name: polsecs[i].name,
			priority: polsecs[i].priority,
			domainlist: polsecs[i].domainlist,
			proto: polsecs[i].proto,
			action: polsecs[i].action,
			profile: polsecs[i].profile,
			device_group: polsecs[i].device_group,
			group_mark: (length(polsecs[i].device_group) > 0) ?
				(smarks[polsecs[i].device_group] || null) : null,
			enabled: polsecs[i].enabled
		});
	return {
		pid: pid,
		version: ver,
		profiles: profiles,
		profile_sections: sections,
		policies: (pol == null) ? 0 : length(pol.blocks),
		policy_sections: psections,
		hostlists: lists,
		ipsets: ipsets,
		running_argv: (pid != null) ? status_proc_cmdline(pid) : null
	};
}

function status_nft_counters() {
	// the template owns exactly two counter statements (tcp 443 rule first,
	// udp 443 second - frozen order, test-golden locked). Text `nft list`
	// is NOT parseable for this: a zero counter is printed as a bare
	// `counter` word without values (same family as the md5-vs-counters
	// gotcha), so the machine-readable `nft -j` JSON is parsed instead.
	// Returns null when the table is absent.
	if (system('nft list table inet ' + TABLE + ' >/dev/null 2>&1') != 0)
		return null;
	let fp = popen('nft -j list table inet ' + TABLE + ' 2>/dev/null', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	if (fp != null)
		fp.close();
	let doc = json(out);
	if (doc == null || type(doc.nftables) != 'array')
		return null;
	let res = [];
	for (let i = 0; i < length(doc.nftables); i++) {
		let r = doc.nftables[i].rule;
		if (r == null || type(r.expr) != 'array')
			continue;
		let has_queue = false;
		let cnt = null;
		for (let j = 0; j < length(r.expr); j++) {
			if (type(r.expr[j].queue) == 'object')
				has_queue = true;
			if (type(r.expr[j].counter) == 'object')
				cnt = r.expr[j].counter;
		}
		if (has_queue && cnt != null)
			push(res, cnt);
	}
	if (length(res) < 2)
		return null;
	return {
		tcp: { packets: int(res[0].packets), bytes: int(res[0].bytes) },
		udp: { packets: int(res[1].packets), bytes: int(res[1].bytes) }
	};
}

function status_scope_info() {
	// the forward-source scope surface (issue #102). Degradation contract:
	// this is a READ-ONLY status - a broken source config must not die the
	// status call (validation errors fire on the render paths: nft-render,
	// apply preflight). Marks mirror the source_scope() assignment without
	// the validation; counters attribute from one nft -j walk by the
	// rendered set reference (src_<sid>). Sources rendered before a config
	// edit simply find no matching rules -> counters stay null.
	let srcs = load_sources();
	if (length(srcs) == 0)
		return { enabled: false, sources: [] };
	let marks = source_mark_map();
	let out = [];
	for (let i = 0; i < length(srcs); i++) {
		let sc = srcs[i];
		push(out, {
			id: sc.id,
			name: sc.name,
			enabled: sc.enabled,
			networks: sc.networks,
			mark: marks[sc.id] || null,
			counters: { tcp: null, udp: null }
		});
	}
	if (system('nft list table inet ' + TABLE + ' >/dev/null 2>&1') != 0)
		return { enabled: true, sources: out };
	let fp = popen('nft -j list table inet ' + TABLE + ' 2>/dev/null', 'r');
	let raw = (fp != null) ? fp.read('all') : '';
	if (fp != null)
		fp.close();
	let doc = json(raw);
	if (doc == null || type(doc.nftables) != 'array')
		return { enabled: true, sources: out };
	for (let i = 0; i < length(doc.nftables); i++) {
		let r = doc.nftables[i].rule;
		if (r == null || type(r.expr) != 'array')
			continue;
		let setname = null;
		let proto = null;
		let cnt = null;
		let has_queue = false;
		for (let j = 0; j < length(r.expr); j++) {
			let e = r.expr[j];
			// NB: every set reference arrives as the STRING "@<name>" (the
			// daddr exclusions @proxy_servers/@local_v4 included) - only a
			// @src_ reference attributes this rule to a source group
			if (type(e.match) == 'object' && type(e.match.right) == 'string' &&
			    substr(e.match.right, 0, 5) == '@src_')
				setname = substr(e.match.right, 5);
			// the dport payload arrives NESTED in the match expression
			// (match.left.payload), not as a top-level expr element
			if (type(e.match) == 'object' && type(e.match.left) == 'object' &&
			    type(e.match.left.payload) == 'object' &&
			    e.match.left.payload.field == 'dport')
				proto = e.match.left.payload.protocol;
			if (type(e.counter) == 'object')
				cnt = e.counter;
			if (type(e.queue) == 'object')
				has_queue = true;
		}
		if (!has_queue || setname == null || proto == null || cnt == null)
			continue;
		for (let j = 0; j < length(out); j++) {
			if (out[j].mark == null)
				continue;
			if (out[j].id == setname)
				out[j].counters[proto] = { packets: int(cnt.packets), bytes: int(cnt.bytes) };
		}
	}
	return { enabled: true, sources: out };
}

function status_tunnel_info() {
	let t = load_tunnel();
	let st = load_state();
	let now = time();
	let win = int(t.expire_hours) * 3600;
	let merged = merge_proxy_entries(t);
	let entries = [];
	for (let i = 0; i < length(merged); i++) {
		let e = merged[i];
		let src = (index_of(t.proxy_servers, e) >= 0) ? 'pin' : 'resolved';
		let exp = null; // pins never expire; expire_hours=0 = never
		if (src == 'resolved' && int(t.expire_hours) > 0) {
			let left = win;
			if (st[e] != null)
				left = win - (now - st[e]);
			exp = (left < 0) ? 0 : int((left + 1800) / 3600);
		}
		push(entries, { ip: e, source: src, expires_h: exp });
	}
	let parts = split_cron_lines(read_crontab_lines());
	return {
		hosts: t.tunnel_hosts,
		entries: entries,
		update_interval_h: int(t.update_interval),
		expire_hours: int(t.expire_hours),
		cron: { ok: (length(parts.ours) == 1), lines: length(parts.ours) }
	};
}

function list_files_summary(files) {
	// counters only (#136): domain arrays of bulk sources never reach JSON
	let out = [];
	for (let i = 0; i < length(files); i++) {
		let f = files[i];
		push(out, {
			name: f.name, mtime: f.mtime, lines: f.lines, accepted: f.accepted,
			rejected: f.rejected, duplicates: f.duplicates, state: f.state,
			reason: f.reason, samples: f.samples
		});
	}
	return out;
}

function status_whitelist_info() {
	let w = load_whitelist();
	let st = stat(HOSTLIST);
	return {
		mode: (w.enabled == '1') ? 'whitelist' : 'blanket',
		domains: w.domains,
		file: { exists: (st != null), mtime: (st != null) ? st.mtime : null },
		sources: list_files_summary(load_list_files())
	};
}

function cmd_lists_status() {
	let files = load_list_files();
	let as_json = false;
	for (let i = 1; i < length(ARGV); i++)
		if (ARGV[i] == '--json')
			as_json = true;
	if (as_json) {
		printf('%J\n', { dir: LISTS_D, max_reject_pct: max_reject_pct(), sources: list_files_summary(files) });
		return;
	}
	print('dir: ' + LISTS_D + '\n');
	print('max_reject_pct: ' + max_reject_pct() + '\n');
	if (length(files) == 0) {
		print('sources: none\n');
		return;
	}
	for (let i = 0; i < length(files); i++) {
		let f = files[i];
		print(sprintf('%s: %s lines=%d accepted=%d rejected=%d duplicates=%d mtime=%s%s\n',
			f.name, f.state, f.lines, f.accepted, f.rejected, f.duplicates,
			(f.mtime == null) ? '-' : '' + f.mtime,
			(f.reason != null) ? ' reason="' + f.reason + '"' : ''));
		if (length(f.samples) > 0)
			print('  rejected e.g.: ' + join(' | ', f.samples) + '\n');
	}
}

function status_mihomo_info() {
	let m = load_mihomo();
	let text = readfile(m.conffile);
	if (text == null)
		return {
			state: null, mark: null, install_on_start: !access(NOSTAMP, 'r'),
			backup: false, running: mihomo_running(), api: null, config: m.conffile,
			config_missing: true
		};
	let st = mark_state(text);
	return {
		state: st.state,
		mark: st.value,
		install_on_start: !access(NOSTAMP, 'r'),
		backup: access(m.conffile + BACKUP_SUFFIX, 'r'),
		running: mihomo_running(),
		api: api_endpoint(text),
		config: m.conffile,
		config_missing: false
	};
}

function status_pending_info() {
	// staged-vs-committed UCI delta (`uci changes`) - the UI's "N pending
	// change" counter. Section tokens are best effort: uci changes lines are
	// '<conf>.<section>[.option]=value' or '<conf>.<name>=<type>'.
	let fp = popen('uci -q changes ' + sh_quote(CONF) + ' 2>/dev/null', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	if (fp == null)
		return { count: null, sections: [], degraded: 'uci unavailable' };
	if (fp.close() != 0 && length(trim(out)) == 0)
		return { count: null, sections: [], degraded: 'uci changes failed' };
	let sections = {};
	let count = 0;
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (length(ln) == 0)
			continue;
		count++;
		let rest = (substr(ln, 0, length(CONF) + 1) == CONF + '.') ? substr(ln, length(CONF) + 1) : ln;
		let dot = index(rest, '.');
		sections[(dot != null && dot > 0) ? substr(rest, 0, dot) : rest] = true;
	}
	let arr = [];
	for (let k in sections)
		push(arr, k);
	sort(arr);
	return { count: count, sections: arr };
}

/* The syslog-tail engine behind the `status` events AND the `events`
 * command (#88): logread is probed first (containers and minimal setups
 * have no running syslogd - a degraded surface, not an empty result), the
 * filtering happens CLI-side (the issue criterion: the browser never
 * pulls the raw ring buffer) over a bounded tail. Filters:
 *   engine  - nfqws2 + wanguard-antidpi (the status events default)
 *   nfqws2  - engine verdicts only
 *   antidpi - service/init/cron messages only
 *   mihomo  - mihomo lines (its log-level is warning, so the ring only
 *             carries warning+ from it)
 * The tail is clamped by the caller: the router never ships an unbounded
 * log to the UI. */
function log_tail_info(filter, tail) {
	let re = 'nfqws2|wanguard-antidpi';
	if (filter == 'nfqws2')
		re = 'nfqws2';
	else if (filter == 'antidpi')
		re = 'wanguard-antidpi';
	else if (filter == 'mihomo')
		re = 'mihomo';
	if (system('logread >/dev/null 2>&1') != 0)
		return { available: false, lines: [] };
	let fp = popen('logread 2>/dev/null | grep -E "' + re + '" | tail -n ' + tail, 'r');
	let out = (fp != null) ? fp.read('all') : '';
	if (fp != null)
		fp.close();
	let lines = [];
	let raw = split(out, '\n');
	for (let i = 0; i < length(raw); i++) {
		let ln = trim(raw[i]);
		if (length(ln) > 0)
			push(lines, ln);
	}
	return { available: true, lines: lines };
}

/* the default status surface (the #76 byte contract): the combined engine
 * tail, 20 lines */
function status_events_info() {
	return log_tail_info('engine', 20);
}

/* the Tests & Logs surface (#88): the same syslog tail as the status
 * events, with the UI's filter selection and a UI-chosen (clamped) tail.
 * Read-only, DRYRUN-free. */
// ---------------------------------------------------------------------------
// Strategy library (issue #127): the shipped strategies.json catalog as
// data. `presets` loads + lints + prints it; --json emits the whole
// validated document for the LuCI picker. Every violation dies naming the
// entry: a broken catalog must fail visibly, never serve half-true presets
// (the words are starting points, the render contract above stays the only
// thing that can put them into the engine argv).
// ---------------------------------------------------------------------------

const PRESET_RISK = [ 'low', 'medium', 'high' ];

function presets_proto_tokens(v) {
	// proto is UI metadata in the package convention (load_profiles): a
	// space-separated token list of 'tcp' / 'quic' ('quic' = UDP 443 -
	// the only UDP traffic the queue ever sees)
	if (type(v) != 'string' || length(v) == 0)
		return null;
	let toks = [];
	let parts = split(v, ' ');
	if (type(parts) != 'array')
		return null;
	for (let i = 0; i < length(parts); i++) {
		if (length(parts[i]) == 0)
			continue;
		if (parts[i] != 'tcp' && parts[i] != 'quic')
			return null;
		push(toks, parts[i]);
	}
	return (length(toks) > 0) ? toks : null;
}

function presets_lint_entry(e, n, syms, seen) {
	// one catalog entry; dies naming the entry on any violation
	if (type(e) != 'object')
		die('strategies.json: strategy #' + n + ' is not an object');
	if (type(e.id) != 'string' || length(e.id) == 0)
		die('strategies.json: strategy #' + n + ' has no id');
	if (seen[e.id] != null)
		die('strategies.json: duplicate strategy id "' + e.id + '"');
	seen[e.id] = true;
	for (let f in [ 'label', 'title', 'family', 'summary' ]) {
		let v = e[f];
		if (type(v) != 'string' || length(v) == 0)
			die('strategies.json: strategy "' + e.id + '": "' + f + '" must be a non-empty string');
	}
	let proto = presets_proto_tokens(e.proto);
	if (proto == null)
		die('strategies.json: strategy "' + e.id + '": proto must be a non-empty space-separated list of tcp/quic tokens');
	if (index(PRESET_RISK, e.risk) < 0)
		die('strategies.json: strategy "' + e.id + '": risk must be one of low/medium/high');
	if (type(e.use_when) != 'array')
		die('strategies.json: strategy "' + e.id + '": use_when must be an array of symptom ids');
	for (let i = 0; i < length(e.use_when); i++)
		if (syms[e.use_when[i]] == null)
			die('strategies.json: strategy "' + e.id + '": use_when references unknown symptom "' + e.use_when[i] + '"');
	if (e.words == null) {
		// informational entry: description only, the expert brings the
		// words in Advanced - nothing further to lint
		return;
	}
	if (type(e.words) != 'array')
		die('strategies.json: strategy "' + e.id + '": words must be an array or null (informational entry)');
	if (length(e.words) == 0)
		die('strategies.json: strategy "' + e.id + '": empty words - use null for an informational entry');
	if (type(e.source) != 'string' || length(e.source) == 0)
		die('strategies.json: strategy "' + e.id + '": "source" must name where the words come from');
	// engine grammar (the #84/#126 rules a catalog entry must obey too)
	let has_tcp = false;
	let has_udp = false;
	for (let i = 0; i < length(e.words); i++) {
		let w = e.words[i];
		if (type(w) != 'string' || length(w) == 0)
			die('strategies.json: strategy "' + e.id + '": word #' + (i + 1) + ' is not a non-empty string');
		if (match(w, /[ \t\n]/) != null)
			die('strategies.json: strategy "' + e.id + '": word "' + w + '" is not a single argv word');
		if (substr(w, 0, 2) != '--')
			die('strategies.json: strategy "' + e.id + '": word "' + w + '" is not an engine flag (must start with --)');
		if (substr(w, 0, 13) == '--filter-tcp=')
			has_tcp = true;
		else if (substr(w, 0, 13) == '--filter-udp=')
			has_udp = true;
	}
	// proto must MATCH the filter words, both directions - a catalog entry
	// advertising tcp without a --filter-tcp= word would render a block
	// that never sees packets
	let want_tcp = (index(proto, 'tcp') >= 0);
	let want_quic = (index(proto, 'quic') >= 0);
	if (has_tcp != want_tcp)
		die('strategies.json: strategy "' + e.id + '": proto "' + e.proto + '" does not match the --filter-tcp= words');
	if (has_udp != want_quic)
		die('strategies.json: strategy "' + e.id + '": proto "' + e.proto + '" does not match the --filter-udp= words');
	// the --new block grammar: a --lua-desync= word needs --payload= before
	// it IN ITS BLOCK (#126), and no block may be empty (#84: a leading
	// empty block would render a filterless match-everything profile)
	if (e.words[0] == '--new')
		die('strategies.json: strategy "' + e.id + '": the first word is --new (an empty match-everything block)');
	if (e.words[length(e.words) - 1] == '--new')
		die('strategies.json: strategy "' + e.id + '": trailing --new (an empty block)');
	let fed = false;
	let prev_new = false;
	for (let i = 0; i < length(e.words); i++) {
		let w = e.words[i];
		if (w == '--new') {
			if (prev_new)
				die('strategies.json: strategy "' + e.id + '": consecutive --new words (an empty block)');
			prev_new = true;
			fed = false;
			continue;
		}
		prev_new = false;
		if (substr(w, 0, 10) == '--payload=')
			fed = true;
		else if (!fed && substr(w, 0, 13) == '--lua-desync=')
			die('strategies.json: strategy "' + e.id + '": "' + w + '" has no --payload= before it in its block');
	}
}

function presets_load() {
	// the catalog document, linted; dies loudly on anything broken
	let raw = readfile(STRATEGIES);
	if (raw == null)
		die('strategies.json is missing at ' + STRATEGIES + ' - reinstall the package');
	let doc;
	try {
		doc = json(raw);
	} catch (e) {
		die('strategies.json: not valid JSON');
	}
	if (type(doc) != 'object')
		die('strategies.json: root must be a JSON object');
	if (type(doc.schema) != 'int' || doc.schema != 1)
		die('strategies.json: unsupported schema version');
	if (type(doc.symptoms) != 'array' || length(doc.symptoms) == 0)
		die('strategies.json: "symptoms" must be a non-empty array');
	let syms = {};
	for (let i = 0; i < length(doc.symptoms); i++) {
		let s = doc.symptoms[i];
		let sid = (type(s) == 'object' && type(s.id) == 'string' && length(s.id) > 0) ? s.id : ('#' + (i + 1));
		if (type(s) != 'object')
			die('strategies.json: symptom ' + sid + ' is not an object');
		if (type(s.id) != 'string' || length(s.id) == 0)
			die('strategies.json: symptom #' + (i + 1) + ' has no id');
		if (type(s.label) != 'string' || length(s.label) == 0)
			die('strategies.json: symptom "' + s.id + '" has no label');
		if (syms[s.id] != null)
			die('strategies.json: duplicate symptom id "' + s.id + '"');
		syms[s.id] = true;
	}
	if (type(doc.strategies) != 'array' || length(doc.strategies) == 0)
		die('strategies.json: "strategies" must be a non-empty array');
	let seen = {};
	for (let i = 0; i < length(doc.strategies); i++)
		presets_lint_entry(doc.strategies[i], i + 1, syms, seen);
	return doc;
}

function cmd_presets() {
	let want_json = false;
	for (let i = 1; i < length(ARGV); i++)
		if (ARGV[i] == '--json')
			want_json = true;
	let doc = presets_load();
	if (want_json) {
		printf('%J\n', doc);
		return;
	}
	print('symptoms:\n');
	for (let i = 0; i < length(doc.symptoms); i++)
		print('  ' + doc.symptoms[i].id + ' - ' + doc.symptoms[i].label + '\n');
	print('strategies:\n');
	for (let i = 0; i < length(doc.strategies); i++) {
		let e = doc.strategies[i];
		print('  ' + e.id + ' (' + e.label + ')\n');
		print('    ' + e.title + '\n');
		print('    family: ' + e.family + ' | proto: ' + e.proto + ' | risk: ' + e.risk + '\n');
		let uw = '';
		for (let j = 0; j < length(e.use_when); j++) {
			if (j > 0)
				uw += ', ';
			uw += e.use_when[j];
		}
		print('    use when: ' + ((length(uw) > 0) ? uw : '(n/a - informational entry)') + '\n');
		print('    ' + e.summary + '\n');
		if (type(e.words) == 'array') {
			for (let j = 0; j < length(e.words); j++)
				print('    ' + e.words[j] + '\n');
		} else {
			print('    (informational - no words shipped; bring your own in Advanced)\n');
		}
	}
}

function cmd_events() {
	let want_json = false;
	let filter = 'engine';
	let tail = 50;
	for (let i = 1; i < length(ARGV); i++) {
		let a = ARGV[i];
		if (a == '--json')
			want_json = true;
		else if (index(a, '--filter=') == 0) {
			let v = substr(a, length('--filter='));
			if (v == 'engine' || v == 'nfqws2' || v == 'antidpi' || v == 'mihomo')
				filter = v;
			else {
				warn('events: unknown filter "' + v + '" (engine|nfqws2|antidpi|mihomo)\n');
				exit(2);
			}
		}
		else if (index(a, '--tail=') == 0) {
			let v = substr(a, length('--tail='));
			if (v == null || match(v, /^[0-9]+$/) == null || int(v) < 1) {
				warn('events: --tail must be a positive number\n');
				exit(2);
			}
			tail = (int(v) > 200) ? 200 : int(v);
		}
		else {
			warn('events: unknown option "' + a + '"\n');
			exit(2);
		}
	}
	let ev = log_tail_info(filter, tail);
	if (want_json) {
		printf('%J\n', {
			available: ev.available,
			filter: filter,
			tail: tail,
			lines: ev.lines
		});
		return;
	}
	if (!ev.available) {
		print('events: unavailable (no running syslogd)\n');
		return;
	}
	print('events: filter=' + filter + ' tail=' + tail +
		' line(s): ' + length(ev.lines) + '\n');
	for (let i = 0; i < length(ev.lines); i++)
		print(ev.lines[i] + '\n');
}

function apply_argv_without_hostlist(a) {
	// list bindings stripped: --hostlist= and the network --ipset= (#136)
	let r = [];
	for (let i = 0; i < length(a); i++)
		if (substr(a[i], 0, 11) != '--hostlist=' && substr(a[i], 0, 8) != '--ipset=')
			push(r, a[i]);
	return r;
}

function apply_argv_equal(a, b) {
	if (length(a) != length(b))
		return false;
	for (let i = 0; i < length(a); i++)
		if (a[i] != b[i])
			return false;
	return true;
}

function strategy_lint_warnings(words) {
	// structural lint (issue #126): a `--lua-desync=` word that has no
	// `--payload=` BEFORE it in the same profile block (blocks split on
	// --new; the engine contract binds a lua function to the packet type
	// payload-declared earlier in its block) never receives packets - the
	// engine starts it INERT (CPU 0%, traffic unchanged; no error is
	// produced). --intercept=0 cannot see this (probe P-L: rc 0), so the
	// lint stays a warn, never a die: the argv is legal syntax, just
	// useless as written.
	let warns = [];
	let starved = [];
	let fed = false;
	let block = 1;
	for (let i = 0; i < length(words); i++) {
		if (words[i] == '--new') {
			for (let j = 0; j < length(starved); j++)
				push(warns, 'block ' + block + ': ' + starved[j] +
					' has no --payload= before it in the block - the engine starts the function inert');
			starved = [];
			fed = false;
			block++;
			continue;
		}
		if (substr(words[i], 0, 10) == '--payload=')
			fed = true;
		else if (!fed && substr(words[i], 0, 13) == '--lua-desync=')
			push(starved, words[i]);
	}
	for (let j = 0; j < length(starved); j++)
		push(warns, 'block ' + block + ': ' + starved[j] +
			' has no --payload= before it in the block - the engine starts the function inert');
	return warns;
}

// ---------------------------------------------------------------------------
// Effectiveness probe (issue #129, spike-96 design §5.2): an honest A/B
// measurement of whether the CURRENT strategy helps a domain, with zero
// mutations (no UCI, no nft, no engine signals). Both legs share ONE TLS
// stack (the same curl build on both sides - DPI can be fingerprint
// selective, so the desync leg never uses the mihomo delay API):
//   plain  = curl from the router (unmarked, never reaches the queue)
//   desync = the same curl through the mihomo mixed-port (the real LAN
//            path: mihomo -> DIRECT -> routing-mark -> queue -> engine)
// The measurement runs as a DETACHED worker (one job at a time): a LuCI
// rpc call is cut at ~20 s (rpctimeout) while the probe budget is up to
// 120 s, so start/report/cancel are separate short calls and the report
// lives in /var/run/wanguard-antidpi/probe.json (tmpfs: after a reboot
// nothing was tested). Boundaries: <= 5 user-specified domains, 1-3
// attempts, 3-10 s per attempt, total budget <= 120 s, strictly
// sequential.
//
// Classification (per attempt, from the curl exit code + timings only -
// error strings are build-dependent and never parsed, spike-96 §8):
//   ok | tls_reset | tls_drop | tcp_unreachable | dns_block | tcp_refused
//   | tls_cert | proxy_unavailable | inconclusive
// Verdict per domain (the spike-96 §5.2 table): helps | no_effect |
// breaks | not_needed | not_applicable | inconclusive. The report carries
// the strategy argv WITHOUT the --hostlist words (the same normalization
// as apply_engine_decision): a verdict is valid only for that argv, and
// the status probe key compares it against a fresh render
// (strategy_current).
// ---------------------------------------------------------------------------

const PROBE_DIR = '/var/run/wanguard-antidpi';
const PROBE_REPORT = PROBE_DIR + '/probe.json';
const PROBE_PLAN = PROBE_DIR + '/probe.plan.json';
const PROBE_PIDFILE = PROBE_DIR + '/probe.pid';
const PROBE_SPAWNMARK = PROBE_DIR + '/spawning';
const PROBE_LOG = PROBE_DIR + '/probe.log';
const PROBE_MAX_DOMAINS = 5;
const PROBE_MAX_ATTEMPTS = 3;
const PROBE_MIN_TIMEOUT = 3;
const PROBE_MAX_TIMEOUT = 10;
const PROBE_BUDGET = 120;       // seconds, hard cap over the whole plan
const PROBE_ATTEMPT_PAUSE = 1;  // seconds between attempts / before a leg
const PROBE_ROUTE_ALLOW = 5;    // worst-case seconds of one route precheck
const PROBE_SPAWN_GRACE = 15;   // seconds a spawn mark stays fresh

function probe_mihomo_ports() {
	// mixed-port + REST controller + secret from the live mihomo config;
	// die-free (the worker and the status surface report the error, they
	// never die on it). The secret is re-derived per call and never lands
	// in argv or in any file under /var/run.
	let m = load_mihomo();
	let text = readfile(m.conffile);
	if (text == null)
		return { error: 'mihomo config missing (' + m.conffile + ') - the desync leg has no proxy to ride' };
	let mp = find_root_opt(text, 'mixed-port');
	if (mp == null)
		return { error: 'no mixed-port in the mihomo config - the desync leg has no path (add mixed-port to the mihomo config)' };
	let port = opt_value(mp.line);
	if (port == null || match(port, /^[0-9]+$/) == null)
		return { error: 'mixed-port is not numeric in the mihomo config - the desync leg has no path' };
	let sec = find_root_opt(text, 'secret');
	let secret = null;
	if (sec != null) {
		let sv = opt_value(sec.line);
		if (sv != null && length(sv) > 0)
			secret = sv;
	}
	return { mixed: port, api: api_endpoint(text), secret: secret };
}

function probe_pidfile_read() {
	let t = readfile(PROBE_PIDFILE);
	if (t == null)
		return 0;
	t = trim(t);
	if (match(t, /^[0-9]+$/) == null)
		return 0;
	return int(t);
}

function probe_pid_alive(pid) {
	if (pid == null || pid <= 0)
		return false;
	return system('kill -0 ' + pid + ' 2>/dev/null') == 0;
}

function probe_worker_alive(pid) {
	// pid alive AND it is actually a probe worker: the pidfile survives a
	// hard crash, and pid recycling must never make a cancel kill an
	// innocent process (or wedge the slot for start)
	if (!probe_pid_alive(pid))
		return false;
	let cl = status_proc_cmdline('' + pid);
	if (cl == null)
		return false; // a zombie owns the pid - treat the slot as free
	for (let i = 0; i < length(cl); i++)
		if (cl[i] == '__probe-run')
			return true;
	return false;
}

function probe_spawnmark_fresh() {
	let st = stat(PROBE_SPAWNMARK);
	return (st != null && (time() - st.mtime) < PROBE_SPAWN_GRACE);
}

function probe_write_report(doc) {
	// atomic publish (tmp + rename): a mid-write report must never be
	// observed torn by a concurrent `probe report`/status poll (#71
	// lesson: a torn write is indistinguishable from data loss)
	check_write(PROBE_DIR + '/probe.tmp', writefile(PROBE_DIR + '/probe.tmp', sprintf('%J', doc)));
	system('mv ' + sh_quote(PROBE_DIR + '/probe.tmp') + ' ' + sh_quote(PROBE_REPORT));
}

function probe_read_report() {
	let raw = readfile(PROBE_REPORT);
	if (raw == null)
		return null;
	let doc;
	try {
		doc = json(raw);
	} catch (e) {
		return null;
	}
	return (type(doc) == 'object') ? doc : null;
}

function probe_getpid() {
	// ucode has no getpid(): the parent pid of a spawned shell IS this
	// process (verified in the container)
	let fp = popen('sh -c \'echo $PPID\'', 'r');
	let v = trim((fp != null) ? fp.read('all') : '');
	if (fp != null)
		fp.close();
	return (match(v, /^[0-9]+$/) != null) ? int(v) : 0;
}

function probe_cleanup_stale() {
	// pidfile without a live probe worker behind it (reboot, kill -9,
	// crash, pid recycling) must never wedge the single job slot; a fresh
	// spawn mark means a worker is still between spawn and its first
	// pidfile write - keep
	let pid = probe_pidfile_read();
	if (pid > 0) {
		if (probe_worker_alive(pid))
			return; // a live worker owns the slot
	} else if (probe_spawnmark_fresh()) {
		return; // spawn in flight
	}
	if (stat(PROBE_PIDFILE) != null)
		unlink(PROBE_PIDFILE);
	if (stat(PROBE_SPAWNMARK) != null)
		unlink(PROBE_SPAWNMARK);
	// a worker that died hard left a forever-running report behind:
	// correct it so every reader (report, status tick) sees the truth
	let doc = probe_read_report();
	if (doc != null && doc.state == 'running') {
		doc.state = 'interrupted';
		doc.finished_at = time();
		probe_write_report(doc);
	}
}

function probe_host_suffix_match(host, domain) {
	// the nfqws2 hostlist semantics: exact match or a subdomain of it
	if (host == domain)
		return true;
	if (length(host) <= length(domain))
		return false;
	return substr(host, length(host) - length(domain) - 1, length(domain) + 1) == '.' + domain;
}

function probe_explain_host(host) {
	// PURE function of the rendered config (spike-96 §5.2 precheck 1):
	// is this host under desync ON THE ROUTER PATH (mihomo DIRECT -
	// router-origin traffic never carries a source-group mark, #102/#104,
	// so a group-scoped policy match falls through to the later blocks),
	// and which block owns it? Diagnostic-safe: a broken config answers
	// with an error entry instead of dying - the render is probed in a
	// CHILD (die() inside the render is an exit, not a catchable
	// exception), the walk below only uses the die-free loaders.
	let r = { host: host, covered: null, source: 'error', policy: null, note: null };
	let fp = popen(CLI_SELF + ' engine-cmdline 2>&1', 'r');
	let out = (fp != null) ? fp.read('all') : '';
	let rc = (fp != null) ? fp.close() : -1;
	if (rc != 0) {
		let lines = split(trim(out), '\n');
		let msg = (length(lines) > 0) ? trim(lines[length(lines) - 1]) : 'render failed';
		r.note = 'config does not render: ' + msg;
		return r;
	}
	let hint = null;
	let strategy = null;
	try {
		strategy = profile_strategy_words();
	} catch (e) {
		strategy = null;
	}
	if (strategy == null)
		strategy = load_config().opt;
	let has_strategy = (strategy != null && length(strategy) > 0);
	let is_ip = (match(host, /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/) != null);
	if (is_ip) {
		// bare-IP TLS carries no SNI: --hostlist scoping cannot match it,
		// a blanket (unscoped) desync still applies
		let w = load_whitelist();
		if (w.enabled != '1' && has_strategy) {
			r.covered = true;
			r.source = 'catch-all';
			r.note = 'bare-IP TLS carries no SNI - hostlist scoping cannot match it, the unscoped catch-all desyncs it';
		} else {
			r.covered = false;
			r.source = 'none';
			r.note = (w.enabled == '1')
				? 'bare-IP TLS carries no SNI and whitelist mode scopes by hostname - outside the scope'
				: 'bare-IP TLS carries no SNI and there are no strategy words - nothing desyncs';
		}
		return r;
	}
	// 1. policies, render order = first match (nfqws2 profile semantics).
	// policy_render() has already validated the refs above; the per-block
	// walk uses the rendered block order (first match wins) and the policy
	// meta from the raw sections
	let pol = policy_render();
	let ps = load_policies();
	let lists = load_domainlists();
	let group_hint = null;
	if (pol != null) {
		for (let bi = 0; bi < length(pol.blocks); bi++) {
			let b = pol.blocks[bi];
			let meta = null;
			for (let pi = 0; pi < length(ps); pi++)
				if (ps[pi].id == b.policy)
					meta = ps[pi];
			if (meta == null || !meta.enabled)
				continue;
			let dl = null;
			for (let li = 0; li < length(lists); li++)
				if (lists[li].sid == b.list)
					dl = lists[li];
			if (dl == null)
				continue;
			let hit = false;
			for (let di = 0; di < length(dl.domains); di++)
				if (probe_host_suffix_match(host, dl.domains[di])) {
					hit = true;
					break;
				}
			if (!hit)
				continue;
			if (length(meta.device_group) > 0) {
				// group-scoped block: its --filter-mark never matches
				// router-origin traffic - it falls through to the later
				// blocks for the probe path (#104 contract)
				group_hint = 'policy "' + meta.name + '" matches but is scoped to device group "' +
					meta.device_group + '" - not on the router path';
				continue;
			}
			r.covered = (meta.action == 'strategy');
			r.source = 'policy';
			r.policy = {
				id: meta.id, name: meta.name, action: meta.action,
				proto: meta.proto, list: dl.name != '' ? dl.name : dl.sid,
				device_group: meta.device_group
			};
			r.note = (meta.action == 'bypass')
				? 'bypass policy - matching traffic passes unmodified'
				: 'policy-owned strategy block (first match)';
			if (group_hint != null)
				r.note += '; ' + group_hint;
			return r;
		}
	}
	// 2. whitelist mode: suffix match against the merged hostlist (#82)
	let src = whitelist_sources();
	if (src.enabled == '1') {
		let merged = whitelist_merged(src);
		let wl_hit = null;
		for (let i = 0; i < length(merged); i++)
			if (probe_host_suffix_match(host, merged[i])) {
				wl_hit = merged[i];
				break;
			}
		if (wl_hit != null) {
			r.covered = has_strategy;
			r.source = has_strategy ? 'whitelist' : 'none';
			r.note = 'whitelist suffix match (' + wl_hit + ')' +
				(has_strategy ? ' - the catch-all desyncs it' : ' but there are no strategy words - nothing desyncs');
		} else {
			r.covered = false;
			r.source = 'none';
			r.note = 'whitelist mode - the host is outside every list and passes unmodified';
		}
		if (group_hint != null)
			r.note += '; ' + group_hint;
		return r;
	}
	// 3. blanket mode: everything queued rides the catch-all (when it has
	// words - an empty strategy renders a no-op engine)
	r.covered = has_strategy;
	r.source = has_strategy ? 'catch-all' : 'none';
	if (!has_strategy)
		r.note = 'no strategy words anywhere - the engine is a no-op';
	if (group_hint != null)
		r.note = ((r.note != null) ? r.note + '; ' : '') + group_hint;
	return r;
}

function cmd_explain() {
	let want_json = false;
	let host = null;
	for (let i = 1; i < length(ARGV); i++) {
		let a = ARGV[i];
		if (a == '--json')
			want_json = true;
		else if (substr(a, 0, 1) == '-') {
			warn('explain: unknown option "' + a + '"\n');
			exit(2);
		} else if (host == null) {
			host = a;
		} else {
			warn('explain: exactly one host expected\n');
			exit(2);
		}
	}
	if (host == null) {
		warn('usage: wanguard-antidpi explain <host> [--json]\n');
		exit(2);
	}
	let is_ip = (match(host, /^[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}\.[0-9]{1,3}$/) != null);
	if (!is_ip && !valid_hostname(host)) {
		warn('explain: "' + host + '" is not a valid DNS hostname or IPv4 address\n');
		exit(2);
	}
	let r = probe_explain_host(host);
	if (want_json) {
		printf('%J\n', r);
		return;
	}
	print('host: ' + r.host + '\n');
	print('covered: ' + ((r.covered == null) ? 'unknown' : (r.covered ? 'yes' : 'no')) +
		' (source: ' + r.source + ')\n');
	if (r.policy != null) {
		let protos = '';
		for (let i = 0; i < length(r.policy.proto); i++)
			protos += ((i > 0) ? ',' : '') + r.policy.proto[i];
		print('policy: ' + r.policy.id + ' (name: ' + r.policy.name + ', action: ' + r.policy.action +
			', list: ' + r.policy.list + ', proto: ' + protos + ')' + '\n');
	}
	if (r.note != null)
		print('note: ' + r.note + '\n');
}

function probe_route_check(host, mm) {
	// spike-96 P-C: the route a domain takes through mihomo is visible via
	// a HELD CONNECT (busybox nc, timed stdin - no new dependency, C8):
	// while held, the connection shows up in GET /connections with its
	// chains; blind sampling catches 0-3 of 10 fast requests, so the hold
	// is mandatory. A DIRECT chain = the desync leg is valid; any other
	// outbound = the domain rides a proxy and anti-DPI is not on the
	// path; no record at all = mihomo could not connect (dead upstream or
	// a dropped SYN - C3: the 200 on CONNECT is not an indicator).
	if (mm.api == null)
		return { state: 'unavailable', chain: null, detail: 'no external-controller in the mihomo config - route not checked' };
	let payload = 'CONNECT ' + host + ':443 HTTP/1.1\r\nHost: ' + host + ':443\r\n\r\n';
	let script = '( printf %s ' + sh_quote(payload) + '; sleep 4 ) | nc 127.0.0.1 ' + mm.mixed +
		' >/dev/null 2>&1 & echo $!';
	let hp = popen('sh -c ' + sh_quote(script), 'r');
	let hpid = trim((hp != null) ? hp.read('all') : '');
	if (hp != null)
		hp.close();
	// the REST secret rides a header FILE, never argv (the reload contract)
	let hdrargs = '';
	if (mm.secret != null) {
		check_write(AUTH_TMP, writefile(AUTH_TMP, 'Authorization: Bearer ' + mm.secret + '\n'));
		hdrargs = '-H @' + sh_quote(AUTH_TMP) + ' ';
	}
	let found = null;
	let fetch_ok = 0;
	for (let i = 0; i < 3; i++) {
		system('sleep 1');
		let fp = popen('curl -s -m 3 ' + hdrargs + sh_quote('http://' + mm.api + '/connections') + ' 2>/dev/null', 'r');
		let txt = (fp != null) ? fp.read('all') : '';
		let rc = (fp != null) ? fp.close() : -1;
		if (rc == 7)
			break; // the controller itself refused - polling cannot recover it
		if (rc != 0 || length(trim(txt)) == 0)
			continue;
		fetch_ok++;
		let doc;
		try {
			doc = json(txt);
		} catch (e) {
			continue;
		}
		let conns = (type(doc) == 'object' && type(doc.connections) == 'array') ? doc.connections : [];
		for (let j = 0; j < length(conns); j++) {
			let c = conns[j];
			if (type(c) != 'object' || type(c.metadata) != 'object')
				continue;
			if (c.metadata.host != host)
				continue;
			let dp = (c.metadata.destinationPort != null) ? '' + c.metadata.destinationPort : '';
			if (dp != '' && dp != '443')
				continue;
			found = c;
			break;
		}
		if (found != null)
			break;
	}
	if (mm.secret != null)
		unlink(AUTH_TMP);
	if (hpid != '' && match(hpid, /^[0-9]+$/) != null)
		system('kill ' + hpid + ' 2>/dev/null');
	if (found == null && fetch_ok == 0)
		return { state: 'unavailable', chain: null, detail: 'the mihomo connections API is unreachable - route not checked' };
	if (found == null)
		return { state: 'no_connection', chain: null, detail: 'no connection record while holding CONNECT - mihomo could not connect (dead upstream or a dropped SYN)' };
	let chains = (type(found.chains) == 'array') ? found.chains : [];
	let name = '';
	let direct = false;
	for (let j = 0; j < length(chains); j++) {
		name += ((j > 0) ? ' -> ' : '') + '' + chains[j];
		if (chains[j] == 'DIRECT')
			direct = true;
	}
	return { state: direct ? 'direct' : 'proxy', chain: name, detail: null };
}

function probe_classify(a, leg) {
	// exit-code + timing classification (spike-96 §5.2): decided WITHOUT
	// parsing curl error text (build-dependent); the raw error line rides
	// along as `detail` for the human report.
	let rc = a.rc;
	let tc = (a.time_connect != null) ? +a.time_connect : 0;
	let ta = (a.time_appconnect != null) ? +a.time_appconnect : 0;
	if (rc == 0)
		return 'ok';
	if (a.remote_ip == '0.0.0.0' || a.remote_ip == '::')
		return 'dns_block'; // resolved to a null IP (DNS-layer block)
	if (rc == 6)
		return 'dns_block'; // no answer at all - DNS layer either way
	if (rc == 5)
		return 'proxy_unavailable'; // the proxy name itself failed to resolve
	if (rc == 7 && leg == 'desync' && a.remote_ip != null &&
	    substr(a.remote_ip, 0, 9) == '127.0.0.1')
		return 'proxy_unavailable'; // the mixed-port refused the leg
	if (rc == 7)
		return 'tcp_refused';
	if (rc == 28) {
		if (ta > 0)
			return 'tls_drop'; // handshake done, data strangled to the timeout
		if (tc > 0)
			return 'tls_drop'; // TCP up, TLS handshake hung to the timeout
		return 'tcp_unreachable'; // SYN never answered - the IP-block class
	}
	if (rc == 35 || rc == 56)
		return 'tls_reset';
	if (rc == 60)
		return 'tls_cert';
	return 'inconclusive';
}

function probe_attempt_run(host, leg, mixed, timeout) {
	// one TLS handshake + GET, body discarded; the METRICS line + the RC
	// line are the only contract. The plain leg pins --noproxy so a stray
	// shell proxy env cannot turn it into a second desync leg. The desync
	// leg must NOT carry it (#163): --noproxy '*' also overrides an explicit
	// -x, so the "desync" leg silently went direct - both legs measured the
	// plain path and every DPI-blocked domain read as no_effect. An explicit
	// -x already wins over the proxy env on its own.
	let cmd = 'curl' + ((leg == 'desync') ? '' : ' --noproxy \'*\'') +
		' -s -o /dev/null --max-time ' + timeout +
		' --connect-timeout ' + timeout +
		((leg == 'desync') ? ' -x http://127.0.0.1:' + mixed : '') +
		' -w \'METRICS %{http_code} %{remote_ip} %{time_connect} %{time_appconnect} %{time_total}\\n\'' +
		' ' + sh_quote('https://' + host + '/') + ' 2>&1; echo RC:$?';
	let fp = popen(cmd, 'r');
	let out = (fp != null) ? fp.read('all') : '';
	if (fp != null)
		fp.close();
	let a = {
		leg: leg, rc: -1, http_code: null, remote_ip: null,
		time_connect: null, time_appconnect: null, time_total: null,
		class: 'inconclusive', detail: null
	};
	let metrics = null;
	let err = [];
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (substr(ln, 0, 3) == 'RC:') {
			let v = trim(substr(ln, 3));
			if (match(v, /^[0-9]+$/) != null)
				a.rc = int(v);
		} else if (substr(ln, 0, 8) == 'METRICS ') {
			metrics = trim(substr(ln, 8));
		} else if (length(ln) > 0) {
			push(err, ln);
		}
	}
	if (length(err) > 0) {
		a.detail = join_lines(err);
		if (length(a.detail) > 200)
			a.detail = substr(a.detail, 0, 200);
	}
	if (metrics != null) {
		let p = split(metrics, ' ');
		if (length(p) >= 5) {
			a.http_code = p[0];
			a.remote_ip = p[1];
			a.time_connect = p[2];
			a.time_appconnect = p[3];
			a.time_total = p[4];
		}
	}
	a.class = probe_classify(a, leg);
	return a;
}

function probe_leg_outcome(attempts) {
	// vote across the attempts of one leg: a unanimous class wins; a mix
	// means a flaky line and the domain verdict inherits an inconclusive
	// with the disagreement named (a verdict must be a snapshot, not a
	// dice roll)
	let classes = [];
	for (let i = 0; i < length(attempts); i++)
		push(classes, attempts[i].class);
	let first = classes[0];
	let same = true;
	for (let i = 1; i < length(classes); i++)
		if (classes[i] != first) {
			same = false;
			break;
		}
	if (same)
		return { class: first, mixed: false, attempts: attempts };
	let uniq = [];
	for (let i = 0; i < length(classes); i++)
		if (i == 0 || classes[i] != classes[i - 1])
			push(uniq, classes[i]);
	sort(uniq);
	let names = '';
	for (let i = 0; i < length(uniq); i++)
		names += ((i > 0) ? ' vs ' : '') + uniq[i];
	return { class: 'mixed', mixed: true, detail: 'attempts disagree: ' + names, attempts: attempts };
}

function probe_class_block(c) {
	return c == 'tls_reset' || c == 'tls_drop';
}

function probe_class_nap(c) {
	return c == 'dns_block' || c == 'tcp_unreachable';
}

function probe_verdict(p, d, route) {
	// the spike-96 §5.2 table over the two leg outcomes (+ the route
	// precheck): BLOCK = {tls_reset, tls_drop} (what a strategy can beat),
	// NAP = {dns_block, tcp_unreachable} (path layer, anti-DPI is not the
	// question). Everything else falls to inconclusive with the reason.
	let mark = (route.state == 'unavailable') ? '; route not checked (no external-controller)' : '';
	if (route.state == 'proxy')
		return { verdict: 'inconclusive', reason: 'routes through proxy chain "' + route.chain + '" - anti-DPI is not on the path (desync leg skipped)' + mark };
	if (p.mixed || (d != null && d.mixed)) {
		let why = (p.mixed) ? p.detail : d.detail;
		return { verdict: 'inconclusive', reason: why + mark };
	}
	if (d == null) {
		// the desync leg was skipped (route no_connection): the plain leg
		// still answers the "is this anti-DPI at all" question
		if (probe_class_nap(p.class))
			return { verdict: 'not_applicable', reason: 'the plain leg fails on the path layer (' + p.class + ') - not an anti-DPI question' + mark };
		return { verdict: 'inconclusive', reason: 'desync leg skipped: ' + route.detail + mark };
	}
	let pc = p.class;
	let dc = d.class;
	if (pc == 'ok' && dc == 'ok')
		return { verdict: 'not_needed', reason: 'both legs ok on this path - no block for the strategy to beat' + mark };
	if (probe_class_block(pc) && dc == 'ok')
		return { verdict: 'helps', reason: 'plain ' + pc + ', desync ok' + mark };
	if (probe_class_block(pc) && probe_class_block(dc))
		return { verdict: 'no_effect', reason: 'both legs fail: plain ' + pc + ', desync ' + dc + mark };
	if (pc == 'ok' && probe_class_block(dc))
		return { verdict: 'breaks', reason: 'plain ok but desync ' + dc + ' - the origin chokes on the desynced hello' + mark };
	if (probe_class_nap(pc) && probe_class_nap(dc))
		return { verdict: 'not_applicable', reason: 'path-layer failure on both legs (' + pc + ') - DNS/IP level, not anti-DPI' + mark };
	if (probe_class_nap(pc) && dc == 'ok')
		return { verdict: 'inconclusive', reason: 'plain fails on the path layer (' + pc + ') while the mihomo leg serves - the legs resolve differently' + mark };
	if (pc == 'ok' && probe_class_nap(dc))
		return { verdict: 'inconclusive', reason: 'the desync leg hit a path-layer failure (' + dc + ') the plain leg does not see' + mark };
	if (dc == 'proxy_unavailable')
		return { verdict: 'inconclusive', reason: 'the mihomo mixed-port refused the desync leg' + mark };
	return { verdict: 'inconclusive', reason: 'mixed classes: plain ' + pc + ', desync ' + dc + mark };
}

function probe_worker_main(planfile) {
	// the detached worker (`__probe-run <plan>`): sequential legs over the
	// plan, a progressive report publish after every domain, a hard budget
	// cap, no mutations beyond its own files under /var/run
	let raw = readfile(planfile);
	if (raw == null) {
		warn('probe worker: plan file missing: ' + planfile + '\n');
		exit(1);
	}
	let plan;
	try {
		plan = json(raw);
	} catch (e) {
		warn('probe worker: plan file is not valid JSON\n');
		exit(1);
	}
	if (type(plan) != 'object' || type(plan.domains) != 'array' || length(plan.domains) == 0) {
		warn('probe worker: plan carries no domains\n');
		exit(1);
	}
	let pid = probe_getpid();
	check_write(PROBE_PIDFILE, writefile(PROBE_PIDFILE, pid + '\n'));
	if (stat(PROBE_SPAWNMARK) != null)
		unlink(PROBE_SPAWNMARK);
	let started = time();
	let mm = probe_mihomo_ports();
	let report = {
		schema: 1,
		state: 'running',
		pid: pid,
		started_at: started,
		finished_at: null,
		domains: plan.domains,
		attempts: plan.attempts,
		timeout: plan.timeout,
		strategy_argv: (type(plan.strategy_argv) == 'array') ? plan.strategy_argv : [],
		warnings: (type(plan.warnings) == 'array') ? plan.warnings : [],
		results: [],
		error: null
	};
	if (mm.error != null) {
		report.state = 'error';
		report.error = mm.error;
		report.finished_at = time();
		probe_write_report(report);
		unlink(PROBE_PIDFILE);
		exit(1);
	}
	probe_write_report(report);
	for (let i = 0; i < length(plan.domains); i++) {
		let host = plan.domains[i];
		if (time() - started >= PROBE_BUDGET) {
			push(report.results, {
				domain: host, route: null, plain: null, desync: null,
				verdict: 'inconclusive', reason: 'budget exceeded - not measured'
			});
			continue;
		}
		let res = { domain: host, route: null, plain: null, desync: null, verdict: null, reason: null };
		res.route = probe_route_check(host, mm);
		let skip_desync = (res.route.state == 'proxy' || res.route.state == 'no_connection');
		let plain = [];
		for (let t = 0; t < plan.attempts; t++) {
			if (t > 0)
				system('sleep ' + PROBE_ATTEMPT_PAUSE);
			push(plain, probe_attempt_run(host, 'plain', mm.mixed, plan.timeout));
		}
		res.plain = probe_leg_outcome(plain);
		if (!skip_desync) {
			system('sleep ' + PROBE_ATTEMPT_PAUSE);
			let dsy = [];
			for (let t = 0; t < plan.attempts; t++) {
				if (t > 0)
					system('sleep ' + PROBE_ATTEMPT_PAUSE);
				push(dsy, probe_attempt_run(host, 'desync', mm.mixed, plan.timeout));
			}
			res.desync = probe_leg_outcome(dsy);
		}
		let v = probe_verdict(res.plain, res.desync, res.route);
		res.verdict = v.verdict;
		res.reason = v.reason;
		push(report.results, res);
		report.finished_at = time();
		probe_write_report(report);
	}
	report.state = 'done';
	report.finished_at = time();
	probe_write_report(report);
	unlink(PROBE_PIDFILE);
}

function probe_cmd_start() {
	let domains = [];
	let seen = {};
	let attempts = 2;
	let timeout = 6;
	for (let i = 2; i < length(ARGV); i++) {
		let a = ARGV[i];
		let opt = null;
		let val = null;
		if (a == '--domain') {
			opt = 'domain';
			if (++i >= length(ARGV))
				die('probe start: --domain requires a value');
			val = ARGV[i];
		} else if (substr(a, 0, 9) == '--domain=') {
			opt = 'domain';
			val = substr(a, 9);
		} else if (a == '--attempts') {
			opt = 'attempts';
			if (++i >= length(ARGV))
				die('probe start: --attempts requires a value');
			val = ARGV[i];
		} else if (substr(a, 0, 10) == '--attempts=') {
			opt = 'attempts';
			val = substr(a, 10);
		} else if (a == '--timeout') {
			opt = 'timeout';
			if (++i >= length(ARGV))
				die('probe start: --timeout requires a value');
			val = ARGV[i];
		} else if (substr(a, 0, 9) == '--timeout=') {
			opt = 'timeout';
			val = substr(a, 9);
		} else {
			die('probe start: unknown option "' + a + '"');
		}
		if (opt == 'domain') {
			if (seen[val] == null) {
				seen[val] = true;
				push(domains, val);
			}
		} else if (opt == 'attempts') {
			if (match(val, /^[0-9]+$/) == null)
				die('probe start: --attempts must be a number');
			attempts = int(val);
		} else {
			if (match(val, /^[0-9]+$/) == null)
				die('probe start: --timeout must be a number');
			timeout = int(val);
		}
	}
	if (length(domains) == 0)
		die('probe start: at least one --domain is required');
	if (length(domains) > PROBE_MAX_DOMAINS)
		die('probe start: too many domains (' + length(domains) + ', max ' + PROBE_MAX_DOMAINS + ')');
	for (let i = 0; i < length(domains); i++)
		if (!valid_hostname(domains[i]))
			die('probe start: "' + domains[i] + '" is not a valid DNS hostname');
	if (attempts < 1 || attempts > PROBE_MAX_ATTEMPTS)
		die('probe start: --attempts must be 1-' + PROBE_MAX_ATTEMPTS);
	if (timeout < PROBE_MIN_TIMEOUT || timeout > PROBE_MAX_TIMEOUT)
		die('probe start: --timeout must be ' + PROBE_MIN_TIMEOUT + '-' + PROBE_MAX_TIMEOUT + ' (seconds)');
	// the desync leg needs a proxy to ride
	let mm = probe_mihomo_ports();
	if (mm.error != null)
		die('probe start: ' + mm.error);
	// the verdict is valid for THIS strategy argv (hostlist-normalized);
	// a broken config dies right here, loudly, with the render reason
	let strategy = apply_argv_without_hostlist(engine_argv());
	let warnings = strategy_lint_warnings(strategy);
	// the budget is validated BEFORE the spawn: the worst case of the
	// whole plan (route precheck + both legs + pauses) must fit the cap
	let worst = length(domains) * (PROBE_ROUTE_ALLOW + attempts * 2 * timeout +
		(attempts - 1) * 2 * PROBE_ATTEMPT_PAUSE + PROBE_ATTEMPT_PAUSE);
	if (worst > PROBE_BUDGET)
		die('probe start: plan worst-case ' + worst + 's exceeds the ' + PROBE_BUDGET + 's budget - reduce domains, attempts or timeout');
	if (dryrun()) {
		print('DRYRUN: probe plan (nothing started)\n');
		print('  domains: ' + join_lines(domains) + '\n');
		print('  attempts: ' + attempts + ', timeout: ' + timeout + 's, worst-case budget: ' + worst + 's\n');
		print('  mixed-port: ' + mm.mixed + ', route-check: ' + ((mm.api != null) ? 'yes (external-controller present)' : 'unavailable (no external-controller)') + '\n');
		print('  strategy argv (' + length(strategy) + ' words, hostlist-normalized): ' + join_lines(strategy) + '\n');
		if (length(warnings) > 0)
			print('  warnings: ' + length(warnings) + '\n');
		print('  worker: setsid ' + CLI_SELF + ' __probe-run ' + PROBE_PLAN + ' (report: ' + PROBE_REPORT + ')\n');
		return;
	}
	// single job at a time: stale sweep first, then the explicit checks
	system('mkdir -p ' + sh_quote(PROBE_DIR));
	probe_cleanup_stale();
	let slot = probe_pidfile_read();
	if (slot > 0 && probe_worker_alive(slot))
		die('probe: a probe is already running (pid ' + slot + ') - `probe cancel` or wait');
	if (slot == 0 && probe_spawnmark_fresh())
		die('probe: a probe is starting - wait a moment');
	check_write(PROBE_SPAWNMARK, writefile(PROBE_SPAWNMARK, time() + '\n'));
	check_write(PROBE_PLAN, writefile(PROBE_PLAN, sprintf('%J', {
		schema: 1,
		domains: domains,
		attempts: attempts,
		timeout: timeout,
		strategy_argv: strategy,
		warnings: warnings
	})));
	// a fresh stub so a report/status poll during the spawn window already
	// sees 'running' (the worker rewrites it with its pid immediately)
	probe_write_report({
		schema: 1,
		state: 'running',
		pid: null,
		started_at: time(),
		finished_at: null,
		domains: domains,
		attempts: attempts,
		timeout: timeout,
		strategy_argv: strategy,
		warnings: warnings,
		results: [],
		error: null
	});
	// detached worker (the AGENTS recipe: setsid ... </dev/null >>log 2>&1)
	let cmdline = 'setsid ' + CLI_SELF + ' __probe-run ' + sh_quote(PROBE_PLAN) +
		' </dev/null >>' + sh_quote(PROBE_LOG) + ' 2>&1';
	system('sh -c ' + sh_quote(cmdline + ' &'));
	let claimed = false;
	for (let i = 0; i < 5; i++) {
		system('sleep 1');
		if (probe_pidfile_read() > 0) {
			claimed = true;
			break;
		}
	}
	if (!claimed) {
		// the worker never started: clear the guard, say so loudly
		if (stat(PROBE_SPAWNMARK) != null)
			unlink(PROBE_SPAWNMARK);
		probe_write_report({
			schema: 1,
			state: 'error',
			pid: null,
			started_at: time(),
			finished_at: time(),
			domains: domains,
			attempts: attempts,
			timeout: timeout,
			strategy_argv: strategy,
			warnings: warnings,
			results: [],
			error: 'worker did not start (see ' + PROBE_LOG + ')'
		});
		die('probe: worker did not start (see ' + PROBE_LOG + ')');
	}
	print('probe started: ' + length(domains) + ' domain(s), ' + attempts + ' attempt(s), timeout ' + timeout + 's\n');
	print('poll: wanguard-antidpi probe report [--json] (report: ' + PROBE_REPORT + ')\n');
}

function probe_cmd_report() {
	let want_json = false;
	for (let i = 2; i < length(ARGV); i++)
		if (ARGV[i] == '--json')
			want_json = true;
		else
			die('probe report: unknown option "' + ARGV[i] + '"');
	probe_cleanup_stale();
	let doc = probe_read_report();
	if (doc == null)
		doc = { schema: 1, state: 'idle' };
	if (want_json) {
		printf('%J\n', doc);
		return;
	}
	print('probe: ' + ((type(doc.state) == 'string') ? doc.state : 'unknown'));
	if (doc.state == 'running' && type(doc.results) == 'array')
		print(' (' + length(doc.results) + '/' + ((type(doc.domains) == 'array') ? length(doc.domains) : '?') + ' done)');
	if (doc.state == 'done' || doc.state == 'cancelled' || doc.state == 'error')
		print(' (finished_at ' + ((doc.finished_at != null) ? doc.finished_at : '?') + ')');
	print('\n');
	if (doc.error != null)
		print('error: ' + doc.error + '\n');
	if (type(doc.results) == 'array')
		for (let i = 0; i < length(doc.results); i++) {
			let r = doc.results[i];
			print('  ' + r.domain + ': ' + r.verdict + ' - ' + r.reason + '\n');
		}
	if (type(doc.strategy_argv) == 'array')
		print('strategy argv: ' + length(doc.strategy_argv) + ' words (verdicts are valid for this argv)\n');
	if (type(doc.warnings) == 'array' && length(doc.warnings) > 0)
		for (let i = 0; i < length(doc.warnings); i++)
			print('warning: ' + doc.warnings[i] + '\n');
}

function probe_cmd_cancel() {
	probe_cleanup_stale();
	let pid = probe_pidfile_read();
	let doc = probe_read_report();
	if (pid <= 0 || !probe_worker_alive(pid)) {
		if (doc != null && doc.state == 'running') {
			// a worker died mid-run (kill -9, crash, pid recycled):
			// correct the report instead of leaving a forever-running
			// state behind - and NEVER signal an unverified pid
			doc.state = 'cancelled';
			doc.finished_at = time();
			probe_write_report(doc);
			print('probe: cancelled (no live worker; the stale running report was corrected)\n');
			return;
		}
		warn('probe cancel: no probe is running\n');
		exit(1);
	}
	system('kill ' + pid + ' 2>/dev/null');
	for (let i = 0; i < 3; i++) {
		system('sleep 1');
		if (!probe_pid_alive(pid))
			break;
	}
	if (probe_pid_alive(pid)) {
		// the engine ignores SIGTERM (AGENTS #70 memo) - the worker is
		// plain ucode, but stay defensive: SIGKILL fallback, the in-flight
		// curl children stay bounded by their own --max-time
		system('kill -9 ' + pid + ' 2>/dev/null');
		system('sleep 1');
	}
	if (doc != null && doc.state == 'running') {
		doc.state = 'cancelled';
		doc.finished_at = time();
		probe_write_report(doc);
	}
	if (stat(PROBE_PIDFILE) != null)
		unlink(PROBE_PIDFILE);
	print('probe: cancelled (pid ' + pid + ')\n');
}

function cmd_probe() {
	let sub = (length(ARGV) > 1) ? ARGV[1] : '';
	if (sub == 'start')
		return probe_cmd_start();
	if (sub == 'report')
		return probe_cmd_report();
	if (sub == 'cancel')
		return probe_cmd_cancel();
	warn('usage: wanguard-antidpi probe start --domain D [--domain D...] [--attempts N] [--timeout S] | probe report [--json] | probe cancel\n');
	exit(2);
}

function status_probe_strategy_argv() {
	// the current strategy argv, hostlist-normalized, probed in a CHILD:
	// die() inside the render must not kill the status tick (the
	// apply_check_run convention). null = the render failed.
	let fp = popen(CLI_SELF + ' engine-cmdline 2>/dev/null', 'r');
	if (fp == null)
		return null;
	let out = fp.read('all');
	let rc = fp.close();
	if (rc != 0)
		return null;
	let argv = [];
	let lines = split(out, '\n');
	for (let i = 0; i < length(lines); i++) {
		let ln = trim(lines[i]);
		if (ln == '' || ln == ENGINE)
			continue;
		if (substr(ln, 0, 11) == '--hostlist=' || substr(ln, 0, 8) == '--ipset=')
			continue;
		push(argv, ln);
	}
	return argv;
}

function probe_slot_busy() {
	// true when a probe worker owns the slot (verified live pid) or a
	// spawn is in flight (fresh spawn mark, pidfile not yet written)
	let pid = probe_pidfile_read();
	if (pid > 0)
		return probe_worker_alive(pid);
	return probe_spawnmark_fresh();
}

function status_probe_info() {
	// the additive status key (#129): state + verdicts + tested_at +
	// strategy_current. The report lives on tmpfs: no file = idle (a
	// reboot also means "not tested"), which is a normal value, not a
	// degradation - only an UNREADABLE file degrades.
	let st = stat(PROBE_REPORT);
	if (st == null)
		return { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };
	let doc = probe_read_report();
	if (doc == null)
		return { state: 'unknown', tested_at: null, verdicts: null, progress: null, strategy_current: null, degraded: 'report unreadable' };
	let out = {
		state: (type(doc.state) == 'string') ? doc.state : 'unknown',
		tested_at: (doc.state == 'done') ? doc.finished_at : doc.started_at,
		verdicts: null,
		progress: null,
		strategy_current: null
	};
	if (out.state == 'running' && !probe_slot_busy()) {
		// a worker died hard behind the running report: correct the VIEW
		// without writing (the status surface stays read-only; the next
		// probe report/cancel/start persists the correction)
		out.state = 'interrupted';
	}
	let results = (type(doc.results) == 'array') ? doc.results : [];
	if (length(results) > 0) {
		let v = [];
		for (let i = 0; i < length(results); i++)
			if (type(results[i]) == 'object' && type(results[i].domain) == 'string')
				push(v, { domain: results[i].domain, verdict: results[i].verdict });
		out.verdicts = v;
	}
	if (out.state == 'running')
		out.progress = { done: length(results), total: (type(doc.domains) == 'array') ? length(doc.domains) : null };
	if (type(doc.strategy_argv) == 'array') {
		let cur = status_probe_strategy_argv();
		if (cur != null)
			out.strategy_current = apply_argv_equal(cur, doc.strategy_argv);
	}
	return out;
}

function cmd_status() {
	let want_json = false;
	for (let i = 1; i < length(ARGV); i++)
		if (ARGV[i] == '--json')
			want_json = true;

	let degraded = {};
	let nftc = status_nft_counters();
	if (nftc == null)
		degraded.nft = 'table absent';
	let scope = status_scope_info();
	let t = status_tunnel_info();
	let w = status_whitelist_info();
	let m = status_mihomo_info();
	if (m.config_missing)
		degraded.mihomo = 'mihomo config missing';
	if (!access(ENGINE, 'x'))
		degraded.engine = 'engine binary missing';
	let p = status_pending_info();
	if (p.degraded != null)
		degraded.pending = p.degraded;
	let ev = status_events_info();
	if (!ev.available)
		degraded.events = 'logread unavailable';
	let en = status_engine_info();
	if (degraded.engine == null && en.version == null)
		degraded.engine = 'engine version probe failed';
	let pr = status_probe_info();
	if (pr.degraded != null)
		degraded.probe = pr.degraded;
	// structural lint over the LIVE argv (no extra spawn: the running
	// cmdline is already captured). null = the engine is stopped - nothing
	// live to warn about (the rendered truth stays with apply --check,
	// whose --json doc carries its own warnings array).
	let swarns = (type(en.running_argv) == 'array')
		? strategy_lint_warnings(en.running_argv) : null;

	let s = {
		service: status_service_info(),
		engine: {
			pid: en.pid,
			version: en.version,
			profiles: en.profiles,
			profile_sections: en.profile_sections,
			policies: en.policies,
			policy_sections: en.policy_sections,
			hostlists: en.hostlists,
			running_argv: en.running_argv
		},
		nft: { table_present: (nftc != null), counters: nftc },
		scope: scope,
		tunnel: t,
		whitelist: w,
		mihomo: m,
		pending: { count: p.count, sections: p.sections },
		events: ev.lines,
		probe: pr,
		strategy_warnings: swarns,
		degraded: degraded
	};

	if (want_json) {
		printf('%J\n', s);
		return;
	}

	// human ops view (mark-status style key: value lines)
	print('service: enabled=' + (s.service.enabled ? 'yes' : 'no') +
		((s.service.pid != null) ? ', engine pid ' + s.service.pid : ', engine not running') +
		((s.service.uptime_s != null) ? ' (uptime ' + s.service.uptime_s + 's)' : '') + '\n');
	print('engine: ' + ((s.engine.version != null) ? s.engine.version : 'unknown') +
		', profiles ' + s.engine.profiles +
		', sections ' + length(s.engine.profile_sections) +
		', policies ' + s.engine.policies +
		', policy sections ' + length(s.engine.policy_sections) +
		', hostlists ' + length(s.engine.hostlists) +
		((s.engine.running_argv != null) ? ', running argv captured' : '') + '\n');
	print('nft: ' + (s.nft.table_present ?
		('table present (tcp ' + s.nft.counters.tcp.packets + ' pkts / udp ' + s.nft.counters.udp.packets + ' pkts)') :
		'table absent') + '\n');
	// scope line (issue #102): mihomo DIRECT is the always-on scope; source
	// sections add LAN-forward groups with their auto mark and live counters
	let scopeparts = [];
	let scopeactive = 0;
	for (let i = 0; i < length(scope.sources); i++) {
		let g = scope.sources[i];
		if (g.mark == null)
			continue;
		scopeactive++;
		let tpk = (g.counters != null && g.counters.tcp != null) ? g.counters.tcp.packets : '?';
		let upk = (g.counters != null && g.counters.udp != null) ? g.counters.udp.packets : '?';
		let part = g.id + '=' + g.mark + ' (tcp ' + tpk + ' / udp ' + upk + ' pkts)';
		push(scopeparts, part);
	}
	let scopeline = 'mihomo DIRECT';
	if (scopeactive > 0) {
		scopeline += ' + ' + scopeactive + ' source(s): ';
		for (let i = 0; i < length(scopeparts); i++)
			scopeline += ((i > 0) ? ', ' : '') + scopeparts[i];
	}
	print('scope: ' + scopeline + '\n');
	print('tunnel: ' + length(s.tunnel.entries) + ' entries (hosts ' + length(s.tunnel.hosts) +
		', cron ' + (s.tunnel.cron.ok ? 'ok' : 'missing') + ')\n');
	print('whitelist: ' + s.whitelist.mode + ' (' + length(s.whitelist.domains) + ' domains, file ' +
		(s.whitelist.file.exists ? 'present' : 'absent') + ')\n');
	print('mihomo: ' + (m.config_missing ? 'config missing' : ((m.running ? 'running' : 'stopped') +
		', mark ' + m.state)) + '\n');
	print('pending: ' + ((p.count != null) ? (p.count + ' staged change(s)') : 'unknown') + '\n');
	print('events: ' + (ev.available ? (length(ev.lines) + ' line(s)') : 'unavailable') + '\n');
	// probe line (#129): idle until a report exists, then the verdict
	// summary and whether the tested argv is still the current one
	let pline = 'probe: ' + pr.state;
	if (pr.state == 'running' && pr.progress != null)
		pline += ' (' + pr.progress.done + '/' + ((pr.progress.total != null) ? pr.progress.total : '?') + ')';
	if (pr.verdicts != null) {
		let helps = 0;
		for (let i = 0; i < length(pr.verdicts); i++)
			if (pr.verdicts[i].verdict == 'helps')
				helps++;
		pline += ' (helps ' + helps + '/' + length(pr.verdicts) + ')';
	}
	if (pr.strategy_current == false)
		pline += ', STALE strategy (re-run the probe after the strategy change)';
	else if (pr.strategy_current == true)
		pline += ', strategy current';
	print(pline + '\n');
	// the live-argv lint (issue #130): the warnings the engine runs with
	// RIGHT NOW - the same inert-lua lines apply --check prints for the
	// rendered truth
	if (swarns != null && length(swarns) > 0)
		for (let i = 0; i < length(swarns); i++)
			print('strategy warning: ' + swarns[i] + '\n');
	if (length(keys(degraded)) > 0)
		print('degraded: ' + join_lines(keys(degraded)) + '\n');
}


// ---------------------------------------------------------------------------
// apply (issue #77): the idempotent orchestration point behind the LuCI page.
// ONE subcommand instead of the UI assembling a call sequence. The real run
// drives the SAME subcommands the init shim drives (as child processes, so
// their output/log lines stay byte-identical whether invoked directly or
// through apply):
//
//   mark-ensure -> tunnel-update -> nft-apply -> whitelist-refresh -> engine
//
// The engine step decides restart-vs-SIGHUP from evidence (#70: list CONTENT
// is re-read on HUP without dropping the queue or live connections; strategy
// word changes need a full restart through the init script):
//   - engine dead + strategy words present -> init restart (starts it)
//   - rendered argv drifted beyond the --hostlist words -> init restart
//   - only --hostlist words / hostlist file content changed -> SIGHUP
//   - nothing changed -> no-op (idempotency; repeated apply is safe)
//
// Exit codes (DESIGN.md contract): 0 ok, 1 validation failure (config does
// not render, nft apply failed, restart failed), 2 partial (a non-fatal step
// kept a fallback - e.g. tunnel-update kept the last known exclusion set on
// a total resolution failure).
//
// --check: preflight WITHOUT mutations - config renders AND passes the
// engine-level preflight (the validate-only --intercept=0 probe, issue
// #126), nft table in force, mark installed with our value, engine running,
// hostlist file present when the engine consumes it. Human output; --json
// adds a machine-readable report. DRYRUN (the README convention) prints the
// full plan without touching any live state (the engine probe itself only
// runs on the real restart path, against the freshly refreshed files).
// ---------------------------------------------------------------------------

function apply_running_argv() {
	// the live engine argv (binary path dropped) for the restart-vs-HUP
	// decision; null = not running (or /proc unreadable)
	let pid = engine_pid();
	if (length(pid) == 0)
		return null;
	let pids = split(trim(pid), ' ');
	let argv = status_proc_cmdline(pids[0]);
	if (argv == null || length(argv) < 1)
		return null;
	let r = [];
	for (let i = 1; i < length(argv); i++)
		push(r, argv[i]);
	return r;
}

function wl_files_snapshot() {
	// content of both whitelist files (hostlist + network ipset, #136) for
	// the apply change detection: a content change = SIGHUP reload
	let h = access(HOSTLIST, 'r') ? readfile(HOSTLIST) : '<absent>';
	let i = access(IPSET, 'r') ? readfile(IPSET) : '<absent>';
	return h + '\u0000' + i;
}

function apply_ipset_wouldbe() {
	let src = whitelist_sources();
	if (src.enabled != '1')
		return null;
	let nets = whitelist_nets_merged(src);
	return (length(nets) == 0) ? null : join_lines(nets) + '\n';
}

function apply_hostlist_wouldbe() {
	// the canonical text whitelist-refresh would write right now, or null for
	// blanket mode (mirror of whitelist_refresh_run's content pipeline; the
	// caller has rendered engine_argv() first, so the domains are already
	// validated and this cannot die). The content is the merged source set
	// (#82): legacy whitelist.domains UNION domainlist sections.
	let src = whitelist_sources();
	if (src.enabled != '1')
		return null;
	let doms = whitelist_merged(src);
	if (length(doms) == 0)
		return null;
	return join_lines(doms) + '\n';
}

function apply_engine_decision(file_changed) {
	// pure computation over live state + the rendered argv (no mutations):
	// 'restart' (through the init script), 'reload' (SIGHUP) or 'noop'
	let c = load_config();
	let new_argv = engine_argv();
	let old_argv = apply_running_argv();
	// the "worth starting" check counts the STRATEGY SOURCES (profiles
	// replace the legacy opt, issue #84; policy blocks are their own blocks,
	// issue #86), not c.opt alone
	let strategy = profile_strategy_words();
	if (strategy == null)
		strategy = c.opt;
	let pol = policy_render();
	let worth = (length(strategy) > 0) || (pol != null && length(pol.blocks) > 0);
	if (old_argv == null)
		return worth
			? { action: 'restart', reason: 'engine not running - starting with ' + length(strategy) + ' strategy words' }
			: { action: 'noop', reason: 'engine not running, no strategy words - nothing to start' };
	if (!apply_argv_equal(old_argv, new_argv)) {
		if (apply_argv_equal(apply_argv_without_hostlist(old_argv), apply_argv_without_hostlist(new_argv))) {
			// ONLY the --hostlist words differ. This is exactly the whitelist
			// mode flip (#82), a policy rebinding to a different list (#86)
			// or the #125 catch-all binding appearing/disappearing (the
			// whitelist rides the catch-all segment while policy blocks keep
			// their own lists): SIGHUP re-reads list file CONTENT but cannot
			// add/drop the --hostlist binding of a live process (the argv is
			// exec-time), so any such flip MUST go through a restart (the
			// AGENTS #70 memo contract).
			return { action: 'restart', reason: 'whitelist mode flipped - restart rebinds --hostlist (SIGHUP reloads file content only)' };
		}
		return { action: 'restart', reason: 'engine argv drifted (strategy/filters) - restart required' };
	}
	if (file_changed)
		return { action: 'reload', reason: 'hostlist file content changed - SIGHUP re-reads the lists' };
	return { action: 'noop', reason: 'engine argv and lists are up to date' };
}

function apply_child(args, quiet) {
	// run one of the CLI's own subcommands as a child process (output/log
	// lines stay byte-identical to a direct invocation; JSON mode swallows
	// them so the document stays parseable)
	return system(CLI_SELF + ' ' + args + ((quiet) ? ' >/dev/null 2>&1' : ''));
}

function engine_preflight_run(words) {
	// engine-level preflight (issue #126, spike-96 probe P-L): run the REAL
	// engine in validate-only mode - `nfqws2 --intercept=0 <argv>` does NOT
	// bind the queue (verified in the container: it works while another
	// engine holds the queue), returns rc 1 with its own reason line on an
	// unknown desync function, and rc 0 ("no intercept quit") on a valid
	// argv. --dry-run is useless here (it cannot see lua functions), and
	// the engine has no opinion on --lua-desync= without --payload= (rc 0)
	// - that blind spot stays with the structural lint below. Returns
	// { rc, detail }: detail is the engine's last output line (the
	// human-readable reason), rc -1 = the binary itself is missing.
	if (!access(ENGINE, 'x'))
		return { rc: -1, detail: 'engine binary missing (' + ENGINE + ')' };
	let tmp = '/tmp/wanguard-antidpi-preflight.log';
	let cmd = ENGINE + ' --intercept=0';
	for (let i = 0; i < length(words); i++)
		cmd += ' ' + sh_quote(words[i]);
	cmd += ' >' + sh_quote(tmp) + ' 2>&1';
	let rc = system(cmd);
	let text = readfile(tmp);
	unlink(tmp);
	let detail = null;
	if (text != null) {
		let lines = split(trim(text), '\n');
		if (length(lines) > 0)
			detail = trim(lines[length(lines) - 1]);
		if (detail == '')
			detail = null;
	}
	return { rc: rc, detail: detail };
}

function apply_check_run(want_json) {
	let checks = {};
	let ok = true;
	// structural lint of the rendered strategy (issue #130 carries it in
	// the --json document; human mode keeps printing the warn lines)
	let lint = null;

	// config: the full engine argv render (UCI strict section, whitelist
	// validation, address validation). Probed in a child so a die() inside
	// the render cannot kill the check itself; the child's stderr carries
	// the human-readable reason.
	let cfg_rc = system(CLI_SELF + ' engine-cmdline >/dev/null 2>&1');
	if (cfg_rc != 0) {
		let fp = popen(CLI_SELF + ' engine-cmdline 2>&1 >/dev/null', 'r');
		let cerr = trim((fp != null) ? fp.read('all') : '');
		if (fp != null)
			fp.close();
		checks.config = { ok: false, detail: (length(cerr) > 0) ? cerr : 'engine-cmdline render failed' };
		ok = false;
	} else {
		// render ok -> engine-level preflight (issue #126): the same
		// --intercept=0 probe apply runs before a restart, here against
		// the CURRENT state. Hostlist words are stripped: a missing list
		// file is the hostlist item's finding (run whitelist-refresh),
		// not a syntax error - "Configuration syntax" validates the argv
		// words themselves. The detail is the engine's own reason.
		let words = engine_argv();
		let pf = engine_preflight_run(apply_argv_without_hostlist(words));
		if (pf.rc != 0) {
			checks.config = {
				ok: false,
				detail: 'preflight: ' + ((pf.detail != null) ? pf.detail : ('rc ' + pf.rc))
			};
			ok = false;
		} else {
			checks.config = { ok: true, detail: null };
		}
		// structural lint (issue #126): warns only - legal-for-the-engine
		// but inert. Human mode prints the warn lines; --json carries the
		// same array in warnings[] (the LuCI Strategy warnings chip)
		lint = strategy_lint_warnings(words);
		if (!want_json) {
			for (let wi = 0; wi < length(lint); wi++)
				warn('wanguard-antidpi: strategy lint: ' + lint[wi] + '\n');
		}
	}

	// nft: table in force AND the template still renders (a broken
	// forward-source config fails nft-render too - its reason is captured
	// for the check detail, same pattern as the config check above)
	let table_live = (system('nft list table inet ' + TABLE + ' >/dev/null 2>&1') == 0);
	let nft_rc = system(CLI_SELF + ' nft-render >/dev/null 2>&1');
	let nft_detail = null;
	if (!table_live)
		nft_detail = 'table absent';
	else if (nft_rc != 0) {
		let nfp = popen(CLI_SELF + ' nft-render 2>&1 >/dev/null', 'r');
		nft_detail = trim((nfp != null) ? nfp.read('all') : '');
		if (nfp != null)
			nfp.close();
		if (length(nft_detail) == 0)
			nft_detail = 'nft-render failed';
	}
	checks.nft = {
		ok: (table_live && nft_rc == 0),
		present: table_live,
		detail: nft_detail
	};
	if (!checks.nft.ok)
		ok = false;

	// mark: installed with OUR value (a foreign value is a hard fail - the
	// add-on never touches it, and without our mark the scope silently does
	// not exist)
	let m = load_mihomo();
	let text = readfile(m.conffile);
	if (text == null) {
		checks.mark = { ok: false, value: null, detail: 'mihomo config missing (' + m.conffile + ')' };
		ok = false;
	} else {
		let st = mark_state(text);
		checks.mark = (st.state == 'installed')
			? { ok: true, value: st.value, detail: null }
			: {
				ok: false, value: st.value,
				detail: (st.state == 'conflict')
					? ('foreign routing-mark: ' + st.value + ' (needs ' + MARK_LINE + ' - never touched by this add-on)')
					: 'routing-mark not installed'
			};
		if (!checks.mark.ok)
			ok = false;
	}

	// engine: running
	let pid = engine_pid();
	checks.engine = (length(pid) > 0)
		? { ok: true, pid: pid, detail: null }
		: { ok: false, pid: null, detail: 'engine not running' };
	if (length(pid) == 0)
		ok = false;

	// hostlist: present when the engine consumes it - the whitelist binding
	// (whitelist on + a non-empty merged source set + strategy words from
	// EITHER source, profiles included: the #84 contract) or a rendered
	// policy block (each carries its own per-list file, issue #86). Blanket
	// mode and wordless whitelists never read the whitelist file.
	let src = whitelist_sources();
	let c = load_config();
	let strategy_words = profile_strategy_words();
	if (strategy_words == null)
		strategy_words = c.opt;
	let pol = policy_render();
	let needed = (pol != null && length(pol.blocks) > 0) ||
		(src.enabled == '1' && length(whitelist_merged(src)) > 0 && length(strategy_words) > 0);
	let exists = access(HOSTLIST, 'r');
	let pol_files_ok = true;
	let pol_files_detail = null;
	if (pol != null) {
		for (let li = 0; li < length(pol.lists); li++) {
			let path = policy_hostlist_path(pol.lists[li].sid);
			if (!access(path, 'r')) {
				pol_files_ok = false;
				pol_files_detail = 'policy list file missing: ' + path + ' (run whitelist-refresh)';
				break;
			}
		}
	}
	checks.hostlist = {
		ok: (!needed || (exists && pol_files_ok)),
		needed: needed,
		exists: exists,
		detail: (needed && !exists)
			? ('whitelist mode consumes ' + HOSTLIST + ' but the file is missing (run whitelist-refresh)')
			: ((needed && !pol_files_ok) ? pol_files_detail : null)
	};
	if (needed && !(exists && pol_files_ok))
		ok = false;

	if (want_json) {
		printf('%J\n', { ok: ok, checks: checks, warnings: lint });
	} else {
		print('check: config: ' + (checks.config.ok ? 'ok' : 'FAILED - ' + checks.config.detail) + '\n');
		print('check: nft: ' + (checks.nft.ok ? 'ok' : 'FAILED - ' + checks.nft.detail) + '\n');
		print('check: mark: ' + (checks.mark.ok ? ('ok (' + checks.mark.value + ')') : 'FAILED - ' + checks.mark.detail) + '\n');
		print('check: engine: ' + (checks.engine.ok ? ('ok (pid ' + checks.engine.pid + ')') : 'FAILED - ' + checks.engine.detail) + '\n');
		print('check: hostlist: ' + (checks.hostlist.ok
			? (checks.hostlist.needed ? 'ok (file present)' : 'ok (not consumed in this mode)')
			: 'FAILED - ' + checks.hostlist.detail) + '\n');
		print('check-result: ' + (ok ? 'ok' : 'FAILED') + '\n');
	}
	exit(ok ? 0 : 1);
}

function cmd_apply() {
	let want_check = false;
	let want_json = false;
	for (let i = 1; i < length(ARGV); i++) {
		if (ARGV[i] == '--check')
			want_check = true;
		else if (ARGV[i] == '--json')
			want_json = true;
		else
			die('apply: unknown argument: ' + ARGV[i]);
	}
	if (want_check)
		return apply_check_run(want_json);

	// preflight render: every validation die() in the config path fires
	// HERE, before any mutation (validation failure -> exit 1, nothing
	// touched). engine_argv() covers the engine/whitelist/policy paths,
	// render_nft() the nft side - including the forward-source scope
	// validation (issue #102: blanket/duplicate/malformed sources must fail
	// before mark-ensure touches anything).
	let c = load_config();
	let new_argv = engine_argv();
	render_nft();
	// structural lint (issue #126): a --lua-desync= without --payload= in
	// its profile block is legal for the engine but inert. Warn on every
	// apply surface (human stderr; JSON consumers read stdout only) - the
	// LuCI profile editor refuses to stage such words in the first place.
	let lint = strategy_lint_warnings(new_argv);
	for (let li = 0; li < length(lint); li++)
		warn('wanguard-antidpi: strategy lint: ' + lint[li] + '\n');

	if (dryrun()) {
		let cur = access(HOSTLIST, 'r') ? readfile(HOSTLIST) : null;
		let wouldbe = apply_hostlist_wouldbe();
		let ipcur = access(IPSET, 'r') ? readfile(IPSET) : null;
		let polchanged = (policy_lists_disk_state() != policy_lists_wouldbe_state());
		let d = apply_engine_decision((cur != wouldbe) || (ipcur != apply_ipset_wouldbe()) || polchanged);
		print('DRYRUN: would ensure the routing-mark integration\n');
		print('DRYRUN: would update the tunnel exclusion set (' + length(load_tunnel().tunnel_hosts) + ' host(s) configured)\n');
		print('DRYRUN: would apply nft table inet ' + TABLE + '\n');
		let dsc = source_scope();
		if (dsc != null)
			print('DRYRUN: would render ' + length(dsc.list) + ' forward-source group(s) into the nft table\n');
		print('DRYRUN: would ' + ((wouldbe == null) ? ('remove ' + HOSTLIST + ' (blanket mode)') : ('render ' + HOSTLIST)) + '\n');
		let dpol = policy_render();
		if (dpol != null && length(dpol.lists) > 0)
			print('DRYRUN: would render ' + length(dpol.lists) + ' policy list file(s) under ' + POLICY_LISTS_DIR + '\n');
		print('DRYRUN: engine: would ' + d.action + ' (' + d.reason + ')\n');
		if (d.action == 'restart')
			print('DRYRUN: engine: would preflight (nfqws2 --intercept=0) before the restart\n');
		print('DRYRUN: apply plan printed - no changes made\n');
		exit(0);
	}

	let steps = {};
	let fatal = false;
	let partial = false;

	// [1] mark integration (child: exit 0 = ok/skip/non-fatal - conflict and
	// missing-config stay graceful per the mark-ensure contract; 1 = the
	// injected config failed validation and was rolled back)
	steps.mark = (apply_child('mark-ensure', want_json) == 0) ? 'ok' : 'failed';
	if (steps.mark == 'failed')
		fatal = true;

	// [2] tunnel exclusion set (non-fatal by contract: a total resolution
	// failure keeps the last known set; the table below still applies)
	if (length(load_tunnel().tunnel_hosts) == 0) {
		steps.tunnel = 'skipped';
		if (!want_json)
			print('apply: tunnel: skipped (no hosts configured)\n');
	} else {
		steps.tunnel = (apply_child('tunnel-update', want_json) == 0) ? 'ok' : 'kept-last-known';
		if (steps.tunnel != 'ok')
			partial = true;
	}

	// [3] nft scope table
	steps.nft = (apply_child('nft-apply', want_json) == 0) ? 'applied' : 'failed';
	if (steps.nft == 'failed')
		fatal = true;
	else if (!want_json)
		print('apply: nft: applied\n');

	// [4] hostlist render + change detection for the engine step (the
	// whitelist file AND every referenced policy list file - a list content
	// change reloads via SIGHUP, an argv change restarts)
	let file_before = wl_files_snapshot();
	let polstate_before = policy_lists_disk_state();
	if (apply_child('whitelist-refresh', want_json) != 0) {
		steps.whitelist = 'failed';
		fatal = true;
	} else {
		steps.whitelist = 'refreshed';
		if (!want_json)
			print('apply: whitelist: refreshed\n');
	}
	let file_after = wl_files_snapshot();
	let polstate_after = policy_lists_disk_state();
	let file_changed = (file_before != file_after) || (polstate_before != polstate_after);

	// [5] engine: restart-vs-SIGHUP per the #70 evidence
	let d = apply_engine_decision(file_changed);
	if (d.action == 'restart') {
		// engine-level preflight (issue #126): validate the EXACT argv
		// about to be exec'd, in validate-only mode (--intercept=0 never
		// binds the queue, so the running engine is untouched). A failure
		// keeps the old engine alive (or down): the restart never happens,
		// and the engine's own reason line surfaces in the result. The
		// argv is validated against the freshly refreshed list files of
		// step [4], so a missing hostlist is caught here too - exactly
		// the state the restart would have died on.
		let pf = engine_preflight_run(new_argv);
		if (pf.rc != 0) {
			let line = (pf.detail != null) ? pf.detail : ('rc ' + pf.rc);
			steps.engine = 'preflight-failed';
			fatal = true;
			partial = true;
			warn('wanguard-antidpi: apply: engine preflight failed: ' + line + '\n');
			if (!want_json)
				print('apply: engine: preflight failed - ' + line + '\n');
			if (want_json)
				printf('%J\n', { ok: false, partial: true, steps: steps,
					preflight: { ok: false, detail: line } });
			else
				print('apply-result: FAILED\n');
			exit(1);
		}
		let rc = system(INIT + ' restart >/dev/null 2>&1');
		if (rc == 0) {
			steps.engine = 'restarted';
			if (!want_json)
				print('apply: engine: restarted - ' + d.reason + '\n');
			system('logger -t wanguard-antidpi ' + sh_quote('apply: engine restarted (' + d.reason + ')'));
		} else {
			steps.engine = 'failed';
			warn('wanguard-antidpi: apply: init restart failed (rc ' + rc + ')\n');
			fatal = true;
		}
	} else if (d.action == 'reload') {
		let pid = engine_pid();
		let hp = (length(pid) > 0) ? trim(split(pid, ' ')[0]) : null;
		if (hp == null || system('kill -HUP ' + hp) != 0) {
			steps.engine = 'failed';
			warn('wanguard-antidpi: apply: failed to signal the engine\n');
			fatal = true;
		} else {
			steps.engine = 'reloaded';
			if (!want_json)
				print('apply: engine: reloaded (SIGHUP pid ' + hp + ') - ' + d.reason + '\n');
			system('logger -t wanguard-antidpi ' + sh_quote('apply: engine reloaded via SIGHUP (pid ' + hp + ') - ' + d.reason));
		}
	} else {
		steps.engine = 'noop';
		if (!want_json)
			print('apply: engine: no-op - ' + d.reason + '\n');
	}

	if (want_json)
		printf('%J\n', { ok: !fatal, partial: partial, steps: steps });
	else
		print('apply-result: ' + (fatal ? 'FAILED' : (partial ? 'PARTIAL' : 'ok')) + '\n');
	exit(fatal ? 1 : (partial ? 2 : 0));
}


let cmd = (length(ARGV) > 0) ? ARGV[0] : 'version';
switch (cmd) {
case 'version':
	cmd_version();
	break;

case 'engine-version':
	cmd_engine_version();
	break;

case 'engine-cmdline':
	cmd_engine_cmdline();
	break;

case 'nft-render':
	cmd_nft_render();
	break;

case 'nft-apply':
	cmd_nft_apply();
	break;

case 'nft-flush':
	cmd_nft_flush();
	break;

case 'mark-install':
	cmd_mark_install(true);
	break;

case 'mark-ensure':
	cmd_mark_ensure();
	break;

case 'mark-remove':
	cmd_mark_remove();
	break;

case 'mark-status':
	cmd_mark_status();
	break;

case 'tunnel-update':
	cmd_tunnel_update();
	break;

case 'tunnel-status':
	cmd_tunnel_status();
	break;

case 'cron-install':
	cmd_cron_install();
	break;

case 'cron-remove':
	cmd_cron_remove();
	break;

case 'whitelist-refresh':
	cmd_whitelist_refresh();
	break;

case 'whitelist-reload':
	cmd_whitelist_reload();
	break;

case 'whitelist-status':
	cmd_whitelist_status();
	break;

case 'lists-status':
	cmd_lists_status();
	break;

case 'apply':
	cmd_apply();
	break;

case 'events':
	cmd_events();
	break;

case 'presets':
	cmd_presets();
	break;

case 'explain':
	cmd_explain();
	break;

case 'probe':
	cmd_probe();
	break;

// hidden: the detached effectiveness-probe worker (#129) - spawned by
// `probe start`, never called by hand
case '__probe-run':
	if (length(ARGV) < 2) {
		warn('__probe-run: plan file argument required\n');
		exit(2);
	}
	probe_worker_main(ARGV[1]);
	break;

case 'status':
	cmd_status();
	break;

default:
	warn('usage: wanguard-antidpi [version|engine-version|engine-cmdline|nft-render|nft-apply|nft-flush|mark-install|mark-ensure|mark-remove|mark-status|tunnel-update|tunnel-status|cron-install|cron-remove|whitelist-refresh|whitelist-reload|whitelist-status|lists-status [--json]|apply [--check]|status [--json]|presets [--json]|events [--filter=F] [--tail=N]|explain <host> [--json]|probe start --domain D [--domain D...] [--attempts N] [--timeout S]|probe report [--json]|probe cancel]\n');
	exit(2);
}
