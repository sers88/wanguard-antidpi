#!/usr/bin/env node
'use strict';
/*
 * View tests for luci-app-wanguard-antidpi (issue #89): runs the REAL code
 * from luci-app-wanguard-antidpi/htdocs/luci-static/resources — the shared
 * core module (wanguard-antidpi/core.js) and the page view
 * (view/wanguard/antidpi.js) — inside node with stubbed LuCI globals
 * (view/poll/rpc/uci/ui/E/L/_), so no router, LuCI or prod backend is
 * involved. Same harness contract the #80-#88 dev smokes used (the
 * "#89 contract" harness); this file is the consolidated regression set:
 *
 *   - #80/#81 scaffold + Overview: strategy words from engine-cmdline
 *     (profile blocks via the --new grammar, last block = catch-all badge,
 *     TCP/QUIC badges, render-fail warn card, honest no-op line), tunnel
 *     card badges (Protected/Unprotected/Not configured + exclusions
 *     panel), validation card (apply --check --json, honest FAILED rows,
 *     dead-rpc degradation), pending bar (Discard = rpcd uci revert of
 *     THIS config only; Review & Apply = uci.save -> uci.apply(5) ->
 *     CLI apply --json, ok/PARTIAL/FAILED notifications, unparsable
 *     output error, busy poll-skip guard).
 *   - #82 Domain lists: inline strict-DNS validation (invalid input never
 *     stages), client-side staging lifecycle over a faithful uci client
 *     stub (creates/changes/deletes -> save() flush -> apply() commit),
 *     mode flip restart badge, whitelist+empty apply guard, soft section
 *     creation, two-step list delete, poll-tick DOM immutability.
 *   - #83 Tunnel protection: strict IPv4/CIDR pin validation (the
 *     valid_addr_entry mirror - leading zeros / bad octets / bad prefix
 *     never stage), pin-vs-hosts honest badges (restart vs reload),
 *     numeric options (interval >= 1, expire >= 0), soft tunnel section,
 *     discard keeps committed truth.
 *   - #84/#85 Profiles: New/Edit drawer with the generic presets (byte
 *     -exact words, two-step armed replace on non-empty words), list rows
 *     (color dot, badges derived FROM the words, policy counter),
 *     enabled toggle -> honest restart badge, reorder via uci move,
 *     adopt-legacy, metadata-only badge on committed truth, policy-ref
 *     delete guard, draft cancel, Open profiles cross-tab navigation.
 *   - #86/#87 Policies: table (priority/match/strategy/state, drag +
 *     fallback arrows with step-10 renumbering), edit drawer (ref
 *     validation BEFORE staging - bogus list/profile never stage, last
 *     -protocol guard, advanced manual priority, device-group #104
 *     targeting: renderable-group refs only, group select, argv-drift
 *     restart badge, @group match chip), New policy draft validation,
 *     search filter, metadata-only vs restart badges, cross-tab reload
 *     chip, two-step delete + discard, the domains-tab guard protecting
 *     referenced lists, honest "N rendered" from the status document.
 *   - #88 Tests & Logs: queue counters with the per-tick delta (patched
 *     without rebuilding the tab DOM), debug toggle (staged flip ->
 *     restart badge -> shared apply pipeline, reversible + idempotent),
 *     log viewer (on-demand events --json with filter+tail carried to the
 *     CLI, copy through the execCommand degradation, logread-absent and
 *     rpc-failure degradation keeping the snapshot), uci load failure
 *     degradation per tab.
 *   - #127 Strategy library: the shipped catalog (router/strategies.json)
 *     is the single source - the tier-0 PROFILE_PRESETS copy in core.js
 *     and the README prose stay byte-identical to it, the catalog shape
 *     (6 word entries + 5 informational) is pinned
 *   - #130 Domain check: the Check a domain card (own-list suggestions,
 *     advanced attempts/timeout, start/cancel, the 2 s report poll that
 *     removes itself), the results table with the verdict chips and the
 *     triage actions, the Strategy effectiveness validation row (idle /
 *     helps N of M / stale strategy / not testable / interrupted /
 *     cancelled / old-CLI degradation) and the Strategy warnings chip
 *     (live argv + the apply --check --json warnings[])
 *
 * The status document is built DYNAMICALLY from the committed UCI store
 * (the #87 smoke lesson: a mutable hand-built doc breaks the apply-cycle
 * timing), and the uci stub mirrors the minified /www uci.js client
 * semantics the editor tabs rely on.
 *
 * Run: node tests/luci/run-tests.js   (CI runs the same command in the
 * same node:24 container - see the view-test job and dev-test.sh step 13)
 */

const fs = require('fs');
const path = require('path');

const REPO = path.resolve(__dirname, '..', '..');
const PKG = path.join(REPO, 'luci-app-wanguard-antidpi', 'htdocs', 'luci-static', 'resources');
const CORE_SRC = fs.readFileSync(path.join(PKG, 'wanguard-antidpi', 'core.js'), 'utf8');
const VIEW_SRC = fs.readFileSync(path.join(PKG, 'view', 'wanguard', 'antidpi.js'), 'utf8');

/* ---------- LuCI polyfills / DOM stubs ---------- */

if (!String.prototype.format) {
	String.prototype.format = function() {
		const args = arguments; let i = 0;
		return this.replace(/%(-?\d*)\.?\d*[sd%]/g, function(m) {
			if (m === '%%') return '%';
			let v = args[i++]; if (v == null) return '';
			if (m.endsWith('d')) v = parseInt(v, 10) || 0;
			return '' + v;
		});
	};
}

/* #168 contract ledger: every rpc call (object.method + args), every uci
 * client verb and every string that reaches a DOM node (text + attribute
 * values) across the WHOLE suite. The final CONTRACT scenario asserts the
 * LuCI <-> CLI/rpcd contract and the user-facing captions on what the views
 * actually did - it replaces the source greps of tests/test-luci.sh. */
const LEDGER = { rpc: [], uci: [], text: new Set(), pollRemoved: 0 };
/* the contract the old test-luci.sh greps guarded, now asserted on behavior.
 * exec: argv the views really sent to the CLI (prefix match); text: a
 * caption that really reached the DOM (substring of any rendered string). */
const CONTRACT = {
	exec: [
		[ [ 'status', '--json' ], 'the views must read status --json (the #76 surface)' ],
		[ [ 'engine-cmdline' ], 'the Overview strategy words must come from engine-cmdline' ],
		[ [ 'apply', '--check', '--json' ], 'validation must run apply --check --json (the #77 preflight)' ],
		[ [ 'apply', '--json' ], 'Review & Apply must run the #77 apply' ],
		[ [ 'presets', '--json' ], 'the library picker must fetch presets --json on demand (#128)' ],
		[ [ 'events', '--json' ], 'the log viewer must fetch through events --json (#88)' ],
		[ [ 'probe', 'start' ], 'the check card must start through probe start (#130)' ],
		[ [ 'probe', 'report', '--json' ], 'the check progress must poll probe report --json (#130)' ],
		[ [ 'explain' ], 'the fix wizard triage must read the explain coverage precheck (#131)' ]
	],
	text: [
		[ 'Only mihomo DIRECT traffic is eligible', 'the standing scope notice' ],
		[ 'Stays on this router - nothing is published', 'the export/import privacy caption (#64)' ],
		[ 'saved - not applied to the strategy', 'the disabled profile row phrasing (#132)' ],
		[ 'Library unavailable - update the package', 'the library degradation hint (#128)' ],
		[ 'Advanced: strategy words', 'the advanced words collapse (#128)' ],
		[ 'Open profiles', 'the Overview Open profiles affordance (#85)' ],
		[ 'A device group targets the policy at one source group forward traffic', 'the policies device-group foot-note (#104)' ],
		[ 'Group targeted - apply restarts the engine', 'the drawer device-group restart badge (#104)' ],
		[ '--filter-mark', 'the policies --filter-mark surface (#104)' ],
		[ 'Domain list edits apply via reload - live connections stay up', 'the honest reload chip' ],
		[ 'unlink them first', 'the domains policy-ref delete guard (#87)' ],
		[ 'Turn on verbose logging', 'the debug toggle' ],
		[ 'rides the engine argv - apply restarts the engine', 'the debug flip restart badge' ],
		[ 'Diagnostic surface, not a resting state', 'the debug turn-it-off warning (#88)' ],
		[ 'logread is unavailable on this system', 'the log viewer degraded card' ],
		[ 'Strategy effectiveness', 'the Strategy effectiveness row (#130)' ],
		[ 'Not tested - run a domain check', 'the idle effectiveness state (#130)' ],
		[ 'Not tested for the current strategy', 'the stale-strategy effectiveness state (#130)' ],
		[ 'Not testable on this device', 'the not-testable effectiveness state (#130)' ],
		[ 'Check a domain', 'the domain check card (#130)' ],
		[ "What doesn't work?", 'the fix wizard entry point (#131)' ],
		[ 'Group mark', 'the sources read-only auto-mark surface' ],
		[ '0.0.0.0/0 is rejected by design', 'the blanket-LAN guard (#102)' ],
		[ '--lua-desync=multisplit:pos=midsld', 'the TLS preset words (engine-tested set, test-profiles [10])' ],
		[ '--lua-desync=fake:repeats=2', 'the QUIC preset words (engine-tested set, test-profiles [10])' ],
		[ 'wg-ad-profrow', 'the profiles row style hook' ],
		[ 'wg-ad-rowmenu', 'the policies row menu style hook' ]
	]
};
function contractLedgerCheck() {
	const AD = '/usr/bin/wanguard-antidpi';
	const execs = LEDGER.rpc.filter((r) => r[0] === 'file.exec' && r[1] === AD).map((r) => r[2] || []);
	const sentPrefix = (want) => execs.some((a) => want.every((w, i) => a[i] === w));
	CONTRACT.exec.forEach((c) => ok('CONTRACT exec ' + c[0].join(' ') + ' - ' + c[1], sentPrefix(c[0])));
	const foreign = LEDGER.rpc.filter((r) => r[0] === 'file.exec' && r[1] !== AD).map((r) => r[1]);
	ok('CONTRACT exec only the wanguard-antidpi CLI', foreign.length === 0, [ ...new Set(foreign) ]);
	const reverts = LEDGER.rpc.filter((r) => r[0] === 'uci.revert').map((r) => r[1]);
	ok('CONTRACT Discard = rpcd uci revert of OUR config', reverts.length > 0 && reverts.every((c) => c === 'wanguard-antidpi'), reverts);
	const confs = LEDGER.uci.filter((u) => u[0] !== 'apply').map((u) => u[1]);
	ok('CONTRACT uci verbs target the wanguard-antidpi config only', confs.length > 0 && confs.every((c) => c === 'wanguard-antidpi'), [ ...new Set(confs) ]);
	const seen = (verb, pred) => LEDGER.uci.some((u) => u[0] === verb && pred(u));
	ok('CONTRACT Review & Apply commits via uci.apply(5)', seen('apply', (u) => u[1] === 5));
	ok('CONTRACT import stages profiles through uci.add', seen('add', (u) => u[2] === 'profile'));
	ok('CONTRACT profile reorder goes through uci.move', seen('move', () => true));
	ok('CONTRACT note metadata staged', seen('set', (u) => u[3] === 'note'));
	ok('CONTRACT preset bookmark staged', seen('set', (u) => u[3] === 'preset'));
	[ 'domainlist', 'source', 'policy', 'profile' ].forEach((t) =>
		ok('CONTRACT reads config ' + t + ' sections', seen('sections', (u) => u[2] === t)));
	ok('CONTRACT the fast probe poll removes itself', LEDGER.pollRemoved > 0);
	const all = [ ...LEDGER.text ];
	CONTRACT.text.forEach((c) => ok('CONTRACT text "' + c[0] + '" - ' + c[1], all.some((t) => t.includes(c[0]))));
}
function ledgerText(v) { if (typeof v === 'string' && v.length) LEDGER.text.add(v); }
function E(spec, attrs, children) {
	const node = {
		tag: '#frag', attrs: {}, style: {}, children: [], listeners: {},
		classList: { _s: {}, add(c) { this._s[c] = 1; }, remove(c) { delete this._s[c]; }, contains(c) { return !!this._s[c]; } },
		addEventListener(ev, fn) { (this.listeners[ev] = this.listeners[ev] || []).push(fn); },
		appendChild(c) { if (c && typeof c === 'object') c.parentNode = this; else ledgerText(c); this.children.push(c); return c; },
		insertBefore(n) { if (n && typeof n === 'object') n.parentNode = this; this.children.push(n); return n; },
		/* real DOM contract - the surgical error dismissal (#130) uses it */
		removeChild(c) { this.children = this.children.filter((x) => x !== c); if (c) c.parentNode = null; return c; },
		/* parent walk for the #97 apply-banner replacement (real dom.closest) */
		closest(sel) {
			const cls = String(sel).replace(/^\./, '');
			let n = this;
			while (n && typeof n === 'object') {
				const k = (n.attrs && typeof n.attrs.class === 'string') ? n.attrs.class : '';
				if (k.split(/\s+/).includes(cls)) return n;
				n = n.parentNode;
			}
			return null;
		},
		setAttribute(k, v) { this.attrs[k] = '' + v; },
		getAttribute(k) { return (k in this.attrs) ? this.attrs[k] : null; },
		querySelector() { return null; }, querySelectorAll() { return []; },
		value: '',
		get innerHTML() { return this._h || ''; },
		set innerHTML(v) { this._h = v; if (v === '') this.children.length = 0; },
	};
	if (Array.isArray(spec)) { spec.forEach((c) => node.appendChild(c)); return node; }
	node.tag = spec || '#frag';
	if (attrs) for (const k in attrs) {
		if (k === 'input') node.oninput = attrs[k];
		else if (typeof attrs[k] === 'function') node.addEventListener(k, attrs[k]);
		else { node.attrs[k] = attrs[k]; ledgerText(attrs[k]); }
	}
	if (children != null) {
		if (Array.isArray(children)) children.forEach((c) => {
			if (c == null || c === false) return; /* the LuCI dom skips null/false children */
			node.appendChild(c);
		});
		else if (children !== false) node.appendChild(E('#text', null, [ '' + children ]));
	}
	return node;
}
function flat(n) {
	if (typeof n === 'string') return n;
	if (n.tag === '#text') return n.children.map(flat).join('');
	return (n.children || []).map(flat).join('');
}
function findAll(node, pred, out) {
	out = out || [];
	if (pred(node)) out.push(node);
	for (const c of (node.children || [])) findAll(c, pred, out);
	return out;
}
function findByClass(node, cls) {
	return findAll(node, (n) => n.attrs && typeof n.attrs.class === 'string' && n.attrs.class.includes(cls))[0] || null;
}
function findButton(root, text) {
	return findAll(root, (n) => n.tag === 'button' && flat(n) === text)[0] || null;
}
function findInput(root) {
	return findAll(root, (n) => n.tag === 'input')[0] || null;
}
function click(node) { const fns = (node.listeners && node.listeners.click) || []; fns.forEach((f) => f()); }
function fire(node, ev, arg) { const fns = (node.listeners && node.listeners[ev]) || []; fns.forEach((f) => f(arg)); }
function type(node, text) { node.value = text; if (node.oninput) node.oninput({ target: { value: text } }); }
const tick = () => new Promise((r) => setImmediate(r));

/* ---------- uci client stub: the LuCI client lifecycle over a server
 * store (creates/changes/deletes/reorders -> save() flush -> apply()
 * commit), mirroring the minified /www uci.js semantics ---------- */

function deep(o) { return JSON.parse(JSON.stringify(o)); }

function makeUci(server) {
	const st = { values: {}, creates: {}, changes: {}, deletes: {}, reorder: {}, orders: {}, loaded: {} };
	function loadOne(p) {
		const merged = deep(server.committed[p] || {});
		const staged = server.staged[p] || {};
		for (const sid in staged) {
			if (staged[sid] === null) { delete merged[sid]; continue; }
			merged[sid] = Object.assign({}, merged[sid] || {}, deep(staged[sid]));
			merged[sid]['.type'] = staged[sid]['.type'] || (merged[sid]['.type'] || '');
			merged[sid]['.name'] = sid;
		}
		for (const sid in (server.stagedDelete[p] || {})) delete merged[sid];
		if (server.stagedOrder && server.stagedOrder[p]) {
			const rebuilt = {};
			server.stagedOrder[p].forEach((sid) => { if (merged[sid]) rebuilt[sid] = merged[sid]; });
			for (const sid in merged) if (!rebuilt[sid]) rebuilt[sid] = merged[sid];
			for (const sid in merged) delete merged[sid];
			Object.assign(merged, rebuilt);
			server.stagedOrder[p] = Object.keys(rebuilt);
		}
		let i = 0;
		for (const sid in merged) { merged[sid]['.index'] = merged[sid]['.index'] != null ? merged[sid]['.index'] : i; i++; }
		return merged;
	}
	const uci = {
		state: st,
		/* per-suite instrumentation (the #81 pending-bar scenarios) */
		_saves: 0,
		_applyCalls: [],
		_applyImpl: null, /* null = the real fold below */
		load(pkgs) {
			if (!Array.isArray(pkgs)) pkgs = [pkgs];
			const tasks = [];
			for (const p of pkgs) if (!st.values[p]) tasks.push((function() {
				if (server.failLoad) return Promise.reject(new Error(server.failLoad));
				st.values[p] = loadOne(p);
				return Promise.resolve(p);
			})());
			return Promise.all(tasks);
		},
		unload(pkgs) {
			if (!Array.isArray(pkgs)) pkgs = [pkgs];
			for (const p of pkgs) {
				delete st.values[p]; delete st.creates[p]; delete st.changes[p]; delete st.deletes[p];
				delete st.reorder[p]; delete st.orders[p];
			}
		},
		get(conf, sid, opt) {
			if (st.creates[conf] && st.creates[conf][sid]) {
				const s = st.creates[conf][sid];
				return (opt == null) ? s : ((s[opt] === undefined ? null : s[opt]));
			}
			if (st.deletes[conf] && st.deletes[conf][sid] === true) return null;
			const v = st.values[conf];
			if (!v || !v[sid]) return null;
			const c = (st.changes[conf] || {})[sid];
			if (opt != null) {
				if (c && c[opt] !== undefined) return c[opt];
				return (v[sid][opt] === undefined ? null : v[sid][opt]);
			}
			const s = Object.assign({}, v[sid]);
			if (c) Object.assign(s, c);
			return s;
		},
		sections(conf, type) {
			LEDGER.uci.push([ 'sections', conf, type ]);
			const v = st.values[conf] || {};
			const sa = [];
			for (const sid in v) {
				if (st.deletes[conf] && st.deletes[conf][sid] === true) continue;
				if (type && v[sid]['.type'] !== type) continue;
				const s = Object.assign({}, v[sid]);
				const c = (st.changes[conf] || {})[sid];
				if (c) Object.assign(s, c);
				s['.name'] = sid;
				sa.push(s);
			}
			for (const sid in (st.creates[conf] || {})) {
				const s = st.creates[conf][sid];
				if (type && s['.type'] !== type) continue;
				const copy = Object.assign({}, s); copy['.name'] = sid;
				sa.push(copy);
			}
			sa.sort((a, b) => (a['.index'] || 0) - (b['.index'] || 0));
			return sa;
		},
		set(conf, sid, opt, val) {
			LEDGER.uci.push([ 'set', conf, sid, opt ]);
			if (st.creates[conf] && st.creates[conf][sid]) {
				if (val != null) st.creates[conf][sid][opt] = val;
				else delete st.creates[conf][sid][opt];
				return;
			}
			if (!st.values[conf] || !st.values[conf][sid]) return;
			st.changes[conf] = st.changes[conf] || {};
			st.changes[conf][sid] = st.changes[conf][sid] || {};
			st.changes[conf][sid][opt] = val;
		},
		add(conf, type, name) {
			LEDGER.uci.push([ 'add', conf, type ]);
			const sid = name || ('new' + Math.random().toString(16).slice(2, 8));
			st.creates[conf] = st.creates[conf] || {};
			st.creates[conf][sid] = { '.type': type, '.anonymous': !name, '.index': 1000 };
			return sid;
		},
		remove(conf, sid, opt) {
			/* option-level remove (the real client's third arg): staged as
			 * a null change - get() reports null, the merge drops it */
			if (opt != null) {
				if (st.creates[conf] && st.creates[conf][sid]) { delete st.creates[conf][sid][opt]; return; }
				st.changes[conf] = st.changes[conf] || {};
				st.changes[conf][sid] = st.changes[conf][sid] || {};
				st.changes[conf][sid][opt] = null;
				return;
			}
			if (st.creates[conf] && st.creates[conf][sid]) { delete st.creates[conf][sid]; return; }
			st.deletes[conf] = st.deletes[conf] || {};
			st.deletes[conf][sid] = true;
		},
		move(conf, sid1, sid2, after) {
			LEDGER.uci.push([ 'move', conf, sid1 ]);
			const sa = this.sections(conf).map((s) => s['.name']);
			const from = sa.indexOf(sid1);
			let to = sa.indexOf(sid2);
			if (from < 0 || to < 0) return false;
			sa.splice(from, 1);
			to = sa.indexOf(sid2);
			sa.splice(after ? to + 1 : to, 0, sid1);
			st.reorder[conf] = true;
			st.orders[conf] = sa;
			sa.forEach((sid, i) => {
				if (st.creates[conf] && st.creates[conf][sid]) st.creates[conf][sid]['.index'] = i;
				else if (st.values[conf] && st.values[conf][sid]) st.values[conf][sid]['.index'] = i;
			});
			return true;
		},
		save() {
			this._saves++;
			const touched = [];
			for (const conf of new Set([ ...Object.keys(st.deletes), ...Object.keys(st.creates), ...Object.keys(st.changes), ...Object.keys(st.reorder) ])) {
				if (st.reorder[conf] && st.orders[conf]) {
					server.stagedOrder[conf] = st.orders[conf].slice();
				}
				touched.push(conf);
				for (const sid in (st.deletes[conf] || {})) {
					server.stagedDelete[conf] = server.stagedDelete[conf] || {};
					server.stagedDelete[conf][sid] = true;
				}
				for (const sid in (st.creates[conf] || {})) {
					server.staged[conf] = server.staged[conf] || {};
					server.staged[conf][sid] = deep(st.creates[conf][sid]);
				}
				for (const sid in (st.changes[conf] || {})) {
					server.staged[conf] = server.staged[conf] || {};
					server.staged[conf][sid] = Object.assign({}, server.staged[conf][sid] || {}, deep(st.changes[conf][sid]));
				}
			}
			uci.unload(touched);
			return uci.load(touched).then(() => touched);
		},
		apply(timeout) {
			LEDGER.uci.push([ 'apply', timeout ]);
			this._applyCalls.push(timeout);
			if (this._applyImpl) return this._applyImpl();
			for (const conf in server.stagedDelete) {
				server.committed[conf] = server.committed[conf] || {};
				for (const sid in server.stagedDelete[conf]) delete server.committed[conf][sid];
			}
			for (const conf in server.staged) {
				server.committed[conf] = server.committed[conf] || {};
				for (const sid in server.staged[conf]) {
					if (server.staged[conf][sid] === null) { delete server.committed[conf][sid]; continue; }
					server.committed[conf][sid] = Object.assign({}, server.committed[conf][sid] || {},
						deep(server.staged[conf][sid]));
					server.committed[conf][sid]['.name'] = sid;
				}
			}
			for (const conf in (server.stagedOrder || {})) {
				if (!server.committed[conf]) continue;
				const ord = server.stagedOrder[conf].filter((sid) => server.committed[conf][sid]);
				if (!ord.length) continue;
				const rebuilt = {};
				ord.forEach((sid) => { rebuilt[sid] = server.committed[conf][sid]; });
				for (const sid in server.committed[conf]) if (!rebuilt[sid]) rebuilt[sid] = server.committed[conf][sid];
				server.committed[conf] = rebuilt;
			}
			server.staged = {}; server.stagedDelete = {}; server.stagedOrder = {};
			server.applies++;
			return Promise.resolve(0);
		}
	};
	return uci;
}

/* committed seed: the base config every suite starts from; suites add
 * their own sections (policy/profile/tunnel) via the extras argument */
function freshServer(extras) {
	const committed = {
		'wanguard-antidpi': {
			engine: { '.type': 'engine', qnum: '300', fwmark: '0x40000000', user: 'daemon', debug: '0',
				nfqws2_opt: [ '--filter-tcp=443', '--payload=tls_client_hello' ] },
			whitelist: { '.type': 'whitelist', enabled: '0',
				domains: [ 'alpha.example', 'beta.example' ] },
			list_media: { '.type': 'domainlist', name: 'Video domains',
				domains: [ 'zeta.example', 'beta.example' ] }
		}
	};
	if (extras) Object.assign(committed['wanguard-antidpi'], extras);
	return {
		committed: committed,
		staged: {}, stagedDelete: {}, stagedOrder: {}, applies: 0,
		failLoad: null
	};
}

/* ---------- rpc/ui/poll/Class/L stubs ---------- */

const RPC = {
	routes: {},
	declare(spec) {
		const key = spec.object + '.' + spec.method;
		return function(...args) {
			LEDGER.rpc.push([ key ].concat(args));
			const h = RPC.routes[key];
			if (!h) return Promise.reject(new Error('no route: ' + key));
			return Promise.resolve(h(...args));
		};
	}
};
const UI = {
	_notes: [],
	/* fake notification area: each note lands in a div.alert-message wrapper;
	 * removal goes through wrapper.parentNode.removeChild (#97 replacement) */
	_boxes: [],
	addNotification(ctx, node, sev) {
		const box = E('div', { class: 'alert-message ' + (sev || '') }, [ node ]);
		box.parentNode = { removeChild(c) { UI._boxes = UI._boxes.filter((b) => b !== c); } };
		UI._boxes.push(box);
		this._notes.push([ sev || '', flat(node) ]);
	},
	createHandlerFn(scope, fn) { return function() { return fn.apply(scope, arguments); }; },
	changes: { init() { UI._changesInits++; } },
	_changesInits: 0
};

/* minimal document stub for copyText's execCommand fallback (the router's
 * http:// LuCI path); execCommand flips to true only in the copy scenario */
global.document = {
	execCommand: null,
	_selected: null,
	createElement(tag) {
		return { tag, value: '', style: {}, attrs: {},
			setAttribute(k, v) { this.attrs[k] = '' + v; },
			select() { global.document._selected = this; } };
	},
	body: {
		_children: [],
		appendChild(c) { this._children.push(c); },
		removeChild(c) { this._children = this._children.filter((x) => x !== c); }
	}
};

/* FileReader stub (#132): readAsText completes synchronously from the
 * file's __text payload - the same contract the browser's reader exposes
 * (result + onload/onerror) */
global.FileReader = class {
	readAsText(file) {
		if (file == null || file.__text == null) {
			if (this.onerror) this.onerror();
			return;
		}
		this.result = file.__text;
		if (this.onload) this.onload();
	}
};

/* poll stub: the real LuCI poll.add(fn, interval) + poll.remove(fn); the
 * interval is recorded so suites can assert the fast probe poll (#130)
 * registers at 2 s and removes itself when the job ends */
const poll = {
	_cbs: [],
	add(fn, interval) { poll._cbs.push(fn); poll._intervals.push([ fn, interval ]); },
	remove(fn) { LEDGER.pollRemoved++; poll._cbs = poll._cbs.filter((f) => f !== fn); poll._intervals = poll._intervals.filter((p) => p[0] !== fn); },
	_intervals: []
};
const Class = function() {}; Class.prototype = {};
Class.extend = function(p) { const F = function() {}; F.prototype = Object.assign(Object.create(this.prototype), p); F.extend = Class.extend; return F; };
const L = { Class };
const _ = (s) => s;
const view = { extend(o) { return o; } };

/* module-level suite state (suites reassign these; the load helpers pass
 * the CURRENT stubs into the Function wrapper, so a rebuilt core sees a
 * fresh server store) */
let SERVER = null;
let UCI = null;
let ad = null, v = null;

function loadCore() {
	const fn = new Function('rpc', 'uci', 'ui', 'poll', 'E', 'L', '_', CORE_SRC);
	const C = fn(RPC, UCI, UI, poll, E, L, _);
	if (typeof C !== 'function') throw new Error('core.js must yield a LuCI class');
	return new C();
}
function loadView(core) {
	const fn = new Function('view', 'poll', 'E', 'L', '_', 'ad', 'uci', 'ui', VIEW_SRC);
	return fn(view, poll, E, L, _, core, UCI, UI);
}

/* ---------- check harness ---------- */

let pass = 0, fail = 0;
function ok(name, cond, extra) {
	if (cond) { pass++; console.log('ok - ' + name); }
	else { fail++; console.log('NOT OK - ' + name + (extra !== undefined ? ' :: ' + JSON.stringify(extra) : '')); }
}

/* require-declaration lint (the v1.0.8-r5 live regression, impl(128) class):
 * the LuCI 26.x loader injects ONLY the deps declared in the file head -
 * the module factory is `(function(window, document, L<declared>) {...})`
 * (see luci.js require()). This harness passes ui/uci/view/etc. as plain
 * function parameters of loadView(), which MASKS a missing 'require X' -
 * the page then dies live with "ReferenceError: ui is not defined" (the
 * "+ New profile" header button added a bare ui.createHandlerFn to the
 * view without the head declaration). Any bare module identifier usage
 * must have the matching head declaration; the scan strips comments and
 * reads the same require-line grammar as the real loader. */
const LINT_MODULES = ['ui', 'uci', 'view', 'fs', 'rpc', 'form', 'poll', 'dom', 'firewall', 'network'];
function require_lint(name, src) {
	let out = '', i = 0, comment = 0;
	while (i < src.length) {
		const c = src[i], d = src[i + 1] || '';
		if (comment === 0 && c === '/' && d === '*') { comment = 2; i += 2; continue; }
		if (comment === 0 && c === '/' && d === '/') { comment = 1; i += 2; continue; }
		if (comment === 2 && c === '*' && d === '/') { comment = 0; out += ' '; i += 2; continue; }
		if (comment === 1 && c === '\n') { comment = 0; out += '\n'; i++; continue; }
		if (comment === 0) out += c;
		i++;
	}
	const declared = new Set();
	const re = /^[ \t]*'require\s+([A-Za-z0-9_.-]+)(?:[ \t]+as\s+([A-Za-z_][A-Za-z0-9_]*))?[ \t]*';?\s*$/gm;
	let m;
	while ((m = re.exec(out)) !== null)
		declared.add(m[2] || m[1].replace(/[^a-zA-Z0-9_]/g, '_'));
	const missing = LINT_MODULES.filter((mod) => {
		if (declared.has(mod)) return false;
		return new RegExp('(?<![\\w.$\'"`])' + mod + '\\s*\\.', 'g').test(out);
	});
	ok(`require-lint (${name}): bare module usages declared`, missing.length === 0,
		missing.map((mod) => `add 'require ${mod}' to the file head`).join('; '));
}
require_lint('core.js', CORE_SRC);
require_lint('view/wanguard/antidpi.js', VIEW_SRC);

function texts() { return flat(ad.state.bodyNode); }
function btn(label) { return findButton(ad.state.bodyNode, label); }
function btnN(label, idx) {
	return findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === label)[idx] || null;
}
/* substring match (the #128 advanced toggle carries an arrow prefix that
 * flips with the state) */
function btnSub(label) {
	return findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n).indexOf(label) >= 0)[0] || null;
}
function inputByPh(ph) {
	return findAll(ad.state.bodyNode, (n) => n.tag === 'input' && n.attrs.placeholder === ph)[0] || null;
}
function selects() { return findAll(ad.state.bodyNode, (n) => n.tag === 'select'); }
function checkboxes() { return findAll(ad.state.bodyNode, (n) => n.tag === 'input' && n.attrs.type === 'checkbox'); }
function textareas() { return findAll(ad.state.bodyNode, (n) => n.tag === 'textarea'); }
function chips() {
	return findAll(ad.state.bodyNode, (n) => n.attrs && typeof n.attrs.class === 'string' &&
		n.attrs.class.split(' ').some((c) => c === 'wg-ad-chip' || c.startsWith('wg-ad-chip-'))).map(flat).map((s) => s.trim());
}
function hchips() { /* the header chips row (state.chipsNode, outside bodyNode) */
	return findAll(ad.state.chipsNode, (n) => n.attrs && typeof n.attrs.class === 'string' &&
		n.attrs.class.split(' ').some((c) => c === 'wg-ad-chip' || c.startsWith('wg-ad-chip-'))).map(flat).map((s) => s.trim());
}
function uciGet(sid, opt) { return UCI.get('wanguard-antidpi', sid, opt); }

/* canned CLI documents shared by several suites */
const APPLY_OK_STEPS = JSON.stringify({ ok: true, partial: false, steps: { mark: 'ok', tunnel: 'skipped', nft: 'applied', whitelist: 'refreshed', engine: 'noop' } });
const BASE_CMDLINE = '/usr/bin/nfqws2\n--qnum=300\n--fwmark=0x40000000\n--user=daemon\n--lua-init=@/usr/share/wanguard-antidpi/lua/zapret-lib.lua.gz\n--lua-init=@/usr/share/wanguard-antidpi/lua/zapret-antidpi.lua.gz\n';

/* the #81 overview document template (overrides object) */
const STATUS = (o) => JSON.stringify(Object.assign({
	service: { enabled: true, pid: '20507', uptime_s: 3600 },
	engine: { pid: '20507', version: 'nfqws2 v1.0.6', profiles: 2,
		hostlists: [ '/usr/share/wanguard-antidpi/whitelist.hosts' ], running_argv: [ 'nfqws2' ] },
	nft: { table_present: true,
		counters: { tcp: { packets: 100, bytes: 6000 }, udp: { packets: 5, bytes: 500 } } },
	tunnel: { hosts: [ 'tunnel.example' ],
		entries: [ { ip: '198.51.100.10', source: 'pin', expires_h: null },
			{ ip: '203.0.113.7', source: 'resolved', expires_h: 5 } ],
		update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
	whitelist: { mode: 'whitelist', domains: [ 'rutracker.org' ],
		file: { exists: true, mtime: 1 } },
	mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true,
		running: true, api: '0.0.0.0:9090', config: '/etc/mihomo/config.yaml', config_missing: false },
	scope: { enabled: false, sources: [] },
	pending: { count: 0, sections: [] },
	events: [ 'line1' ],
	probe: { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null },
	strategy_warnings: [],
	degraded: {}
}, o));

const suiteFns = [];
function suite(name, fn) { suiteFns.push({ name, fn }); }

/* ==================== #80/#81: scaffold + Overview ==================== */

suite('#80/#81 overview: strategy, tunnel, validation, pending bar', async () => {
	const CMDLINE_OK = [
		'/usr/bin/nfqws2',
		'--filter-tcp=443', '--payload=tls_client_hello',
		'--lua-desync=multisplit:blob=fake:pos=2',
		'--new',
		'--filter-udp=443', '--payload=quic_initial',
		'--lua-desync=fake:blob=fakeq'
	].join('\n') + '\n';

	const CHECK_FAIL = JSON.stringify({ ok: false, checks: {
		config: { ok: true, detail: null },
		nft: { ok: true, present: true, detail: null },
		mark: { ok: true, value: '0x10000000', detail: null },
		engine: { ok: false, pid: null, detail: 'engine not running' },
		hostlist: { ok: true, needed: false, exists: false, detail: null }
	} });

	const APPLY_OK = JSON.stringify({ ok: true, partial: false,
		steps: { mark: 'ok', tunnel: 'ok', nft: 'applied', whitelist: 'refreshed', engine: 'noop' } });
	const APPLY_PARTIAL = JSON.stringify({ ok: true, partial: true,
		steps: { mark: 'ok', tunnel: 'kept-last-known', nft: 'applied', whitelist: 'refreshed', engine: 'noop' } });
	const APPLY_FAIL = JSON.stringify({ ok: false, partial: false,
		steps: { mark: 'failed', tunnel: 'ok', nft: 'failed', whitelist: 'refreshed', engine: 'noop' } });
	const APPLY_PREFLIGHT_FAIL = JSON.stringify({ ok: false, partial: true,
		steps: { mark: 'ok', tunnel: 'skipped', nft: 'applied', whitelist: 'refreshed', engine: 'preflight-failed' },
		preflight: { ok: false, detail: "desync function 'no_such_function' does not exist" } });

	SERVER = freshServer();
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, args) => {
		if (cmd !== '/usr/bin/wanguard-antidpi')
			return Promise.resolve({ code: 127, stdout: '', stderr: 'not found' });
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
	};
	RPC.routes['uci.revert'] = (conf) => {
		RPC._reverted = conf;
		return Promise.resolve({ code: 0 });
	};

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();   // first data tick (render() already did one pre-refresh)

	/* -- overview skeleton -- */
	ok('notice: only mihomo DIRECT eligible', texts().includes('Only mihomo DIRECT traffic is eligible'));
	ok('overview cards: strategy/tunnel/checks summary (#160)', ['Current strategy', 'Tunnel protection', 'Checks']
		.every((t) => texts().includes(t)));

	/* -- strategy card -- */
	ok('strategy: word chips rendered', texts().includes('--lua-desync=multisplit:blob=fake:pos=2'));
	ok('strategy: binary path dropped', !texts().includes('/usr/bin/nfqws2'));
	const stratCard = findAll(ad.state.bodyNode, (n) => n.tag === 'div' &&
		typeof n.attrs.class === 'string' && n.attrs.class.includes('wg-ad-panel') &&
		flat(n).includes('Current strategy'))[0];
	const profRows = findAll(stratCard, (n) => n.tag === 'tr' &&
		n.children.some((c) => c.tag === 'td'));
	ok('strategy: two profile blocks derived from --new', profRows.length === 2, profRows.length);
	ok('strategy: last block = Default (catch-all)',
		profRows.length === 2 && flat(profRows[1]).includes('Default (catch-all)'));
	ok('strategy: first block named Profile 1', flat(profRows[0]).includes('Profile 1'));
	ok('strategy: TCP badge on first block', flat(profRows[0]).includes('TCP'));
	ok('strategy: QUIC badge on second block', flat(profRows[1]).includes('QUIC'));
	const desyncCells = findAll(ad.state.bodyNode, (n) => n.tag === 'td' && flat(n) === '1');
	ok('strategy: desync counters rendered', desyncCells.length >= 2, desyncCells.length);
	ok('strategy: Open profiles affordance (#85)', texts().includes('Open profiles'));

	/* -- tunnel card -- */
	ok('tunnel: Protected badge (hosts + entries + cron)', findByClass(ad.state.bodyNode, 'wg-ad-chip-ok') != null &&
		texts().includes('Protected'));
	/* #160: hostnames + mode are the Tunnel tab's header, not the Overview's */
	ok('tunnel: compact on the Overview (no hostnames)', !texts().includes('tunnel.example'));
	ok('tunnel: refresh line with cron active', texts().includes('every 6 h') && texts().includes('cron active'));
	ok('tunnel: exclusions collapsed by default', !texts().includes('203.0.113.7'));
	const reviewBtn = findButton(ad.state.bodyNode, 'Review exclusions');
	ok('tunnel: Review exclusions button', reviewBtn != null);
	click(reviewBtn);
	ok('tunnel: exclusions panel opens', texts().includes('203.0.113.7') && texts().includes('198.51.100.10'));
	ok('tunnel: pin never expires', texts().includes('never'));
	ok('tunnel: resolved expires 5 h', texts().includes('5 h'));
	click(findButton(ad.state.bodyNode, 'Hide exclusions'));
	ok('tunnel: panel closes again', !texts().includes('203.0.113.7'));

	/* -- validation card -- */
	ok('validation: Not run yet before the first check', texts().includes('Not run yet'));
	ok('validation: Strategy effectiveness row (idle = Not tested)', texts().includes('Strategy effectiveness') &&
		texts().includes('Not tested - run a domain check'));
	ok('checks summary: the full table lives on Tests & Logs (#160)', !texts().includes('Tunnel exclusions') && texts().includes('Details in Tests & Logs'));
	const runBtn = findButton(ad.state.bodyNode, 'Run checks');
	ok('validation: Run checks button', runBtn != null);
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--check')
			return Promise.resolve({ code: 1, stdout: CHECK_FAIL, stderr: '' });  // rc 1 + the doc
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(runBtn);
	await tick();
	await tick();
	ok('validation: check doc stored', ad.state.checkDoc != null && ad.state.checkDoc.ok === false);
	ok('checks summary: failed count after the run (#160)', /\d check\(s\) failed/.test(texts()), texts());
	ok('validation: buttons re-enabled after run', ad.state.checkBusy === false);

	/* -- tick rebuild preserves interactive state -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('tick: check results survive the rebuild', /\d check\(s\) failed/.test(texts()));
	click(findButton(ad.state.bodyNode, 'Review exclusions'));
	await ad.refresh(); ad.update();
	ok('tick: exclusions panel stays open across ticks', texts().includes('203.0.113.7'));

	/* -- pending bar -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 2, sections: [ 'whitelist', 'engine' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('pending: bar visible when count > 0', texts().includes('Review configuration before applying'));
	ok('pending: sections listed', texts().includes('whitelist, engine'));
	const discardBtn = findButton(ad.state.bodyNode, 'Discard');
	const applyBtn = findButton(ad.state.bodyNode, 'Review & Apply');
	ok('pending: Discard + Review & Apply buttons', discardBtn != null && applyBtn != null);

	click(discardBtn);
	await tick();
	ok('pending: discard reverted OUR config only', RPC._reverted === 'wanguard-antidpi');
	ok('pending: discard re-queried the changes badge', UI._changesInits >= 1);

	/* -- review & apply: the commit-then-CLI-apply contract -- */
	let applyExecuted = null;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 2, sections: [ 'whitelist' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--json') {
			applyExecuted = args;
			return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		}
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	UCI._applyImpl = () => Promise.resolve(0);
	const baseBoxes = UI._boxes.filter((b) => flat(b).includes('Configuration applied')).length;
	click(applyBtn);
	ok('apply: busy during flight (poll skip guard)', ad.state.busy === true);
	await tick();
	await tick();
	ok('apply: uci.save + uci.apply(5) before the CLI', UCI._saves >= 1 &&
		UCI._applyCalls.includes(5), UCI._applyCalls);
	ok('apply: CLI apply --json executed', applyExecuted != null &&
		applyExecuted.join(' ') === 'apply --json');
	ok('apply: ok notification with steps', UI._notes.some((n) => n[0] === 'info' &&
		n[1].includes('Configuration applied') && n[1].includes('engine:noop')));
	ok('apply: single banner in the notification area (#97)',
		UI._boxes.filter((b) => flat(b).includes('Configuration applied')).length === baseBoxes + 1);

	/* -- apply PARTIAL and FAILED severities -- */
	UI._notes.length = 0;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 1, sections: [ 'whitelist' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--json')
			return Promise.resolve({ code: 2, stdout: APPLY_PARTIAL, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	const b2 = findButton(ad.state.bodyNode, 'Review & Apply');
	click(b2);
	await tick();
	await tick();
	ok('apply: PARTIAL notification is a warning', UI._notes.some((n) => n[0] === 'warning' &&
		n[1].includes('Apply PARTIAL') && n[1].includes('kept-last-known')));
	ok('apply: fresh banner replaced the previous one (no stacking, #97)',
		UI._boxes.filter((b) => flat(b).includes('Apply PARTIAL')).length === 1 &&
		UI._boxes.filter((b) => flat(b).includes('Configuration applied')).length === baseBoxes);

	UI._notes.length = 0;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 1, sections: [ 'whitelist' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--json')
			return Promise.resolve({ code: 1, stdout: APPLY_FAIL, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(findButton(ad.state.bodyNode, 'Review & Apply'));
	await tick();
	await tick();
	ok('apply: FAILED notification is an error', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('Apply FAILED')));

	/* #126: a preflight rejection carries the engine's own reason */
	UI._notes.length = 0;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 1, sections: [ 'profiles' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--json')
			return Promise.resolve({ code: 1, stdout: APPLY_PREFLIGHT_FAIL, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(findButton(ad.state.bodyNode, 'Review & Apply'));
	await tick();
	await tick();
	ok('apply: preflight rejection surfaces the engine reason', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('the engine rejected the strategy') &&
		n[1].includes("desync function 'no_such_function' does not exist")), UI._notes.map((n) => n[1]));

	UI._notes.length = 0;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--json')
			return Promise.resolve({ code: 1, stdout: 'Usage: ...', stderr: 'usage' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(findButton(ad.state.bodyNode, 'Review & Apply'));
	await tick();
	await tick();
	ok('apply: unparsable output = honest error', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('could not be parsed')));

	/* -- pending bar hidden at zero -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('pending: bar hidden when count == 0', !texts().includes('Review configuration before applying'));

	/* -- #97 no-op: stale bar click skips the empty pipeline -- */
	let pendingCount = 2;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: pendingCount, sections: [ 'whitelist' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	const staleBtn = findButton(ad.state.bodyNode, 'Review & Apply');
	ok('noop: bar visible before the race', staleBtn != null);
	pendingCount = 0;
	await ad.refresh();                 /* the truth (0) lands while the bar DOM is stale */
	const savesBeforeNoop = UCI._saves;
	UI._notes.length = 0;
	click(staleBtn);
	await tick();
	await tick();
	ok('noop: stale-bar click skipped the pipeline (no save, no banner)',
		UCI._saves === savesBeforeNoop && UI._notes.length === 0);
	ok('noop: bar hidden after the resync', !texts().includes('Review configuration before applying'));

	/* -- strategy degradation: config does not render -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 1, stdout: '/usr/bin/nfqws2\n', stderr: 'whitelist: invalid domain: @@\n' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('strategy: render failure = warn card with the reason',
		texts().includes('does not render') && texts().includes('invalid domain'));

	/* -- strategy degradation: no words = honest no-op line -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n', stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('strategy: empty words = no-op line', texts().includes('no-op mode'));

	/* -- tunnel degradation variants -- */
	const tun = (hosts, entries, cron) => STATUS({ tunnel: {
		hosts: hosts, entries: entries, update_interval_h: 6, expire_hours: 24, cron: cron } });
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: tun([], [], { ok: true, lines: 0 }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('tunnel: no hosts = Not configured', texts().includes('Not configured'));

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: tun([ 't.example' ], [], { ok: false, lines: 0 }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	ok('tunnel: hosts but no entries = Unprotected', texts().includes('Unprotected'));
	ok('tunnel: cron missing surfaced', texts().includes('cron MISSING'));

	/* -- check rpc failure keeps the page alive -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		if (args[0] === 'apply' && args[1] === '--check')
			return Promise.resolve({ code: 127, stdout: '', stderr: 'old CLI: unknown flag --json' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(findButton(ad.state.bodyNode, 'Run checks'));
	await tick();
	ok('validation: old CLI check = honest error line', texts().includes('unknown flag') || texts().includes('failed'));

	/* -- check rpc dead (reject path) -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'apply') return Promise.reject(new Error('rpc dead'));
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	click(findButton(ad.state.bodyNode, 'Run checks'));
	await tick();
	ok('validation: dead rpc = honest error, page alive', texts().includes('could not be executed') &&
		ad.state.checkBusy === false);

	/* -- discard failure path -- */
	UI._notes.length = 0;
	RPC.routes['uci.revert'] = () => Promise.reject({ message: 'permission denied' });
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0,
			stdout: STATUS({ pending: { count: 1, sections: [ 'whitelist' ] } }), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	await ad.refresh(); ad.update();
	click(findButton(ad.state.bodyNode, 'Discard'));
	await tick();
	ok('pending: discard failure = error notification', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('Discarding the staged changes failed')));
	ok('pending: busy cleared after discard failure', ad.state.busy === false);

	/* -- uci.apply rejects: rollback path -- */
	UI._notes.length = 0;
	RPC.routes['uci.revert'] = () => Promise.resolve({});
	UCI._applyImpl = () => Promise.reject(new Error('rollback deadline'));
	click(findButton(ad.state.bodyNode, 'Review & Apply'));
	await tick();
	await tick();
	ok('apply: commit failure = error notification (rollback)', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('Applying the configuration failed')));
	ok('apply: failure banner replaced the stale apply banner (#97)',
		UI._boxes.filter((b) => flat(b).includes('could not be parsed')).length === 0 &&
		UI._boxes.filter((b) => flat(b).includes('Applying the configuration failed')).length === 1);
	ok('apply: busy cleared after commit failure', ad.state.busy === false);

	/* -- poll guard: busy tick skipped -- */
	let polled = 0;
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') { polled++; return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' }); }
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	ad.state.busy = true;
	await poll._cbs[0]();
	ok('poll: busy tick skips refresh entirely', polled === 0);
	ad.state.busy = false;
	await poll._cbs[0]();
	ok('poll: free tick refreshes', polled === 1);
});

/* ==================== #82: Domain lists ==================== */

suite('#82 domains: validation, staging lifecycle, mode flip, guards', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') {
			const staged = Object.keys(SERVER.staged['wanguard-antidpi'] || {}).length +
				Object.keys(SERVER.stagedDelete['wanguard-antidpi'] || {}).length;
			return Promise.resolve({ code: 0, stdout: STATUS_PENDING(staged, []), stderr: '' });
		}
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n', stderr: '' });
		if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
	};

	const STATUS_PENDING = (n, secs) => JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 1, hostlists: [], running_argv: null },
		nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
		whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
		pending: { count: n, sections: secs || [] },
		events: [], degraded: {}
	});

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* -- tab renders lists from UCI -- */
	ad.switchTab('domains');
	await tick(); await tick();
	ok('mode card: blanket active by default', texts().includes('Blanket mode'));
	ok('catch-all panel: label + badge (#169, was Legacy list)', texts().includes('Catch-all domains') && !texts().includes('Legacy list'));
	ok('named list panel: label from option name', texts().includes('Video domains'));
	ok('named list: count badge', texts().includes('2 domain(s)'));
	ok('policies column: em dash (no policies yet)', texts().includes('Used by policies') && texts().includes('—'));
	ok('apply block: no unsaved edits hint', texts().includes('No unsaved edits.'));
	ok('apply button disabled when clean', (findButton(ad.state.bodyNode, 'Apply changes') || {}).attrs !== undefined);

	/* -- invalid domains never stage (the criterion) -- */
	const domRows = () => findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domrow').length;
	const rowsBefore = domRows();
	type(findInput(ad.state.bodyNode), '*.wild.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('wildcard rejected inline', texts().includes('Not a valid DNS hostname'));
	ok('wildcard not staged (row count unchanged)', domRows() === rowsBefore, domRows());
	type(findInput(ad.state.bodyNode), 'singlelabel');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('single label rejected', texts().includes('Not a valid DNS hostname'));
	type(findInput(ad.state.bodyNode), 'two labels');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('space rejected', texts().includes('Not a valid DNS hostname'));
	type(findInput(ad.state.bodyNode), 'a,b.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('comma rejected', texts().includes('Not a valid DNS hostname'));
	type(findInput(ad.state.bodyNode), 'alpha.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('duplicate rejected with the domain named', texts().includes('is already in this list'));
	ok('server still untouched by invalid input', Object.keys(SERVER.staged).length === 0 &&
		SERVER.committed['wanguard-antidpi'].whitelist.domains.length === 2);

	/* -- valid add stages client-side -- */
	type(findInput(ad.state.bodyNode), 'gamma.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	ok('valid add staged: row appears', domRows() === rowsBefore + 1, domRows());
	/* #144: blanket mode does not read the lists - the CLI decision is noop */
	ok('dirty: unsaved hint gone, blanket = no engine action', !texts().includes('No unsaved edits.') &&
		texts().includes('No engine action'));
	ok('client staged only (server staged empty)', Object.keys(SERVER.staged).length === 0);
	ok('input cleared after add', (findInput(ad.state.bodyNode) || {}).value === '');

	/* -- input text survives a re-render -- */
	type(findInput(ad.state.bodyNode), 'partial-typing');
	click(findButton(ad.state.bodyNode, 'Blanket'));
	await tick();
	ok('input text survives the re-render', (findInput(ad.state.bodyNode) || {}).value === 'partial-typing');

	/* -- mode change staging + restart badge -- */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Whitelist')[0]);
	await tick();
	ok('whitelist mode staged (active style moved)',
		findByClass(ad.state.bodyNode, 'wg-ad-modebtn-active') != null &&
		flat(findByClass(ad.state.bodyNode, 'wg-ad-modebtn-active')) === 'Whitelist');
	ok('mode-flip chip: requires engine restart', texts().includes('Mode change staged - requires engine restart'));
	ok('apply badge: restart (mode wins over lists)', texts().includes('Requires engine restart'));

	/* -- apply happy path: stage -> save -> apply(5) commit -> CLI apply -- */
	type(findInput(ad.state.bodyNode), 'partial-typing-clear'); // overwrite the input, unused
	UI._notes.length = 0;
	const applyBtn = findButton(ad.state.bodyNode, 'Apply changes');
	ok('apply button enabled when dirty', applyBtn != null);
	click(applyBtn);
	await tick(); await tick(); await tick();
	ok('uci.save flushed staging to the server', UCI.state.changes['wanguard-antidpi'] === undefined ||
		Object.keys(UCI.state.changes).length === 0);
	ok('uci.apply committed (server applies++)', SERVER.applies === 1, SERVER.applies);
	ok('notification: configuration applied', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Configuration applied')));
	const committed = SERVER.committed['wanguard-antidpi'];
	ok('gamma committed', (committed.whitelist.domains || []).includes('gamma.example'));
	ok('enabled committed to 1', committed.whitelist.enabled === '1');
	ok('editor reset after apply (No unsaved edits)', texts().includes('No unsaved edits.'));
	ok('mode card shows committed whitelist mode', texts().includes('Whitelist mode'));

	/* -- list delete: two-step arm -> confirm -- */
	const delBtn0 = findButton(ad.state.bodyNode, 'Delete list');
	ok('delete list button present on named lists', delBtn0 != null);
	click(delBtn0);
	await tick();
	ok('delete arms to Confirm delete', findButton(ad.state.bodyNode, 'Confirm delete') != null);
	click(findButton(ad.state.bodyNode, 'Confirm delete'));
	await tick();
	ok('delete staged: list panel gone', !texts().includes('Video domains'));
	click(findButton(ad.state.bodyNode, 'Apply changes'));
	await tick(); await tick(); await tick();
	ok('list delete committed', SERVER.committed['wanguard-antidpi'].list_media === undefined);

	/* -- create list: named section staged with the slug id -- */
	const inputs = findAll(ad.state.bodyNode, (n) => n.tag === 'input');
	ok('four inputs on the tab (legacy add + new-list name + network + threshold)', inputs.length === 4, inputs.length);
	type(inputs[1], 'Video domains');
	click(findButton(ad.state.bodyNode, 'Create list'));
	await tick();
	const vdPanels = findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-panel' &&
		flat(n).includes('Video domains') && !flat(n).includes('Catch-all domains')).length;
	ok('new list panel appears with the label', vdPanels >= 1, vdPanels);
	ok('slug section id staged (list_video_domains)', UCI.get('wanguard-antidpi', 'list_video_domains') != null,
		Object.keys(UCI.state.creates['wanguard-antidpi'] || {}));
	click(findButton(ad.state.bodyNode, 'Apply changes'));
	await tick(); await tick(); await tick();
	ok('named section committed', SERVER.committed['wanguard-antidpi'].list_video_domains != null);
	ok('label committed', SERVER.committed['wanguard-antidpi'].list_video_domains.name === 'Video domains');

	/* -- discard edits: staged dropped, committed untouched -- */
	type(findInput(ad.state.bodyNode), 'temp.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	click(findButton(ad.state.bodyNode, 'Discard edits'));
	await tick(); await tick();
	ok('discard drops the staged edit', !texts().includes('temp.example'));
	ok('discard leaves committed intact', (SERVER.committed['wanguard-antidpi'].whitelist.domains || []).join(',') === 'alpha.example,beta.example,gamma.example');

	/* -- whitelist+empty guard blocks apply -- */
	/* remove every domain via staging; re-find the button after each click
	 * (every staged change rebuilds the tab - the old nodes go stale) */
	for (;;) {
		const rm = findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domremove')[0];
		if (!rm) break;
		click(rm);
		await tick();
	}
	ok('all rows removed (merged set empty)', findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domrow').length === 0);
	click(findButton(ad.state.bodyNode, 'Whitelist'));
	await tick();
	ok('inline render-fail warning shown', texts().includes('Whitelist mode with no domains fails at render time'));
	UI._notes.length = 0;
	click(findButton(ad.state.bodyNode, 'Apply changes'));
	await tick(); await tick();
	ok('apply blocked with the guard notification', UI._notes.some((n) => n[0] === 'error' &&
		n[1].includes('Whitelist mode needs at least one domain')));
	ok('nothing was staged to the server by the blocked apply', SERVER.applies === 3, SERVER.applies);

	/* -- soft whitelist section: create-from-missing path -- */
	/* fresh server without a whitelist section */
	SERVER = freshServer();
	delete SERVER.committed['wanguard-antidpi'].whitelist;
	UCI = makeUci(SERVER);
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS_PENDING(0, []), stderr: '' });
		if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n', stderr: '' });
		if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	/* rebuild the core against the new stubs */
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	ad.switchTab('domains');
	await tick(); await tick();
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Whitelist')[0]);
	await tick();
	type(findInput(ad.state.bodyNode), 'solo.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	click(findButton(ad.state.bodyNode, 'Apply changes'));
	await tick(); await tick(); await tick();
	const c2 = SERVER.committed['wanguard-antidpi'];
	ok('missing whitelist section created as a named section', c2.whitelist != null &&
		c2.whitelist['.type'] === 'whitelist', c2.whitelist);
	ok('solo domain landed through the created section', (c2.whitelist.domains || []).includes('solo.example'));

	/* -- uci load failure = honest warn card -- */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	ad.switchTab('domains');
	await tick(); await tick();
	ok('uci load failure renders the warn card', texts().includes('The configuration could not be read'));
	ok('busy flags stay clean after the failure', ad.state.busy === false);

	/* -- poll tick never rebuilds the domains tab -- */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = null;
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	ad.switchTab('domains');
	await tick(); await tick();
	type(findInput(ad.state.bodyNode), 'wip.example');
	click(findButton(ad.state.bodyNode, 'Add domain'));
	await tick();
	const beforeTick = ad.state.bodyNode.firstChild;
	await ad.refresh(); ad.update();
	ok('poll tick leaves the domains DOM untouched', ad.state.bodyNode.firstChild === beforeTick);
	ok('staged edits survive the tick', texts().includes('wip.example') && ad.state.domains.dirty === true);
});

/* ==================== #144: Domain lists - file sources, networks, engine badge ==================== */

suite('#144 domains: file sources panel, network whitelist, reject threshold, reload-vs-restart badge', async () => {
	let SOURCES = [
		{ name: 'bulk.list', mtime: 1766700000, lines: 120, accepted: 100, rejected: 5, duplicates: 15,
			state: 'ok', reason: null, samples: [] },
		{ name: 'cdn.nets', mtime: 1766700100, lines: 10, accepted: 2, rejected: 8, duplicates: 0,
			state: 'rejected', reason: 'rejected share 80% > max_reject_pct 50', samples: [ '10.0.0.01', 'bad/33', 'x' ] }
	];
	let PEND = { count: 0, sections: [] };
	const status = () => JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 1, hostlists: [], running_argv: null },
		nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
		whitelist: Object.assign({ mode: 'whitelist', domains: [ 'alpha.example' ], file: { exists: true, mtime: 1 } },
			SOURCES === undefined ? {} : { sources: SOURCES }),
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
		pending: PEND,
		events: [], degraded: {}
	});
	const boot = async (srv) => {
		SERVER = srv;
		UCI = makeUci(SERVER);
		RPC.routes['file.exec'] = (cmd, args) => {
			if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: status(), stderr: '' });
			if (args[0] === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n', stderr: '' });
			if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
			return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
		};
		ad = loadCore();
		v = loadView(ad);
		await v.load();
		v.render();
		await ad.refresh(); ad.update();
		ad.switchTab('domains');
		await tick(); await tick();
	};
	const wlOn = () => { const s = freshServer(); s.committed['wanguard-antidpi'].whitelist.enabled = '1'; return s; };
	const netRows = () => findAll(ad.state.bodyNode, (n) => n.attrs && /wg-ad-netrow/.test(n.attrs.class || '')).length;
	const addNet = async (txt) => { type(inputByPh('203.0.113.0/24'), txt); click(btn('Add network')); await tick(); };
	const applyAll = async () => { click(btn('Apply changes')); await tick(); await tick(); await tick(); };

	/* -- file sources panel: ok + rejected rows, reason and samples -- */
	await boot(wlOn());
	ok('file sources panel rendered', texts().includes('File sources'));
	ok('ok source row: name + counters', texts().includes('bulk.list') && texts().includes('100') && texts().includes('15'));
	ok('kind by suffix: domains / networks', texts().includes('domains') && texts().includes('networks'));
	ok('rejected source: state chip', findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-src-rejected').length === 1);
	ok('rejected source: reason inline', texts().includes('Not used: rejected share 80% > max_reject_pct 50'));
	ok('rejected source: samples inline', texts().includes('Rejected e.g.: 10.0.0.01 | bad/33 | x'));
	ok('file panel is read-only (no editor/textarea, no inputs inside it)', textareas().length === 0 &&
		findAll(findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-panel' &&
			flat(n).startsWith('File sources'))[0], (n) => n.tag === 'input').length === 0);
	ok('threshold default shown', texts().includes('50% (default)'));

	/* -- strict IPv4/CIDR validation (the CLI valid_addr_entry mirror) -- */
	for (const bad of [ '10.0.0.01', '1.2.3.4/33', '1.2.3', '256.1.1.1', '1.2.3.4/', '1.2.3.4/a', ' ', 'host.example', '1.2.3.4.5' ]) {
		await addNet(bad);
		ok('network rejected: "' + bad + '"', netRows() === 0 && ad.state.domains.dirty === false &&
			findByClass(ad.state.bodyNode, 'wg-ad-error') != null);
	}
	ok('nothing staged by invalid networks', uciGet('whitelist', 'networks') == null);

	/* -- first network = restart (the --ipset binding appears) -- */
	await addNet('203.0.113.0/24');
	ok('valid network staged', netRows() === 1 && JSON.stringify(uciGet('whitelist', 'networks')) === '["203.0.113.0/24"]');
	ok('first network: restart badge', texts().includes('Requires engine restart') && texts().includes('rebinds --ipset'));
	await addNet('203.0.113.0/24');
	ok('duplicate network rejected', texts().includes('is already in the network whitelist') && netRows() === 1);
	await applyAll();
	ok('network committed', JSON.stringify(SERVER.committed['wanguard-antidpi'].whitelist.networks) === '["203.0.113.0/24"]');
	ok('editor reset after apply', texts().includes('No unsaved edits.'));

	/* -- second network / removal keeping one = reload -- */
	await addNet('198.51.100.7');
	ok('second network: reload badge', texts().includes('Applies via reload - live connections stay up') &&
		!texts().includes('Requires engine restart'));
	click(findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.title === 'Remove network')[0]);
	await tick();
	ok('remove one of two: still reload', netRows() === 1 && texts().includes('Applies via reload'));
	await applyAll();

	/* -- last network goes = restart -- */
	click(findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.title === 'Remove network')[0]);
	await tick();
	ok('last network removed: restart badge', netRows() === 0 && texts().includes('Requires engine restart'));
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard keeps the committed network', netRows() === 1);

	/* -- domain content edit in whitelist mode = reload -- */
	type(findInput(ad.state.bodyNode), 'gamma.example');
	click(btn('Add domain'));
	await tick();
	ok('domain add in whitelist mode: reload badge', texts().includes('Applies via reload'));
	click(btn('Discard edits'));
	await tick(); await tick();

	/* -- mode flip = restart (wins over content) -- */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Blanket')[0]);
	await tick();
	ok('mode flip: restart badge', texts().includes('Requires engine restart') && texts().includes('Whitelist mode flipped'));
	click(btn('Discard edits'));
	await tick(); await tick();

	/* -- reject threshold: 0..100 digits, staged + committed -- */
	for (const bad of [ '101', 'abc', '-1', '5.5' ]) {
		type(inputByPh('0..100, empty = 50'), bad);
		click(btn('Set threshold'));
		await tick();
		ok('threshold rejected: "' + bad + '"', texts().includes('whole number 0..100') && uciGet('whitelist', 'max_reject_pct') == null);
	}
	type(inputByPh('0..100, empty = 50'), '30');
	click(btn('Set threshold'));
	await tick();
	ok('threshold staged', uciGet('whitelist', 'max_reject_pct') === '30' && texts().includes('30%'));
	ok('threshold in whitelist mode: reload badge', texts().includes('Applies via reload'));
	await applyAll();
	ok('threshold committed', SERVER.committed['wanguard-antidpi'].whitelist.max_reject_pct === '30');
	click(btn('Set threshold')); /* untouched input = keeps the value */
	await tick();
	ok('untouched Set keeps the value', uciGet('whitelist', 'max_reject_pct') === '30');

	/* -- blanket mode: network edit = no engine action -- */
	await boot(freshServer());
	await addNet('192.0.2.1');
	ok('blanket mode network add: no engine action', texts().includes('No engine action') &&
		!texts().includes('Requires engine restart'));

	/* -- accepted *.nets file already binds --ipset: first UCI network = reload -- */
	SOURCES = [ { name: 'ok.nets', mtime: 1, lines: 2, accepted: 2, rejected: 0, duplicates: 0, state: 'ok', reason: null, samples: [] } ];
	await boot(wlOn());
	await addNet('192.0.2.0/24');
	ok('ipset already bound by a file: reload, not restart', texts().includes('Applies via reload') &&
		!texts().includes('Requires engine restart'));

	/* -- empty / old CLI file sources -- */
	SOURCES = [];
	await boot(wlOn());
	ok('no file sources: hint', texts().includes('No file sources.'));
	SOURCES = undefined;
	await boot(wlOn());
	ok('old CLI without sources: update hint', texts().includes('does not report file sources'));

	/* -- pending bar: router-staged whitelist deltas = decided at apply -- */
	SOURCES = [];
	PEND = { count: 1, sections: [ 'whitelist' ] };
	await boot(wlOn());
	ad.switchTab('overview');
	await ad.refresh(); ad.update();
	await tick();
	ok('pending bar: whitelist deltas chip', texts().includes('Reload or restart - decided at apply'));
	PEND = { count: 1, sections: [ 'engine' ] };
	await ad.refresh(); ad.update();
	ad.switchTab('domains'); ad.switchTab('overview');
	await tick();
	ok('pending bar: no whitelist chip for other sections', !texts().includes('decided at apply'));
	PEND = { count: 0, sections: [] };
});

/* ==================== #103: Sources tab (forward-source scope) ==================== */

suite('#103 sources: scope chip, honest notice, validation, staging lifecycle, table-only badge', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	/* one committed rendered group (the #102 seed contract) */
	SERVER.committed['wanguard-antidpi'].lan_main = { '.type': 'source', name: 'Main LAN',
		enabled: '1', networks: [ '192.168.1.0/24' ] };

	/* the status doc mirrors the COMMITTED truth (the CLI scope surface):
	 * lan_main is enabled with networks -> mark 0x01000000 + live counters */
	const statusWith = (scopeSources) => JSON.stringify(Object.assign(JSON.parse(STATUS({})), {
		scope: { enabled: scopeSources.length > 0, sources: scopeSources }
	}));
	const lanMark = (id, mark) => ({ id: id, name: id, enabled: true,
		networks: [ '192.168.1.0/24' ], mark: mark,
		counters: { tcp: { packets: 0, bytes: 0 }, udp: { packets: 0, bytes: 0 } } });

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status')
			return Promise.resolve({ code: 0, stdout: statusWith([ lanMark('lan_main', '0x01000000') ]), stderr: '' });
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n', stderr: '' });
		if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
	};

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* -- A. scope chip + the honest overview notice -- */
	ok('chip: scope counts the rendered source group', hchips().some((c) =>
		c.includes('Covers mihomo direct traffic + 1 device group(s)')), hchips());
	ok('overview notice names the source group count', texts().includes(
		'Desync scope: mihomo DIRECT + 1 LAN source group(s)'), texts());

	/* -- B. the tab renders from UCI + the committed status marks -- */
	ad.switchTab('sources');
	await tick(); await tick();
	ok('tab bar carries the Sources entry', findAll(ad.state.tabsNode,
		(n) => n.tag === 'button' && flat(n) === 'Sources').length === 1);
	ok('seven tabs total', ad.state.tabsNode.children.length === 7, ad.state.tabsNode.children.length);
	ok('panel: label from option name', texts().includes('Main LAN'));
	ok('panel: network row', texts().includes('192.168.1.0/24'));
	ok('panel: read-only auto mark from the status', texts().includes('Group mark 0x01000000'));
	ok('panel: live counters row', texts().includes('0 tcp / 0 udp packet(s)'), texts());
	ok('honest badge: table re-render, engine NOT restarted',
		texts().includes('Applies as a table re-render - the engine is NOT restarted, live connections stay up'));
	ok('honest badge: global-strategy hint + the #104 binding path',
		texts().includes('desynchronized with the GLOBAL strategy') &&
		texts().includes('Bind one via the Policies tab device group select'));
	ok('honest badge: blanket guard hint', texts().includes('0.0.0.0/0 is rejected by design'));
	ok('apply block: no unsaved edits hint', texts().includes('No unsaved edits.'));
	ok('apply button disabled when clean', btn('Apply changes') != null &&
		btn('Apply changes').attrs.disabled === '');

	/* -- C. inline validation: invalid input never stages -- */
	const netInputs = () => findAll(ad.state.bodyNode,
		(n) => n.tag === 'input' && n.attrs.placeholder === '192.168.1.0/24');
	const stagedEmpty = () => Object.keys(SERVER.staged).length === 0 &&
		SERVER.committed['wanguard-antidpi'].lan_main.networks.length === 1;
	const addNet = (text) => { type(netInputs()[0], text); click(btn('Add network')); return tick(); };

	await addNet('300.1.2.3/24');
	ok('bad octet rejected inline', texts().includes('Not a canonical IPv4 address or CIDR'), texts());
	ok('bad octet not staged', stagedEmpty());
	await addNet('192.168.1.001/24');
	ok('leading zeros rejected (the render canonicality mirror)', texts().includes('Not a canonical IPv4 address or CIDR'));
	await addNet('192.168.1.0/33');
	ok('bad mask rejected', texts().includes('Not a canonical IPv4 address or CIDR'));
	await addNet('0.0.0.0/0');
	ok('blanket source rejected with the named message', texts().includes(
		'0.0.0.0/0 is rejected by design - a blanket source would desync every LAN service'), texts());
	ok('blanket not staged', stagedEmpty());
	await addNet('192.168.1.0/24');
	ok('in-group duplicate rejected', texts().includes('is already in this group'));

	/* -- D. create a second group, cross-claim guard -- */
	type(inputByPh('Group name (e.g. Main LAN)'), 'Second LAN');
	click(btn('Create group'));
	await tick();
	ok('new group panel appears (client-staged)', texts().includes('Second LAN'));
	ok('new group: mark honestly deferred', texts().includes('Mark after apply'));
	ok('client staged only (server store untouched)', Object.keys(SERVER.staged).length === 0);
	type(netInputs()[1], '192.168.1.0/24');
	click(btnN('Add network', 1));
	await tick();
	ok('cross-section duplicate rejected with the claiming group named',
		texts().includes('already claimed by source "lan_main"'), texts());

	/* -- E. valid add stages client-side -- */
	type(netInputs()[1], '10.0.0.5/32');
	click(btnN('Add network', 1));
	await tick();
	ok('valid /32 staged: row appears in the second panel', texts().includes('10.0.0.5/32'));
	ok('dirty: apply enabled + badge', btn('Apply changes') != null &&
		btn('Apply changes').attrs.disabled == null &&
		texts().includes('Applies as a table re-render - the engine is NOT restarted, live connections stay up'));
	ok('single IP input cleared after add', (netInputs()[1] || {}).value === '');

	/* -- F. shared apply pipeline commits (two staged sections at once) -- */
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('uci.apply committed', SERVER.applies === 1, SERVER.applies);
	ok('notification: configuration applied', UI._notes.some((n) => n[0] === 'info' &&
		n[1].includes('Configuration applied')));
	const committed = SERVER.committed['wanguard-antidpi'];
	ok('second group committed with its network', committed.second_lan != null &&
		(committed.second_lan.networks || []).includes('10.0.0.5/32'), committed.second_lan);
	ok('second group type + enabled committed', committed.second_lan['.type'] === 'source' &&
		committed.second_lan.enabled === '1');
	ok('editor reset after apply', texts().includes('No unsaved edits.'));

	/* -- G. enable/disable staging (client-side) -- */
	click(btnN('Disable', 0));
	await tick();
	ok('disable stages client-side (chip flips)', texts().includes('Disabled') &&
		Object.keys(SERVER.staged).length === 0);
	ok('enable button present for the disabled group', btnN('Enable', 0) != null);
	click(btnN('Enable', 0));
	await tick();
	ok('re-enable stages back', texts().includes('Enabled'));

	/* -- H. fresh staged edit + discard restores the committed truth -- */
	type(netInputs()[0], '172.16.0.0/24');
	click(btn('Add network'));
	await tick();
	ok('fresh edit staged (dirty)', texts().includes('172.16.0.0/24') && ad.state.sources.dirty === true);
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard: staged add gone', !texts().includes('172.16.0.0/24'));
	ok('discard: no unsaved edits', texts().includes('No unsaved edits.') && ad.state.sources.dirty === false);

	/* -- I. delete: two-step armed, committed through the shared pipeline -- */
	click(btnN('Delete group', 1));
	await tick();
	ok('delete arms to Confirm delete', btnN('Confirm delete', 0) != null);
	click(btnN('Confirm delete', 0));
	await tick();
	ok('confirm: panel gone client-side, delete staged', !texts().includes('Second LAN') &&
		ad.state.sources.dirty === true);
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('delete committed through the shared pipeline', SERVER.committed['wanguard-antidpi'].second_lan == null);

	/* -- J. poll tick never rebuilds the sources tab -- */
	type(netInputs()[0], '192.168.5.0/24');
	const beforeTick = ad.state.bodyNode.firstChild;
	await ad.refresh(); ad.update();
	ok('poll tick leaves the sources DOM untouched', ad.state.bodyNode.firstChild === beforeTick);
	ok('typed text survives the tick (not yet staged)', (netInputs()[0] || {}).value === '192.168.5.0/24');

	/* -- K. scope-less status keeps the classic chip + notice -- */
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status')
			return Promise.resolve({ code: 0, stdout: statusWith([]), stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	ad.switchTab('overview');
	await ad.refresh(); ad.update();
	ok('chip: plain scope without rendered groups', hchips().some((c) =>
		c.trim() === 'Covers mihomo direct traffic'), hchips());
	ok('overview notice back to the mihomo-only line', texts().includes(
		'Only mihomo DIRECT traffic is eligible'), texts());

	/* -- L. uci load failure = honest warn card -- */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	ad.switchTab('sources');
	await tick(); await tick();
	ok('uci load failure renders the warn card', texts().includes('The configuration could not be read'));
});

suite('#105 sources: router-local toggle (engine.local_output), off by default, table-only', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS({}), stderr: '' });
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n', stderr: '' });
		if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
	};
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('sources');
	await tick(); await tick();

	/* A. absent option = off (the load_config contract) */
	ok('card renders', texts().includes('Router\'s own traffic'), texts());
	ok('off chip by default', texts().includes('Router-local traffic is not processed'));
	ok('explanation: 443 only, mihomo not twice, DNS untouched',
		texts().includes('Covers connections the router opens itself on port 443') &&
		texts().includes('so nothing is processed twice') &&
		texts().includes('DNS, DNS-over-TLS and the WAN health checks are not touched'));
	ok('enable button', btn('Process router traffic') != null);
	ok('clean: apply disabled', btn('Apply changes').attrs.disabled === '');

	/* B. flip stages client-side, table-only badge, no restart */
	click(btn('Process router traffic'));
	await tick();
	ok('staged 1', uciGet('engine', 'local_output') === '1', uciGet('engine', 'local_output'));
	ok('server store untouched', Object.keys(SERVER.staged).length === 0);
	ok('on chip', texts().includes('Router-local traffic is desynchronized'));
	ok('dirty: apply enabled', btn('Apply changes').attrs.disabled == null);
	ok('table-only badge in the apply block',
		texts().includes('Applies as a table re-render - the engine is NOT restarted, live connections stay up'));

	/* C. shared apply commits */
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('apply committed', SERVER.applies === 1, SERVER.applies);
	ok('committed local_output = 1', SERVER.committed['wanguard-antidpi'].engine.local_output === '1');
	ok('editor clean after apply', texts().includes('No unsaved edits.'));
	ok('button flips to stop', btn('Stop processing router traffic') != null);

	/* D. reversible: off + discard restores the committed truth */
	click(btn('Stop processing router traffic'));
	await tick();
	ok('staged 0', uciGet('engine', 'local_output') === '0');
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard restores committed ON', texts().includes('Router-local traffic is desynchronized'));

	/* E. missing engine section degrades honestly */
	SERVER = freshServer();
	delete SERVER.committed['wanguard-antidpi'].engine;
	UCI = makeUci(SERVER);
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	ad.switchTab('sources');
	await tick(); await tick();
	ok('no engine section: warn, no toggle', btn('Process router traffic') == null &&
		texts().includes('The engine section is missing from the configuration - the toggle needs it.'));
});
suite('UX: status headline, plain chips, argv disclosure, no duplicate save path', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	let doc = JSON.parse(STATUS({}));
	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: JSON.stringify(doc), stderr: '' });
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n--lua-desync=multisplit\n', stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	const root = v.render();
	await ad.refresh(); ad.update();
	const head = () => flat(ad.state.chipsNode);
	ok('healthy: headline says working', head().includes('Anti-DPI is working.'), head());
	ok('view drops the LuCI footer', v.handleSaveApply === null && v.handleSave === null && v.handleReset === null);
	ok('no dead Service settings button', findAll(root, (n) => n.tag === 'button' && flat(n) === 'Service settings').length === 0);
	ok('argv behind a disclosure', findAll(ad.state.bodyNode, (n) => n.tag === 'summary' &&
		flat(n).startsWith('Engine command line')).length === 1, texts());

	doc.pending = { count: 2 };
	await ad.refresh(); ad.update();
	ok('pending: next step names unapplied changes', head().includes('2 change(s) are saved but not applied yet.'), head());
	doc.pending = { count: 0 };

	doc.mihomo = Object.assign({}, doc.mihomo, { state: 'absent' });
	await ad.refresh(); ad.update();
	ok('no mihomo link: says it gets no traffic + next step',
		head().includes('gets no traffic') && head().includes('Sources tab'), head());
	ok('plain chip: not linked to mihomo', hchips().includes('Not linked to mihomo'), hchips());

	doc.nft = Object.assign({}, doc.nft, { table_present: false, counters: null });
	await ad.refresh(); ad.update();
	ok('no table: rules not loaded + apply', head().includes('its traffic rules are not loaded') &&
		head().includes('Apply the configuration'), head());
	ok('plain chip: traffic rules not loaded', hchips().includes('Traffic rules not loaded'), hchips());

	doc.engine = Object.assign({}, doc.engine, { pid: null });
	await ad.refresh(); ad.update();
	ok('stopped engine wins the headline', head().includes('the engine is stopped'), head());
});
suite('#103 sources: budget guard on the 16th rendered group', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	/* 15 rendered groups (the #102 mark nibble is full) + one disabled */
	for (let i = 0; i < 15; i++)
		SERVER.committed['wanguard-antidpi']['pad' + i] = { '.type': 'source', name: 'Pad ' + i,
			enabled: '1', networks: [ '10.' + i + '.0.0/24' ] };
	SERVER.committed['wanguard-antidpi'].lan_off = { '.type': 'source', name: 'Off group',
		enabled: '0', networks: [ '10.99.0.0/24' ] };

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') {
			const sources = [];
			for (let i = 0; i < 15; i++)
				sources.push({ id: 'pad' + i, name: 'Pad ' + i, enabled: true,
					networks: [ '10.' + i + '.0.0/24' ], mark: '0x' + ((i + 1) * 0x01000000).toString(16).padStart(8, '0'),
					counters: { tcp: null, udp: null } });
			return Promise.resolve({ code: 0,
				stdout: JSON.stringify(Object.assign(JSON.parse(STATUS({})), {
					scope: { enabled: true, sources: sources } })), stderr: '' });
		}
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n', stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('sources');
	await tick(); await tick();

	ok('all 15 rendered groups listed with their marks', texts().includes('Group mark 0x0f000000'), texts());
	/* enabling the 16th rendered group must be blocked inline, not staged */
	const offBtn = findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Enable')[0];
	click(offBtn);
	await tick();
	ok('budget guard: the 16th group refused with the named reason',
		texts().includes('The group-mark budget holds 15 rendered source groups'), texts());
	ok('budget guard: nothing staged', Object.keys(SERVER.staged).length === 0 &&
		SERVER.committed['wanguard-antidpi'].lan_off.enabled === '0');
	/* an EMPTY enabled group does not render - it may pass the guard */
	const empty = { '.type': 'source', name: 'Empty group', enabled: '0', networks: [] };
	SERVER.committed['wanguard-antidpi'].lan_empty = empty;
	UCI.unload('wanguard-antidpi');
	ad.switchTab('overview');
	ad.switchTab('sources');
	await tick(); await tick();
	const emptyBtn = findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Enable').pop();
	click(emptyBtn);
	await tick();
	ok('empty group may be enabled (no budget error on ITS panel, mark not spent)',
		ad.state.sources.errors.lan_empty == null &&
		texts().includes('The group-mark budget holds 15 rendered source groups'));
	ok('empty-group enable staged client-side only (router store untouched)',
		Object.keys(SERVER.staged).length === 0 &&
		UCI.state.changes['wanguard-antidpi'] != null &&
		UCI.state.changes['wanguard-antidpi'].lan_empty != null &&
		UCI.state.changes['wanguard-antidpi'].lan_empty.enabled === '1');
	ok('dirty flag set by the empty-group enable', ad.state.sources.dirty === true);
});

suite('#104 sources: the policy-ref delete guard', async () => {
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.committed['wanguard-antidpi'].lan_main = { '.type': 'source', name: 'Main LAN',
		enabled: '1', networks: [ '192.168.1.0/24' ] };
	SERVER.committed['wanguard-antidpi'].pol_media = { '.type': 'policy', name: 'Video traffic',
		priority: '10', domainlist: 'list_media', proto: 'tcp', action: 'bypass',
		profile: '', device_group: 'lan_main', enabled: '1' };

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status')
			return Promise.resolve({ code: 0,
				stdout: JSON.stringify(Object.assign(JSON.parse(STATUS({})), {
					scope: { enabled: true, sources: [ { id: 'lan_main', name: 'Main LAN',
						enabled: true, networks: [ '192.168.1.0/24' ], mark: '0x01000000',
						counters: { tcp: { packets: 0, bytes: 0 }, udp: { packets: 0, bytes: 0 } } } ] }
				})), stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected' });
	};

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('sources');
	await tick(); await tick();
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Delete group')[0]);
	await tick();
	ok('delete of a referenced group is refused with the named guard',
		texts().includes('Referenced by 1 policy(s) - unlink them first.'), texts());
	ok('delete NOT armed', btn('Confirm delete') == null);
	ok('nothing staged by the refused delete', Object.keys(SERVER.staged).length === 0);
});

/* ==================== #83: Tunnel protection ==================== */

suite('#83 tunnel: pin validation, honest badges, soft section', async () => {
	let STATUS_DOC = JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 1, hostlists: [], running_argv: null },
		nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [ 'cdn.example.net' ],
			entries: [ { ip: '203.0.113.0/24', source: 'pin', expires_h: null },
				{ ip: '192.0.2.11', source: 'resolved', expires_h: 17 } ],
			update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
		whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
		pending: { count: 0, sections: [] },
		events: [], degraded: {}
	});
	const APPLY_OK = JSON.stringify({ ok: true, partial: false, steps: { mark: 'ok', tunnel: 'applied', nft: 'applied', whitelist: 'refreshed', engine: 'restarted' } });

	SERVER = freshServer();
	SERVER.committed['wanguard-antidpi'].tunnel = {
		'.type': 'tunnel',
		proxy_servers: [ '203.0.113.0/24' ],
		tunnel_hosts: [ 'cdn.example.net' ],
		update_interval: '6',
		expire_hours: '24'
	};
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, args) => {
		if (args[0] === 'status') return Promise.resolve({ code: 0, stdout: STATUS_DOC, stderr: '' });
		if (args[0] === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: '/usr/bin/nfqws2\n--filter-tcp=443\n', stderr: '' });
		if (args[0] === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + args.join(' ') });
	};

	const pinInput = () =>
		findAll(ad.state.bodyNode, (n) => n.tag === 'input' && n.attrs.placeholder === '203.0.113.0/24')[0] || null;
	const hostInput = () =>
		findAll(ad.state.bodyNode, (n) => n.tag === 'input' && n.attrs.placeholder === 'cdn.example.net')[0] || null;
	const numInputs = () =>
		findAll(ad.state.bodyNode, (n) => n.tag === 'input' && (n.attrs.placeholder === '6' || n.attrs.placeholder === '24'));
	const setButtons = () =>
		findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Set');
	const addPinBtn = () => findButton(ad.state.bodyNode, 'Add pin');
	const addHostBtn = () => findButton(ad.state.bodyNode, 'Add host');

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* -- tab renders status + set + editor -- */
	ad.switchTab('tunnel');
	await tick(); await tick();
	ok('status card: Protected badge', findByClass(ad.state.bodyNode, 'wg-ad-chip-ok') != null &&
		flat(findByClass(ad.state.bodyNode, 'wg-ad-chip-ok')).trim() === 'Protected');
	ok('status card: hostname shown', texts().includes('cdn.example.net'));
	ok('status card: refresh + cron', texts().includes('every 6 h') && texts().includes('cron active'));
	ok('status card: expire shown', texts().includes('24 h'));
	ok('set card: counter', texts().includes('2 exclusion(s)'));
	ok('set card: pin row with source+never', texts().includes('203.0.113.0/24') && texts().includes('pin') && texts().includes('never'));
	ok('set card: resolved row with expiry', texts().includes('192.0.2.11') && texts().includes('resolved') && texts().includes('17 h'));
	ok('editor: pin row', findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domrow').length === 2);
	ok('apply block: no unsaved edits hint', texts().includes('No unsaved edits.'));

	/* -- invalid pins never stage (the #61 render contract stays unreachable) -- */
	const badPins = [ '010.1.1.1', '256.1.1.1', '1.2.3.4/33', '1.2.3.4/x', '1.2.3', '' ];
	const rowsBefore = () => findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domrow').length;
	const rb = rowsBefore();
	for (let i = 0; i < badPins.length; i++) {
		type(pinInput(), badPins[i]);
		click(addPinBtn());
		await tick();
		const rejected = texts().includes('Not a valid IPv4 address or CIDR') ||
			texts().includes('Enter an address or CIDR.');
		ok('invalid pin rejected: ' + JSON.stringify(badPins[i]), rejected);
	}
	ok('invalid pins never staged (row count unchanged)', rowsBefore() === rb, rowsBefore());
	type(pinInput(), '203.0.113.0/24');
	click(addPinBtn());
	await tick();
	ok('duplicate pin rejected by name', texts().includes('is already pinned'));
	ok('server untouched by invalid input', Object.keys(SERVER.staged).length === 0 &&
		SERVER.committed['wanguard-antidpi'].tunnel.proxy_servers.length === 1);

	/* -- valid pin stages; restart badge appears -- */
	type(pinInput(), '198.51.100.222');
	click(addPinBtn());
	await tick();
	ok('valid pin staged: row appears', rowsBefore() === rb + 1, rowsBefore());
	ok('dirty: unsaved hint gone', !texts().includes('No unsaved edits.'));
	ok('pins changed: restart badge', texts().includes('Exclusion set changed - apply re-renders the table and restarts the engine'));
	ok('client staged only (server staged empty)', Object.keys(SERVER.staged).length === 0);

	/* -- input text survives a re-render -- */
	type(pinInput(), 'partial-typing');
	type(hostInput(), 'singlelabel');
	click(addHostBtn());
	await tick();
	ok('host single label rejected', texts().includes('Not a valid DNS hostname'));
	ok('pin input text survives the re-render', (pinInput() || {}).value === 'partial-typing');

	/* -- valid host stages -- */
	type(hostInput(), 'edge.example.org');
	click(addHostBtn());
	await tick();
	ok('valid host staged', texts().includes('edge.example.org'));

	/* -- numeric options: interval >= 1, expire >= 0 -- */
	const nums = numInputs();
	ok('two number inputs present', nums.length === 2, nums.length);
	type(nums[0], '0');
	click(setButtons()[0]);
	await tick();
	ok('interval 0 rejected (min 1)', texts().includes('Whole hours, at least 1'));
	type(numInputs()[0], 'abc');
	click(setButtons()[0]);
	await tick();
	ok('non-numeric interval rejected', texts().includes('Whole hours, at least 1'));
	type(numInputs()[0], '12');
	click(setButtons()[0]);
	await tick();
	ok('interval 12 staged', uciGet('tunnel', 'update_interval') === '12',
		uciGet('tunnel', 'update_interval'));
	type(numInputs()[1], '0');
	click(setButtons()[1]);
	await tick();
	ok('expire 0 staged (legal: never)', uciGet('tunnel', 'expire_hours') === '0',
		uciGet('tunnel', 'expire_hours'));

	/* -- remove the added pin: pins back to the original -> honest badge flip -- */
	const removeBtns = () => findAll(ad.state.bodyNode, (n) => n.attrs && n.attrs.class === 'wg-ad-domremove');
	click(removeBtns()[1]); /* domrows: pins first (seed, added), then hosts - remove the ADDED pin */
	await tick();
	ok('added pin removed (seed pin + 2 hosts rows)', removeBtns().length === 3, removeBtns().length);
	ok('pins restored: badge flips to the reload chip',
		!texts().includes('Exclusion set changed - apply re-renders the table and restarts the engine') &&
		texts().includes('Applies via tunnel-update + nft reload - the engine restarts only if the set changes'));

	/* -- apply happy path through the shared pipeline -- */
	type(pinInput(), '198.51.100.222');
	click(addPinBtn());
	await tick();
	UI._notes.length = 0;
	const applyBtn = findButton(ad.state.bodyNode, 'Apply changes');
	ok('apply button enabled when dirty', applyBtn != null);
	click(applyBtn);
	await tick(); await tick(); await tick();
	ok('uci.apply committed (server applies++)', SERVER.applies === 1, SERVER.applies);
	ok('notification: configuration applied', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Configuration applied')));
	const committed = SERVER.committed['wanguard-antidpi'];
	ok('pin committed', (committed.tunnel.proxy_servers || []).includes('198.51.100.222'));
	ok('host committed', (committed.tunnel.tunnel_hosts || []).includes('edge.example.org'));
	ok('interval committed', committed.tunnel.update_interval === '12');
	ok('expire committed', committed.tunnel.expire_hours === '0');
	ok('editor reset after apply (No unsaved edits)', texts().includes('No unsaved edits.'));

	/* -- discard edits: staged dropped, committed untouched -- */
	type(pinInput(), '10.0.0.1');
	click(addPinBtn());
	await tick();
	click(findButton(ad.state.bodyNode, 'Discard edits'));
	await tick(); await tick();
	ok('discard drops the staged pin', !texts().includes('10.0.0.1'));
	ok('discard leaves committed intact', (SERVER.committed['wanguard-antidpi'].tunnel.proxy_servers || []).join(',') === '203.0.113.0/24,198.51.100.222');

	/* -- soft tunnel section: create-from-missing path -- */
	SERVER = freshServer();
	delete SERVER.committed['wanguard-antidpi'].tunnel;
	UCI = makeUci(SERVER);
	STATUS_DOC = (function() {
		const o = JSON.parse(STATUS_DOC);
		o.tunnel = { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } };
		return JSON.stringify(o);
	})();
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('tunnel');
	await tick(); await tick();
	ok('missing section: Not configured badge', flat(findByClass(ad.state.bodyNode, 'wg-ad-chip-muted')).trim() === 'Not configured');
	type(pinInput(), '192.0.2.99');
	click(addPinBtn());
	await tick();
	ok('missing tunnel section created as a named client section',
		uciGet('tunnel') != null &&
		uciGet('tunnel')['.type'] === 'tunnel',
		uciGet('tunnel'));
	click(findButton(ad.state.bodyNode, 'Apply changes'));
	await tick(); await tick(); await tick();
	const c2 = SERVER.committed['wanguard-antidpi'];
	ok('created section committed', c2.tunnel != null && c2.tunnel['.type'] === 'tunnel', c2.tunnel);
	ok('pin landed through the created section', (c2.tunnel.proxy_servers || []).includes('192.0.2.99'));

	/* -- uci load failure = honest warn card -- */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('tunnel');
	await tick(); await tick();
	ok('uci load failure renders the warn card', texts().includes('The configuration could not be read'));

	/* -- poll tick never rebuilds the tunnel tab -- */
	SERVER = freshServer();
	SERVER.committed['wanguard-antidpi'].tunnel = {
		'.type': 'tunnel', proxy_servers: [ '203.0.113.0/24' ],
		tunnel_hosts: [ 'cdn.example.net' ], update_interval: '6', expire_hours: '24'
	};
	UCI = makeUci(SERVER);
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('tunnel');
	await tick(); await tick();
	type(pinInput(), '10.9.9.9');
	click(addPinBtn());
	await tick();
	const beforeTick = ad.state.bodyNode.firstChild;
	await ad.refresh(); ad.update();
	ok('poll tick leaves the tunnel DOM untouched', ad.state.bodyNode.firstChild === beforeTick);
	ok('staged edits survive the tick', texts().includes('10.9.9.9') && ad.state.tunnel.dirty === true, [ texts().includes('10.9.9.9'), ad.state.tunnel.dirty ]);
});

/* ==================== #84/#85: Profiles ==================== */

suite('#84/#85 profiles: drawer, presets, badges, reorder, guards', async () => {
	let STATUS_DOC = JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 0, profile_sections: [], hostlists: [], running_argv: null },
		nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
		whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
		pending: { count: 0, sections: [] },
		events: [], degraded: {}
	});
	let CMDLINE_OUT = BASE_CMDLINE;
	const APPLY_OK = JSON.stringify({ ok: true, partial: false, steps: { engine: 'restarted' } });

	SERVER = freshServer();
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: STATUS_DOC, stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OUT, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	const profSids = () => {
		const conf = SERVER.committed['wanguard-antidpi'];
		return Object.keys(conf).filter((sid) => conf[sid] && conf[sid]['.type'] === 'profile');
	};
	const stagedSids = () => ad.profilesModel().sections.map((p) => p.sid);
	const rows = () =>
		findAll(ad.state.bodyNode, (n) => n.attrs && typeof n.attrs.class === 'string' &&
			n.attrs.class.split(' ').indexOf('wg-ad-profrow') >= 0);
	const drawerRow = (label) => findAll(ad.state.bodyNode, (n) => n.tag === 'div' &&
		typeof n.attrs.class === 'string' && flat(n).indexOf(label) === 0)[0] || null;

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* ==== A. empty state: legacy active, list panel, New profile ==== */
	ad.switchTab('profiles');
	await tick(); await tick();
	ok('legacy card: active badge', chips().includes('active'), chips());
	ok('legacy adopt button', btn('Adopt into a profile') != null);
	ok('legacy words strip keeps the chip-strip class (header/card strips stay tucked)',
		findByClass(ad.state.bodyNode, 'wg-ad-chips') != null);
	ok('list panel header', texts().includes('Strategy profiles'));
	ok('empty state hint', texts().includes('No profiles configured - the legacy strategy words drive the engine.'));
	ok('New profile button', btn('New profile') != null);
	ok('clean: no unsaved edits', texts().includes('No unsaved edits.'));

	/* ==== B. drawer (new): name required, preset fills the draft ==== */
	click(btn('New profile'));
	await tick();
	ok('drawer opens with the New profile title', texts().includes('New profile'));
	ok('drawer Cancel button', btn('Cancel') != null);
	ok('drawer rows use the formrow spacing class (#94: proto + color, not the negative-margin chip strip)',
		drawerRow('Protocols (UI metadata):') != null &&
		drawerRow('Protocols (UI metadata):').attrs.class.indexOf('wg-ad-formrow') >= 0 &&
		drawerRow('Color dot:') != null &&
		drawerRow('Color dot:').attrs.class.indexOf('wg-ad-formrow') >= 0,
		[ 'Protocols (UI metadata):', 'Color dot:' ].map((l) => drawerRow(l) && drawerRow(l).attrs.class));
	click(btn('Create profile'));
	await tick();
	ok('name-required error shown', texts().includes('Enter a profile name.'));
	ok('nothing staged on invalid create', profSids().length === 0 && stagedSids().length === 0);
	/* preset: fills the draft words + proto (on an old CLI the tier-0
	 * generic preset row answers - byte-identical words); #128: the draft
	 * carries the bookmark, the advanced words editor stays collapsed */
	click(btn('TLS over TCP (generic)'));
	await tick();
	ok('preset fills the draft words', ad.state.profiles.draft.wordsText === '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld', ad.state.profiles.draft.wordsText);
	ok('preset bookmark rides the draft', ad.state.profiles.draft.preset === 'tls-split', ad.state.profiles.draft.preset);
	ok('advanced collapsed by default (no textarea)', textareas().length === 0, textareas().length);
	click(btnSub('Advanced: strategy words'));
	await tick();
	let ta = textareas()[0];
	ok('expanded: preset words in the textarea', (ta || {}).value === '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld', ta && ta.value);
	ok('preset proto visible as an active toggle', findAll(ad.state.bodyNode, (n) => n.tag === 'button' &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('wg-ad-modebtn-active') >= 0).map(flat).includes('TCP'));
	/* name + create */
	const nameIn = inputByPh('Profile name');
	type(nameIn, 'TCP Main');
	click(btn('Create profile'));
	await tick();
	ok('profile created from the preset draft', stagedSids().includes('prof_tcp_main'), stagedSids());
	ok('drawer closed after create', btn('Create profile') == null && btn('Cancel') == null);
	ok('preset words staged byte-exactly', JSON.stringify(uciGet('prof_tcp_main', 'strategy_words')) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ]),
		uciGet('prof_tcp_main', 'strategy_words'));
	ok('preset proto staged', uciGet('prof_tcp_main', 'proto') === 'tcp', uciGet('prof_tcp_main', 'proto'));
	ok('default color blue staged', uciGet('prof_tcp_main', 'color') === 'blue', uciGet('prof_tcp_main', 'color'));
	ok('dirty after create', ad.state.profiles.dirty === true);
	ok('strategy change -> restart badge', texts().includes('Strategy changed - apply restarts the engine'), texts());

	/* ==== C. list row: dot, badges from words, policy counter ==== */
	const row0 = rows()[0];
	ok('row dot has the blue palette class', row0 && findAll(row0, (n) => n.attrs &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('wg-ad-dot-blue') >= 0).length === 1);
	ok('row name', row0 && flat(findAll(row0, (n) => n.tag === 'strong')[0]) === 'TCP Main');
	ok('row TCP badge derived from the words', row0 && findAll(row0, (n) => {
		const cls = (n.attrs && n.attrs.class) || '';
		return cls.indexOf('wg-ad-chip') >= 0 && flat(n).trim() === 'TCP';
	}).length === 1, row0 && findAll(row0, (n) => ((n.attrs || {}).class || '').indexOf('wg-ad-chip') >= 0).map(flat));
	ok('row: no policies hint', row0 && flat(row0).includes('No policies'));
	ok('row word-count hint', texts().includes('no words - contributes nothing to the strategy') === false);

	/* ==== D. second profile via the QUIC preset + edit-mode flow ==== */
	click(btn('New profile'));
	await tick();
	click(btn('QUIC over UDP (generic)'));
	await tick();
	type(inputByPh('Profile name'), 'QUIC Side');
	click(btn('Create profile'));
	await tick();
	ok('second profile staged', stagedSids()[1] === 'prof_quic_side', stagedSids());
	ok('quic preset words staged', JSON.stringify(uciGet('prof_quic_side', 'strategy_words')) ===
		JSON.stringify([ '--filter-udp=443', '--payload=quic_initial', '--lua-desync=fake:repeats=2' ]),
		uciGet('prof_quic_side', 'strategy_words'));
	const row1 = rows()[1];
	ok('row QUIC badge', row1 && findAll(row1, (n) => {
		const cls = (n.attrs && n.attrs.class) || '';
		return cls.indexOf('wg-ad-chip') >= 0 && flat(n).trim() === 'QUIC';
	}).length === 1);

	/* edit mode: prefilled words, whitespace guard, preset arm */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[0]);
	await tick();
	ok('drawer opens in edit mode', texts().includes('Edit profile: TCP Main'), texts());
	ok('drawer Close button', btn('Close') != null);
	ok('edit drawer: advanced collapsed', textareas().length === 0, textareas().length);
	click(btnSub('Advanced: strategy words'));
	await tick();
	ta = textareas()[0];
	ok('edit words prefilled', (ta || {}).value === '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld', ta && ta.value);
	type(ta, '--filter-tcp= 443\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('whitespace rejected in edit mode', texts().includes('Each strategy word must be a single argv word'));
	ok('whitespace never staged (words intact)', JSON.stringify(uciGet('prof_tcp_main', 'strategy_words')).indexOf(' 443') < 0);
	/* #126: a starved --lua-desync= (no --payload= before it in its block)
	 * is refused at staging time, like the whitespace guard */
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--lua-desync=multisplit:pos=midsld\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('starved desync rejected in edit mode', texts().includes('has no --payload= before it in the block'), texts());
	/* the staged words must not be the starved pair (the good TCP trio
	 * legitimately contains the same desync word - compare the whole set) */
	ok('starved words never staged', JSON.stringify(uciGet('prof_tcp_main', 'strategy_words')) !==
		JSON.stringify([ '--filter-tcp=443', '--lua-desync=multisplit:pos=midsld' ]),
		uciGet('prof_tcp_main', 'strategy_words'));
	/* a fed block (payload first) passes the lint */
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('fed block stages cleanly (lint error cleared)', texts().includes('has no --payload= before it in the block') === false, texts());
	/* preset onto an existing profile: two-step (no silent overwrite) */
	click(btn('QUIC over UDP (generic)'));
	await tick();
	ok('preset arm shows the confirm label', texts().includes('Confirm: replace words with "QUIC over UDP (generic)"?'), texts());
	click(btn('Confirm: replace words with "QUIC over UDP (generic)"?'));
	await tick();
	ok('armed preset replaced the words', JSON.stringify(uciGet('prof_tcp_main', 'strategy_words')) ===
		JSON.stringify([ '--filter-udp=443', '--payload=quic_initial', '--lua-desync=fake:repeats=2' ]),
		uciGet('prof_tcp_main', 'strategy_words'));
	ok('armed preset set the proto metadata', uciGet('prof_tcp_main', 'proto') === 'quic', uciGet('prof_tcp_main', 'proto'));
	/* restore the TLS words for the later scenarios */
	click(btn('TLS over TCP (generic)'));
	await tick();
	ok('second preset click is armed again', texts().includes('Confirm: replace words with "TLS over TCP (generic)"?'));
	click(btn('Confirm: replace words with "TLS over TCP (generic)"?'));
	await tick();
	ok('words restored to the TLS preset', JSON.stringify(uciGet('prof_tcp_main', 'strategy_words')) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ]));

	/* ==== E. color pick in the drawer ==== */
	/* (no metadata-only assert here: the words still differ from the
	 * committed truth at this point, so the restart badge is honest) */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n).trim() === 'green' &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('cbi-button') >= 0)[0]);
	await tick();
	ok('color staged through the drawer', uciGet('prof_tcp_main', 'color') === 'green', uciGet('prof_tcp_main', 'color'));
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n).trim() === 'blue' &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('cbi-button') >= 0)[0]);
	await tick();
	click(btn('Close'));
	await tick();
	ok('drawer closed', btn('Close') == null);

	/* the drawer's enabled toggle (scoped: the #132 export card also keeps
	 * checkboxes on this tab, so the tab-wide finder hits the wrong one) */
	const drawerBox = () => findAll(findByClass(ad.state.bodyNode, 'wg-ad-editor'),
		(n) => n.tag === 'input' && n.attrs.type === 'checkbox')[0] || null;

	/* ==== F. enabled toggle off -> disabled row ==== */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[0]);
	await tick();
	fire(drawerBox(), 'change', { target: { checked: false } });
	await tick();
	ok('disabled staged', uciGet('prof_tcp_main', 'enabled') === '0');
	/* disabling a profile WITH words changes the render -> restart badge */
	ok('disable with words -> restart badge', texts().includes('Strategy changed - apply restarts the engine'));
	click(btn('Close'));
	await tick();
	const offRow = rows()[0];
	ok('row carries the off style + disabled chip', offRow &&
		offRow.attrs.class.indexOf('wg-ad-profrow-off') >= 0 &&
		findAll(offRow, (n) => ((n.attrs || {}).class || '').indexOf('wg-ad-chip') >= 0).map(flat).map((s) => s.trim()).includes('disabled'));
	ok('row skip hint', flat(offRow).includes('saved - not applied to the strategy'));
	/* #155: a disabled profile that a live policy references is policy-only,
	 * not a dormant library entry (the engine renders it for the policy) */
	UCI.add('wanguard-antidpi', 'policy', 'pol_t155');
	UCI.set('wanguard-antidpi', 'pol_t155', 'profile', 'prof_tcp_main');
	UCI.set('wanguard-antidpi', 'pol_t155', 'action', 'strategy');
	ad.renderBody();
	await tick();
	const poRow = rows()[0];
	ok('#155 policy-only row is not greyed', poRow && poRow.attrs.class.indexOf('wg-ad-profrow-off') < 0, poRow && poRow.attrs.class);
	ok('#155 policy-only chip + hint', flat(poRow).includes('policy only') && flat(poRow).includes('runs through its policy') &&
		!flat(poRow).includes('saved - not applied'), flat(poRow));
	UCI.set('wanguard-antidpi', 'pol_t155', 'enabled', '0');
	ad.renderBody();
	await tick();
	ok('#155 a disabled policy does not make it live', flat(rows()[0]).includes('saved - not applied to the strategy'), flat(rows()[0]));
	UCI.remove('wanguard-antidpi', 'pol_t155');
	ad.renderBody();
	await tick();
	/* back on */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[0]);
	await tick();
	fire(drawerBox(), 'change', { target: { checked: true } });
	await tick();
	ok('re-enabled -> restart badge back', texts().includes('Strategy changed - apply restarts the engine'));
	click(btn('Close'));
	await tick();

	/* ==== G. reorder (order = render order) ==== */
	const moveUpBtns = () => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && n.attrs.title === 'Move up');
	const moveDownBtns = () => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && n.attrs.title === 'Move down');
	ok('first row: Move up disabled', moveUpBtns()[0].attrs.disabled === '');
	click(moveDownBtns()[0]);
	await tick();
	const sids = stagedSids();
	ok('move down swaps with the next section', sids[0] === 'prof_quic_side' && sids[1] === 'prof_tcp_main', sids);

	/* ==== H0. apply #1: commit the staged profiles (the guard below needs
	 * committed truth - the policy seed edits the committed store) ==== */
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('apply #1 committed', SERVER.applies === 1, SERVER.applies);
	ok('notification: configuration applied', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Configuration applied')));
	ok('committed color', SERVER.committed['wanguard-antidpi'].prof_tcp_main.color === 'blue');
	ok('committed words (TLS preset)', JSON.stringify(SERVER.committed['wanguard-antidpi'].prof_tcp_main.strategy_words) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ]));
	ok('committed proto (quic preset side)', SERVER.committed['wanguard-antidpi'].prof_quic_side.proto === 'quic');
	ok('editor reset after apply #1', texts().includes('No unsaved edits.'));

	/* ==== H. policy-ref delete guard ==== */
	/* seed a policy section referencing the TCP profile (#86 ref contract) */
	SERVER.committed['wanguard-antidpi'].pol_video = { '.type': 'policy', name: 'Video traffic', profile: 'prof_tcp_main' };
	UCI.unload('wanguard-antidpi');
	ad.switchTab('overview');
	await tick();
	ad.switchTab('profiles');
	await tick(); await tick();
	const tcpRowNow = rows().filter((r) => flat(r).includes('TCP Main'))[0];
	ok('policy counter on the referenced row', tcpRowNow && flat(tcpRowNow).includes('1 policy(s)'), rows().map(flat));
	const delTcp = tcpRowNow && findAll(tcpRowNow, (n) => n.tag === 'button' && (flat(n) === 'Delete' || flat(n) === 'Confirm delete?'))[0];
	ok('delete disabled while referenced', delTcp && delTcp.attrs.disabled === '');
	ok('delete guard title', delTcp && delTcp.attrs.title === 'Unlink the policies first.');
	/* a free profile stays deletable (two-step, staged client-side) */
	const quicRowNow = rows().filter((r) => flat(r).includes('QUIC Side'))[0];
	click(findAll(quicRowNow, (n) => n.tag === 'button' && flat(n) === 'Delete')[0]);
	await tick();
	ok('two-step delete arms on an unreferenced profile', texts().includes('Confirm delete?'));
	delete SERVER.committed['wanguard-antidpi'].pol_video;
	UCI.unload('wanguard-antidpi');
	ad.switchTab('overview');
	await tick();
	ad.switchTab('profiles');
	await tick(); await tick();
	const delBtns = () => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && (flat(n) === 'Delete' || flat(n) === 'Confirm delete?'));
	/* committed order after apply #1 = [QUIC Side, TCP Main] (the staged
	 * reorder was committed), and the delete arm survived the reload -
	 * the first row's Delete confirms the armed deletion */
	click(delBtns()[0]);
	await tick();
	ok('armed delete removes the profile', stagedSids().includes('prof_quic_side') === false, stagedSids());
	ok('delete staged client-side only', profSids().includes('prof_quic_side') === true && SERVER.applies === 1);

	/* ==== I. adopt legacy ==== */
	click(btn('Adopt into a profile'));
	await tick();
	const model = ad.profilesModel();
	const adopted = model.sections.filter((p) => p.sid === 'prof_adopted_legacy')[0];
	ok('adopted words = legacy words', adopted && JSON.stringify(adopted.words) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello' ]), adopted && adopted.words);
	ok('adopted proto derived from the filter flags', adopted && adopted.proto.join(',') === 'tcp', adopted && adopted.proto);
	ok('legacy card flips to the warn chip', chips().includes('ignored while profiles exist'), chips());

	/* ==== J. apply #2 + the metadata-only badge on committed truth ==== */
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('apply #2 committed', SERVER.applies === 2, SERVER.applies);
	const conf = SERVER.committed['wanguard-antidpi'];
	ok('quic profile deleted from committed', profSids().includes('prof_quic_side') === false, profSids());
	ok('adopted words committed', JSON.stringify(conf.prof_adopted_legacy.strategy_words) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello' ]));
	ok('notification: configuration applied (#2)', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Configuration applied')));
	ok('editor reset after apply #2', texts().includes('No unsaved edits.'));
	ok('origStrategy refreshed after apply', ad.profilesStrategyKey(ad.profilesModel()) === ad.state.profiles.origStrategy);
	/* color-only edit on committed words = metadata-only (argv untouched) */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[0]);
	await tick();
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n).trim() === 'orange' &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('cbi-button') >= 0)[0]);
	await tick();
	ok('color-only edit on committed words -> metadata-only badge', texts().includes('Metadata only - the engine stays untouched'), texts());
	/* disable with words on committed truth -> restart (render changes) */
	fire(drawerBox(), 'change', { target: { checked: false } });
	await tick();
	ok('disable on committed words -> restart badge', texts().includes('Strategy changed - apply restarts the engine'));
	fire(drawerBox(), 'change', { target: { checked: true } });
	await tick();
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('color/disable probes discarded', texts().includes('No unsaved edits.'));

	/* ==== K. drawer draft lifecycle: cancel drops the draft ==== */
	click(btn('New profile'));
	await tick();
	type(inputByPh('Profile name'), 'Draft Never');
	click(btn('Cancel'));
	await tick();
	ok('cancel drops the draft (nothing staged)', stagedSids().every((s) => s !== 'prof_draft_never'));
	ok('cancel leaves committed truth clean', ad.state.profiles.dirty === false);

	/* ==== K2. #126: the create path refuses starved words the same way ==== */
	click(btn('New profile'));
	await tick();
	type(inputByPh('Profile name'), 'Lint Never');
	click(btnSub('Advanced: strategy words'));
	await tick();
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--lua-desync=multisplit:pos=midsld\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	click(btn('Create profile'));
	await tick();
	ok('starved desync refused at create (drawer stays open)', btn('Create profile') != null, texts());
	ok('create error names the fix', texts().includes('has no --payload= before it in the block'), texts());
	ok('create lint never staged', stagedSids().every((s) => s !== 'prof_lint_never'), stagedSids());
	click(btn('Cancel'));
	await tick();
	ok('lint-failed draft cancel leaves nothing staged', stagedSids().every((s) => s !== 'prof_lint_never'));

	/* ==== L. poll tick never rebuilds the tab ==== */
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[0]);
	await tick();
	click(btnSub('Advanced: strategy words'));
	await tick();
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld\n--filter-udp=443');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	const beforeTick = ad.state.bodyNode.firstChild;
	await ad.refresh(); ad.update();
	ok('poll tick leaves the profiles DOM untouched', ad.state.bodyNode.firstChild === beforeTick);
	ok('staged edits survive the tick', ad.state.profiles.dirty === true && texts().includes('Strategy changed - apply restarts the engine'));
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard restores the committed words', ad.profilesModel().sections.some((p) => JSON.stringify(p.words) ===
		JSON.stringify([ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ])));

	/* ==== M. Overview: Open profiles link + named profiles ==== */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	CMDLINE_OUT = '/usr/bin/nfqws2\n--qnum=300\n--fwmark=0x40000000\n--user=daemon\n--lua-init=@l.gz\n--lua-init=@a.gz\n--filter-tcp=443\n--payload=tls_client_hello\n';
	const doc = JSON.parse(STATUS_DOC);
	doc.engine.profile_sections = [];
	STATUS_DOC = JSON.stringify(doc);
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ok('overview: Open profiles button', btn('Open profiles') != null);
	ok('overview: generic label without sections', texts().includes('Default (catch-all)'));
	click(btn('Open profiles'));
	await tick(); await tick();
	ok('Open profiles switches to the profiles tab', ad.state.activeTab === 'profiles' && texts().includes('Strategy profiles'));
	/* named profiles in the strategy table */
	ad.switchTab('overview');
	await tick(); await tick();
	doc.engine.profile_sections = [ { id: 'prof_a', name: 'Named profile', proto: [ 'tcp' ], enabled: true, words: 2 } ];
	STATUS_DOC = JSON.stringify(doc);
	await ad.refresh(); ad.update();
	let orow = findAll(ad.state.bodyNode, (n) => n.tag === 'tr')[1];
	ok('overview: named profile from the status surface', flat(orow.children[0]) === 'Named profile', flat(orow.children[0]));
	doc.engine.profile_sections = [ { id: 'prof_a', name: 'Named profile', proto: [ 'tcp' ], enabled: false, words: 2 } ];
	STATUS_DOC = JSON.stringify(doc);
	await ad.refresh(); ad.update();
	orow = findAll(ad.state.bodyNode, (n) => n.tag === 'tr')[1];
	ok('overview: disabled section keeps the generic label (render skip is honest)',
		flat(orow.children[0]) === 'Default (catch-all)', flat(orow.children[0]));

	/* ==== N. uci load failure = honest warn card ==== */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('profiles');
	await tick(); await tick();
	ok('uci load failure renders the warn card', texts().includes('The configuration could not be read'));
});

/* #157: the Overview strategy table names the policy block too */
suite('#157 strategy card names policy + catch-all blocks', async () => {
	const ad0 = loadCore();
	ad0.state.status = { engine: {
		profile_sections: [
			{ id: 'prof_canon', name: 'canon catch-all', proto: [], enabled: true, words: 6 },
			{ id: 'prof_rt', name: 'split one', proto: [], enabled: false, words: 1 } ],
		policy_sections: [ { id: 'pol_rt', name: 'tracker', priority: '10', action: 'strategy', profile: 'prof_rt', enabled: true } ]
	}, nft: {} };
	ad0.state.strategy = { error: null, words: [ '--filter-tcp=443', '--hostlist=/x/list_rt.hosts',
		'--lua-desync=hostfakesplit:midhost=midsld', '--new', '--hostlist=/x/whitelist.hosts',
		'--filter-tcp=443', '--lua-desync=fake:blob=fake_default_tls', '--filter-udp=443', '--lua-desync=fake:blob=fake_default_quic' ] };
	const txt = flat(ad0.buildStrategyCard());
	ok('#157 policy block named by profile + policy', txt.includes('split one (policy tracker)'), txt);
	ok('#157 catch-all block named by its profile', txt.includes('canon catch-all'), txt);
	ok('#157 no generic labels', !txt.includes('Profile 1') && !txt.includes('Default (catch-all)'), txt);
	ad0.state.status.engine.policy_sections[0].enabled = false;
	const txt2 = flat(ad0.buildStrategyCard());
	ok('#157 count mismatch keeps the generic labels', txt2.includes('Profile 1'), txt2);
});

/* ==================== #86/#87: Policies ==================== */

suite('#86/#87 policies: table, drawer refs, drag, badges, guards', async () => {
	function buildDoc() {
		const conf = SERVER.committed['wanguard-antidpi'];
		const secs = Object.keys(conf).filter((s) => conf[s]['.type'] === 'policy')
			.sort((a, b) => (parseInt(conf[a].priority, 10) || 0) - (parseInt(conf[b].priority, 10) || 0))
			.map(policySectionOf);
		const rendered = secs.filter((s) => s.enabled).length;
		return JSON.stringify({
			service: { enabled: true, pid: '9', uptime_s: 9 },
			engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 1,
				profile_sections: [ { id: 'prof_split', name: 'Split profile', proto: [ 'tcp' ], enabled: true, words: 3 } ],
				policies: rendered,
				policy_sections: secs,
				hostlists: [ '/usr/share/wanguard-antidpi/lists/list_media.hosts' ],
				running_argv: null },
			nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
			tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
			whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
			mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
			pending: { count: 0, sections: [] },
			events: [], degraded: {}
		});
	}
	function policySectionOf(sid) {
		const c = SERVER.committed['wanguard-antidpi'][sid];
		return {
			id: sid, name: c.name, priority: c.priority, domainlist: c.domainlist,
			proto: (c.proto || '').split(' ').filter((t) => t.length),
			action: c.action, profile: c.profile, device_group: c.device_group,
			enabled: c.enabled != '0'
		};
	}

	SERVER = freshServer({
		prof_split: { '.type': 'profile', name: 'Split profile', enabled: '1', proto: 'tcp',
			strategy_words: [ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ] },
		pol_media: { '.type': 'policy', name: 'Video traffic', priority: '10',
			domainlist: 'list_media', proto: 'tcp', action: 'bypass', profile: '',
			device_group: '', enabled: '1' },
		lan_main: { '.type': 'source', name: 'Main LAN', enabled: '1',
			networks: [ '192.168.1.0/24' ] },
		lan_off: { '.type': 'source', name: 'Off group', enabled: '0',
			networks: [ '198.51.100.0/24' ] }
	});
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: JSON.stringify({ ok: true, partial: false, steps: { engine: 'restarted' } }), stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	const polRows = () =>
		findAll(ad.state.bodyNode, (n) => n.tag === 'tr' && n.attrs &&
			typeof n.attrs.class === 'string' && n.attrs.class.split(' ').indexOf('wg-ad-polrow') >= 0);
	const polSids = () => {
		const conf = SERVER.committed['wanguard-antidpi'];
		return Object.keys(conf).filter((sid) => conf[sid] && conf[sid]['.type'] === 'policy');
	};
	const stagedPolSids = () => ad.policiesModel().sections.map((p) => p.sid);
	const orderedSids = () => ad.policiesModel().ordered.map((p) => p.sid);
	const drawerRow = (label) => findAll(ad.state.bodyNode, (n) => n.tag === 'div' &&
		typeof n.attrs.class === 'string' && flat(n).indexOf(label) === 0)[0] || null;

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* ==== A. tab opens: notice, columns, committed row, search, add ==== */
	ad.switchTab('policies');
	await tick(); await tick();
	ok('standing notice present', texts().includes('Only mihomo DIRECT traffic is eligible'), texts());
	ok('table header', texts().includes('Processing policies'));
	ok('rendered-count chip from the status document', chips().includes('1 rendered'), chips());
	ok('scoped-by-policies chip', chips().includes('Desync scoped by policies'), chips());
	/* the whitelist-scoped variant (#125): while whitelist mode is on the
	 * chip names BOTH scopes - the catch-all carries whitelist.hosts too */
	SERVER.committed['wanguard-antidpi'].whitelist.enabled = '1';
	UCI.unload('wanguard-antidpi');
	ad.switchTab('overview');
	ad.switchTab('policies');
	await tick(); await tick();
	ok('whitelist-scoped chip while whitelist mode is on',
		chips().includes('Desync scoped by policies + the whitelist'), chips());
	SERVER.committed['wanguard-antidpi'].whitelist.enabled = '0';
	UCI.unload('wanguard-antidpi');
	ad.switchTab('overview');
	ad.switchTab('policies');
	await tick(); await tick();
	ok('policies-only chip restored with whitelist off',
		chips().includes('Desync scoped by policies'), chips());
	ok('columns: Priority / Match / Strategy / State',
		texts().includes('Priority') && texts().includes('Match') &&
		texts().includes('Strategy') && texts().includes('State'), texts());
	ok('search input', inputByPh('Search policies') != null);
	ok('Add policy button', btn('Add policy') != null);
	ok('device-group foot-note (the #104 targeting line)', texts().includes(
		'A device group targets the policy at one source group forward traffic'), texts());
	ok('order hint mentions the restart/reload split', texts().includes('Order = priority (lower first)'), texts());

	const row0 = polRows()[0];
	ok('row priority cell', row0 && flat(row0.children[0]).trim() === '10', row0 && flat(row0.children[0]));
	ok('row match cell = policy name + list label + TCP badge', row0 &&
		flat(row0.children[1]).includes('Video traffic') &&
		flat(row0.children[1]).includes('Video domains') &&
		flat(row0.children[1]).includes('TCP'), row0 && flat(row0.children[1]));
	ok('row strategy cell = pass unmodified (bypass)', row0 &&
		flat(row0.children[2]).includes('pass unmodified'), row0 && flat(row0.children[2]));
	ok('row state cell = Enabled chip', row0 &&
		flat(row0.children[3]).includes('Enabled'), row0 && flat(row0.children[3]));
	ok('row is draggable', row0 && row0.attrs.draggable === 'true', row0 && row0.attrs.draggable);
	ok('clean: no unsaved edits', texts().includes('No unsaved edits.'));

	/* ==== B. row menu: fallback arrows, disable without delete ==== */
	click(btn('⋯'));
	await tick();
	ok('row menu opens', btn('Edit') != null && btn('Disable') != null && btn('Delete') != null, texts());
	const upBtn = btn('↑ Move up');
	ok('Move up disabled at the top (fallback arrows live)', upBtn && upBtn.attrs.disabled === '', upBtn && upBtn.attrs);
	ok('Move down present', btn('↓ Move down') != null);
	click(btn('Disable'));
	await tick();
	ok('disable staged without deletion', uciGet('pol_media', 'enabled') === '0' &&
		polSids().includes('pol_media'), uciGet('pol_media', 'enabled'));
	ok('row shows the Disabled chip', polRows()[0] && flat(polRows()[0].children[3]).includes('Disabled'),
		polRows()[0] && flat(polRows()[0].children[3]));
	ok('disable of the only policy -> restart badge', texts().includes('Policy order or actions changed - apply restarts the engine'), texts());
	/* the menu stays open across the re-render - Enable is right there */
	click(btn('Enable'));
	await tick();
	ok('re-enable staged', uciGet('pol_media', 'enabled') === '1');
	ok('re-enabled policy = argv key back to committed -> metadata-only badge',
		texts().includes('Metadata only - the engine stays untouched'), texts());

	/* ==== C. edit drawer: ref validation BEFORE staging, advanced priority ==== */
	/* the menu is still open after the Enable click - Edit is right there */
	click(btn('Edit'));
	await tick();
	ok('drawer opens with the edit title', texts().includes('Edit policy: Video traffic'), texts());
	ok('drawer Close button', btn('Close') != null);
	ok('drawer proto toggles row = wg-ad-formrow spacing (#94: no negative-margin collision with the list select)',
		drawerRow('Protocols (block filters):') != null &&
		drawerRow('Protocols (block filters):').attrs.class.indexOf('wg-ad-formrow') >= 0 &&
		drawerRow('Protocols (block filters):').attrs.class.indexOf('wg-ad-chips') < 0,
		drawerRow('Protocols (block filters):') && drawerRow('Protocols (block filters):').attrs.class);
	ok('device-group chip: no group selected (honest mihomo-scope-only)', texts().includes('No group - mihomo scope only'), texts());
	ok('three selects always (group + list + action)', selects().length === 3, selects().length);
	ok('group select lists source sections with state', findAll(selects()[0], (o) => o.tag === 'option')
		.map(flat).join('|').includes('Off group (disabled)'), texts());
	/* bogus refs: validated BEFORE staging (the issue criterion) */
	fire(selects()[0], 'change', { target: { value: 'lan_nope' } });
	await tick();
	ok('missing group = inline error', texts().includes('The source group does not exist'), texts());
	ok('bogus group ref NOT staged', uciGet('pol_media', 'device_group') === '', uciGet('pol_media', 'device_group'));
	fire(selects()[0], 'change', { target: { value: 'lan_off' } });
	await tick();
	ok('unrenderable group (disabled) refused with the named reason',
		texts().includes('The source group cannot render'), texts());
	ok('unrenderable group ref NOT staged', uciGet('pol_media', 'device_group') === '');
	fire(selects()[1], 'change', { target: { value: 'list_nope' } });
	await tick();
	ok('missing list = inline error', texts().includes('The domain list does not exist'), texts());
	ok('bogus list ref NOT staged', uciGet('pol_media', 'domainlist') === 'list_media', uciGet('pol_media', 'domainlist'));
	/* device group staging through the select (#104): argv drift = restart */
	fire(selects()[0], 'change', { target: { value: 'lan_main' } });
	await tick();
	ok('renderable group staged', uciGet('pol_media', 'device_group') === 'lan_main', uciGet('pol_media', 'device_group'));
	ok('group targeted chip + restart badge', texts().includes('Group targeted - apply restarts the engine') &&
		texts().includes('Policy order or actions changed - apply restarts the engine'), texts());
	ok('row match cell carries the group chip', texts().includes('@lan_main'), texts());
	fire(selects()[0], 'change', { target: { value: '' } });
	await tick();
	ok('group cleared -> metadata-only badge back (name is the only metadata)',
		uciGet('pol_media', 'device_group') === '' &&
		texts().includes('Metadata only - the engine stays untouched'), texts());
	/* advanced collapse: manual priority */
	ok('Advanced collapse button', btn('Advanced') != null);
	click(btn('Advanced'));
	await tick();
	ok('advanced reveals the priority editor', inputByPh('Priority (lower = earlier)') != null, texts());
	ok('priority prefilled', inputByPh('Priority (lower = earlier)').value === '10');
	type(inputByPh('Priority (lower = earlier)'), '5');
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Set')[0]);
	await tick();
	ok('priority 5 staged via Set', uciGet('pol_media', 'priority') === '5', uciGet('pol_media', 'priority'));
	type(inputByPh('Priority (lower = earlier)'), 'abc');
	click(findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Set')[0]);
	await tick();
	ok('non-numeric priority rejected, nothing staged', texts().includes('Priority must be a whole number.') &&
		uciGet('pol_media', 'priority') === '5', uciGet('pol_media', 'priority'));
	click(btn('Hide advanced'));
	await tick();
	ok('advanced collapsed again', inputByPh('Priority (lower = earlier)') == null);
	/* protocol toggles: the block filters, last-protocol guard */
	const protoBtn = (label) => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n).trim() === label &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('cbi-button') >= 0)[0];
	click(protoBtn('UDP'));
	await tick();
	ok('UDP toggle stages tcp+udp', uciGet('pol_media', 'proto') === 'tcp udp', uciGet('pol_media', 'proto'));
	click(protoBtn('TCP'));
	await tick();
	ok('TCP uncheck leaves udp', uciGet('pol_media', 'proto') === 'udp', uciGet('pol_media', 'proto'));
	click(protoBtn('UDP'));
	await tick();
	ok('last protocol guarded', texts().includes('At least one protocol is required.') &&
		uciGet('pol_media', 'proto') === 'udp', uciGet('pol_media', 'proto'));
	click(protoBtn('UDP'));
	await tick();
	/* action -> strategy: the profile select appears, refs validated */
	fire(selects()[2], 'change', { target: { value: 'strategy' } });
	await tick();
	ok('strategy action reveals the profile select (4 selects)', selects().length === 4, selects().length);
	ok('strategy without profile = inline hint', texts().includes('Strategy policies need a strategy profile.'), texts());
	fire(selects()[3], 'change', { target: { value: 'prof_nope' } });
	await tick();
	ok('missing profile = inline error', texts().includes('The strategy profile does not exist'), texts());
	ok('bogus profile ref NOT staged', uciGet('pol_media', 'profile') === '', uciGet('pol_media', 'profile'));
	fire(selects()[3], 'change', { target: { value: 'prof_split' } });
	await tick();
	ok('valid profile staged', uciGet('pol_media', 'profile') === 'prof_split', uciGet('pol_media', 'profile'));
	ok('profile hint gone', texts().includes('Strategy policies need a strategy profile.') === false);
	ok('strategy cell now names the profile', polRows()[0] && flat(polRows()[0].children[2]).includes('Split profile'),
		polRows()[0] && flat(polRows()[0].children[2]));
	click(btn('Close'));
	await tick();
	ok('drawer closed', btn('Close') == null);

	/* ==== D. new policy drawer: staged-draft validation, create ==== */
	click(btn('Add policy'));
	await tick();
	ok('drawer opens with the New policy title', texts().includes('New policy'), texts());
	click(btn('Create policy'));
	await tick();
	ok('empty name rejected', texts().includes('Enter a policy name.'));
	ok('nothing staged on invalid create', stagedPolSids().length === 1, stagedPolSids());
	type(inputByPh('Policy name'), 'Chat domains');
	click(btn('Create policy'));
	await tick();
	ok('missing list rejected on create', texts().includes('The domain list does not exist'), texts());
	fire(selects()[1], 'change', { target: { value: 'list_media' } });
	await tick();
	fire(selects()[2], 'change', { target: { value: 'strategy' } });
	await tick();
	click(btn('Create policy'));
	await tick();
	ok('strategy draft without profile rejected', texts().includes('Strategy policies need a strategy profile.'), texts());
	ok('still nothing staged', stagedPolSids().length === 1, stagedPolSids());
	fire(selects()[3], 'change', { target: { value: 'prof_split' } });
	await tick();
	click(btn('Create policy'));
	await tick();
	ok('policy created from the draft', stagedPolSids().includes('pol_chat_domains'), stagedPolSids());
	ok('drawer closed after create', btn('Create policy') == null && btn('Cancel') == null);
	ok('created priority = next step-10 after committed max', uciGet('pol_chat_domains', 'priority') === '15',
		uciGet('pol_chat_domains', 'priority'));
	ok('created action+profile staged', uciGet('pol_chat_domains', 'action') === 'strategy' &&
		uciGet('pol_chat_domains', 'profile') === 'prof_split');
	ok('dirty after create', ad.state.policies.dirty === true);
	ok('argv change -> restart badge', texts().includes('Policy order or actions changed - apply restarts the engine'), texts());

	/* ==== E. full cycle: raise the priority (fallback + drag) ==== */
	/* ordered now: pol_media(5), pol_chat_domains(15) */
	ok('ordered by priority', JSON.stringify(orderedSids()) === JSON.stringify([ 'pol_media', 'pol_chat_domains' ]),
		orderedSids());
	click(btnN('⋯', 1));
	await tick();
	click(btn('↑ Move up'));
	await tick();
	ok('move up renumbers to step-10 (chat first)', JSON.stringify(orderedSids()) ===
		JSON.stringify([ 'pol_chat_domains', 'pol_media' ]) &&
		uciGet('pol_chat_domains', 'priority') === '10' && uciGet('pol_media', 'priority') === '20',
		{ order: orderedSids(), chat: uciGet('pol_chat_domains', 'priority'), media: uciGet('pol_media', 'priority') });
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('apply #1 committed', SERVER.applies === 1, SERVER.applies);
	ok('notification: configuration applied', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Configuration applied')));
	const conf1 = SERVER.committed['wanguard-antidpi'];
	ok('committed order: chat raised to 10, media 20', conf1.pol_chat_domains.priority === '10' &&
		conf1.pol_media.priority === '20', { chat: conf1.pol_chat_domains.priority, media: conf1.pol_media.priority });
	ok('committed strategy fields', conf1.pol_chat_domains.action === 'strategy' &&
		conf1.pol_chat_domains.profile === 'prof_split' && conf1.pol_media.proto === 'udp' &&
		conf1.pol_media.device_group === '');
	/* apply ran the whole chain: dirty reset + editor reset; the CLI's
	 * status reads committed truth (the dynamic stub), the config-change
	 * flag rebuilds the editor tab - the chip is fresh right away */
	await ad.refresh(); ad.update();
	ok('apply #1: status reflects 2 rendered blocks', chips().includes('2 rendered'), chips());
	ok('apply #1: no unsaved edits', texts().includes('No unsaved edits.'));

	/* ==== F. drag reorder (HTML5 events, same renumber) ==== */
	const rowsNow = polRows();
	fire(rowsNow[1], 'dragstart');
	fire(rowsNow[0], 'dragover', { preventDefault() {} });
	fire(rowsNow[0], 'drop');
	await tick();
	ok('drag drop reorders (media lands before chat) + renumbers',
		JSON.stringify(orderedSids()) === JSON.stringify([ 'pol_media', 'pol_chat_domains' ]) &&
		uciGet('pol_media', 'priority') === '10' && uciGet('pol_chat_domains', 'priority') === '20',
		{ order: orderedSids(), media: uciGet('pol_media', 'priority') });
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard restores the committed order', JSON.stringify(orderedSids()) ===
		JSON.stringify([ 'pol_chat_domains', 'pol_media' ]) &&
		uciGet('pol_chat_domains', 'priority') === '10', orderedSids());

	/* ==== G. search filter ==== */
	type(inputByPh('Search policies'), 'chat');
	fire(inputByPh('Search policies'), 'change', { target: { value: 'chat' } });
	await tick();
	ok('search narrows to the matching row', polRows().length === 1 &&
		flat(polRows()[0]).includes('Chat domains'), polRows().map(flat));
	type(inputByPh('Search policies'), 'zzz');
	fire(inputByPh('Search policies'), 'change', { target: { value: 'zzz' } });
	await tick();
	ok('no match = honest empty line', texts().includes('No policies match the search.'), texts());
	type(inputByPh('Search policies'), '');
	fire(inputByPh('Search policies'), 'change', { target: { value: '' } });
	await tick();
	ok('cleared search restores both rows', polRows().length === 2, polRows().length);

	/* ==== H. metadata-only badge + the cross-tab reload chip ==== */
	/* ordered: chat(10) first, media(20) - rename the chat policy */
	click(btnN('⋯', 0));
	await tick();
	click(btn('Edit'));
	await tick();
	ok('drawer on the chat policy', texts().includes('Edit policy: Chat domains'), texts());
	type(inputByPh('Policy name'), 'Chat policy');
	click(btn('Close'));
	await tick();
	ok('name-only edit on committed truth -> metadata-only badge',
		texts().includes('Metadata only - the engine stays untouched'), texts());
	ok('metadata-only: no restart badge', texts().includes('Policy order or actions changed - apply restarts the engine') === false);
	/* the user path for list-content edits: stage them on the Domain lists
	 * tab, come back - the policies apply card shows the reload chip */
	ad.switchTab('domains');
	await tick(); await tick();
	type(inputByPh('domain.example'), 'gamma.example');
	click(btn('Add domain'));
	await tick();
	ok('domains tab staged the new domain', uciGet('whitelist', 'domains').includes('gamma.example'));
	ad.switchTab('policies');
	await tick(); await tick();
	ok('staged list edit shows the reload chip', texts().includes('Domain list edits apply via reload - live connections stay up'), texts());
	ok('reload chip rides the metadata-only state (no restart claim)',
		texts().includes('Metadata only - the engine stays untouched'), texts());
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick();
	ok('apply #2 committed', SERVER.applies === 2, SERVER.applies);
	ok('committed renamed policy + staged domain', SERVER.committed['wanguard-antidpi'].pol_chat_domains.name === 'Chat policy' &&
		SERVER.committed['wanguard-antidpi'].whitelist.domains.includes('gamma.example'),
		{ name: (SERVER.committed['wanguard-antidpi'].pol_chat_domains || {}).name,
			domains: (SERVER.committed['wanguard-antidpi'].whitelist || {}).domains });
	await ad.refresh(); ad.update();

	/* ==== I. two-step delete + guard ==== */
	/* ordered: chat(10) first, media(20) - delete the chat policy */
	click(btn('⋯'));
	await tick();
	click(btn('Delete'));
	await tick();
	ok('two-step delete arms', texts().includes('Confirm delete?'));
	click(btn('Confirm delete?'));
	await tick();
	ok('delete staged client-side only', stagedPolSids().includes('pol_chat_domains') === false &&
		polSids().includes('pol_chat_domains') === true, { staged: stagedPolSids(), committed: polSids() });
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discarded delete restores the policy', stagedPolSids().includes('pol_chat_domains') === true);

	/* ==== J. the domains tab protects referenced lists (#87 guard) ==== */
	ad.switchTab('domains');
	await tick(); await tick();
	click(btn('Delete list'));
	await tick();
	ok('referenced list delete = inline guard', texts().includes('Referenced by 2 policy(s) - unlink them first.'), texts());
	ok('guard: delete NOT armed', btn('Confirm delete') == null, texts());

	/* ==== K. poll tick never rebuilds the tab ==== */
	ad.switchTab('policies');
	await tick(); await tick();
	click(btn('⋯'));
	await tick();
	click(btn('Edit'));
	await tick();
	const beforeTick = ad.state.bodyNode.firstChild;
	await ad.refresh(); ad.update();
	ok('poll tick leaves the policies DOM untouched', ad.state.bodyNode.firstChild === beforeTick);
	click(btn('Close'));
	await tick();
	ok('drawer cancel drops nothing (edit mode stages are separate)', ad.state.policies.editor === null);

	/* ==== L. uci load failure = honest warn card ==== */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('policies');
	await tick(); await tick();
	ok('uci load failure renders the warn card', texts().includes('The configuration could not be read'));
});

/* ==================== #88: Tests & Logs ==================== */

suite('#88 tests: counters delta, debug toggle, log viewer, degradations', async () => {
	function buildDoc() {
		const conf = SERVER.committed['wanguard-antidpi'];
		const secs = Object.keys(conf).filter((s) => conf[s]['.type'] === 'policy')
			.sort((a, b) => (parseInt(conf[a].priority, 10) || 0) - (parseInt(conf[b].priority, 10) || 0))
			.map((sid) => {
				const c = conf[sid];
				return {
					id: sid, name: c.name, priority: c.priority, domainlist: c.domainlist,
					proto: (c.proto || '').split(' ').filter((t) => t.length),
					action: c.action, profile: c.profile, device_group: c.device_group,
					enabled: c.enabled != '0'
				};
			});
		const rendered = secs.filter((s) => s.enabled).length;
		return JSON.stringify({
			service: { enabled: true, pid: '9', uptime_s: 9 },
			engine: { pid: '9', version: 'nfqws2 v1.0.6', profiles: 1,
				profile_sections: [ { id: 'prof_split', name: 'Split profile', proto: [ 'tcp' ], enabled: true, words: 3 } ],
				policies: rendered,
				policy_sections: secs,
				hostlists: [ '/usr/share/wanguard-antidpi/lists/list_media.hosts' ],
				running_argv: null },
			nft: { table_present: true, counters: NFT },
			tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
			whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
			mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
			pending: { count: 0, sections: [] },
			events: [], degraded: {}
		});
	}

	/* mutable queue counters - every buildDoc() re-serializes them, so each
	 * tick parses FRESH objects (the prevCounters aliasing contract) */
	let NFT = { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } };
	/* the events stub: mode 'ok' | 'degraded' | 'fail'; echoes the filter */
	let EVENTS_MODE = 'ok';
	let LAST_EVENTS_ARGS = null;
	const EVENTS_LINES = {
		engine: [
			'Thu Nov 12 10:00:01 2026 kern.warn kernel: nfqws2 verdict drop line 1',
			'Thu Nov 12 10:01:02 2026 daemon.info wanguard-antidpi: init step 2 done'
		],
		nfqws2: [
			'Thu Nov 12 10:00:01 2026 kern.warn kernel: nfqws2 verdict drop line 1'
		],
		antidpi: [
			'Thu Nov 12 10:01:02 2026 daemon.info wanguard-antidpi: init step 2 done'
		],
		mihomo: [
			'Thu Nov 12 10:02:03 2026 user.warn mihomo: dial DIRECT failed warning 3'
		]
	};

	SERVER = freshServer({
		prof_split: { '.type': 'profile', name: 'Split profile', enabled: '1', proto: 'tcp',
			strategy_words: [ '--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld' ] }
	});
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: JSON.stringify({ ok: true, partial: false, steps: { engine: 'restarted' } }), stderr: '' });
		if (sub === 'events') {
			LAST_EVENTS_ARGS = params.slice();
			if (EVENTS_MODE === 'fail')
				return Promise.resolve({ code: 2, stdout: '', stderr: 'logread: permission denied' });
			let filter = 'engine';
			(params || []).forEach((a) => {
				if (typeof a === 'string' && a.indexOf('--filter=') === 0) filter = a.slice(9);
			});
			const lines = EVENTS_MODE === 'degraded' ? [] : (EVENTS_LINES[filter] || []);
			return Promise.resolve({ code: 0, stdout: JSON.stringify({
				available: EVENTS_MODE !== 'degraded', filter: filter, tail: 50, lines: lines
			}), stderr: '' });
		}
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	/* ==== A. tab opens: counters / validation / debug / log cards ==== */
	ad.switchTab('tests');
	await tick(); await tick();

	ok('counters card renders', texts().includes('Queue counters'), texts());
	ok('table headers with delta columns', texts().includes('Packets') &&
		texts().includes('Δ packets') && texts().includes('Bytes') && texts().includes('Δ bytes'), texts());
	/* #154: load() + the render tick = two status documents with equal
	 * counters - the honest delta is +0 (the old aliasing showed a dash) */
	ok('two polls, idle queue: +0 deltas', texts().includes('+0') && !/\+[1-9]/.test(texts()), texts());
	ok('TCP/UDP rule rows', texts().includes('TCP (443) queue') && texts().includes('UDP (443) queue'), texts());
	/* #154: per-tick holders must be real elements - a fragment empties on
	 * insert and the patches land in a detached node (the harness DOM does
	 * not model that, so pin the holder kind) */
	ok('counters holder is an element', ad.state.tests.countersHost && ad.state.tests.countersHost.tag === 'div', ad.state.tests.countersHost && ad.state.tests.countersHost.tag);
	ok('probe holder is an element', ad.state.tests.probeHost && ad.state.tests.probeHost.tag === 'div', ad.state.tests.probeHost && ad.state.tests.probeHost.tag);

	ok('validation panel reused (Run checks + effectiveness row)', btn('Run checks') != null &&
		texts().includes('Strategy effectiveness') &&
		texts().includes('predates the probe'), texts());
	ok('validation honest: Not run yet', texts().includes('Not run yet.'), texts());

	ok('debug card renders', texts().includes('Engine verbose logging'), texts());
	ok('debug off chip', chips().includes('Verbose logging is off'), chips());
	ok('toggle button in off state', btn('Turn on verbose logging') != null);
	ok('apply disabled without a staged flip', btn('Apply changes') != null &&
		btn('Apply changes').attrs.disabled === '');
	ok('debug nature hint', texts().includes('Diagnostic surface, not a resting state'), texts());

	ok('log card renders', texts().includes('Syslog tail'), texts());
	ok('filter select with 4 options', selects().length === 1 &&
		selects()[0].children.filter((o) => o.tag === 'option').length === 4, selects().length);
	ok('refresh button + not-fetched hint', btn('Refresh') != null && texts().includes('Not fetched yet.'), texts());
	ok('copy button hidden without a snapshot', btn('Copy') == null);
	ok('CLI-side bound hint', texts().includes('The filter and the 50-line bound run on the router'), texts());

	/* ==== B. counters delta per tick; log/debug DOM survive ==== */
	const dbgBtnBefore = btn('Turn on verbose logging');
	NFT = { tcp: { packets: 15, bytes: 2000 }, udp: { packets: 4, bytes: 700 } };
	await ad.refresh(); ad.update();
	await tick();
	ok('delta after tick 2: +14 packets', texts().includes('+14'), texts());
	ok('delta after tick 2: +1999 bytes', texts().includes('+1999'), texts());
	ok('processing chip went active', hchips().includes('Handling traffic'), hchips());
	ok('debug editor survived the tick patch', btn('Turn on verbose logging') === dbgBtnBefore,
		{ same: btn('Turn on verbose logging') === dbgBtnBefore });

	/* ==== C. debug toggle: staged flip -> restart badge -> shared apply ==== */
	click(btn('Turn on verbose logging'));
	await tick();
	ok('debug staged to 1', uciGet('engine', 'debug') === '1', uciGet('engine', 'debug'));
	ok('restart badge on the staged flip',
		chips().includes('The debug flag rides the engine argv - apply restarts the engine'), chips());
	ok('apply enabled with the staged flip', btn('Apply changes') != null &&
		btn('Apply changes').attrs.disabled == null,
		btn('Apply changes') && btn('Apply changes').attrs.disabled);
	/* idempotency: on -> off -> on ends at the same staged value */
	click(btn('Turn off verbose logging'));
	await tick();
	ok('toggle back staged 0 (reversible)', uciGet('engine', 'debug') === '0');
	ok('badge gone at committed value', chips().includes('The debug flag rides the engine argv - apply restarts the engine') === false);
	click(btn('Turn on verbose logging'));
	await tick();
	ok('re-toggle idempotent (still 1)', uciGet('engine', 'debug') === '1');
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick(); await tick();
	ok('debug apply #1 committed', SERVER.applies === 1, SERVER.applies);
	ok('debug apply notification', UI._notes.some((n) => n[1].includes('Configuration applied')), UI._notes);
	ok('committed debug = 1', SERVER.committed['wanguard-antidpi'].engine.debug === '1',
		SERVER.committed['wanguard-antidpi'].engine.debug);
	/* the configChanged rebuild re-reads origDebug -> ON state, no badge */
	await tick();
	ok('verbose ON chip after apply', chips().includes('Verbose logging is ON - turn it off when done'), chips());
	ok('no restart badge at committed ON', chips().includes('The debug flag rides the engine argv - apply restarts the engine') === false, chips());
	ok('toggle now offers off', btn('Turn off verbose logging') != null);
	/* turn it back off (the issue: "снимается обратно") */
	click(btn('Turn off verbose logging'));
	await tick();
	UI._notes.length = 0;
	click(btn('Apply changes'));
	await tick(); await tick(); await tick(); await tick();
	ok('debug apply #2 committed', SERVER.applies === 2, SERVER.applies);
	ok('committed debug back to 0', SERVER.committed['wanguard-antidpi'].engine.debug === '0',
		SERVER.committed['wanguard-antidpi'].engine.debug);
	await tick();
	ok('off chip restored', chips().includes('Verbose logging is off'), chips());

	/* ==== D. log fetch + copy + filter switch ==== */
	click(btn('Refresh'));
	await tick(); await tick();
	ok('log fetched: engine lines rendered', texts().includes('nfqws2 verdict drop line 1') &&
		texts().includes('wanguard-antidpi: init step 2 done'), texts());
	ok('mihomo line NOT in the engine snapshot', texts().includes('mihomo: dial DIRECT failed') === false);
	ok('copy button appears with a snapshot', btn('Copy') != null);
	ok('events exec carried the default filter+tail', JSON.stringify(LAST_EVENTS_ARGS) ===
		JSON.stringify([ 'events', '--json', '--filter=engine', '--tail=50' ]), LAST_EVENTS_ARGS);
	/* copy through the execCommand fallback */
	global.document.execCommand = () => true;
	UI._notes.length = 0;
	click(btn('Copy'));
	await tick();
	ok('copy success toast', UI._notes.some((n) => n[0] === 'info' && n[1].includes('Log copied to the clipboard')), UI._notes);
	ok('copy used a textarea select', global.document._selected != null &&
		global.document._selected.value.includes('nfqws2 verdict drop line 1'));
	/* filter switch: an explicit re-fetch carries the new filter */
	fire(selects()[0], 'change', { target: { value: 'mihomo' } });
	await tick();
	ok('filter select switched', selects()[0].value === 'mihomo');
	click(btn('Refresh'));
	await tick(); await tick();
	ok('mihomo fetch carried --filter=mihomo', LAST_EVENTS_ARGS.indexOf('--filter=mihomo') >= 0, LAST_EVENTS_ARGS);
	ok('mihomo snapshot rendered', texts().includes('mihomo: dial DIRECT failed warning 3'), texts());
	ok('previous engine lines gone', texts().includes('nfqws2 verdict drop line 1') === false);

	/* ==== E. degraded: logread absent + rpc failure keep the snapshot ==== */
	EVENTS_MODE = 'degraded';
	click(btn('Refresh'));
	await tick(); await tick();
	ok('logread-absent honest card', texts().includes('logread is unavailable on this system'), texts());
	EVENTS_MODE = 'fail';
	click(btn('Refresh'));
	await tick(); await tick();
	ok('rpc failure surfaced', texts().includes('The log fetch failed: logread: permission denied'), texts());
	EVENTS_MODE = 'ok';
	click(btn('Refresh'));
	await tick(); await tick();
	ok('recovery re-renders the snapshot', findByClass(ad.state.bodyNode, 'wg-ad-log') != null &&
		texts().includes('mihomo: dial DIRECT failed warning 3'), texts());

	/* ==== F. tick immutability with a fetched log ==== */
	const preNow = findByClass(ad.state.bodyNode, 'wg-ad-log');
	NFT = { tcp: { packets: 30, bytes: 4000 }, udp: { packets: 9, bytes: 1400 } };
	await ad.refresh(); ad.update();
	await tick();
	ok('log pre survives the tick', findByClass(ad.state.bodyNode, 'wg-ad-log') === preNow);
	ok('counters patched to the fresh window', texts().includes('+15'), texts());

	/* ==== G. uci load failure: debug card degrades, the tab stays alive ==== */
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	SERVER.failLoad = 'permission denied';
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('tests');
	await tick(); await tick();
	ok('debug card degrades honestly', texts().includes('The configuration could not be read'), texts());
	ok('counters still alive on uci failure', texts().includes('Queue counters'), texts());
	ok('log card still alive on uci failure', texts().includes('Syslog tail'), texts());
	ok('validation still alive on uci failure', btn('Run checks') != null);
});

/* ==================== #128: strategy library picker ==================== */

/* the drawer pulls the shipped catalog on demand (`presets --json`) and
 * renders it as cards with the filters; the tier-0 generic presets answer
 * when the CLI predates the surface (the raw editor always works). The
 * full cycle drives every catalog word entry: card -> Use -> Create ->
 * the staged words must be byte-exact the catalog. */
suite('#128 library picker: header, cards, filters, Use, note/preset, advanced, degradation', async () => {
	const CAT_SRC = fs.readFileSync(path.join(REPO, 'router', 'strategies.json'), 'utf8');
	const CAT = JSON.parse(CAT_SRC);
	const ENTRIES = CAT.strategies;
	const WORD_ENTRIES = ENTRIES.filter((e) => Array.isArray(e.words));
	let STATUS_DOC = JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.8', profiles: 0, profile_sections: [], hostlists: [], running_argv: null },
		nft: { table_present: true, counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24, cron: { ok: true, lines: 1 } },
		whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true, running: true, api: null, config: '/x', config_missing: false },
		pending: { count: 0, sections: [] },
		events: [], degraded: {}
	});
	let CMDLINE_OUT = BASE_CMDLINE;
	const APPLY_OK = JSON.stringify({ ok: true, partial: false, steps: { engine: 'restarted' } });
	let presetsMode = 'ok';

	SERVER = freshServer();
	UCI = makeUci(SERVER);
	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: STATUS_DOC, stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: CMDLINE_OUT, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		if (sub === 'presets') return (presetsMode === 'ok')
			? Promise.resolve({ code: 0, stdout: CAT_SRC, stderr: '' })
			: Promise.resolve({ code: 2, stdout: '', stderr: 'wanguard-antidpi: unknown command: presets' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	const stagedSids = () => ad.profilesModel().sections.map((p) => p.sid);
	const cards = () => findAll(ad.state.bodyNode, (n) => n.attrs && typeof n.attrs.class === 'string' &&
		n.attrs.class.split(' ').indexOf('wg-ad-libcard') >= 0);
	const cardByTitle = (title) => cards().filter((c) => {
		const s = findAll(c, (n) => n.tag === 'strong')[0];
		return s && flat(s) === title;
	})[0] || null;
	const cardBtn = (card, label) => card && findAll(card, (n) => n.tag === 'button' && flat(n) === label)[0] || null;
	/* the library filter row (scoped: the drawer's own proto toggle row also
	 * carries TCP/QUIC buttons) */
	const filterRow = () => findAll(ad.state.bodyNode, (n) => n.tag === 'div' &&
		typeof n.attrs.class === 'string' && n.attrs.class.indexOf('wg-ad-formrow') >= 0 &&
		findAll(n, (c) => c.tag === 'select').length > 0)[0] || null;
	const protoFilterBtn = (label) => { const r = filterRow();
		return (r && findAll(r, (n) => n.tag === 'button' && flat(n) === label)[0]) || null; };
	const advBtn = () => btnSub('Advanced: strategy words');
	const editBtn = (idx) => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit')[idx || 0] || null;
	const NOTE_PH = 'Note (optional - a remark for future you)';

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	const header = v.render();
	await ad.refresh(); ad.update();

	/* ==== A. the header button: Profiles + the drawer in one click ==== */
	/* #160: the header entry point is gone - the Profiles tab owns New profile */
	ok('no header + New profile (#160)', findAll(header, (n) => n.tag === 'button' && flat(n) === '+ New profile').length === 0);
	ad.switchTab('profiles');
	await tick(); await tick();
	const newBtn = btn('New profile');
	ok('Profiles New profile is live (no disabled attr)', newBtn != null && newBtn.attrs.disabled === undefined, newBtn && newBtn.attrs);
	click(newBtn);
	await tick(); await tick();
	ok('header click lands on Profiles', ad.state.activeTab === 'profiles', ad.state.activeTab);
	ok('header click opens the drawer', texts().includes('New profile') && btn('Create profile') != null, texts());
	ok('library pulled on demand at drawer open', texts().includes('Strategy library'), texts());
	ok('every catalog entry renders as a card', cards().length === ENTRIES.length, [ cards().length, ENTRIES.length ]);
	ok('empty draft: origin is honest', texts().includes('Origin: no words'), texts());
	click(btn('Cancel'));
	await tick();

	/* ==== B. full cycle for every catalog word entry ==== */
	for (const e of WORD_ENTRIES) {
		click(btn('New profile'));
		await tick();
		const card = cardByTitle(e.title);
		ok(`card "${e.id}" renders with its title`, card != null, e.title);
		click(cardBtn(card, 'Use'));
		await tick();
		ok(`Use fills the draft words (${e.id})`,
			ad.state.profiles.draft.wordsText === e.words.join('\n'), ad.state.profiles.draft.wordsText);
		ok(`Use sets the draft bookmark (${e.id})`, ad.state.profiles.draft.preset === e.id, ad.state.profiles.draft.preset);
		ok(`Use sets the draft proto (${e.id})`, ad.state.profiles.draft.proto.join(',') === e.proto, ad.state.profiles.draft.proto);
		type(inputByPh('Profile name'), 'Lib ' + e.id);
		click(btn('Create profile'));
		await tick();
		const sid = 'prof_lib_' + e.id.replace(/[^a-z0-9]+/g, '_'); /* the slug contract */
		ok(`created (${e.id})`, stagedSids().includes(sid), stagedSids());
		ok(`words byte-exact from the catalog (${e.id})`,
			JSON.stringify(uciGet(sid, 'strategy_words')) === JSON.stringify(e.words), uciGet(sid, 'strategy_words'));
		ok(`preset bookmark staged (${e.id})`, uciGet(sid, 'preset') === e.id, uciGet(sid, 'preset'));
		ok(`proto staged (${e.id})`, uciGet(sid, 'proto') === e.proto, uciGet(sid, 'proto'));
	}

	/* ==== C. filters: protocol buttons + the symptom select ==== */
	click(btn('New profile'));
	await tick(); await tick();
	const sel = selects()[0];
	ok('symptom select carries all + the five catalog symptoms',
		sel && sel.children.length === CAT.symptoms.length + 1, sel && sel.children.length);
	fire(sel, 'change', { target: { value: 'site-opens-nothing' } });
	await tick();
	ok('symptom filter narrows the cards', cards().length ===
		ENTRIES.filter((e) => (e.use_when || []).indexOf('site-opens-nothing') >= 0).length, cards().length);
	fire(selects()[0], 'change', { target: { value: 'all' } });
	await tick();
	click(protoFilterBtn('QUIC'));
	await tick();
	ok('proto filter QUIC narrows the cards', cards().length ===
		ENTRIES.filter((e) => e.proto === 'quic').length, cards().length);
	fire(selects()[0], 'change', { target: { value: 'site-opens-nothing' } });
	await tick();
	ok('empty filter combination hints honestly', texts().includes('No library entries match the filters.'), texts());
	/* reset both filters - the D section needs the full catalog again */
	fire(selects()[0], 'change', { target: { value: 'all' } });
	await tick();
	click(protoFilterBtn('All'));
	await tick();
	ok('filters reset restores the cards', cards().length === ENTRIES.length, cards().length);
	click(btn('Cancel'));
	await tick();

	/* ==== D. informational entries: description-only cards ==== */
	click(btn('New profile'));
	await tick(); await tick();
	const infoEntry = ENTRIES.find((e) => e.words === null);
	const infoCard = cardByTitle(infoEntry.title);
	ok('informational card renders', infoCard != null, infoEntry.title);
	ok('informational card carries the description-only hint',
		flat(infoCard).includes('Description only - the bare function carries no fooling'), flat(infoCard));
	ok('informational card has no Use button', cardBtn(infoCard, 'Use') == null);
	ok('word entries carry Use', cardBtn(cardByTitle(WORD_ENTRIES[0].title), 'Use') != null);

	/* ==== E. note staging + the origin line on a created profile ==== */
	click(cardBtn(cardByTitle(WORD_ENTRIES[0].title), 'Use'));
	await tick();
	type(inputByPh('Profile name'), 'Noted');
	type(inputByPh(NOTE_PH), 'my test note');
	ok('origin line: from library', texts().includes('Origin: from library: TLS over TCP (generic)'), texts());
	click(btn('Create profile'));
	await tick();
	ok('note staged', uciGet('prof_noted', 'note') === 'my test note', uciGet('prof_noted', 'note'));
	const editBtns = () => findAll(ad.state.bodyNode, (n) => n.tag === 'button' && flat(n) === 'Edit');
	click(editBtns()[editBtns().length - 1]); /* the last row = prof_noted */
	await tick();
	ok('edit note prefilled from the stored option', inputByPh(NOTE_PH).value === 'my test note', inputByPh(NOTE_PH).value);
	ok('edit origin chip: from library', chips().includes('from library: TLS over TCP (generic)'), chips());
	ok('advanced header carries the word count', texts().includes('3 word(s)'), texts());
	/* an emptied note removes the option (no `option note ''` noise) */
	type(inputByPh(NOTE_PH), '');
	ok('empty note removes the option', uciGet('prof_noted', 'note') === null, uciGet('prof_noted', 'note'));
	type(inputByPh(NOTE_PH), 'updated note');
	ok('note restaged', uciGet('prof_noted', 'note') === 'updated note', uciGet('prof_noted', 'note'));

	/* ==== F. origin derivation: modified / custom ==== */
	click(advBtn());
	await tick();
	let ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=3\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('diverged words -> modified chip', chips().includes('modified'), chips());
	ok('origin line: modified + the bookmark', texts().includes('Origin: modified (bookmark: TLS over TCP (generic))'), texts());
	ok('the bookmark option stays stored', uciGet('prof_noted', 'preset') === 'tls-split', uciGet('prof_noted', 'preset'));
	click(btn('Close'));
	await tick();
	click(btn('New profile'));
	await tick();
	click(advBtn());
	await tick();
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=3\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('no bookmark -> custom chip', chips().includes('custom'), chips());
	ok('origin line: custom', texts().includes('Origin: custom'), texts());
	type(inputByPh('Profile name'), 'Manual');
	click(btn('Create profile'));
	await tick();
	ok('manual profile has no preset option', uciGet('prof_manual', 'preset') === null, uciGet('prof_manual', 'preset'));

	/* ==== G. two-step Use on an existing profile (arm is per entry) ==== */
	click(editBtn(0)); /* first row = prof_lib_tls_split (staged words) */
	await tick();
	const qcard = cardByTitle('Flood fakes next to the QUIC initial');
	click(cardBtn(qcard, 'Use'));
	await tick();
	ok('Use arms on staged words (no silent overwrite)',
		texts().includes('Confirm: replace words with "QUIC over UDP (generic)"?'), texts());
	click(cardBtn(cardByTitle('Flood fakes next to the QUIC initial'),
		'Confirm: replace words with "QUIC over UDP (generic)"?')); /* the arm re-render rebuilt the cards */
	await tick();
	ok('armed Use replaced the words', JSON.stringify(uciGet('prof_lib_tls_split', 'strategy_words')) ===
		JSON.stringify(ENTRIES.find((e) => e.id === 'quic-fake').words), uciGet('prof_lib_tls_split', 'strategy_words'));
	ok('armed Use moved the bookmark', uciGet('prof_lib_tls_split', 'preset') === 'quic-fake', uciGet('prof_lib_tls_split', 'preset'));
	click(btn('Close'));
	await tick();

	/* ==== H. degradation: an old CLI - hint + tier-0 presets, raw editor ==== */
	presetsMode = 'old';
	SERVER = freshServer();
	UCI = makeUci(SERVER);
	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('profiles');
	await tick(); await tick();
	click(btn('New profile'));
	await tick(); await tick();
	ok('degraded: the library hint shows', texts().includes('Library unavailable - update the package'), texts());
	ok('degraded: the tier-0 generic presets still answer',
		btn('TLS over TCP (generic)') != null && btn('QUIC over UDP (generic)') != null);
	ok('degraded: no cards', cards().length === 0, cards().length);
	click(btn('TLS over TCP (generic)'));
	await tick();
	ok('degraded: the tier-0 preset fills the draft', ad.state.profiles.draft.wordsText ===
		'--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=midsld', ad.state.profiles.draft.wordsText);
	type(inputByPh('Profile name'), 'Old CLI');
	click(btn('Create profile'));
	await tick();
	ok('degraded: the raw path still creates the profile', stagedSids().includes('prof_old_cli'), stagedSids());
	ok('degraded: the tier-0 bookmark still stages (entry resolvable)', uciGet('prof_old_cli', 'preset') === 'tls-split', uciGet('prof_old_cli', 'preset'));
	click(editBtn(0));
	await tick();
	ok('degraded: origin chip falls back to the tier-0 entry', chips().includes('from library: TLS over TCP (generic)'), chips());
	click(advBtn());
	await tick();
	ta = textareas()[0];
	type(ta, '--filter-udp=443\n--payload=quic_initial\n--lua-desync=fake:repeats=3\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('degraded: diverged words -> modified (compared against the tier-0 entry)', chips().includes('modified'), chips());
	click(btn('Close'));
	await tick();
	click(btn('New profile'));
	await tick();
	click(advBtn());
	await tick();
	ta = textareas()[0];
	type(ta, '--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=multisplit:pos=3\n');
	fire(ta, 'change', { target: { value: ta.value } });
	await tick();
	ok('degraded: manual profile without a bookmark derives custom', chips().includes('custom'), chips());
	type(inputByPh('Profile name'), 'Bare');
	click(btn('Create profile'));
	await tick();
	ok('degraded: manual profile has no preset option', uciGet('prof_bare', 'preset') === null, uciGet('prof_bare', 'preset'));

	/* ==== I. an unavailable fetch retries on the next drawer open ==== */
	presetsMode = 'ok';
	click(btn('New profile')); /* the sticky-unavailable state retries here */
	await tick(); await tick();
	ok('unavailable retries on the next drawer open', cards().length === ENTRIES.length, cards().length);
	click(btn('Cancel'));
	await tick();
});

/* ==================== #130: domain check + Strategy effectiveness ==================== */

suite('#130 domain check: card, progress, verdict, validation line, warnings, degradation', async () => {
	/* the mutable probe surfaces the suite drives: the fast poll reads the
	 * report document, the validation row reads the status probe key */
	let REPORT = { schema: 1, state: 'idle' };
	let PROBE_KEY = { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };
	let STRATEGY_WARNINGS = [];
	let CHECK_WARNINGS = null;  /* the apply --check --json warnings[] the route answers */
	let START_MODE = 'ok';      /* 'ok' | 'busy' | 'fail' */
	let LAST_START_ARGS = null;
	let CANCEL_CALLED = false;
	let CHECK_CALLED = 0;

	function buildDoc() {
		return JSON.stringify({
			service: { enabled: true, pid: '9', uptime_s: 9 },
			engine: { pid: '9', version: 'nfqws2 v1.0.8', profiles: 1, profile_sections: [],
				policies: 0, policy_sections: [],
				hostlists: [ '/usr/share/wanguard-antidpi/whitelist.hosts' ],
				running_argv: [ 'nfqws2', '--filter-tcp=443', '--payload=tls_client_hello' ] },
			nft: { table_present: true,
				counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
			tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24,
				cron: { ok: true, lines: 1 } },
			whitelist: { mode: 'whitelist', domains: [ 'alpha.example', 'beta.example' ],
				file: { exists: true, mtime: 1 } },
			mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true, backup: true,
				running: true, api: '0.0.0.0:9090', config: '/x', config_missing: false },
			scope: { enabled: false, sources: [] },
			pending: { count: 0, sections: [] },
			events: [],
			probe: PROBE_KEY,
			strategy_warnings: STRATEGY_WARNINGS,
			degraded: {}
		});
	}

	SERVER = freshServer();
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status')
			return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply' && params.indexOf('--check') >= 0) {
			CHECK_CALLED++;
			return Promise.resolve({ code: 0, stdout: JSON.stringify({ ok: true, checks: {}, warnings: CHECK_WARNINGS }), stderr: '' });
		}
		if (sub === 'probe' && params[1] === 'report')
			return Promise.resolve({ code: 0, stdout: JSON.stringify(REPORT), stderr: '' });
		if (sub === 'probe' && params[1] === 'start') {
			LAST_START_ARGS = params.slice();
			if (START_MODE === 'busy')
				return Promise.resolve({ code: 1, stdout: '', stderr: 'probe: a probe is already running (pid 42) - `probe cancel` or wait' });
			if (START_MODE === 'fail')
				return Promise.resolve({ code: 1, stdout: '', stderr: 'probe start: plan worst-case 200s exceeds the 120s budget - reduce domains, attempts or timeout' });
			const dom = params[params.indexOf('--domain') + 1];
			REPORT = { schema: 1, state: 'running', pid: 42, started_at: 1000, finished_at: null,
				domains: [ dom ], attempts: 2, timeout: 6, strategy_argv: [ '--filter-tcp=443' ],
				warnings: [], results: [], error: null };
			PROBE_KEY = { state: 'running', tested_at: 1000, verdicts: null,
				progress: { done: 0, total: 1 }, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe started: 1 domain(s)\n', stderr: '' });
		}
		if (sub === 'probe' && params[1] === 'cancel') {
			CANCEL_CALLED = true;
			REPORT = Object.assign({}, REPORT, { state: 'cancelled', finished_at: 1100 });
			PROBE_KEY = { state: 'cancelled', tested_at: 1000, verdicts: null, progress: null, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe: cancelled (pid 42)\n', stderr: '' });
		}
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + params.join(' ') });
	};
	RPC.routes['uci.revert'] = (conf) => { RPC._reverted = conf; return Promise.resolve({ code: 0 }); };

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	function effRow() {
		return findAll(ad.state.bodyNode, (n) => n.tag === 'tr' &&
			flat(n).indexOf('Strategy effectiveness') === 0)[0] || null;
	}
	function effMarkCls() {
		const r = effRow();
		if (!r) return null;
		const tds = r.children.filter((c) => c.tag === 'td');
		return tds.length >= 2 ? (tds[1].attrs.class || '') : null;
	}
	async function gotoTests() {
		/* a forced refresh + body render: switchTab returns early when the
		 * tab is already active, and the suite drives the CLI stubs
		 * directly - the status document must be refetched first */
		await ad.refresh();
		ad.state.activeTab = 'tests';
		ad.renderBody();
		await tick(); await tick(); await tick();
	}

	/* -- A. the card skeleton (idle): input + own-list suggestions + advanced -- */
	await gotoTests();
	ok('check card: rendered on Tests', texts().includes('Check a domain'));
	const domInput = inputByPh('Domain to check');
	ok('check card: the domain input', domInput != null);
	const dl = findAll(ad.state.bodyNode, (n) => n.tag === 'datalist')[0] || null;
	const dlVals = dl ? dl.children.map((c) => c.attrs.value) : [];
	ok('check card: suggestions from own lists (legacy + domainlist)',
		dlVals.indexOf('alpha.example') >= 0 && dlVals.indexOf('zeta.example') >= 0, dlVals);
	ok('check card: Start check button', btn('Start check') != null);
	ok('check card: no results yet - the honest hint',
		texts().includes('Not tested yet - start a check'));

	/* -- B. the idle Strategy effectiveness row (both tabs) -- */
	ok('validation row idle: muted mark + the run-a-check pointer',
		effMarkCls() != null && effMarkCls().indexOf('wg-ad-check-muted') >= 0 &&
		texts().includes('Not tested - run a domain check'));

	/* -- C. client-side validation before any rpc -- */
	type(domInput, 'not a domain');
	click(btn('Start check'));
	await tick(); await tick();
	ok('check card: invalid domain rejected inline (no rpc)',
		texts().includes('Enter a valid domain') && LAST_START_ARGS == null);

	/* -- D. Start (advanced defaults): the fast poll registers at 2 s -- */
	type(inputByPh('Domain to check'), 'Alpha.Example');
	click(btn('Start check'));
	await tick(); await tick(); await tick();
	ok('check: start rpc carries the CLI arg grammar',
		LAST_START_ARGS != null &&
		LAST_START_ARGS.join(' ') === 'probe start --domain alpha.example --attempts 2 --timeout 6',
		LAST_START_ARGS);
	const fastEntry = poll._intervals.find((p) => p[1] === 2) || null;
	ok('check: the fast poll registered at 2 s', fastEntry != null);
	ok('check: progress line while running', texts().includes('Running: 0 of 1 done'));
	ok('check: the input is locked while running', inputByPh('Domain to check').attrs.disabled === '');
	ok('check: Cancel check replaces Start while running', btn('Cancel check') != null && btn('Start check') == null);

	/* -- E. mid-run progress from the report -- */
	REPORT = Object.assign({}, REPORT, { results: [ { domain: 'alpha.example',
		route: { state: 'direct', chain: 'DIRECT', detail: null },
		plain: { class: 'tls_drop', mixed: false, attempts: [] },
		desync: null, verdict: null, reason: null } ] });
	const fastCb = fastEntry[0];
	await fastCb(); await tick();
	ok('check: the report poll fetched the mid-run results',
		texts().includes('Running: 1 of 1 done') && texts().includes('alpha.example') &&
		texts().includes('tls_drop'));

	/* -- F. cancel: the rpc fires, the poll removes itself, the row flips -- */
	click(btn('Cancel check'));
	await tick(); await tick(); await tick(); await tick();
	ok('check: cancel rpc fired', CANCEL_CALLED);
	ok('check: the fast poll removed itself after the job ended',
		!poll._intervals.some((p) => p[1] === 2));
	ok('validation row cancelled: the honest interrupted-class state',
		texts().includes('The last check was cancelled before completion'));

	/* -- G. done + helps + current strategy: the green verdict state -- */
	PROBE_KEY = { state: 'done', tested_at: 1700000042,
		verdicts: [ { domain: 'alpha.example', verdict: 'helps' } ],
		progress: null, strategy_current: true };
	REPORT = { schema: 1, state: 'done', pid: 42, started_at: 1700000000, finished_at: 1700000042,
		domains: [ 'alpha.example' ], attempts: 2, timeout: 6,
		strategy_argv: [ '--filter-tcp=443' ], warnings: [],
		results: [ { domain: 'alpha.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'ok', mixed: false, attempts: [] },
			verdict: 'helps', reason: 'plain tls_drop, desync ok' } ],
		error: null };
	await gotoTests();
	ok('validation row helps: ok mark + the N of M line',
		effMarkCls().indexOf('wg-ad-check-ok') >= 0 &&
		texts().includes('Helps on 1 of 1 domains'));
	ok('check results: the verdict chip', texts().includes('alpha.example: helps'));
	ok('check results: the legs table (plain/desync/route)',
		texts().includes('Without strategy') && texts().includes('With current strategy') &&
		texts().includes('tls_drop') && texts().includes('DIRECT'));
	ok('check triage: Re-run / Check another domain / Try another strategy',
		btn('Re-run') != null && btn('Check another domain') != null &&
		btn('Try another strategy') != null);
	click(btn('Try another strategy'));
	await tick();
	ok('check triage: Try another strategy lands on Profiles', ad.state.activeTab === 'profiles');
	await gotoTests();

	/* -- H. stale strategy: the run predates the current argv -- */
	PROBE_KEY = Object.assign({}, PROBE_KEY, { strategy_current: false });
	await gotoTests();
	ok('validation row stale strategy: muted + the re-run pointer',
		effMarkCls().indexOf('wg-ad-check-muted') >= 0 &&
		texts().includes('Not tested for the current strategy'));
	/* #156: the check card says the result is history and mutes the verdict */
	ok('#156 stale result banner', texts().includes('This result is from an earlier strategy'), texts());
	ok('#156 no live-verdict hint on a stale result', !texts().includes('The verdict is valid for the strategy that was live during the check.'), texts());

	/* -- I. error state: not testable on this device -- */
	PROBE_KEY = { state: 'error', tested_at: 1700000000, verdicts: null,
		progress: null, strategy_current: null, error: 'the mihomo mixed-port is missing' };
	await gotoTests();
	ok('validation row error: FAILED mark + the reason',
		effMarkCls().indexOf('wg-ad-check-fail') >= 0 &&
		texts().includes('Not testable on this device: the mihomo mixed-port is missing'));

	/* -- J. interrupted (a dead worker behind a running report) -- */
	PROBE_KEY = { state: 'interrupted', tested_at: 1700000000, verdicts: null,
		progress: null, strategy_current: null };
	await gotoTests();
	ok('validation row interrupted', texts().includes('The last check was interrupted - re-run it'));

	/* -- K. degradation: an old CLI without the probe key -- */
	PROBE_KEY = null;
	await gotoTests();
	ok('degradation: validation row names the old package',
		texts().includes('predates the probe - update the package'));
	ok('degradation: the check card degrades instead of failing',
		texts().includes('predates the domain check') && btn('Start check') == null);
	PROBE_KEY = { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };

	/* -- L. start failures carry the CLI's own reason -- */
	await gotoTests();
	START_MODE = 'busy';
	type(inputByPh('Domain to check'), 'alpha.example');
	click(btn('Start check'));
	await tick(); await tick(); await tick();
	ok('check: a busy slot surfaces the CLI reason inline',
		texts().includes('a probe is already running'));
	START_MODE = 'fail';
	click(btn('Start check'));
	await tick(); await tick();
	ok('check: a budget rejection surfaces the CLI reason inline',
		texts().includes('exceeds the 120s budget'),
		JSON.stringify({ err: ad.state.tests.probe.error, args: LAST_START_ARGS,
			t: texts().slice(0, 150) }));
	START_MODE = 'ok';

	/* -- M. advanced fields ride the start call -- */
	click(btn('Advanced: attempts and timeout'));
	await tick();
	type(inputByPh('Attempts (1-3)'), '9');
	type(inputByPh('Timeout seconds (3-10)'), 'alpha.example');
	click(btn('Start check'));
	await tick(); await tick();
	ok('check: advanced attempts validated client-side',
		texts().includes('Attempts must be a number 1-3'));
	type(inputByPh('Attempts (1-3)'), '3');
	type(inputByPh('Timeout seconds (3-10)'), '3');
	click(btn('Start check'));
	await tick(); await tick(); await tick();
	ok('check: valid advanced values ride the rpc',
		LAST_START_ARGS.join(' ') === 'probe start --domain alpha.example --attempts 3 --timeout 3',
		LAST_START_ARGS);
	/* drain the running state the start stub produced */
	click(btn('Cancel check'));
	await tick(); await tick(); await tick(); await tick();

	/* -- N2. the triage semantics (the live-acceptance feedback): Re-run
	 *    re-runs the LAST CHECKED domains whatever the input holds; a
	 *    stale error clears as soon as the input is edited; a 0-of-N
	 *    verdict is muted, not FAILED -- */
	PROBE_KEY = { state: 'done', tested_at: 1700000500,
		verdicts: [ { domain: 'alpha.example', verdict: 'helps' } ],
		progress: null, strategy_current: true };
	REPORT = { schema: 1, state: 'done', pid: 42, started_at: 1700000450, finished_at: 1700000500,
		domains: [ 'alpha.example' ], attempts: 2, timeout: 6,
		strategy_argv: [ '--filter-tcp=443' ], warnings: [],
		results: [ { domain: 'alpha.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'ok', mixed: false, attempts: [] },
			verdict: 'helps', reason: 'plain tls_drop, desync ok' } ],
		error: null };
	await gotoTests();
	ok('triage: the finished run shows the triage actions', btn('Re-run') != null);
	type(inputByPh('Domain to check'), 'zz');
	click(btn('Start check'));
	await tick(); await tick();
	ok('triage: an invalid input shows the inline error',
		texts().includes('Enter a valid domain'));
	type(inputByPh('Domain to check'), 'alpha.example');
	await tick();
	ok('triage: editing the input clears the stale inline error',
		!texts().includes('Enter a valid domain'));
	/* the dismissal must be surgical: the input node survives (a full
	 * re-render would drop the focus mid-typing - the live-acceptance
	 * lesson) */
	ok('triage: the error dismissal kept the input node',
		ad.state.tests.probe.domainNode != null &&
		inputByPh('Domain to check') === ad.state.tests.probe.domainNode);
	/* Re-run: the report plan, not the (now empty) input */
	type(inputByPh('Domain to check'), '');
	click(btn('Re-run'));
	await tick(); await tick();
	ok('triage: Re-run uses the report plan, not the (empty) input',
		LAST_START_ARGS.join(' ').indexOf('probe start --domain alpha.example ') == 0,
		LAST_START_ARGS);
	/* drain the running state */
	click(btn('Cancel check'));
	await tick(); await tick(); await tick(); await tick();
	/* a datalist pick commits the value WITHOUT an 'input' event in some
	 * browsers - only 'change' fires; Start must read the live input
	 * (the real pick sets the input value itself - emulated here) */
	ad.state.tests.probe.domainNode.value = 'x.example';
	fire(ad.state.tests.probe.domainNode, 'change', { target: { value: 'x.example' } });
	/* the REAL LuCI handler contract: createHandlerFn passes the click
	 * EVENT as the first argument (verified against the deployed ui.js -
	 * handleFileBrowser(ev){ ev.target... }) - the start must sanitize it
	 * and read the live input instead (the live-acceptance root cause:
	 * [object MouseEvent] as the override -> 'Enter a valid domain' on
	 * every click) */
	const startBtn = btn('Start check');
	fire(startBtn, 'click', { target: startBtn, preventDefault: function() {} });
	await tick(); await tick();
	ok('triage: a raw click event as the argument is sanitized - the live input starts',
		LAST_START_ARGS.join(' ').indexOf('probe start --domain x.example ') == 0,
		LAST_START_ARGS);
	/* drain the running state */
	click(btn('Cancel check'));
	await tick(); await tick(); await tick(); await tick();
	/* a 0-of-N run is a measurement, not a failure: muted mark */
	PROBE_KEY = { state: 'done', tested_at: 1700000600,
		verdicts: [ { domain: 'alpha.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	await gotoTests();
	ok('validation row 0 of N: muted mark with the factual line',
		effMarkCls().indexOf('wg-ad-check-muted') >= 0 &&
		texts().includes('Helps on 0 of 1 domains'));

	/* -- N. the Strategy warnings chip: live argv + the check document -- */
	STRATEGY_WARNINGS = [ 'block 1: --lua-desync=multisplit has no --payload= before it in the block - the engine starts the function inert' ];
	await ad.refresh(); ad.update(); await tick();
	ok('warnings chip: the live-argv chip in the header',
		hchips().some((c) => c.indexOf('Strategy warnings: 1') === 0), hchips());
	STRATEGY_WARNINGS = [];
	/* the check document path: Run checks with warnings[] -> the validation card chip */
	CHECK_WARNINGS = [ 'block 2: --lua-desync=fake has no --payload= before it in the block - the engine starts the function inert' ];
	const checksBefore = CHECK_CALLED;
	const runChecksBtn = btn('Run checks');
	click(runChecksBtn);
	await tick(); await tick(); await tick(); await tick();
	ok('warnings chip: the check document carries warnings[] to the validation card',
		CHECK_CALLED > checksBefore &&
		texts().includes('Strategy warnings: 1'));
	CHECK_WARNINGS = null;
});

/* ==================== #131: fix wizard (UX2-5) ==================== */

/* the catalog the wizard's candidates read (schema 1, the same shape the
 * presets CLI ships; the ids mirror the five WIZARD_SYMPTOMS) */
const WIZ_LIB_OK = (strategies) => JSON.stringify({
	schema: 1,
	symptoms: [
		{ id: 'site-opens-nothing', label: 'A site or app does not open at all' },
		{ id: 'opens-then-stalls', label: 'It opens, then stalls or drops' },
		{ id: 'quic-app', label: 'An app or video fails (QUIC/UDP)' },
		{ id: 'broke-after-antidpi', label: 'It broke after anti-DPI was switched on' },
		{ id: 'calls-voice', label: 'Calls or voice (UDP outside 443)' }
	],
	strategies: strategies
});
const WIZ_ENTRIES = [
	{ id: 'tls-split', label: 'TLS over TCP (generic)', title: 'Split the TLS hello',
		family: 'split', proto: 'tcp', risk: 'low',
		use_when: ['site-opens-nothing', 'opens-then-stalls'],
		summary: 'Cuts the hello into segments.',
		words: ['--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multisplit:pos=midsld'] },
	{ id: 'tls-disorder', label: 'TLS out of order', title: 'Send the hello out of order',
		family: 'disorder', proto: 'tcp', risk: 'medium', use_when: ['site-opens-nothing'],
		summary: 'Reorders the hello segments.',
		words: ['--filter-tcp=443', '--payload=tls_client_hello', '--lua-desync=multidisorder:pos=midsld'] },
	{ id: 'quic-fake', label: 'QUIC fake', title: 'Fake QUIC initials',
		family: 'fake', proto: 'quic', risk: 'low', use_when: ['quic-app'],
		summary: 'Decoy initials for QUIC.',
		words: ['--filter-udp=443', '--payload=quic_initial', '--lua-desync=fake:blob=fake_default_quic:repeats=6'] },
	{ id: 'fake', label: 'Fake packets (TCP family)', title: 'Send decoys',
		family: 'fake', proto: 'tcp', risk: 'medium', use_when: ['site-opens-nothing'],
		summary: 'Description only - no usable words shipped.', words: null }
];

suite('#131 fix wizard: symptom -> measurement -> triage -> staged fixes', async () => {
	/* the committed world: post-adopt (a profile + a policy exist), the
	 * blanket mode (whitelist disabled), one domainlist with hosts */
	const EXTRAS = {
		prof_main: { '.type': 'profile', name: 'Main', proto: 'tcp',
			strategy_words: [ '--filter-tcp=443', '--payload=tls_client_hello',
				'--lua-desync=multisplit:pos=midsld' ],
			enabled: '1', color: 'gray' },
		pol_main: { '.type': 'policy', name: 'Main', priority: '10',
			domainlist: 'list_media', proto: 'tcp quic', action: 'strategy',
			profile: 'prof_main', enabled: '1' }
	};

	let REPORT = { schema: 1, state: 'idle' };
	let PROBE_KEY = { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };
	let EXPLAIN = { covered: true, source: 'catch-all', policy: null, note: 'blanket mode' };
	let EXPLAIN_CALLED = 0;
	let LAST_START_ARGS = null;

	SERVER = freshServer(EXTRAS);
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status')
			return Promise.resolve({ code: 0, stdout: STATUS({
				engine: { pid: '9', version: 'nfqws2 v1.0.8', profiles: 1, policies: 1,
					hostlists: [], running_argv: [ 'nfqws2' ] },
				probe: PROBE_KEY
			}), stderr: '' });
		if (sub === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'presets')
			return Promise.resolve({ code: 0, stdout: WIZ_LIB_OK(WIZ_ENTRIES), stderr: '' });
		if (sub === 'explain') {
			EXPLAIN_CALLED++;
			return Promise.resolve({ code: 0,
				stdout: JSON.stringify(Object.assign({ host: params[1] }, EXPLAIN, { host: params[1] })),
				stderr: '' });
		}
		if (sub === 'probe' && params[1] === 'report')
			return Promise.resolve({ code: 0, stdout: JSON.stringify(REPORT), stderr: '' });
		if (sub === 'probe' && params[1] === 'start') {
			LAST_START_ARGS = params.slice();
			const dom = params[params.indexOf('--domain') + 1];
			REPORT = { schema: 1, state: 'running', pid: 42, started_at: 1000, finished_at: null,
				domains: [dom], attempts: 2, timeout: 6,
				strategy_argv: ['--filter-tcp=443'], warnings: [], results: [], error: null };
			PROBE_KEY = { state: 'running', tested_at: 1000, verdicts: null,
				progress: { done: 0, total: 1 }, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe started: 1 domain(s)\n', stderr: '' });
		}
		if (sub === 'probe' && params[1] === 'cancel') {
			REPORT = Object.assign({}, REPORT, { state: 'cancelled', finished_at: 1100 });
			PROBE_KEY = { state: 'cancelled', tested_at: 1000, verdicts: null, progress: null, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe: cancelled (pid 42)\n', stderr: '' });
		}
		if (sub === 'apply' && params.indexOf('--check') >= 0)
			return Promise.resolve({ code: 0, stdout: JSON.stringify({ ok: true, checks: {}, warnings: [] }), stderr: '' });
		if (sub === 'apply')
			return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + params.join(' ') });
	};
	RPC.routes['uci.revert'] = (conf) => { RPC._reverted = conf; return Promise.resolve({ code: 0 }); };

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	async function gotoTests() {
		await ad.refresh();
		ad.state.activeTab = 'tests';
		ad.renderBody();
		await tick(); await tick(); await tick(); await tick();
	}
	async function drainDone(testedAt) {
		/* drive the armed fast poll once with a finished report - the tick
		 * stops the poll and rebuilds the tab (the drawer included) */
		const entry = poll._intervals.find((p) => p[1] === 2) || null;
		ok('wizard: the fast poll rides the wizard run', entry != null);
		if (!entry) return;
		await entry[0]();
		await tick(); await tick(); await tick(); await tick();
	}

	/* -- A. the entry + the drawer skeleton -- */
	ok('overview: the wizard entry button on the validation card',
		btn("What doesn't work?") != null);
	click(btn("What doesn't work?"));
	await tick(); await tick(); await tick(); await tick();
	ok('entry: switches to Tests and opens the drawer',
		ad.state.activeTab === 'tests' && ad.state.wizard.open &&
		texts().includes('Pick a symptom and the domain'));
	ok('drawer: no adopt step in the post-adopt world',
		btn('Adopt into a profile') == null);
	for (const label of ['A site does not open', 'Opens, then stalls', 'App or video (QUIC)',
		'Broke after anti-DPI', 'Calls or voice (UDP)'])
		ok('drawer: the symptom chip ' + label, btn(label) != null);
	ok('drawer: the domain input + Run check',
		inputByPh('Domain to fix') != null && btn('Run check') != null);

	/* -- B. run check: validation, coverage precheck, probe start -- */
	click(btn('Run check'));
	await tick(); await tick();
	ok('wizard: no symptom picked is caught inline (no rpc)',
		texts().includes('Pick a symptom first') && EXPLAIN_CALLED === 0 &&
		LAST_START_ARGS == null);

	/* the calls-voice immediate explanation (the design contract) */
	click(btn('Calls or voice (UDP)'));
	await tick();
	ok('calls-voice: the immediate honest explanation',
		texts().includes('outside the anti-DPI scope'));
	click(btn('A site does not open'));
	await tick();
	ok('symptom: picking another symptom drops the calls-voice note',
		!texts().includes('outside the anti-DPI scope'));

	type(inputByPh('Domain to fix'), 'not a domain');
	click(btn('Run check'));
	await tick(); await tick();
	ok('wizard: an invalid domain is caught inline (no rpc)',
		texts().includes('Enter a valid domain') && EXPLAIN_CALLED === 0 &&
		LAST_START_ARGS == null);
	type(inputByPh('Domain to fix'), 'Delta.Example');
	click(btn('Run check'));
	await tick(); await tick(); await tick(); await tick();
	ok('wizard: the coverage precheck ran before the start',
		EXPLAIN_CALLED === 1, EXPLAIN_CALLED);
	ok('wizard: the one-domain start carries the CLI grammar',
		LAST_START_ARGS != null &&
		LAST_START_ARGS.join(' ') === 'probe start --domain delta.example --attempts 2 --timeout 6',
		LAST_START_ARGS);
	ok('wizard: the measured domain is pinned (not the input buffer)',
		ad.state.wizard.domain === 'delta.example');
	ok('wizard: the running hint names the measured domain',
		texts().includes('Running the check for delta.example'));

	/* -- C. done -> the no_effect triage (covered) + candidates -- */
	REPORT = { schema: 1, state: 'done', finished_at: 1100, domains: ['delta.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'tls_drop', mixed: false, attempts: [] },
			verdict: 'no_effect',
			reason: 'both legs fail: plain tls_drop, desync tls_drop' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1100,
		verdicts: [ { domain: 'delta.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	await drainDone(1100);
	ok('wizard: the result table renders both legs',
		texts().includes('3. Result') && texts().includes('Without the strategy') &&
		texts().includes('tls_drop'));
	ok('wizard: the no_effect finding names the dead strategy',
		texts().includes('still blocked with it - the current strategy does not get through'));
	ok('wizard: candidates ordered gentle -> aggressive by risk',
		texts().indexOf('Split the TLS hello') >= 0 &&
		texts().indexOf('Split the TLS hello') < texts().indexOf('Send the hello out of order'));
	ok('wizard: the words-only filter drops the informational entry',
		!texts().includes('Description only - no usable words shipped'));
	ok('wizard: the symptom filter drops foreign-symptom entries',
		!texts().includes('Fake QUIC initials'));
	ok('wizard: the bypass alternative rides the candidate flow',
		btn('Create a bypass policy instead') != null);
	ok('wizard: check again is enabled while nothing is staged',
		btn('Check again') != null && btn('Check again').attrs.disabled == null);
	ok('wizard: no restart badge before staging',
		!texts().includes('Apply restarts the engine'));

	/* -- D. Use a candidate: profile + list + policy staged (the issue
	 *    criterion: no_effect -> new profile + policy, never a direct write) -- */
	const savesBefore = UCI._saves;
	click(btn('Use'));
	await tick(); await tick(); await tick();
	ok('wizard fix: the domain list staged with the domain',
		JSON.stringify(uciGet('list_fix_delta_example', 'domains')) === JSON.stringify(['delta.example']),
		uciGet('list_fix_delta_example', 'domains'));
	ok('wizard fix: the profile carries the entry words byte-exact',
		JSON.stringify(uciGet('prof_tls_over_tcp_generic', 'strategy_words')) ===
		JSON.stringify(WIZ_ENTRIES[0].words),
		uciGet('prof_tls_over_tcp_generic', 'strategy_words'));
	ok('wizard fix: the profile keeps the library bookmark + metadata',
		uciGet('prof_tls_over_tcp_generic', 'preset') === 'tls-split' &&
		uciGet('prof_tls_over_tcp_generic', 'proto') === 'tcp' &&
		uciGet('prof_tls_over_tcp_generic', 'enabled') === '1');
	const dbgPol = () => JSON.stringify(uciGet('pol_fix_delta_example')) + ' | all=' +
		JSON.stringify((UCI.sections('wanguard-antidpi', 'policy') || []).map((s) => s['.name']));
	ok('wizard fix: the policy targets the list + the new profile',
		uciGet('pol_fix_delta_example', 'action') === 'strategy' &&
		uciGet('pol_fix_delta_example', 'domainlist') === 'list_fix_delta_example' &&
		uciGet('pol_fix_delta_example', 'profile') === 'prof_tls_over_tcp_generic' &&
		uciGet('pol_fix_delta_example', 'proto') === 'tcp' &&
		uciGet('pol_fix_delta_example', 'priority') === '20', dbgPol());
	ok('wizard fix: the honest restart badge (the argv drifts)',
		texts().includes('Apply restarts the engine'));
	ok('wizard fix: the staged summary chip',
		texts().includes('Staged: TLS over TCP (generic) + Fix: delta.example'));
	ok('wizard fix: check again is gated until the apply',
		btn('Check again').attrs.disabled === '' &&
		texts().includes('Apply or discard the staged changes first'));

	/* -- E. Apply fix: everything through the shared pipeline -- */
	click(btn('Apply fix'));
	await tick(); await tick(); await tick(); await tick(); await tick(); await tick();
	ok('wizard apply: the shared save -> apply(5) -> CLI apply pipeline ran',
		UCI._saves === savesBefore + 1 && UCI._applyCalls.length >= 1 &&
		UI._notes.some((n) => n[1].indexOf('Configuration applied') >= 0));
	ok('wizard apply: the staged sections committed',
		SERVER.committed['wanguard-antidpi'].pol_fix_delta_example != null &&
		SERVER.committed['wanguard-antidpi'].prof_tls_over_tcp_generic != null);
	ok('wizard apply: the staged summary dropped, the badge re-armed',
		!texts().includes('Staged: TLS over TCP') &&
		!texts().includes('Apply restarts the engine'));
	ok('wizard apply: check again is enabled again',
		btn('Check again') != null && btn('Check again').attrs.disabled == null);

	/* -- F. check again rides the same path -- */
	click(btn('Check again'));
	await tick(); await tick(); await tick(); await tick();
	ok('wizard: check again re-runs the measured domain',
		LAST_START_ARGS != null &&
		LAST_START_ARGS.join(' ') === 'probe start --domain delta.example --attempts 2 --timeout 6',
		LAST_START_ARGS);
	ok('wizard: the coverage precheck rides the re-check', EXPLAIN_CALLED === 2);
	/* drain the running state the start stub produced (the check card's
	 * Cancel - the wizard reuses the same job slot) */
	click(btn('Cancel check'));
	await tick(); await tick(); await tick(); await tick(); await tick();

	/* -- G. breaks -> the bypass policy (the issue criterion) -- */
	REPORT = { schema: 1, state: 'done', finished_at: 1200, domains: ['delta.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'ok', mixed: false, attempts: [] },
			desync: { class: 'tls_reset', mixed: false, attempts: [] },
			verdict: 'breaks',
			reason: 'plain ok but desync tls_reset - the origin chokes on the desynced hello' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1200,
		verdicts: [ { domain: 'delta.example', verdict: 'breaks' } ],
		progress: null, strategy_current: true };
	await gotoTests();
	ok('breaks: the finding names the skip-the-desync direction',
		texts().includes('this domain must skip the desync'));
	ok('breaks: no candidates for a self-inflicted break',
		btn('Use') == null && btn('Create a bypass policy instead') == null);
	click(btn('Create a bypass policy'));
	await tick(); await tick(); await tick();
	ok('breaks fix: the bypass policy staged on the reused list',
		uciGet('pol_bypass_delta_example', 'action') === 'bypass' &&
		uciGet('pol_bypass_delta_example', 'proto') === 'quic tcp udp' &&
		uciGet('pol_bypass_delta_example', 'domainlist') === 'list_fix_delta_example' &&
		uciGet('pol_bypass_delta_example', 'priority') === '30',
		JSON.stringify(uciGet('pol_bypass_delta_example')) + ' | prio=' +
		uciGet('pol_bypass_delta_example', 'priority') + ' | pols=' +
		JSON.stringify((UCI.sections('wanguard-antidpi', 'policy') || []).map((s) => [s['.name'], s.priority])));
	ok('breaks fix: the restart badge (a new policy block)',
		texts().includes('Apply restarts the engine'));
	/* clean the staging for the next scenario */
	click(btn('Apply fix'));
	await tick(); await tick(); await tick(); await tick(); await tick(); await tick();

	/* -- H. dns_block -> the honest "this is not anti-DPI" (the issue
	 *    criterion) -- */
	REPORT = { schema: 1, state: 'done', finished_at: 1300, domains: ['delta.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: null,
			plain: { class: 'dns_block', mixed: false, attempts: [] },
			desync: null,
			verdict: 'not_applicable',
			reason: 'path-layer failure on both legs (dns_block) - DNS/IP level, not anti-DPI' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1300,
		verdicts: [ { domain: 'delta.example', verdict: 'not_applicable' } ],
		progress: null, strategy_current: true };
	await gotoTests();
	ok('dns_block: the honest not-anti-DPI verdict',
		texts().includes('not an anti-DPI question') &&
		texts().includes('DNS filter dashboard'));
	ok('dns_block: no fix is offered here',
		btn('Use') == null && btn('Create a bypass policy') == null &&
		btn('Create a bypass policy instead') == null);
	ok('dns_block: check again stays available',
		btn('Check again') != null);

	/* -- I. not covered -> add to list (the whitelist-mode scoping) -- */
	SERVER.committed['wanguard-antidpi'].whitelist.enabled = '1';
	UCI.unload('wanguard-antidpi');
	EXPLAIN = { covered: false, source: 'none', policy: null,
		note: 'whitelist mode - the host is outside every list and passes unmodified' };
	const DONE_NOEFFECT = () => ({ schema: 1, state: 'done', finished_at: 1400,
		domains: ['delta.example'], attempts: 2, timeout: 6,
		strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'tls_drop', mixed: false, attempts: [] },
			verdict: 'no_effect',
			reason: 'both legs fail: plain tls_drop, desync tls_drop' } ] });
	REPORT = DONE_NOEFFECT();
	PROBE_KEY = { state: 'done', tested_at: 1400,
		verdicts: [ { domain: 'delta.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	await gotoTests();
	/* a fresh measurement is what refreshes the coverage precheck (the
	 * committed world changed underneath the last one) */
	click(btn('Check again'));
	await tick(); await tick(); await tick(); await tick();
	ok('not covered: the re-check re-ran the coverage precheck',
		LAST_START_ARGS.join(' ') === 'probe start --domain delta.example --attempts 2 --timeout 6');
	REPORT = DONE_NOEFFECT();
	/* the status key must follow the finished report - the drain's render
	 * re-arms the fast poll while the STATUS doc says running, and the
	 * tick re-renders on the DONE report: a stub-frozen running key would
	 * loop (in production the CLI corrects a stale running report itself) */
	PROBE_KEY = { state: 'done', tested_at: 1400,
		verdicts: [ { domain: 'delta.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	const e2 = poll._intervals.find((p) => p[1] === 2) || null;
	if (e2) { await e2[0](); await tick(); await tick(); await tick(); await tick(); }
	ok('not covered: the finding says the strategy never applies',
		texts().includes('outside the desync scope - the strategy never applies'));
	ok('not covered: the fix is the list target + add button',
		selects().length >= 1 && btn('Add delta.example to the list') != null);
	ok('not covered: no candidates while out of scope',
		btn('Use') == null);
	click(btn('Add delta.example to the list'));
	await tick(); await tick(); await tick();
	ok('not covered fix: the domain staged into the legacy whitelist',
		(uciGet('whitelist', 'domains') || []).indexOf('delta.example') >= 0,
		uciGet('whitelist', 'domains'));
	ok('not covered fix: the honest no-restart badge (list-only edit)',
		texts().includes('Applies without an engine restart') &&
		!texts().includes('Apply restarts the engine'));
	ok('not covered fix: check again gated until the apply',
		btn('Check again').attrs.disabled === '');
});

suite('#131 fix wizard: legacy adopt (F2), degradation, honesty corners', async () => {
	let REPORT = { schema: 1, state: 'idle' };
	let PROBE_KEY = { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };
	let EXPLAIN = { covered: true, source: 'catch-all', policy: null, note: 'blanket mode' };
	let PRESETS_MODE = 'fail';
	let LAST_START_ARGS = null;

	SERVER = freshServer(); /* the legacy world: engine.nfqws2_opt words, no profile sections */
	UCI = makeUci(SERVER);

	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status')
			return Promise.resolve({ code: 0, stdout: STATUS({
				engine: { pid: '9', version: 'nfqws2 v1.0.8', profiles: 0, policies: 0,
					hostlists: [], running_argv: [ 'nfqws2', '--filter-tcp=443' ] },
				probe: PROBE_KEY
			}), stderr: '' });
		if (sub === 'engine-cmdline')
			return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'presets')
			return (PRESETS_MODE === 'ok')
				? Promise.resolve({ code: 0, stdout: WIZ_LIB_OK(WIZ_ENTRIES), stderr: '' })
				: Promise.resolve({ code: 1, stdout: '', stderr: 'presets: catalog unavailable' });
		if (sub === 'explain')
			return Promise.resolve({ code: 0,
				stdout: JSON.stringify(Object.assign({ host: params[1] }, EXPLAIN, { host: params[1] })),
				stderr: '' });
		if (sub === 'probe' && params[1] === 'report')
			return Promise.resolve({ code: 0, stdout: JSON.stringify(REPORT), stderr: '' });
		if (sub === 'probe' && params[1] === 'start') {
			LAST_START_ARGS = params.slice();
			const dom = params[params.indexOf('--domain') + 1];
			REPORT = { schema: 1, state: 'running', pid: 42, started_at: 1000, finished_at: null,
				domains: [dom], attempts: 2, timeout: 6,
				strategy_argv: ['--filter-tcp=443'], warnings: [], results: [], error: null };
			PROBE_KEY = { state: 'running', tested_at: 1000, verdicts: null,
				progress: { done: 0, total: 1 }, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe started: 1 domain(s)\n', stderr: '' });
		}
		if (sub === 'probe' && params[1] === 'cancel') {
			REPORT = Object.assign({}, REPORT, { state: 'cancelled', finished_at: 1100 });
			PROBE_KEY = { state: 'cancelled', tested_at: 1000, verdicts: null, progress: null, strategy_current: null };
			return Promise.resolve({ code: 0, stdout: 'probe: cancelled (pid 42)\n', stderr: '' });
		}
		if (sub === 'apply' && params.indexOf('--check') >= 0)
			return Promise.resolve({ code: 0, stdout: JSON.stringify({ ok: true, checks: {}, warnings: [] }), stderr: '' });
		if (sub === 'apply')
			return Promise.resolve({ code: 0, stdout: APPLY_OK_STEPS, stderr: '' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + params.join(' ') });
	};
	RPC.routes['uci.revert'] = (conf) => { RPC._reverted = conf; return Promise.resolve({ code: 0 }); };

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();

	async function gotoTests() {
		await ad.refresh();
		ad.state.activeTab = 'tests';
		ad.renderBody();
		await tick(); await tick(); await tick(); await tick();
	}

	/* -- A. F2: the legacy mode gates the wizard behind the adopt step -- */
	await gotoTests();
	click(btn("What doesn't work?"));
	await tick(); await tick(); await tick(); await tick();
	ok('legacy: the adopt step gates the wizard',
		texts().includes('Legacy strategy detected') &&
		texts().includes('no engine restart'));
	ok('legacy: no symptom/domain flow before the adopt',
		btn('A site does not open') == null && inputByPh('Domain to fix') == null);
	click(btn('Adopt into a profile'));
	await tick(); await tick(); await tick();
	ok('legacy: the adopt stages the profile with the legacy words',
		JSON.stringify(uciGet('prof_adopted_legacy', 'strategy_words')) ===
		JSON.stringify(['--filter-tcp=443', '--payload=tls_client_hello']),
		uciGet('prof_adopted_legacy', 'strategy_words'));
	ok('legacy: the adopt is argv-neutral (the honest badge)',
		texts().includes('Applies without an engine restart') &&
		!texts().includes('Apply restarts the engine'));
	ok('legacy: the wizard flow opens after the adopt',
		btn('A site does not open') != null && inputByPh('Domain to fix') != null);
	/* commit the adopt - the staged gate would block every later re-check */
	click(btn('Apply fix'));
	await tick(); await tick(); await tick(); await tick(); await tick(); await tick();
	ok('legacy: the adopt committed through the shared pipeline',
		SERVER.committed['wanguard-antidpi'].prof_adopted_legacy != null);

	/* -- B. run in the adopted world; the library degrades honestly -- */
	click(btn('A site does not open'));
	await tick();
	type(inputByPh('Domain to fix'), 'delta.example');
	click(btn('Run check'));
	await tick(); await tick(); await tick(); await tick();
	ok('legacy world: the start rode the shared path',
		LAST_START_ARGS != null &&
		LAST_START_ARGS.join(' ') === 'probe start --domain delta.example --attempts 2 --timeout 6',
		LAST_START_ARGS);
	REPORT = { schema: 1, state: 'done', finished_at: 1100, domains: ['delta.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'tls_drop', mixed: false, attempts: [] },
			verdict: 'no_effect',
			reason: 'both legs fail: plain tls_drop, desync tls_drop' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1100,
		verdicts: [ { domain: 'delta.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	const entry = poll._intervals.find((p) => p[1] === 2) || null;
	if (entry) { await entry[0](); await tick(); await tick(); await tick(); await tick(); }
	ok('library unavailable: the honest warning, no candidates, no crash',
		texts().includes('Library unavailable') && btn('Use') == null &&
		texts().includes('3. Result'));

	/* -- C. a bypass policy already owning the domain: no fix offered -- */
	EXPLAIN = { covered: false, source: 'policy',
		policy: { action: 'bypass', id: 'pol_bypass', name: 'Bypass', proto: 'tcp',
			list: 'Video domains', device_group: '' },
		note: 'bypass policy - matching traffic passes unmodified' };
	/* the coverage precheck refreshes on a fresh measurement */
	click(btn('Check again'));
	await tick(); await tick(); await tick(); await tick();
	REPORT = { schema: 1, state: 'done', finished_at: 1200, domains: ['delta.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'delta.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'tls_drop', mixed: false, attempts: [] },
			desync: { class: 'tls_drop', mixed: false, attempts: [] },
			verdict: 'no_effect',
			reason: 'both legs fail: plain tls_drop, desync tls_drop' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1200,
		verdicts: [ { domain: 'delta.example', verdict: 'no_effect' } ],
		progress: null, strategy_current: true };
	const e2 = poll._intervals.find((p) => p[1] === 2) || null;
	if (e2) { await e2[0](); await tick(); await tick(); await tick(); await tick(); }
	ok('bypass-owned: the finding points at the Policies tab',
		texts().includes('A bypass policy already passes this domain unmodified'));
	ok('bypass-owned: no fix actions here',
		btn('Use') == null && btn('Create a bypass policy') == null &&
		btn('Add delta.example to the list') == null);

	/* -- D. another domain's report does not leak into the wizard -- */
	EXPLAIN = { covered: true, source: 'catch-all', policy: null, note: 'blanket mode' };
	REPORT = { schema: 1, state: 'done', finished_at: 1300, domains: ['other.example'],
		attempts: 2, timeout: 6, strategy_argv: ['--filter-tcp=443'], warnings: [],
		results: [ { domain: 'other.example',
			route: { state: 'direct', chain: 'DIRECT', detail: null },
			plain: { class: 'ok', mixed: false, attempts: [] },
			desync: { class: 'ok', mixed: false, attempts: [] },
			verdict: 'not_needed', reason: 'both legs ok on this path' } ] };
	PROBE_KEY = { state: 'done', tested_at: 1300,
		verdicts: [ { domain: 'other.example', verdict: 'not_needed' } ],
		progress: null, strategy_current: true };
	await gotoTests();
	ok('foreign report: the wizard shows no result for an unmeasured domain',
		!texts().includes('3. Result'));

	/* -- E. close -- */
	const closeBtn = findAll(ad.state.bodyNode,
		(n) => n.tag === 'button' && flat(n) === '\u00d7')[0] || null;
	ok('drawer: the close button renders', closeBtn != null);
	click(closeBtn);
	await tick(); await tick();
	ok('drawer: close drops the wizard (the entry stays)',
		ad.state.wizard.open === false && !texts().includes('Pick a symptom and the domain'));
});

/* ==================== #132 library export/import ==================== */

suite('#132 export/import: round-trip without loss, guards, honest captions', async () => {
	const CAT_SRC = fs.readFileSync(path.join(REPO, 'router', 'strategies.json'), 'utf8');
	const WORD_ENTRIES = JSON.parse(CAT_SRC).strategies.filter((e) => Array.isArray(e.words));
	const WORD0 = WORD_ENTRIES[0];
	const WORD1 = WORD_ENTRIES[1];

	/* committed seed: two profiles (a library-derived one with the full
	 * metadata spread + a disabled custom one), two lists, one source group,
	 * two policies (a strategy policy with a device_group ref + a bypass) */
	const SEED = {
		prof_alpha: { '.type': 'profile', name: 'Alpha', proto: 'tcp',
			strategy_words: WORD0.words.slice(), enabled: '1',
			color: 'blue', note: 'works on my line', preset: WORD0.id },
		prof_beta: { '.type': 'profile', name: 'Beta', proto: 'quic',
			strategy_words: [ '--filter-udp=443', '--payload=quic_initial', '--lua-desync=fake:repeats=3' ],
			enabled: '0', color: 'orange' },
		list_media: { '.type': 'domainlist', name: 'Video domains',
			domains: [ 'zeta.example' ] },
		list_other: { '.type': 'domainlist', name: 'Other',
			domains: [ 'omega.example' ] },
		grp_office: { '.type': 'source', name: 'Office',
			networks: [ '192.0.2.0/24' ], enabled: '1' },
		pol_one: { '.type': 'policy', name: 'One', priority: '50',
			domainlist: 'list_media', proto: 'tcp', action: 'strategy',
			profile: 'prof_alpha', enabled: '1', device_group: 'grp_office' },
		pol_two: { '.type': 'policy', name: 'Two', priority: '200',
			domainlist: 'list_other', proto: 'udp', action: 'bypass', enabled: '1' }
	};

	/* the mutable probe key (#132 row chips ride the status document) */
	let PROBE_KEY = { state: 'done', tested_at: 1700000000,
		verdicts: [ { domain: 'delta.example', verdict: 'helps' } ],
		progress: null, strategy_current: true };
	let presetsMode = 'ok';
	const buildDoc = () => JSON.stringify({
		service: { enabled: true, pid: '9', uptime_s: 9 },
		engine: { pid: '9', version: 'nfqws2 v1.0.8', profiles: 0, profile_sections: [],
			policies: 0, policy_sections: [], hostlists: [], running_argv: null },
		nft: { table_present: true,
			counters: { tcp: { packets: 1, bytes: 1 }, udp: { packets: 1, bytes: 1 } } },
		tunnel: { hosts: [], entries: [], update_interval_h: 6, expire_hours: 24,
			cron: { ok: true, lines: 1 } },
		whitelist: { mode: 'blanket', domains: [], file: { exists: false, mtime: null } },
		mihomo: { state: 'installed', mark: '0x10000000', install_on_start: true,
			backup: true, running: true, api: null, config: '/x', config_missing: false },
		scope: { enabled: false, sources: [] },
		pending: { count: 0, sections: [] },
		events: [],
		probe: PROBE_KEY,
		strategy_warnings: [],
		degraded: {}
	});
	const APPLY_OK = JSON.stringify({ ok: true, partial: false, steps: { engine: 'noop' } });

	SERVER = freshServer(SEED);
	UCI = makeUci(SERVER);
	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		if (sub === 'presets') return (presetsMode === 'ok')
			? Promise.resolve({ code: 0, stdout: CAT_SRC, stderr: '' })
			: Promise.resolve({ code: 2, stdout: '', stderr: 'wanguard-antidpi: unknown command: presets' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	const committed = () => SERVER.committed['wanguard-antidpi'];
	const sidsOf = (t) => Object.keys(committed())
		.filter((sid) => committed()[sid] && committed()[sid]['.type'] === t);
	const fileInput = () => findAll(ad.state.bodyNode,
		(n) => n.tag === 'input' && n.attrs.type === 'file')[0] || null;
	const xferCheckboxes = () => checkboxes().filter((c) => flat(c.parentNode).indexOf('include') === 0);

	ad = loadCore();
	v = loadView(ad);
	await v.load();
	v.render();
	await ad.refresh(); ad.update();
	ad.switchTab('profiles');
	await tick(); await tick();

	/* ==== A. the honest caption (#64) ==== */
	ok('caption: stays on this router, nothing is published',
		texts().includes('Stays on this router - nothing is published'), texts());
	ok('caption: the file only moves settings between own installs',
		texts().includes('The file only moves your own settings between your own installs'), texts());
	ok('the file input renders', fileInput() != null);
	ok('two export checkboxes (lists + policies)', xferCheckboxes().length === 2, xferCheckboxes().length);

	/* ==== B. the row additions: note, origin, saved/not-applied, last check ==== */
	ok('row note rides the list', texts().includes('works on my line'), texts());
	ok('origin chip on a library row',
		chips().some((c) => c.indexOf('from library:') === 0), chips());
	ok('origin chip on a bookmark-less row', chips().includes('custom'), chips());
	ok('disabled row: saved, not applied (the library concept)',
		texts().includes('saved - not applied to the strategy'), texts());
	ok('enabled rows carry the last check (done + strategy current)',
		chips().some((c) => c.indexOf('checked ') === 0), chips());
	ok('no stale-strategy chip while the report is current',
		!chips().includes('strategy changed after the check'), chips());

	PROBE_KEY = Object.assign({}, PROBE_KEY, { strategy_current: false });
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();
	ok('stale report: the strategy-changed chip warns',
		chips().includes('strategy changed after the check'), chips());
	ok('stale report: no fresh checked chip',
		!chips().some((c) => c.indexOf('checked ') === 0), chips());

	PROBE_KEY = Object.assign({}, PROBE_KEY, { state: 'running',
		verdicts: null, strategy_current: null });
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();
	ok('running check shows on the rows', chips().includes('check running'), chips());

	PROBE_KEY = { state: 'idle', tested_at: null, verdicts: null, progress: null, strategy_current: null };
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();
	ok('never-tested rows say so honestly', chips().filter((c) => c === 'not tested').length >= 1, chips());

	/* an old CLI (no probe key at all) degrades to no chip - the Strategy
	 * effectiveness row owns that degradation */
	const bareDoc = JSON.parse(buildDoc());
	delete bareDoc.probe;
	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status')
			return Promise.resolve({ code: 0, stdout: JSON.stringify(bareDoc), stderr: '' });
		if (sub === 'presets') return (presetsMode === 'ok')
			? Promise.resolve({ code: 0, stdout: CAT_SRC, stderr: '' })
			: Promise.resolve({ code: 2, stdout: '', stderr: 'wanguard-antidpi: unknown command: presets' });
		return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
	};
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();
	ok('old CLI: no last-check chip at all',
		!chips().some((c) => c === 'not tested' || c.indexOf('checked ') === 0), chips());

	/* restore the live-status route for the rest of the suite */
	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		if (sub === 'presets') return (presetsMode === 'ok')
			? Promise.resolve({ code: 0, stdout: CAT_SRC, stderr: '' })
			: Promise.resolve({ code: 2, stdout: '', stderr: 'wanguard-antidpi: unknown command: presets' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};

	/* ==== C. the pure export builder ==== */
	const doc1 = JSON.parse(JSON.stringify(ad.profilesExportDoc(true, true)));
	ok('doc: app marker + schema', doc1.app === 'wanguard-antidpi' && doc1.schema === 1, doc1);
	ok('doc: exported_at parses', !isNaN(Date.parse(doc1.exported_at)), doc1.exported_at);
	ok('doc: both profiles carried', doc1.profiles.length === 2, doc1.profiles.length);
	const pa = doc1.profiles.find((p) => p.sid === 'prof_alpha');
	ok('doc: the library profile carries everything',
		pa && pa.name === 'Alpha' && pa.enabled === true && pa.proto === 'tcp' &&
		pa.color === 'blue' && pa.note === 'works on my line' && pa.preset === WORD0.id &&
		JSON.stringify(pa.words) === JSON.stringify(WORD0.words), pa);
	const pb = doc1.profiles.find((p) => p.sid === 'prof_beta');
	ok('doc: the disabled profile carries disabled=false + empty metadata',
		pb && pb.enabled === false && pb.note === '' && pb.preset === '' &&
		JSON.stringify(pb.words) === JSON.stringify(SEED.prof_beta.strategy_words), pb);
	ok('doc: both lists carried', doc1.lists && doc1.lists.length === 2 &&
		doc1.lists.find((l) => l.sid === 'list_media').domains.join(',') === 'zeta.example', doc1.lists);
	ok('doc: both policies carried', doc1.policies && doc1.policies.length === 2, doc1.policies);
	const po = doc1.policies.find((p) => p.sid === 'pol_one');
	ok('doc: the strategy policy carries its refs',
		po && po.action === 'strategy' && po.profile === 'prof_alpha' &&
		po.domainlist === 'list_media' && po.device_group === 'grp_office' &&
		po.priority === '50' && po.proto === 'tcp', po);

	const docBare = ad.profilesExportDoc(false, false);
	ok('doc: lists/policies omitted when unchecked',
		docBare.lists === undefined && docBare.policies === undefined &&
		docBare.profiles.length === 2, Object.keys(docBare));

	/* the export button path: the checkboxes wire the state; the download
	 * itself degrades honestly outside a browser (no URL.createObjectURL) */
	fire(xferCheckboxes()[0], 'change', { target: { checked: true } });
	fire(xferCheckboxes()[1], 'change', { target: { checked: true } });
	await tick();
	click(btn('Export JSON'));
	await tick(); await tick();
	ok('export checkboxes keep their state across a re-render',
		xferCheckboxes()[0].attrs.checked === undefined && ad.state.profiles.xfer.exportLists === true,
		[xferCheckboxes().length, ad.state.profiles.xfer.exportLists]);
	ok('the download degrades honestly outside a browser',
		texts().indexOf('The download did not start') >= 0, texts());

	/* #168: the browser path - Blob + object URL + <a download> click; the
	 * filename and the payload are the contract (was a source grep) */
	const savedURL = global.URL, savedBlob = global.Blob, savedCreate = global.document.createElement;
	let anchor = null, blobText = null;
	global.Blob = class { constructor(parts) { blobText = parts.join(''); } };
	global.URL = { createObjectURL() { return 'blob:wg-test'; }, revokeObjectURL() {} };
	global.document.createElement = function(tag) {
		const el = savedCreate.call(this, tag);
		if (tag === 'a') { el.click = function() { el.clicked = true; }; anchor = el; }
		return el;
	};
	try {
		click(btn('Export JSON'));
		await tick(); await tick();
		ok('export: browser download named wanguard-antidpi-library.json',
			anchor != null && anchor.download === 'wanguard-antidpi-library.json' && anchor.clicked === true,
			anchor && [ anchor.download, anchor.clicked ]);
		let doc = null;
		try { doc = JSON.parse(blobText); } catch (e) {}
		ok('export: the file carries the library doc (profiles array)', doc != null && Array.isArray(doc.profiles), blobText && blobText.slice(0, 80));
	}
	finally {
		global.URL = savedURL; global.Blob = savedBlob; global.document.createElement = savedCreate;
	}

	/* ==== D. the round trip: export -> wipe -> import (byte-exact) ==== */
	SERVER.committed['wanguard-antidpi'] = Object.fromEntries(
		Object.entries(committed()).filter(([ sid, s ]) =>
			!s || !['profile', 'domainlist', 'policy'].includes(s['.type'])));
	UCI.unload('wanguard-antidpi');
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();
	ok('wipe: no profiles/lists/policies remain',
		sidsOf('profile').length === 0 && sidsOf('domainlist').length === 0 &&
		sidsOf('policy').length === 0, [ sidsOf('profile'), sidsOf('domainlist'), sidsOf('policy') ]);

	const res1 = ad.profilesImportDoc(doc1);
	ok('import: full doc stages with no warnings',
		res1.error == null && res1.warnings.length === 0 &&
		res1.profiles === 2 && res1.lists === 2 && res1.policies === 2, res1);
	UCI.save();
	await UCI.apply();
	ok('round-trip: every profile sid restored', doc1.profiles.every((pe) =>
		committed()[pe.sid] && committed()[pe.sid]['.type'] === 'profile'), sidsOf('profile'));
	doc1.profiles.forEach((pe) => {
		const s = committed()[pe.sid];
		ok(`round-trip: ${pe.sid} words byte-exact`,
			JSON.stringify(s.strategy_words) === JSON.stringify(pe.words), s.strategy_words);
		ok(`round-trip: ${pe.sid} name/enabled/proto/color/note/preset`,
			s.name === pe.name &&
			(s.enabled == '1') === pe.enabled &&
			(s.proto || '') === pe.proto &&
			(s.color || '') === pe.color &&
			(s.note || '') === pe.note &&
			(s.preset || '') === pe.preset, s);
	});
	doc1.lists.forEach((le) => {
		const s = committed()[le.sid];
		ok(`round-trip: list ${le.sid} domains byte-exact`,
			s && JSON.stringify(s.domains) === JSON.stringify(le.domains), s);
	});
	doc1.policies.forEach((pe) => {
		const s = committed()[pe.sid];
		ok(`round-trip: policy ${pe.sid} restored`,
			s && s.action === pe.action && s.domainlist === pe.domainlist &&
			s.priority === pe.priority && s.proto === pe.proto &&
			(s.enabled == '1') === pe.enabled &&
			(pe.action === 'strategy' ? s.profile === pe.profile : true), s);
		ok(`round-trip: policy ${pe.sid} device_group kept (the group is local)`,
			(s.device_group || '') === (pe.device_group || ''), s);
	});
	ok('round-trip: the profile order is the file order',
		JSON.stringify(sidsOf('profile')) === JSON.stringify(doc1.profiles.map((p) => p.sid)),
		sidsOf('profile'));

	/* ==== E. the collision import: suffixes + remapped refs ==== */
	const res2 = ad.profilesImportDoc(doc1);
	ok('collision import: all sections stage again',
		res2.error == null && res2.warnings.length === 0 &&
		res2.profiles === 2 && res2.lists === 2 && res2.policies === 2, res2);
	UCI.save();
	await UCI.apply();
	const ca = committed()['prof_alpha_2'];
	ok('collision: the _2 suffix carries the words byte-exact',
		ca && JSON.stringify(ca.strategy_words) === JSON.stringify(WORD0.words), ca);
	const p2 = committed()['pol_one_2'];
	ok('collision: the policy refs remap to the _2 sections',
		p2 && p2.domainlist === 'list_media_2' && p2.profile === 'prof_alpha_2' &&
		p2.device_group === 'grp_office', p2);

	/* ==== F. the guards: partial docs stage honestly with named warnings ==== */
	const res3 = ad.profilesImportDoc({
		app: 'wanguard-antidpi', schema: 1,
		profiles: [
			{ sid: 'prof_bad', name: 'Bad words', enabled: true,
				words: [ '--filter-tcp=443', '--payload=tls_client_hello --flag' ] },
			{ sid: 'prof_starved', name: 'Starved', enabled: true,
				words: [ '--filter-tcp=443', '--lua-desync=fakedsplit:pos=midsld' ] },
			{ sid: 'prof_good', name: 'Good', enabled: false,
				words: WORD1.words.slice(), proto: 'quic' }
		],
		policies: [
			{ sid: 'pol_badact', name: 'BA', domainlist: 'list_media',
				proto: 'tcp', action: 'nuke', enabled: true },
			{ sid: 'pol_dangling', name: 'Dangling', domainlist: 'list_missing',
				proto: 'tcp', action: 'bypass', enabled: true },
			{ sid: 'pol_noproto', name: 'NP', domainlist: 'list_media',
				proto: 'grpc', action: 'bypass', enabled: true },
			{ sid: 'pol_dg', name: 'DG', domainlist: 'list_media',
				proto: 'tcp', action: 'bypass', enabled: true, device_group: 'grp_missing' }
		]
	});
	ok('guards: the doc stages partially (2 skipped profiles, 3 skipped policies)',
		res3.error == null && res3.profiles === 1 && res3.policies === 1, res3);
	ok('guards: 6 named warnings (2 profiles, 3 skipped policies, 1 downgrade)',
		res3.warnings.length === 6, res3.warnings);
	ok('guards: the whitespace words are named',
		res3.warnings.some((w) => w.indexOf('Skipped profile "Bad words"') === 0 &&
			w.indexOf('--payload=tls_client_hello --flag') >= 0), res3.warnings);
	ok('guards: the starved lua desync is named',
		res3.warnings.some((w) => w.indexOf('Skipped profile "Starved"') === 0 &&
			w.indexOf('--lua-desync=fakedsplit:pos=midsld') >= 0), res3.warnings);
	ok('guards: the unknown action is named',
		res3.warnings.some((w) => w.indexOf('Skipped policy "BA"') === 0 &&
			w.indexOf('nuke') >= 0), res3.warnings);
	ok('guards: the dangling list ref is named',
		res3.warnings.some((w) => w.indexOf('Skipped policy "Dangling"') === 0 &&
			w.indexOf('list_missing') >= 0), res3.warnings);
	ok('guards: the missing device group downgrades, not skips',
		res3.warnings.some((w) => w.indexOf('grp_missing') >= 0 &&
			w.indexOf('staged without it') >= 0), res3.warnings);
	UCI.save();
	await UCI.apply();
	ok('guards: only the clean profile staged',
		committed()['prof_good'] && !committed()['prof_bad'] && !committed()['prof_starved'] &&
		committed()['prof_good'].enabled === '0', sidsOf('profile'));
	ok('guards: only the group-downgraded policy staged',
		committed()['pol_dg'] && !committed()['pol_badact'] &&
		!committed()['pol_dangling'] && !committed()['pol_noproto'] &&
		committed()['pol_dg'].device_group === undefined, sidsOf('policy'));

	/* the rejected documents stage nothing */
	const beforeRejected = sidsOf('profile').length;
	ok('reject: null', ad.profilesImportDoc(null).error != null);
	ok('reject: wrong app', ad.profilesImportDoc({ app: 'other', schema: 1, profiles: [] }).error != null);
	ok('reject: wrong schema', ad.profilesImportDoc({ app: 'wanguard-antidpi', schema: 9, profiles: [] }).error != null);
	ok('reject: no profile list', ad.profilesImportDoc({ app: 'wanguard-antidpi', schema: 1 }).error != null);
	ok('reject: nothing staged', sidsOf('profile').length === beforeRejected);

	/* ==== G. the UI path: the file input through FileReader ==== */
	PROBE_KEY = { state: 'done', tested_at: 1700000000,
		verdicts: [ { domain: 'delta.example', verdict: 'helps' } ],
		progress: null, strategy_current: true };
	RPC.routes['file.exec'] = (cmd, params) => {
		const sub = (params && params[0]) || '';
		if (sub === 'status') return Promise.resolve({ code: 0, stdout: buildDoc(), stderr: '' });
		if (sub === 'engine-cmdline') return Promise.resolve({ code: 0, stdout: BASE_CMDLINE, stderr: '' });
		if (sub === 'apply') return Promise.resolve({ code: 0, stdout: APPLY_OK, stderr: '' });
		if (sub === 'presets') return (presetsMode === 'ok')
			? Promise.resolve({ code: 0, stdout: CAT_SRC, stderr: '' })
			: Promise.resolve({ code: 2, stdout: '', stderr: 'wanguard-antidpi: unknown command: presets' });
		return Promise.resolve({ code: 2, stdout: '', stderr: 'unexpected: ' + sub });
	};
	await ad.refresh(); ad.update();
	ad.renderProfiles();
	await tick(); await tick();

	fire(fileInput(), 'change', { target: { files: [ { __text: 'this is not json' } ] } });
	await tick(); await tick();
	ok('a non-JSON file is an honest inline error',
		texts().includes('The file is not valid JSON.'), texts());
	ok('a non-JSON file stages nothing',
		!texts().includes('review and apply'), texts());

	fire(fileInput(), 'change', { target: { files: [ {
		__text: JSON.stringify({ app: 'other', schema: 1, profiles: [] }) } ] } });
	await tick(); await tick();
	ok('a wrong-schema file names the mismatch',
		texts().includes('Not a wanguard-antidpi library export (schema mismatch).'), texts());

	const doc4 = { app: 'wanguard-antidpi', schema: 1,
		profiles: [ { sid: 'prof_fresh', name: 'Fresh', enabled: true,
			words: WORD1.words.slice(), proto: 'quic', note: 'imported note' } ] };
	fire(fileInput(), 'change', { target: { files: [ { __text: JSON.stringify(doc4) } ] } });
	await tick(); await tick();
	ok('a valid file stages with the summary line',
		texts().includes('Staged 1 profile(s), 0 list(s), 0 policy(s) - review and apply.'), texts());
	ok('the import marks the tab dirty (the shared pipeline takes over)',
		ad.state.profiles.dirty === true, ad.state.profiles.dirty);
	ok('the imported row renders (note + origin + words)',
		texts().includes('imported note') && chips().includes('custom'), texts());
	ok('the apply card shows the honest restart badge (words drifted)',
		texts().includes('Strategy changed - apply restarts the engine'), texts());

	/* the discard drops both the staging and the summary */
	click(btn('Discard edits'));
	await tick(); await tick();
	ok('discard drops the import summary',
		!texts().includes('review and apply') && ad.state.profiles.dirty === false, texts());
});

/* ==================== #127 strategy library sync ==================== */

/* the catalog (router/strategies.json) is the single source for the preset
 * words since #127; the drawer's tier-0 PROFILE_PRESETS copy and the README
 * prose must stay byte-identical to it. test-profiles [10] engine-proves
 * every catalog word entry; this suite pins the data-level three-way sync */
function presetWordsFromCore(src, id) {
	/* extract a PROFILE_PRESETS words array literal from core.js by the
	 * preset id (the arrays may span lines; elements are single-quoted) */
	const at = src.indexOf(`id: '${id}'`);
	if (at < 0)
		return null;
	const from = src.indexOf('words: [', at);
	if (from < 0)
		return null;
	const to = src.indexOf(']', from);
	if (to < 0)
		return null;
	return src.slice(from + 8, to).split(',')
		.map((s) => s.trim().replace(/^'|'$/g, ''))
		.filter((s) => s.length > 0);
}

suite('#127 strategy library: catalog <-> core.js <-> README byte-exact sync', async () => {
	const cat = JSON.parse(fs.readFileSync(path.join(REPO, 'router', 'strategies.json'), 'utf8'));
	/* the preset prose moved from README to the guide (docs refresh) */
	const readme = fs.readFileSync(path.join(REPO, 'docs', 'GUIDE.md'), 'utf8');
	ok('catalog schema is 1', cat.schema === 1, cat.schema);
	const strategies = Array.isArray(cat.strategies) ? cat.strategies : [];
	ok('catalog carries 11 entries (6 with words + 5 informational)',
		strategies.length === 11, strategies.length);
	const withWords = strategies.filter((s) => Array.isArray(s.words));
	const info = strategies.filter((s) => s.words === null);
	ok('6 entries with words', withWords.length === 6, withWords.map((s) => s.id).join(','));
	ok('5 informational entries (words: null)', info.length === 5, info.map((s) => s.id).join(','));
	const find = (id) => strategies.find((s) => s.id === id) || null;
	for (const [id, label] of [
		['tls-split', 'TLS over TCP (generic)'],
		['quic-fake', 'QUIC over UDP (generic)'],
	]) {
		const e = find(id);
		ok(`catalog keeps the tier-0 id ${id} byte-exact`, e != null && e.label === label,
			e ? e.label : 'missing');
		const coreWords = presetWordsFromCore(CORE_SRC, id);
		ok(`core.js PROFILE_PRESETS words == catalog words (${id})`,
			coreWords != null && e != null && JSON.stringify(coreWords) === JSON.stringify(e.words),
			JSON.stringify(coreWords));
		for (const w of (e && e.words) || [])
			ok(`guide keeps the word ${w} (${id})`, readme.includes(w), w);
	}
});

/* ==================== runner ==================== */

(async () => {
	for (const s of suiteFns) {
		console.log('\n=== suite: ' + s.name);
		/* fresh per-suite stub state */
		UI._notes.length = 0;
		UI._changesInits = 0;
		poll._cbs.length = 0;
		poll._intervals.length = 0;
		RPC.routes = {};
		delete RPC._reverted;
		global.document.execCommand = null;
		global.document._selected = null;
		global.document.body._children.length = 0;
		SERVER = null; UCI = null; ad = null; v = null;
		try {
			await s.fn();
		}
		catch (e) {
			fail++;
			console.log('NOT OK - suite crashed :: ' + (e && e.stack ? e.stack.split('\n').slice(0, 3).join(' | ') : e));
		}
	}
	contractLedgerCheck();
	console.log('\nVIEW-TESTS: %d pass, %d fail', pass, fail);
	process.exit(fail ? 1 : 0);
})().catch((e) => { console.error('VIEW-TESTS CRASH', e); process.exit(2); });
