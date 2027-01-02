/* luci-app-wanguard-antidpi core — the shared engine behind the Anti-DPI
 * page (view/wanguard/antidpi.js, issues #80-#88). Thin client over the
 * `wanguard-antidpi` CLI surfaces (#76 status, #77 apply): ONE status exec
 * per refresh plus the strategy-words exec (engine-cmdline), with the
 * heavier probes (apply --check, apply, the Tests & Logs log fetch
 * `events --json`) strictly on-demand behind their buttons. The browser
 * never touches nft/logread directly; its only direct
 * UCI verbs are the Domain lists editor's staging (#82), the Tunnel
 * protection editor's staging (#83), the Profiles editor's staging
 * (#84/#85), the Policies editor's staging (#87) and the Tests & Logs
 * debug toggle (#88 - all client-side via
 * the uci client, applied through the same save -> apply(5) -> CLI apply
 * pipeline as the pending bar) and the bar's Discard (uci revert,
 * config-scoped).
 *
 * Degradation contract (#76/#81): nothing throws on missing surfaces. An
 * old or missing CLI (the pre-status packages, a denied ACL) resolves to
 * the page's "unavailable — update the package" section plus muted chips;
 * a present CLI renders its stable keys. Partial degradations surface as
 * the status document's "degraded" map or per-card warn lines. Every
 * overview element shows data from #76/#77 or an explicit unavailable /
 * not-tested state - never hardcoded example values.
 *
 * No innerHTML with CLI data: only static strings from THIS file's
 * tables/chips ever reach innerHTML (CLI-derived fields go through E()
 * text nodes), same discipline as the luci-app-wanguard core.
 */
'use strict';
'require rpc';
'require uci';
'require ui';
'require poll';

var callCli = rpc.declare({
	object: 'file',
	method: 'exec',
	params: [ 'command', 'params' ],
	expect: { '': {} }
});

/* Discard of the staged-UCI bar: rpcd's config-scoped revert (our ACL
 * grants it in the write class; the luCi uci client itself has no revert
 * wrapper). Only /tmp/.uci deltas for THIS config are cleared. */
var callUciRevert = rpc.declare({
	object: 'uci',
	method: 'revert',
	params: [ 'config' ],
	reject: true
});

/* header mark: the WAN Guard shield with a wave cut (anti-DPI) */
function brandMark() {
	var s = E('span', { 'class': 'wg-ad-mark', 'aria-hidden': 'true' });
	s.innerHTML = '<svg viewBox="0 0 24 24" fill="currentColor" width="100%" height="100%"><path d="M12 2 4 5v6.1c0 5 3.4 9.6 8 10.9 4.6-1.3 8-5.9 8-10.9V5l-8-3Zm0 2.2 6 2.25v4.65c0 3.9-2.5 7.6-6 8.8-3.5-1.2-6-4.9-6-8.8V6.45l6-2.25Z"/><path d="M7.5 11.2c1.5-1.4 3-1.4 4.5 0s3 1.4 4.5 0v2.1c-1.5 1.4-3 1.4-4.5 0s-3-1.4-4.5 0Z" opacity=".75"/></svg>';
	return s;
}

var CLI = '/usr/bin/wanguard-antidpi';

/* per-page session state (module closure; one page load = one instance) */
var state = {
	status: null,       /* parsed `status --json` document (#76 contract) */
	strategy: null,     /* { words: [...]|null, error: string|null } from engine-cmdline */
	unavailable: null,  /* null = loading, false = live, 'exec'/'parse' = degraded */
	prevPkts: null,     /* queue packets of the previous tick (processing delta) */
	activeTab: 'overview',
	tabsNode: null,     /* tab bar holder, set by the view render */
	chipsNode: null,    /* chips row holder, set by the view render */
	bodyNode: null,     /* tab body holder, set by the view render */
	exclusionsOpen: false, /* tunnel exclusions panel toggle (kept across ticks) */
	checkDoc: null,     /* last `apply --check --json` document (kept across ticks) */
	checkError: null,   /* rpc failure of the last check run */
	checkBusy: false,
	applyBusy: false,
	lastApplyNotice: null, /* DOM node of the current apply banner (#97):
	                           the next apply drops the previous one */
	discardBusy: false,
	configChanged: false, /* a config-change cycle just committed/reverted - the
	                           next update() rebuilds the editor tabs too (their
	                           after-config renders used the stale status) */
	domains: {          /* Domain lists tab (#82): client-side staged editor */
		loaded: false,    /* the uci config has been read at least once */
		dirty: false,     /* staged edits awaiting the apply pipeline */
		origEnabled: null,  /* committed enabled at load time (mode-flip detect) */
		base: null,       /* #144 reload-vs-restart baseline (domainsWlShape at load) */
		deleteArm: null,  /* sid armed for the two-step list delete */
		errors: {},       /* inline validation errors, per-list (and '__new') */
		inputs: {},       /* per-list add-domain input text (survives re-renders) */
		newName: ''       /* new-list label input text */
	},
	sources: {          /* Sources tab (#103): client-side staged editor over
	                       the #102 forward-source sections; the application
	                       badge is STATIC (a scope edit is a table re-apply
	                       only - the engine argv stays source-free), so no
	                       orig* badge-detect state is needed */
		loaded: false,    /* the uci config has been read at least once */
		dirty: false,     /* staged edits awaiting the apply pipeline */
		deleteArm: null,  /* sid armed for the two-step source delete */
		errors: {},       /* inline validation errors, per-source (and '__new') */
		inputs: {},       /* per-source add-network input text */
		newName: ''       /* new-source label input text */
	},
	tunnel: {           /* Tunnel protection tab (#83): client-side staged editor */
		loaded: false,    /* the uci config has been read at least once */
		dirty: false,     /* staged edits awaiting the apply pipeline */
		origPins: null,   /* committed proxy_servers at load time (restart-badge detect) */
		errors: {},       /* inline validation errors, per option */
		inputs: {}        /* add-pin / add-host / number input texts (survive re-renders) */
	},
	profiles: {         /* Profiles tab (#84/#85): list + drawer staged editor */
		loaded: false,    /* the uci config has been read at least once */
		dirty: false,     /* staged edits awaiting the apply pipeline */
		origStrategy: null, /* committed strategy key at load time (restart-badge detect) */
		deleteArm: null,  /* sid armed for the two-step profile delete */
		editor: null,     /* drawer: { sid: 'new'|<sid>, presetArm: <entry id>|false } or null */
		draft: null,      /* new-profile drawer draft: { name, proto, wordsText, color,
		                       note, preset } - note/preset ride the #128 library flow */
		errors: {},       /* inline validation errors, per profile (and 'editor') */
		inputs: {},       /* per-profile words textarea + name/note input texts */
		library: null,    /* the #128 strategy library, pulled ON DEMAND through
		                       `presets --json` at drawer open:
		                       { status: 'loading'|'ok'|'unavailable', doc, error } */
		libFilter: { proto: 'all', symptom: 'all' }, /* library card filters
		                       (a preference - kept across drawer opens) */
		xfer: {           /* library export / import (#132): the export
		                       checkboxes, the last import summary and error */
			exportLists: false,
			exportPolicies: false,
			note: null,   /* last import summary {profiles, lists, policies,
			                   warnings: []} - informational until applied */
			error: null   /* the last import/parse error string */
		},
		advancedOpen: false /* the drawer's "Advanced: strategy words" collapse */
	},
	policies: {         /* Policies tab (#87): table + drawer staged editor */
		loaded: false,    /* the uci config has been read at least once */
		dirty: false,     /* staged edits awaiting the apply pipeline */
		origArgvKey: null,  /* committed policy argv key at load (restart-badge detect) */
		deleteArm: null,  /* sid armed for the two-step policy delete */
		menuOpen: null,   /* sid of the open row actions menu (the «…» column) */
		search: '',       /* table search text (client-side filter) */
		editor: null,     /* drawer: { sid: 'new'|<sid>, advanced: bool } or null */
		draft: null,      /* new-policy drawer draft: { name, device_group, domainlist,
		                       proto[], action, profile, enabled } */
		dragSid: null,    /* row sid held by the HTML5 drag (reorder on drop) */
		errors: {},       /* inline validation errors, per policy (and 'editor') */
		inputs: {}        /* per-policy name/device_group/priority input texts */
	},
	tests: {            /* Tests & Logs tab (#88): counters + log viewer + debug toggle */
		countersHost: null, /* the counters card holder - patched per tick (the
		                         log snapshot and the debug editor must survive) */
		origDebug: null,  /* committed engine.debug at load (restart-badge detect) */
		logBusy: false,
		logError: null,   /* rpc/exec failure of the last log fetch */
		logFilter: 'engine',
		logLines: null,   /* last fetched snapshot (array of lines) or null = never fetched */
		logAvail: null,   /* last snapshot's availability (logread present) */
		probe: {          /* domain check card (#130): the UI over the probe job */
			domain: '',     /* the input text */
			attempts: '',   /* advanced: '' = the CLI default (2) */
			timeout: '',    /* advanced: '' = the CLI default (6) */
			advancedOpen: false,
			error: null,    /* inline start/cancel failure (the CLI's own reason) */
			startBusy: false, /* a Start/Cancel rpc is in flight */
			report: null,   /* the full probe report doc (probe report --json) */
			reportError: null, /* rpc/parse failure of the last report fetch */
			syncedAt: null, /* the tested_at of the last report sync (one fetch per finished run) */
			domainNode: null, /* the live input node (the Check-another-domain focus) */
			errorNode: null /* the live inline-error node (surgical dismissal) */
		},
		probeHost: null   /* the probe card holder - patched by the fast poll */
	},
	wizard: {           /* fix wizard (#131): symptom -> measurement -> triage
	                       -> one-click STAGED fixes (the DESIGN 5.3 drawer) */
		open: false,      /* the drawer is rendered on the Tests tab (that tab
		                       does not rebuild per poll tick - inputs survive) */
		symptom: null,    /* the catalog symptom id (WIZARD_SYMPTOMS) */
		input: '',        /* the domain input text (the typing buffer) */
		domain: '',       /* the MEASURED domain (set at Run time - the triage
		                       and every fix stage read this, not the input) */
		error: null,      /* inline wizard error (start/coverage failures) */
		explain: null,    /* the coverage precheck doc (`explain <host> --json`) */
		explainFor: null, /* the domain the explain doc answers (staleness guard) */
		argvBefore: null, /* { strategy, policies } keys at drawer open - the
		                       restart-badge baseline (captured BEFORE staging) */
		staged: null      /* the last staged fix summary { kind, label }|null */
	},
	wizardHost: null,     /* the wizard drawer holder - patched with the probe poll */
	prevCounters: null, /* the counters snapshot of the previous tick (#88 deltas) */
	busy: false
};

/* sub-tab frame (issue #80): the order of the concept mock; every tab is
 * real since #88 (#81 overview, #82 domain lists, #83 tunnel protection,
 * #84/#85 profiles, #86/#87 policies, #88 tests & logs) - the placeholder
 * branch below stays as the honest fallback for future tabs */
var TABS = [ 'overview', 'profiles', 'policies', 'domains', 'sources', 'tunnel', 'tests' ];

function tabLabel(id) {
	switch (id) {
		case 'overview': return _('Overview');
		case 'profiles': return _('Profiles');
		case 'policies': return _('Policies');
		case 'domains':  return _('Domain lists');
		case 'sources':  return _('Sources');
		case 'tunnel':   return _('Tunnel protection');
		case 'tests':    return _('Tests & Logs');
	}
	return id;
}

/* Tab grammar = the luci-app-wanguard wg-tab look (issue #80 "active-стиль
 * wg-tab"): the four .wg-tabs rules below are byte-identical to the wanguard
 * core stylesheet so the pages read identically when BOTH packages are
 * installed and this page still styles correctly in standalone mode. All
 * .wg-ad-* names are antidpi-owned. */
var CSS = [
	".wg-tabs { display:flex; gap:.25em; border-bottom:1px solid rgba(128,128,128,.25); margin:.75em 0; }",
	".wg-tab { background:none; border:none; border-bottom:2px solid transparent; padding:.45em .9em; cursor:pointer; opacity:.6; font-size:1em; }",
	".wg-tab:hover { opacity:.85; }",
	".wg-tab-active { opacity:1; border-bottom-color:#2563eb; font-weight:bold; }",
	".wg-ad-head { display:flex; justify-content:space-between; align-items:flex-start; gap:1em; flex-wrap:wrap; }",
	".wg-ad-sub { opacity:.6; display:block; }",
	".wg-ad-actions { display:flex; gap:.6em; flex-shrink:0; padding-top:.35em; }",
	".wg-ad-chips { display:flex; gap:.6em; flex-wrap:wrap; align-items:center; margin:-.25em 0 .5em; }",
	".wg-ad-chip { display:inline-flex; align-items:center; gap:.4em; padding:.15em .7em; border-radius:1em; font-size:.82em; background:rgba(128,128,128,.12); white-space:nowrap; cursor:default; }",
	".wg-ad-dot { display:inline-block; width:.6em; height:.6em; border-radius:50%; background:rgba(128,128,128,.5); }",
	".wg-ad-chip-ok { background:rgba(34,197,94,.12); color:#15803d; }",
	".wg-ad-chip-ok .wg-ad-dot { background:#22c55e; }",
	".wg-ad-chip-warn { background:rgba(234,88,12,.12); color:#c2410c; }",
	".wg-ad-chip-warn .wg-ad-dot { background:#ea580c; }",
	".wg-ad-chip-muted { opacity:.6; }",
	".wg-ad-argv summary { cursor:pointer; opacity:.75; font-size:.9em; margin:.2em 0 .5em; }",
	".wg-ad-word { font-family:monospace; font-size:.78em; cursor:default; }",
	".wg-ad-summary { flex-basis:100%; padding:.55em .8em; border-radius:4px; border-left:4px solid; }",
	".wg-ad-summary-ok { border-color:#2e7d32; background:rgba(46,125,50,.08); }",
	".wg-ad-summary-warn { border-color:#e65100; background:rgba(230,81,0,.08); }",
	".wg-ad-degraded { font-size:.82em; opacity:.65; margin:0 0 .75em; }",
	".wg-ad-panel { background:rgba(128,128,128,.06); border:1px solid rgba(128,128,128,.3); border-radius:6px; padding:1em; margin:0 0 .9em; }",
	".wg-ad-panel h3 { margin:0 0 .4em; }",
	".wg-ad-hint { opacity:.55; margin:0; }",
	".wg-ad-bar { border-left:3px solid #ea580c; }",
	".wg-ad-kv { display:flex; gap:.6em; margin:.15em 0; font-size:.9em; }",
	".wg-ad-kv-label { opacity:.6; min-width:9em; }",
	".wg-ad-table { width:100%; border-collapse:collapse; font-size:.85em; margin:.4em 0; }",
	".wg-ad-table th { text-align:left; opacity:.6; font-weight:normal; padding:.25em .5em; border-bottom:1px solid rgba(128,128,128,.3); }",
	".wg-ad-table td { text-align:left; padding:.25em .5em; border-bottom:1px solid rgba(128,128,128,.15); }",
	".wg-ad-check-ok { color:#15803d; }",
	".wg-ad-check-fail { color:#c2410c; font-weight:bold; }",
	".wg-ad-check-muted { opacity:.55; }",
	".wg-ad-error { color:#c2410c; font-size:.85em; margin:.2em 0; }",
	".wg-ad-modebtn-active { font-weight:bold; border-bottom:2px solid #2563eb; }",
	".wg-ad-domrow { display:flex; align-items:center; gap:.5em; padding:.15em 0; border-bottom:1px dotted rgba(128,128,128,.2); font-family:monospace; font-size:.85em; }",
	".wg-ad-domremove { background:none; border:none; cursor:pointer; color:#c2410c; padding:0 .3em; font-size:1em; }",
	".wg-ad-addrow { display:flex; gap:.4em; margin:.5em 0 0; }",
	".wg-ad-addrow input { flex:1; min-width:14em; }",
	".wg-ad-formrow { display:flex; gap:.6em; align-items:center; flex-wrap:wrap; margin:.5em 0 0; }",
	".wg-ad-profrow { display:flex; align-items:center; gap:.5em; flex-wrap:wrap; padding:.45em 0; border-top:1px solid rgba(128,128,128,.18); }",
	".wg-ad-profrow-off { opacity:.55; }",
	".wg-ad-dot-blue { background:#2563EB; }",
	".wg-ad-dot-green { background:#22C55E; }",
	".wg-ad-dot-purple { background:#7C3AED; }",
	".wg-ad-dot-orange { background:#EA580C; }",
	".wg-ad-dot-gray { background:#6B7280; }",
	".wg-ad-editor { background:rgba(128,128,128,.06); border:1px solid rgba(128,128,128,.3); border-left:4px solid rgba(128,128,128,.45); border-radius:6px; padding:1em; margin:0 0 .9em; }",
	".wg-ad-presetrow { display:flex; gap:.5em; align-items:center; flex-wrap:wrap; margin:.4em 0; }",
".wg-ad-libcard { margin:.5em 0; }",
".wg-ad-libcard h4, .wg-ad-editor h4 { margin:.2em 0 .4em; }",
	".wg-ad-words { width:100%; min-height:7em; font-family:monospace; font-size:.85em; white-space:pre; }",
	".wg-ad-rowmenu { display:flex; gap:.5em; align-items:center; flex-wrap:wrap; padding:.3em 0 .45em .7em; margin-left:.4em; border-left:2px solid rgba(128,128,128,.35); }",
	".wg-ad-polrow { cursor:grab; }",
	".wg-ad-search { min-width:16em; }",
	".wg-ad-log { max-height:22em; overflow:auto; font-family:monospace; font-size:.78em; white-space:pre-wrap; word-break:break-all; background:rgba(128,128,128,.08); border-radius:4px; padding:.6em; margin:.4em 0; }",
	".wg-ad-copy { background:none; border:1px solid rgba(128,128,128,.4); border-radius:3px; cursor:pointer; font-size:.78em; padding:.05em .5em; opacity:.7; color:inherit; }",
	".wg-ad-copy:hover { opacity:1; }",
	"/* WAN Guard look (shared tokens with luci-app-wanguard: white rounded cards,",
	" * #e5e7eb borders, pill chips, 8px controls, blue accent #2563eb) */",
	".wg-ad-brand { display:flex; align-items:center; gap:.75em; }",
	".wg-ad-mark { width:2.6em; height:2.6em; color:#2563eb; flex:0 0 auto; }",
	".wg-ad-brand h2 { margin:0; font-size:1.6em; line-height:1.15; font-weight:700; }",
	".wg-ad-root .wg-ad-sub { opacity:1; color:#6b7280; margin-top:.1em; }",
	".wg-ad-root .wg-ad-head { align-items:center; margin:.2em 0 .4em; }",
	".wg-ad-root .wg-ad-actions { padding-top:0; }",
	/* two stacked action rows (triage + Start check) must not glue */
	".wg-ad-root .wg-ad-actions { flex-wrap:wrap; row-gap:.5em; }",
	".wg-ad-root .wg-ad-panel .wg-ad-actions { margin-top:.75em; }",
	".wg-ad-root .wg-ad-actions + .wg-ad-actions { margin-top:.5em; }",
	".wg-ad-root .wg-ad-summary { border:1px solid; border-radius:10px; padding:.6em .9em; font-weight:500; }",
	".wg-ad-root .wg-ad-summary-ok { border-color:rgba(34,197,94,.35); background:rgba(34,197,94,.08); color:#15803d; }",
	".wg-ad-root .wg-ad-summary-warn { border-color:rgba(234,88,12,.35); background:rgba(234,88,12,.08); color:#c2410c; }",
	".wg-ad-root .wg-ad-chips { margin:.1em 0 .8em; }",
	".wg-ad-root .wg-ad-chip { border-radius:999px; padding:.2em .75em; font-size:.82em; font-weight:500; background:#f3f4f6; color:#4b5563; }",
	".wg-ad-root .wg-ad-chip-ok { background:rgba(34,197,94,.12); color:#15803d; }",
	".wg-ad-root .wg-ad-chip-warn { background:rgba(234,88,12,.12); color:#c2410c; }",
	".wg-ad-root .wg-ad-panel, .wg-ad-root .wg-ad-editor { background:#fff; border:1px solid #e5e7eb; border-radius:10px;",
	"	box-shadow:0 1px 2px rgba(16,24,40,.06); padding:14px 16px; margin:0 0 12px; }",
	".wg-ad-root .wg-ad-editor { border-left:4px solid #2563eb; }",
	".wg-ad-root .wg-ad-bar { border-left:4px solid #ea580c; }",
	".wg-ad-root .wg-ad-panel h3, .wg-ad-root .wg-ad-editor h3 { font-size:1.05em; font-weight:600; margin:0 0 .6em;",
	"	display:flex; align-items:center; gap:.5em; flex-wrap:wrap; }",
	".wg-ad-root h3 .wg-ad-chip { font-size:.75em; }",
	".wg-ad-root .wg-ad-hint { opacity:1; color:#6b7280; font-size:.9em; }",
	".wg-ad-root .wg-ad-kv { font-size:.92em; padding:.3em 0; border-bottom:1px solid rgba(128,128,128,.1); margin:0; }",
	".wg-ad-root .wg-ad-kv:last-child { border-bottom:none; }",
	".wg-ad-root .wg-ad-kv-label { opacity:1; color:#6b7280; }",
	".wg-ad-root .wg-ad-table { font-size:.92em; }",
	".wg-ad-root .wg-ad-table th { opacity:.55; font-size:.88em; padding:.4em .75em; border-bottom:1px solid rgba(128,128,128,.25); white-space:nowrap; }",
	".wg-ad-root .wg-ad-table td { padding:.5em .75em; border-bottom:1px solid rgba(128,128,128,.12); }",
	".wg-ad-root .wg-ad-table tr:hover td { background:rgba(128,128,128,.04); }",
	".wg-ad-root .btn.cbi-button, .wg-ad-root .cbi-button { display:inline-flex; align-items:center; gap:.4em; min-height:2.3em; box-sizing:border-box;",
	"	padding:0 1em; border-radius:8px; border:1px solid #d1d5db; background:#fff; color:#374151; font-weight:500;",
	"	line-height:1; box-shadow:none; text-transform:none; }",
	".wg-ad-root .btn.cbi-button:hover:not([disabled]) { border-color:#9ca3af; background:#f9fafb; }",
	".wg-ad-root .btn.cbi-button-action, .wg-ad-root .btn.cbi-button-apply, .wg-ad-root .btn.cbi-button-save { background:#2563eb; border-color:#2563eb; color:#fff; }",
	".wg-ad-root .btn.cbi-button-action:hover:not([disabled]), .wg-ad-root .btn.cbi-button-apply:hover:not([disabled]), .wg-ad-root .btn.cbi-button-save:hover:not([disabled]) { background:#1d4ed8; border-color:#1d4ed8; }",
	".wg-ad-root .btn.cbi-button-negative, .wg-ad-root .btn.cbi-button-remove, .wg-ad-root .btn.cbi-button-reset { color:#dc2626; border-color:#fecaca; background:#fff; }",
	".wg-ad-root .btn.cbi-button[disabled] { opacity:.5; }",
	".wg-ad-root .btn.wg-ad-modebtn-active, .wg-ad-root .wg-ad-modebtn-active { border-color:#2563eb; color:#2563eb; border-bottom-width:1px; background:rgba(37,99,235,.06); }",
	".wg-ad-root input[type=text], .wg-ad-root input[type=search], .wg-ad-root input:not([type]), .wg-ad-root select, .wg-ad-root textarea {",
	"	border:1px solid #d1d5db; border-radius:8px; padding:.35em .7em; min-height:2.3em; box-sizing:border-box; background:#fff; }",
	".wg-ad-root input:focus, .wg-ad-root select:focus, .wg-ad-root textarea:focus { outline:none; border-color:#2563eb; box-shadow:0 0 0 3px rgba(37,99,235,.15); }",
	".wg-ad-root .alert-message { border-radius:10px; box-shadow:none; text-shadow:none; }",
	".wg-ad-root .alert-message { background:rgba(234,88,12,.08); border:1px solid rgba(234,88,12,.35); color:#9a3412; }",
	".wg-ad-root .alert-message.error, .wg-ad-root .alert-message.danger { background:rgba(220,38,38,.07); border-color:rgba(220,38,38,.35); color:#b91c1c; }",
	".wg-ad-root .alert-message.success { background:rgba(34,197,94,.08); border-color:rgba(34,197,94,.35); color:#15803d; }",
	".wg-ad-root .wg-ad-log { border:1px solid #e5e7eb; border-radius:8px; background:#f8fafc; }",
	".wg-ad-root .wg-ad-domrow { border-bottom:1px solid rgba(128,128,128,.12); padding:.3em 0; }",
	".wg-ad-root .wg-ad-profrow { padding:.55em 0; border-top:1px solid rgba(128,128,128,.12); }",
	"/* #160: a clean Apply card is one muted line, the buttons return with edits */",
	".wg-ad-root .wg-ad-panel:has(.wg-ad-clean) { padding:8px 16px; }",
	".wg-ad-root .wg-ad-panel:has(.wg-ad-clean) h3 { display:none; }",
	".wg-ad-root .wg-ad-panel:has(.wg-ad-clean) .wg-ad-actions { display:none; }",
	".wg-ad-root .wg-ad-clean { margin:0; }",
	":root[data-darkmode=\"true\"] .wg-ad-root .wg-ad-panel, :root[data-darkmode=\"true\"] .wg-ad-root .wg-ad-editor { background:rgba(255,255,255,.04); border-color:rgba(255,255,255,.10); box-shadow:none; }",
	":root[data-darkmode=\"true\"] .wg-ad-root .btn.cbi-button:not(.cbi-button-action):not(.cbi-button-apply):not(.cbi-button-save), :root[data-darkmode=\"true\"] .wg-ad-root input, :root[data-darkmode=\"true\"] .wg-ad-root select, :root[data-darkmode=\"true\"] .wg-ad-root textarea { background:rgba(255,255,255,.06); border-color:rgba(255,255,255,.18); color:inherit; }",
	":root[data-darkmode=\"true\"] .wg-ad-root .wg-ad-chip { background:rgba(255,255,255,.08); color:inherit; }",
	":root[data-darkmode=\"true\"] .wg-ad-root .wg-ad-log { background:rgba(255,255,255,.04); border-color:rgba(255,255,255,.10); }"
].join('\n');

/* ---------- status fetching / parsing ---------- */

/* rpc/file exec failures (binary missing, ACL denied) reject the promise;
 * an ANSWER that is not a #76 JSON document (pre-status CLI: the usage
 * error goes to stderr, stdout stays empty) means "old package" */
function parseStatus(res) {
	var doc = null;
	if (res && typeof res.stdout == 'string' && res.stdout.length) {
		try {
			doc = JSON.parse(res.stdout);
		}
		catch (e) {}
	}
	if (doc && doc.service && doc.engine && doc.mihomo && doc.pending &&
	    ('degraded' in doc)) {
		state.status = doc;
		state.unavailable = false;
	}
	else {
		state.status = null;
		state.unavailable = res ? 'parse' : 'exec';
	}
}

/* engine-cmdline stdout: line 1 is the engine binary path, the rest are the
 * rendered argv words, one per line (#76 gotcha: the LIVE /proc cmdline of
 * a running engine carries the binary too - the rendered surface is the
 * authority). rc != 0 = the config does not render; stderr carries the
 * human reason and becomes the strategy card's warn line. */
function parseCmdline(res) {
	if (res && res.code == 0 && typeof res.stdout == 'string') {
		var lines = res.stdout.split('\n').map(function(s) { return s.trim(); })
			.filter(function(s) { return s.length > 0; });
		lines.shift();
		state.strategy = { words: lines, error: null };
		return;
	}
	var reason = (res && typeof res.stderr == 'string' && res.stderr.length)
		? res.stderr.split('\n')[0].trim() : null;
	state.strategy = { words: null, error: reason };
}

/* never rejects: every caller can .then() unconditionally (issue #80
 * "без throw"). The strategy words ride along only when the status surface
 * is alive (a pre-status CLI cannot render the page anyway). */
function refresh() {
	return callCli(CLI, [ 'status', '--json' ]).then(function(res) {
		parseStatus(res);
	}).catch(function() {
		state.status = null;
		state.unavailable = 'exec';
	}).then(function() {
		if (state.unavailable) {
			state.strategy = null;
			return;
		}
		return callCli(CLI, [ 'engine-cmdline' ]).then(function(res) {
			parseCmdline(res);
		}).catch(function() {
			state.strategy = { words: null, error: _('The strategy surface is unavailable') };
		});
	});
}

/* ---------- shared render helpers ---------- */

function chipEl(def) {
	return E('span', { 'class': 'wg-ad-chip ' + def.cls, 'title': def.title || '' }, [
		E('span', { 'class': 'wg-ad-dot' }, []),
		' ',
		def.label
	]);
}

function kvRow(label, valueNodes) {
	return E('div', { 'class': 'wg-ad-kv' }, [
		E('span', { 'class': 'wg-ad-kv-label' }, [ label ]),
		E('span', {}, valueNodes)
	]);
}

/* a validation row: ok == true -> green ok, false -> red FAILED, null ->
 * muted (not run / not applicable / never tested). The detail text renders
 * whenever present: failure reasons, mode notes ("not consumed in this
 * mode") and the muted provider row's standing "Not tested" hint. */
function checkRow(label, ok, detail) {
	var mark, cls;
	if (ok === true) {
		mark = _('ok');
		cls = 'wg-ad-check-ok';
	}
	else if (ok === false) {
		mark = _('FAILED');
		cls = 'wg-ad-check-fail';
	}
	else {
		mark = _('—');
		cls = 'wg-ad-check-muted';
	}
	return E('tr', {}, [
		E('td', {}, [ label ]),
		E('td', { 'class': cls, 'title': detail || '' }, [ mark ]),
		E('td', {}, [ (detail != null) ? detail : '' ])
	]);
}

/* ---------- chips row (issue #80): Engine / Processing / Scope / Pending ---------- */

/* Engine Running: the nfqws2 pid from the status document; stopped is an
 * honest state (the service may be disabled), not a degradation */
function engineChip() {
	var st = state.status;
	if (st.engine.pid != null)
		return { cls: 'wg-ad-chip-ok', label: _('Engine running') };
	return { cls: 'wg-ad-chip-muted', label: _('Engine stopped') };
}

/* Processing Active: the queue counters of the two 443 rules TICK when the
 * engine handles marked traffic — the chip follows the client-side delta
 * between consecutive polls (the concept's "queue-дельты", spike-75 §6).
 * First tick has no delta evidence yet -> idle; a table with no counters
 * is a degraded surface -> Table absent. The same snapshot feeds the Tests
 * & Logs counters card (#88): prevCounters is the previous tick's object
 * (every refresh re-parses the status document, so the reference never
 * aliases the current tick). */
function processingChip() {
	var st = state.status;
	var c = (st.nft && st.nft.counters) ? st.nft.counters : null;
	if (c == null) {
		state.prevPkts = null;
		state.prevCounters = null;
		state.curCounters = null;
		return { cls: 'wg-ad-chip-warn',
			label: (st.nft && st.nft.table_present) ? _('Traffic activity unknown') : _('Traffic rules not loaded'),
			title: _('The nft table of the add-on is missing - apply the configuration to load it') };
	}
	var pkts = ((c.tcp && c.tcp.packets != null) ? c.tcp.packets : 0) +
		((c.udp && c.udp.packets != null) ? c.udp.packets : 0);
	/* #154: one verdict per status document - a second render in the same
	 * tick (chips + tab body) must not compare the document with itself */
	if (c !== state.curCounters) {
		state.chipActive = (state.prevPkts != null && pkts > state.prevPkts);
		state.prevPkts = pkts;
		state.prevCounters = state.curCounters || null;
		state.curCounters = c;
	}
	var active = !!state.chipActive;
	return active
		? { cls: 'wg-ad-chip-ok', label: _('Handling traffic'), title: _('Packets went through the queue since the last refresh') }
		: { cls: 'wg-ad-chip-muted', label: _('No traffic right now'), title: _('No packets went through the queue since the last refresh - normal when nobody opens a matching site') };
}

/* Scope mihomo DIRECT: the routing-mark integration state (#60) — the queue
 * only sees mihomo DIRECT egress when the mark is installed. Forward-source
 * groups (#102/#103) extend the label honestly: only sources the status
 * document carries a group mark for (committed, enabled, non-empty render)
 * are counted - staged tab edits never pretend to be live scope. */
function scopeChip() {
	var m = state.status.mihomo;
	var sc = state.status.scope;
	var active = 0, names = [];
	if (sc != null && Array.isArray(sc.sources))
		sc.sources.forEach(function(g) {
			if (g != null && g.mark != null && g.enabled) {
				active++;
				names.push(g.id + '=' + g.mark);
			}
		});
	var title = (m.mark != null) ? 'routing-mark ' + m.mark : '';
	if (active > 0)
		title += ((title.length) ? '; ' : '') + names.join(', ');
	if (m.state == 'installed') {
		var label = _('Covers mihomo direct traffic');
		if (active > 0)
			label += ' + %d device group(s)'.format(active);
		return { cls: 'wg-ad-chip-ok', label: label, title: title };
	}
	if (m.state == 'conflict')
		return { cls: 'wg-ad-chip-warn', label: _('mihomo link conflict'),
			title: (m.mark != null) ? 'routing-mark ' + m.mark : '' };
	return { cls: 'wg-ad-chip-warn', label: _('Not linked to mihomo'),
		title: _('mihomo does not set the routing mark, so its direct traffic never reaches the queue') };
}

/* N pending change: the staged-UCI counter of the status document; null
 * means the surface itself is degraded (#76) */
function pendingChip() {
	var p = state.status.pending;
	if (p.count == null)
		return { cls: 'wg-ad-chip-muted', label: _('Pending unknown') };
	if (p.count > 0)
		return { cls: 'wg-ad-chip-warn', label: '%d unapplied change(s)'.format(p.count) };
	return { cls: 'wg-ad-chip-muted', label: _('All changes applied') };
}

/* the headline (UX pass): one plain sentence - is anti-DPI working - and
 * the next step when it is not. Derived from the same status document as
 * the chips, in the order a user would fix things. */
function statusSummary() {
	var st = state.status;
	var sc = st.scope;
	var groups = 0;
	if (sc != null && Array.isArray(sc.sources))
		sc.sources.forEach(function(g) { if (g != null && g.mark != null && g.enabled) groups++; });
	var s;
	if (st.engine.pid == null)
		s = { cls: 'warn', text: _('Anti-DPI is not running: the engine is stopped.'),
			next: _('Enable and start the wanguard-antidpi service (System - Startup), then come back here.') };
	else if (!(st.nft && st.nft.table_present))
		s = { cls: 'warn', text: _('Anti-DPI is not working: its traffic rules are not loaded.'),
			next: _('Apply the configuration to load them.') };
	else if (st.mihomo.state == 'conflict')
		s = { cls: 'warn', text: _('Anti-DPI cannot tell mihomo traffic apart: the routing mark conflicts.'),
			next: _('Run the checks below - the Validation card names the clash.') };
	else if (st.mihomo.state != 'installed' && groups == 0)
		s = { cls: 'warn', text: _('Anti-DPI is running but gets no traffic: it is not linked to mihomo and no device group is set up.'),
			next: _('Link mihomo (routing mark) or add a device group on the Sources tab.') };
	else
		s = { cls: 'ok', text: _('Anti-DPI is working.'), next: null };
	var p = st.pending;
	if (p.count != null && p.count > 0)
		s.next = ((s.next != null) ? s.next + ' ' : '') +
			_('%d change(s) are saved but not applied yet.').format(p.count);
	var node = E('div', { 'class': 'wg-ad-summary wg-ad-summary-' + s.cls }, [
		E('strong', {}, [ s.text ])
	]);
	if (s.next != null)
		node.appendChild(E('span', {}, [ ' ' + s.next ]));
	return node;
}

/* degraded map of the status document (muted hint line; the per-surface
 * "unavailable" cards belong to the content stages #81–#88). The keys are
 * the CLI's own surface identifiers - rendered as text nodes only. */
function degradedLine() {
	var d = state.status.degraded;
	var keys = [];
	for (var k in d)
		if (d[k] != null)
			keys.push(k);
	if (!keys.length)
		return E([]);
	keys.sort();
	return E('div', { 'class': 'wg-ad-degraded' }, [
		_('Some status data is unavailable: %s').format(keys.join(', '))
	]);
}

function updateChips() {
	var node = state.chipsNode;
	if (!node)
		return;
	node.innerHTML = '';

	if (state.unavailable || !state.status) {
		/* muted variant for the unavailable page (#80): one honest chip
		 * instead of four lies (also covers the pre-first-refresh tick) */
		node.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: _('Status unavailable') }));
		return;
	}

	/* #160: the sentence headline belongs to the Overview; the other tabs
	 * keep the compact chips row (same facts, no second banner) */
	if (state.activeTab == 'overview')
		node.appendChild(statusSummary());
	node.appendChild(chipEl(engineChip()));
	node.appendChild(chipEl(processingChip()));
	node.appendChild(chipEl(scopeChip()));
	node.appendChild(chipEl(pendingChip()));
	/* the live-argv structural lint (#130): the warnings the engine runs
	 * with RIGHT NOW - null (engine stopped) hides the chip, an empty
	 * array means the live strategy is clean */
	var sw = state.status.strategy_warnings;
	if (sw != null && sw.length)
		node.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Strategy warnings: %d').format(sw.length),
			title: sw.join('\n') }));
	node.appendChild(degradedLine());
}

/* ---------- overview: strategy card (#81) ---------- */

/* Split the rendered argv into profile blocks: the engine grammar separates
 * blocks with --new and the LAST block is the default catch-all (design §3,
 * spike-75). Until the profiles stage (#85) this list is DERIVED from the
 * active word set - the honest read-only view the issue asks for. */
function parseStrategy(words) {
	var groups = [ [] ];
	words.forEach(function(w) {
		if (w == '--new')
			groups.push([]);
		else
			groups[groups.length - 1].push(w);
	});
	return groups.map(function(g, i) {
		var proto = [];
		var desync = 0;
		g.forEach(function(w) {
			if (w.indexOf('--filter-tcp=') == 0 && proto.indexOf('TCP') < 0)
				proto.push('TCP');
			if (w.indexOf('--filter-udp=') == 0 && proto.indexOf('QUIC') < 0)
				proto.push('QUIC');
			if (w.indexOf('--lua-desync=') == 0)
				desync++;
		});
		return {
			name: (groups.length == 1 || i == groups.length - 1)
				? _('Default (catch-all)') : _('Profile %d').format(i + 1),
			words: g,
			proto: proto,
			desync: desync
		};
	});
}

function buildStrategyCard() {
	var st = state.status;
	var s = state.strategy;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Current strategy') ])
	]);

	if (s == null) {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading strategy words…') ]));
		return card;
	}
	if (s.error != null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ (s.error.length > 0)
				? _('The strategy configuration does not render: %s').format(s.error)
				: _('The strategy configuration does not render.') ])
		]));
		return card;
	}
	if (!s.words.length) {
		card.appendChild(E('p', {}, [ _('No strategy words configured - the engine runs in no-op mode.') ]));
		return card;
	}

	var row = E('div', { 'class': 'wg-ad-chips' });
	s.words.forEach(function(w) {
		row.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-word' }, [ w ]));
	});
	/* the raw argv is for diagnostics, not the first thing a user reads */
	card.appendChild(E('details', { 'class': 'wg-ad-argv' }, [
		E('summary', {}, [ _('Engine command line (%d words)').format(s.words.length) ]),
		row
	]));

	var groups = parseStrategy(s.words);
	/* named profiles (#84): when the rendered block count matches the
	 * enabled-with-words section count, show the real section names -
	 * otherwise keep the generic labels (the render skips empty/disabled
	 * profiles, so a mismatch is honest) */
	var secs = (st.engine && st.engine.profile_sections) || [];
	var names = null;
	if (secs.length) {
		/* #157: the render puts one block per enabled strategy policy FIRST
		 * (priority order, --hostlist scoped), then the catch-all chain - a
		 * policy-only profile (enabled=0) still owns its policy's block */
		var byId = {};
		secs.forEach(function(p) { byId[p.id] = p; });
		var pol = ((st.engine && st.engine.policy_sections) || []).filter(function(q) {
			return q.enabled && (q.action || 'strategy') == 'strategy' &&
				byId[q.profile] != null && byId[q.profile].words > 0;
		}).sort(function(x, y) {
			return (parseInt(x.priority, 10) || 0) - (parseInt(y.priority, 10) || 0);
		}).map(function(q) {
			return _('%s (policy %s)').format(byId[q.profile].name, q.name);
		});
		var en = secs.filter(function(p) { return p.enabled && p.words > 0; })
			.map(function(p) { return p.name; });
		if (pol.length + en.length == groups.length)
			names = pol.concat(en);
		else if (en.length == groups.length)
			names = en;
	}

	var table = E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [
			E('th', {}, [ _('Profile') ]),
			E('th', {}, [ _('Protocols') ]),
			E('th', {}, [ _('Settings') ]),
			E('th', {}, [ _('Techniques') ])
		])
	]);
	groups.forEach(function(p, i) {
		table.appendChild(E('tr', {}, [
			E('td', {}, [ (names && names[i]) ? names[i] : p.name ]),
			E('td', {}, [ p.proto.join(' ') || _('—') ]),
			E('td', {}, [ '%d'.format(p.words.length) ]),
			E('td', {}, [ '%d'.format(p.desync) ])
		]));
	});
	card.appendChild(table);

	/* the concept's "Open profiles" affordance (#85): jump from the live
	 * strategy view to the profiles management */
	var meta = [];
	if (st.engine && st.engine.version != null)
		meta.push(st.engine.version);
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { switchTab('profiles'); })
		}, [ _('Open profiles') ])
	]));
	if (meta.length)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ meta.join(' · ') ]));
	return card;
}

/* ---------- overview: tunnel protection card (#81) ---------- */

function buildExclusionsPanel(t) {
	var table = E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [
			E('th', {}, [ _('Address') ]),
			E('th', {}, [ _('Source') ]),
			E('th', {}, [ _('Expires') ])
		])
	]);
	(t.entries || []).forEach(function(e) {
		var src = (e.source == 'pin') ? _('pin') : _('resolved');
		var exp = (e.source == 'pin' || e.expires_h == null)
			? _('never') : _('%d h').format(e.expires_h);
		table.appendChild(E('tr', {}, [
			E('td', {}, [ e.ip ]),
			E('td', {}, [ src ]),
			E('td', {}, [ exp ])
		]));
	});
	if (!(t.entries || []).length)
		table.appendChild(E('tr', {}, [
			E('td', { 'colspan': '3' }, [ _('The merged exclusion set is empty.') ])
		]));
	return table;
}

function buildTunnelCard(compact) {
	var t = state.status.tunnel;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Tunnel protection') ])
	]);

	if (t == null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The tunnel protection surface is unavailable.') ])
		]));
		return card;
	}

	var hosts = (t.hosts && t.hosts.length) ? t.hosts.join(', ') : null;
	var entries = (t.entries || []).length;
	var cronOk = (t.cron != null && t.cron.ok);

	/* badge: the honest protection state of the configured tunnel */
	var badge;
	if (!hosts)
		badge = chipEl({ cls: 'wg-ad-chip-muted', label: _('Not configured') });
	else if (entries > 0 && cronOk)
		badge = chipEl({ cls: 'wg-ad-chip-ok', label: _('Protected'),
			title: (hosts.length > 60) ? hosts : '' });
	else
		badge = chipEl({ cls: 'wg-ad-chip-warn', label: _('Unprotected') });

	card.appendChild(badge);
	/* #160: the Overview shows the verdict + counts; hostnames and the mode
	 * are the Tunnel protection tab's own header */
	if (!compact) {
		card.appendChild(kvRow(_('Hostname(s)'), [ hosts || _('—') ]));
		card.appendChild(kvRow(_('Mode'), [ _('Static pins + auto-resolved addresses') ]));
	}

	var refreshTxt = (t.update_interval_h != null)
		? _('every %d h').format(t.update_interval_h) : _('unknown');
	refreshTxt += (cronOk) ? ' · ' + _('cron active') : ' · ' + _('cron MISSING');
	card.appendChild(kvRow(_('Refresh'), [ refreshTxt ]));
	card.appendChild(kvRow(_('Exclusions'), [ '%d'.format(entries) ]));

	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() {
				state.exclusionsOpen = !state.exclusionsOpen;
				renderBody();
			})
		}, [ state.exclusionsOpen ? _('Hide exclusions') : _('Review exclusions') ])
	]));

	if (state.exclusionsOpen)
		card.appendChild(buildExclusionsPanel(t));
	return card;
}

/* ---------- effectiveness probe UI (issue #130, over the #129 CLI) ---------- */

/* the probe key of the status document drives the passive surfaces (the
 * Strategy effectiveness row, the running detection). An OLD CLI (no
 * probe key) is an honest degradation, not an error. */
function probeSurface() {
	var p = (state.status != null) ? state.status.probe : null;
	if (p == null)
		return { avail: false, doc: null };
	return { avail: true, doc: p };
}

function probeRunning() {
	var d = probeSurface().doc;
	if (d != null && d.state == 'running')
		return true;
	/* the report fetched by the fast poll is fresher than the 10 s
	 * status document (the spawn stub says running long before the
	 * next status tick sees it) */
	var rep = state.tests.probe.report;
	return (rep != null && rep.state == 'running');
}

function probeTimeLabel(ts) {
	try {
		return new Date(ts * 1000).toLocaleString();
	}
	catch (e) { return String(ts); }
}

/* the Strategy effectiveness row: the honest states of the issue (not
 * tested / helps on N of M / not tested for the current strategy / not
 * testable on this device: reason) plus the live running/interrupted/
 * cancelled states of the job. */
function probeEffectiveness() {
	var s = probeSurface();
	if (!s.avail)
		return { ok: null, detail: _('The installed wanguard-antidpi predates the probe - update the package') };
	var d = s.doc;
	if (d.state == 'running') {
		var p = d.progress || {};
		return { ok: null, detail: _('Check running: %s of %s done')
			.format(String(p.done != null ? p.done : 0), String(p.total != null ? p.total : '?')) };
	}
	if (d.state == 'error')
		return { ok: false, detail: _('Not testable on this device: %s')
			.format(d.error || _('unknown reason')) };
	if (d.state == 'interrupted')
		return { ok: null, detail: _('The last check was interrupted - re-run it') };
	if (d.state == 'cancelled')
		return { ok: null, detail: _('The last check was cancelled before completion') };
	if (d.state == 'done' && d.verdicts != null && d.verdicts.length) {
		var helps = 0;
		d.verdicts.forEach(function(v) { if (v.verdict == 'helps') helps++; });
		if (d.strategy_current === false)
			return { ok: null, detail: _('Not tested for the current strategy - the strategy changed after this check') };
		var base = _('Helps on %d of %d domains').format(helps, d.verdicts.length);
		var when = (d.tested_at != null) ? _(' (checked %s)').format(probeTimeLabel(d.tested_at)) : '';
		if (d.strategy_current === true) {
			/* helps > 0 = a green ok; helps == 0 is NOT a failure - the
			 * measurement found no effect (a busy strategy is not a broken
			 * one), the red FAILED mark stays reserved for the error state */
			return { ok: (helps > 0) ? true : null, detail: base + when };
		}
		return { ok: null, detail: base + _(' (the current strategy could not be compared - the render failed)') };
	}
	return { ok: null, detail: _('Not tested - run a domain check (Tests & Logs)') };
}

/* the fast poll: the tmpfs report is a cheap read (no log tail, no
 * render), so the progress may poll it every 2 s - but ONLY while a job
 * runs and the Tests tab is open (the page contract: heavy things stay
 * behind buttons; the 10 s status tick stays the only status call). */
var probePollCb = null;

function probePollStart() {
	if (probePollCb != null)
		return;
	probePollCb = function() { return probeTick(); };
	poll.add(probePollCb, 2);
}

function probePollStop() {
	if (probePollCb == null)
		return;
	try { poll.remove(probePollCb); } catch (e) {}
	probePollCb = null;
}

function probeTick(force) {
	if (state.activeTab != 'tests' || state.busy) {
		/* the user left the tab (or a Discard/Apply is in flight):
		 * the entry removes itself - the next Tests render restarts it */
		probePollStop();
		return;
	}
	/* force = right after a start/cancel rpc: the 10 s status document
	 * and the local report copy are both stale there, so the gate would
	 * drop the very tick that must fetch the fresh tmpfs state */
	if (!force && !probeRunning()) {
		probePollStop();
		return;
	}
	return callCli(CLI, [ 'probe', 'report', '--json' ]).then(function(res) {
		var doc = null;
		if (res && typeof res.stdout == 'string' && res.stdout.length) {
			try { doc = JSON.parse(res.stdout); } catch (e) {}
		}
		state.tests.probe.report = doc;
		state.tests.probe.reportError = (doc != null) ? null : _('The probe report is unreadable');
		if (doc == null || doc.state != 'running') {
			/* the job ended: one fresh status tick updates the Strategy
			 * effectiveness row; the card re-renders with the triage
			 * actions and the poll entry removes itself */
			probePollStop();
			return refresh().then(function() {
				if (state.activeTab == 'tests' && !state.busy)
					renderTests();
				else
					update();
			});
		}
		probeRenderProbeCard();
	}).catch(function() {
		state.tests.probe.reportError = _('The probe report fetch failed');
		probeRenderProbeCard();
	});
}

function probeRenderProbeCard() {
	if (state.tests.probeHost == null)
		return;
	/* a detached holder eats the re-render silently (the clicks land on
	 * a live button but the card goes nowhere) - rebuild the tab instead */
	if (probeHostDetached()) {
		if (state.activeTab == 'tests' && !state.busy)
			renderTests();
		return;
	}
	state.tests.probeHost.innerHTML = '';
	state.tests.probeHost.appendChild(testsProbeCard(null));
	/* the fix wizard (#131) rides the same poll: its progress line and
	 * the triage block patch together with the card */
	wizardRender();
}

function probeHostDetached(h) {
	h = (h != null) ? h : state.tests.probeHost;
	if (h == null)
		return true;
	/* the real DOM connectivity flag; harness nodes do not carry it */
	if (typeof h.isConnected != 'undefined')
		return !h.isConnected;
	return false;
}

/* the wizard drawer holder patch (mirrors the probe card holder) */
function wizardRender() {
	if (!state.wizard.open || state.wizardHost == null)
		return;
	if (probeHostDetached(state.wizardHost))
		return; /* the next full tab render rebuilds the drawer */
	state.wizardHost.innerHTML = '';
	state.wizardHost.appendChild(wizardPanel(null));
}

/* the local report copy can be stale or missing when a job ENDED outside
 * the fast poll window (started from the CLI, or the tab was closed mid-
 * run): one cheap tmpfs fetch per finished run syncs the full document
 * (the status doc carries only the domain+verdict summary). The syncedAt
 * marker keeps it a single fetch, not one per render. */
function probeSyncReport() {
	var d = probeSurface().doc;
	var ps = state.tests.probe;
	if (d == null || d.state == 'idle' || d.state == 'running')
		return;
	if (ps.syncedAt == d.tested_at)
		return;
	ps.syncedAt = d.tested_at;
	callCli(CLI, [ 'probe', 'report', '--json' ]).then(function(res) {
		var doc = null;
		if (res && typeof res.stdout == 'string' && res.stdout.length) {
			try { doc = JSON.parse(res.stdout); } catch (e) {}
		}
		if (doc != null) {
			ps.report = doc;
			ps.reportError = null;
		}
		probeRenderProbeCard();
	}).catch(function() { /* the status summary fallback stays */ });
}

/* the datalist source: the user's own lists (the legacy whitelist + every
 * domainlist section), syntactically valid domains only */
function probeSuggestionDomains() {
	var seen = {}, out = [];
	var m = domainsModel();
	[ m.legacy ].concat(m.lists).forEach(function(l) {
		(l.domains || []).forEach(function(d) {
			if (!seen[d] && domainIsValid(d)) {
				seen[d] = 1;
				out.push(d);
			}
		});
	});
	return out;
}

function probeVerdictLabel(v) {
	switch (v) {
		case 'helps': return _('helps');
		case 'no_effect': return _('no effect');
		case 'breaks': return _('breaks');
		case 'not_needed': return _('not needed');
		case 'not_applicable': return _('not applicable');
		case 'inconclusive': return _('inconclusive');
	}
	return v || '?';
}

function probeVerdictChipCls(v) {
	if (v == 'helps')
		return 'wg-ad-chip-ok';
	if (v == 'not_needed')
		return 'wg-ad-chip-muted';
	/* no_effect / breaks / not_applicable / inconclusive - all call for
	 * attention (each has its own triage direction) */
	return 'wg-ad-chip-warn';
}

function probeRouteLabel(r) {
	if (r == null)
		return _('not checked');
	if (r.state == 'direct')
		return _('DIRECT');
	if (r.state == 'proxy')
		return _('proxied') + ((r.chain != null) ? ': ' + r.chain : '');
	if (r.state == 'no_connection')
		return _('mihomo could not connect');
	return _('route not checked');
}

function probeLegLabel(leg) {
	if (leg == null)
		return '—';
	return leg.class || '?';
}

/* dismiss the inline error WITHOUT rebuilding the card: a full re-render
 * replaces the focused input mid-typing (the focus drop eats keystrokes);
 * the error <p> is simply unhooked from the live DOM instead */
function probeErrorDismiss() {
	var ps = state.tests.probe;
	if (ps.error == null)
		return;
	ps.error = null;
	var el = ps.errorNode;
	if (el != null && el.parentNode != null &&
		typeof el.parentNode.removeChild == 'function')
		el.parentNode.removeChild(el);
	ps.errorNode = null;
}

/* the domain the card holds RIGHT NOW: the live input node is the truth
 * (a datalist pick commits the value without an 'input' event in some
 * browsers, so the ps.domain sync may lag until 'change') */
function probeDomainInputValue() {
	var ps = state.tests.probe;
	if (ps.domainNode != null && ps.domainNode.value != null)
		return String(ps.domainNode.value);
	return ps.domain;
}

/* the domains of the last finished run (the report's plan, or the status
 * summary) - the Re-run triage action re-runs THESE, whatever the input
 * currently holds */
function probeLastDomains() {
	var ps = state.tests.probe;
	if (ps.report != null && ps.report.domains != null && ps.report.domains.length)
		return ps.report.domains;
	var d = probeSurface().doc;
	if (d != null && d.verdicts != null && d.verdicts.length)
		return d.verdicts.map(function(v) { return v.domain; });
	return null;
}

/* the Check a domain card: one domain per check (the CLI accepts up to
 * five), the advanced row carries attempts/timeout, the progress rides
 * the 2 s fast poll, the results table grows as domains complete. */
function testsProbeCard(loadError) {
	var ps = state.tests.probe;
	/* the title carries the UI build marker: a stale browser cache of
	 * this resource (the LuCI loader versions it with the GLOBAL luci
	 * version, not per package) reads as "the button does nothing" -
	 * hover the heading to see which build the browser actually runs */
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', { 'title': 'check-card ui/11' }, [ _('Check a domain') ])
	]);
	if (loadError != null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).')
				.format((loadError && loadError.message) || 'error') ])
		]));
		return card;
	}
	var surf = probeSurface();
	if (!surf.avail) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The installed wanguard-antidpi predates the domain check - update the package') ])
		]));
		return card;
	}
	var running = probeRunning();

	/* the domain input: the user's own lists suggest, free entry allowed.
	 * BOTH events bind here: a datalist pick commits the value without an
	 * 'input' event in some browsers (only 'change'), plain typing fires
	 * 'input'. The live node value is read again at Start time - the
	 * input content, not the event stream, is the truth. */
	var domInput = E('input', {
		'class': 'wg-ad-search', 'type': 'text', 'list': 'wg-ad-probe-domains',
		'placeholder': _('Domain to check'),
		'value': ps.domain,
		'disabled': (running || ps.startBusy) ? '' : null,
		'input': function(ev) {
			ps.domain = ev.target.value;
			probeErrorDismiss();
		},
		'change': function(ev) {
			ps.domain = ev.target.value;
			probeErrorDismiss();
		}
	});
	ps.domainNode = domInput;
	/* the live value as a PROPERTY (real DOM reflects the attribute on a
	 * fresh node, the harness does not - and Start reads the property) */
	domInput.value = ps.domain;
	card.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
		domInput,
		E('datalist', { 'id': 'wg-ad-probe-domains' },
			probeSuggestionDomains().map(function(dm) {
				return E('option', { 'value': dm });
			}))
	]));
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Your lists suggest the domain; the check measures plain vs the current strategy - zero mutations.')
	]));

	/* advanced: attempts/timeout (the CLI validates the ranges again) */
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'wg-ad-copy',
			'click': ui.createHandlerFn(null, function() {
				ps.advancedOpen = !ps.advancedOpen;
				probeRenderProbeCard();
			})
		}, [ ps.advancedOpen ? _('Hide advanced') : _('Advanced: attempts and timeout') ])
	]));
	if (ps.advancedOpen)
		card.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
			E('input', {
				'class': 'wg-ad-search', 'type': 'text',
				'placeholder': _('Attempts (1-3)'), 'value': ps.attempts,
				'disabled': (running || ps.startBusy) ? '' : null,
				'input': function(ev) { ps.attempts = ev.target.value; }
			}),
			E('input', {
				'class': 'wg-ad-search', 'type': 'text',
				'placeholder': _('Timeout seconds (3-10)'), 'value': ps.timeout,
				'disabled': (running || ps.startBusy) ? '' : null,
				'input': function(ev) { ps.timeout = ev.target.value; }
			})
		]));

	if (ps.error != null) {
		ps.errorNode = E('p', { 'class': 'wg-ad-error' }, [ ps.error ]);
		card.appendChild(ps.errorNode);
	}
	if (ps.reportError != null)
		card.appendChild(E('p', { 'class': 'wg-ad-error' }, [ ps.reportError ]));

	if (running) {
		/* the report copy is fresher than the 10 s status document -
		 * the progress comes from it whenever it shows the running job */
		var p = (surf.doc.progress || {});
		if (ps.report != null && ps.report.state == 'running')
			p = {
				done: (ps.report.results != null) ? ps.report.results.length : (p.done != null ? p.done : 0),
				total: (ps.report.domains != null) ? ps.report.domains.length : (p.total != null ? p.total : '?')
			};
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Running: %s of %s done - the report refreshes every 2 s while the job runs.')
				.format(String(p.done != null ? p.done : 0), String(p.total != null ? p.total : '?'))
		]));
	}

	/* results: the full report is the source; the status summary (domain +
	 * verdict pairs) is the fallback when only the status doc is around */
	var results = (ps.report != null && ps.report.results != null) ? ps.report.results : null;
	if (results == null && surf.doc.verdicts != null)
		results = surf.doc.verdicts.map(function(v) {
			return { domain: v.domain, verdict: v.verdict, reason: null,
				plain: null, desync: null, route: null };
		});
	/* #156: a finished check of an EARLIER strategy is history, not the
	 * current verdict - say so and mute it instead of showing it as live */
	var stale = (!running && surf.doc != null && surf.doc.strategy_current === false);
	if (stale && results != null && results.length)
		card.appendChild(E('div', { 'class': 'alert-message wg-ad-stale' }, [
			E('p', {}, [ _('This result is from an earlier strategy - the strategy changed after the check. Re-run it to see the verdict for the current one.') ])
		]));
	if (results != null && results.length) {
		results.forEach(function(r) {
			card.appendChild(chipEl({ cls: stale ? 'wg-ad-chip-muted' : probeVerdictChipCls(r.verdict),
				label: r.domain + ': ' + probeVerdictLabel(r.verdict),
				title: r.reason || '' }));
		});
		var table = E('table', { 'class': 'wg-ad-table' + (stale ? ' wg-ad-check-muted' : '') });
		table.appendChild(E('tr', {}, [
			E('th', {}, [ _('Domain') ]),
			E('th', {}, [ _('Without strategy') ]),
			E('th', {}, [ _('With current strategy') ]),
			E('th', {}, [ _('Route') ]),
			E('th', {}, [ _('Verdict') ])
		]));
		results.forEach(function(r) {
			table.appendChild(E('tr', {}, [
				E('td', {}, [ r.domain ]),
				E('td', { 'class': 'wg-ad-check-muted',
					'title': (r.plain && r.plain.detail) || '' },
					[ probeLegLabel(r.plain) ]),
				E('td', { 'class': 'wg-ad-check-muted',
					'title': (r.desync && r.desync.detail) || '' },
					[ probeLegLabel(r.desync) ]),
				E('td', { 'title': (r.route && r.route.detail) || '' },
					[ probeRouteLabel(r.route) ]),
				E('td', { 'title': r.reason || '' },
					[ probeVerdictLabel(r.verdict) ])
			]));
		});
		card.appendChild(table);
		if (!running) {
			/* the triage actions (the verdict tells WHERE to go next) */
			card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
				E('button', { 'class': 'btn cbi-button' + (stale ? ' cbi-button-action' : ''),
					'click': ui.createHandlerFn(null, function() {
						testsProbeStart(probeLastDomains());
					})
				}, [ _('Re-run') ]),
				E('button', { 'class': 'btn cbi-button',
					'click': ui.createHandlerFn(null, function() {
						ps.domain = '';
						ps.error = null;
						probeRenderProbeCard();
						/* put the cursor into the fresh input (a real DOM
						 * nicety; the harness nodes have no focus) */
						if (ps.domainNode != null && typeof ps.domainNode.focus == 'function')
							ps.domainNode.focus();
					})
				}, [ _('Check another domain') ]),
				E('button', { 'class': 'btn cbi-button',
					'click': ui.createHandlerFn(null, function() { switchTab('profiles'); })
				}, [ _('Try another strategy') ])
			]));
			if (!stale)
				card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
					_('The verdict is valid for the strategy that was live during the check.')
				]));
		}
	}

	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		(!running)
			? E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, function() {
					/* a silent throw here reads as "the button does
					 * nothing" - surface it instead */
					try {
						testsProbeStart();
					}
					catch (e) {
						state.tests.probe.error = 'start failed: ' +
							((e && e.message) ? e.message : String(e));
						probeRenderProbeCard();
					}
				}),
				'disabled': ps.startBusy ? '' : null
			}, [ _('Start check') ])
			: E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(null, function() {
					try {
						testsProbeCancel();
					}
					catch (e) {
						state.tests.probe.error = 'cancel failed: ' +
							((e && e.message) ? e.message : String(e));
						probeRenderProbeCard();
					}
				}),
				'disabled': ps.startBusy ? '' : null
			}, [ _('Cancel check') ])
	]));
	if (!running && !(results != null && results.length))
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Not tested yet - start a check to measure the current strategy.')
		]));
	return card;
}

function testsProbeStart(domainsOverride) {
	var ps = state.tests.probe;
	ps.error = null;
	/* a raw handler binding receives the click EVENT as the first
	 * argument (the LuCI createHandlerFn contract) - only a string or an
	 * array of strings is a real override, everything else means "read
	 * the live input" */
	if (domainsOverride != null && typeof domainsOverride != 'string' &&
		!Array.isArray(domainsOverride))
		domainsOverride = null;
	/* the triage Re-run passes the LAST CHECKED domains (the report's
	 * plan), not the input text - Re-run must re-run what was measured
	 * even after the input was cleared or changed */
	var domains = (domainsOverride != null)
		? (Array.isArray(domainsOverride) ? domainsOverride.slice() : [ domainsOverride ])
		: [ probeDomainInputValue() ];
	domains = domains.map(function(d) {
		return String(d == null ? '' : d).replace(/^\s+|\s+$/g, '').toLowerCase();
	}).filter(function(d) { return d.length > 0; });
	var allValid = domains.length > 0 && domains.every(function(d) { return domainIsValid(d); });
	if (!allValid) {
		ps.error = _('Enter a valid domain (for example example.org).');
		probeRenderProbeCard();
		return;
	}
	var attempts = 2, timeout = 6;
	if (ps.attempts != null && ps.attempts !== '') {
		attempts = parseInt(ps.attempts, 10);
		if (isNaN(attempts) || attempts < 1 || attempts > 3) {
			ps.error = _('Attempts must be a number 1-3.');
			probeRenderProbeCard();
			return;
		}
	}
	if (ps.timeout != null && ps.timeout !== '') {
		timeout = parseInt(ps.timeout, 10);
		if (isNaN(timeout) || timeout < 3 || timeout > 10) {
			ps.error = _('The timeout must be a number 3-10 (seconds).');
			probeRenderProbeCard();
			return;
		}
	}
	/* the card owns where the error shows: its own inline line */
	probeStartCall(domains, attempts, timeout, function(msg) {
		ps.error = msg;
		probeRenderProbeCard();
	});
}

/* the shared probe-start tail (#130 card, #131 wizard): builds the CLI
 * args, runs the rpc under the busy flags, arms the fast poll. The
 * caller keeps its own validation and receives the CLI's own failure
 * reason through fail(message) - the calling surface decides where the
 * error text shows (the card's inline line or the wizard's). */
function probeStartCall(domains, attempts, timeout, fail) {
	var ps = state.tests.probe;
	ps.startBusy = true;
	state.busy = true;
	probeRenderProbeCard();
	var args = [ 'probe', 'start' ];
	domains.forEach(function(d) { args = args.concat([ '--domain', d ]); });
	args = args.concat([ '--attempts', String(attempts), '--timeout', String(timeout) ]);
	return callCli(CLI, args).then(function(res) {
		ps.startBusy = false;
		state.busy = false;
		if (res && res.code != 0) {
			/* the CLI's own reason (invalid domain, budget exceeded, a
			 * job already running) - the first stderr line */
			fail((typeof res.stderr == 'string' && res.stderr.length)
				? res.stderr.split('\n')[0].trim() : _('The check failed to start'));
			return;
		}
		ps.report = null;
		ps.reportError = null;
		ps.syncedAt = null;
		probeRenderProbeCard();
		probePollStart();
		probeTick(true);
	}).catch(function() {
		ps.startBusy = false;
		state.busy = false;
		fail(_('The check failed to start'));
	});
}

function testsProbeCancel() {
	var ps = state.tests.probe;
	if (ps.startBusy)
		return;
	ps.startBusy = true;
	state.busy = true;
	probeRenderProbeCard();
	callCli(CLI, [ 'probe', 'cancel' ]).then(function(res) {
		ps.startBusy = false;
		state.busy = false;
		if (res && res.code != 0) {
			ps.error = (typeof res.stderr == 'string' && res.stderr.length)
				? res.stderr.split('\n')[0].trim() : _('The check could not be cancelled');
		}
		probeTick(true);
	}).catch(function() {
		ps.startBusy = false;
		state.busy = false;
		ps.error = _('The check could not be cancelled');
		probeRenderProbeCard();
	});
}

/* ---------- fix wizard (#131, spike-96 design 5.3) ----------
 * symptom + domain -> one-domain measurement (the #129 probe) -> the
 * triage table (finding -> explanation -> actions) -> one-click STAGED
 * fixes through the existing uci verbs (never a direct write: everything
 * lands in the shared Review & Apply pipeline). The drawer lives on the
 * Tests tab - that tab does not rebuild per poll tick, so the drawer
 * inputs survive the 10 s status cycle (the #82 rule).
 *
 * Preconditions (the design): F2 - in the legacy mode (no profile
 * sections, legacy engine.nfqws2_opt words) the first step adopts the
 * legacy words into a profile (argv-neutral, no restart); F1 - the
 * whitelist binding survives policies (the #125 catch-all), shipped. */

/* the catalog symptoms (the wizard's own contract; the #128 library doc
 * carries the same ids - its plain-language labels feed the candidates
 * filter). `calls-voice` gets its honest explanation at pick time. */
var WIZARD_SYMPTOMS = [
	{ id: 'site-opens-nothing', label: 'A site does not open' },
	{ id: 'opens-then-stalls', label: 'Opens, then stalls' },
	{ id: 'quic-app', label: 'App or video (QUIC)' },
	{ id: 'broke-after-antidpi', label: 'Broke after anti-DPI' },
	{ id: 'calls-voice', label: 'Calls or voice (UDP)' }
];

/* the effective strategy key for the restart badge: profiles REPLACE the
 * legacy engine.nfqws2_opt while any section exists (the CLI render
 * contract) - with no sections the legacy words ARE the strategy, so the
 * baseline and the current compare must both use the effective form
 * (otherwise the F2 adopt would falsely badge a restart) */
function wizardStrategyKeyNow(m) {
	if (m.sections.length == 0)
		return m.legacyWords.join('\u0001');
	return profilesStrategyKey(m);
}

/* the argv keys BEFORE the wizard staged anything - captured at the first
 * drawer render (buildTestsView), reset by the config-change cycle */
function wizardBaseline() {
	if (state.wizard.argvBefore == null)
		state.wizard.argvBefore = {
			strategy: wizardStrategyKeyNow(profilesModel()),
			policies: policiesArgvKey(policiesModel())
		};
	return state.wizard.argvBefore;
}

function wizardOpen() {
	if (state.wizard.open) {
		if (state.activeTab == 'tests' && !state.busy)
			renderTests();
		return;
	}
	state.wizard.open = true;
	profilesLibraryFetch(); /* the shared #128 fetch - candidates read it */
	if (state.activeTab != 'tests')
		switchTab('tests'); /* the tab render includes the drawer */
	else if (!state.busy)
		renderTests();
}

function wizardClose() {
	state.wizard.open = false;
	state.wizardHost = null;
	if (state.activeTab == 'tests' && !state.busy)
		renderTests();
}

/* the entry from the Strategy effectiveness row (the validation card on
 * both the Overview and the Tests tab) */
function wizardHeaderOpen() {
	wizardOpen();
}

function wizardSetSymptom(id) {
	state.wizard.symptom = id;
	state.wizard.error = null;
	wizardRender();
}

/* any unapplied staging makes "check again" stale - the CLI probe reads
 * the COMMITTED configuration only, so a staged-but-unapplied fix would
 * re-measure the old state and lie about its effect */
function wizardStagedPending() {
	return state.wizard.staged != null || state.domains.dirty ||
		state.profiles.dirty || state.policies.dirty;
}

/* the honest apply badge: derived from the ACTUAL argv drift against the
 * baseline (a profile/policy fix restarts the engine, a list-only fix
 * applies via the hostlist reload) */
function wizardBadge() {
	if (state.wizard.staged == null && !state.domains.dirty &&
		!state.profiles.dirty && !state.policies.dirty)
		return null;
	var sNow = wizardStrategyKeyNow(profilesModel());
	var pNow = policiesArgvKey(policiesModel());
	var before = wizardBaseline();
	if (sNow != before.strategy || pNow != before.policies)
		return chipEl({ cls: 'wg-ad-chip-warn', label: _('Apply restarts the engine'),
			title: _('The staged fix changes the engine argv (a profile or a policy block) - the apply restarts the engine to take effect') });
	return chipEl({ cls: 'wg-ad-chip-ok', label: _('Applies without an engine restart'),
		title: _('The engine argv is unchanged by the staged fix: domain-list edits apply via the hostlist reload') });
}

/* the symptom chips row + the calls-voice immediate explanation */
function wizardSymptomSection() {
	var wrap = E('div', {});
	wrap.appendChild(E('h4', {}, [ '1. ' + _('Symptom') ]));
	var row = E('div', { 'class': 'wg-ad-formrow' });
	WIZARD_SYMPTOMS.forEach(function(s) {
		row.appendChild(E('button', {
			'class': 'btn cbi-button' + ((state.wizard.symptom == s.id) ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { wizardSetSymptom(s.id); })
		}, [ _(s.label) ]));
	});
	wrap.appendChild(row);
	if (state.wizard.symptom == 'calls-voice')
		wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Calls and voice ride UDP ports outside the anti-DPI scope (the engine only sees TCP/UDP/QUIC port 443). The check can still measure a domain, but a voice fix usually lives in the app settings, not here.')
		]));
	return wrap;
}

/* the coverage precheck (`explain <host> --json`): a cheap CLI call that
 * answers "is this domain under desync at all" - the triage needs it to
 * tell "the strategy does not get through" from "the strategy never
 * applies". A failure degrades honestly and never blocks the start. */
function wizardExplain(domain) {
	return callCli(CLI, [ 'explain', domain, '--json' ]).then(function(res) {
		var doc = null;
		if (res && res.code == 0 && typeof res.stdout == 'string' && res.stdout.length) {
			try { doc = JSON.parse(res.stdout); } catch (e) {}
		}
		if (doc != null && doc.host == domain) {
			state.wizard.explain = doc;
			state.wizard.explainFor = domain;
		}
		else {
			state.wizard.explain = null;
			state.wizard.explainFor = domain;
		}
	}).catch(function() {
		state.wizard.explain = null;
		state.wizard.explainFor = domain;
	});
}

/* Run check (and Check again): validate, run the coverage precheck, then
 * start the one-domain measurement through the shared probe start */
function wizardRunCheck() {
	var w = state.wizard;
	w.error = null;
	var domain = String(w.input == null ? '' : w.input).replace(/^\s+|\s+$/g, '').toLowerCase();
	if (w.symptom == null) {
		w.error = _('Pick a symptom first.');
		wizardRender();
		return;
	}
	if (!domainIsValid(domain)) {
		w.error = _('Enter a valid domain (for example example.org).');
		wizardRender();
		return;
	}
	if (probeRunning()) {
		w.error = _('A check is already running - wait for it or cancel it first.');
		wizardRender();
		return;
	}
	w.domain = domain;
	/* the CLI defaults (the advanced fields stay on the check card) */
	wizardExplain(domain).then(function() {
		/* the measured domain might have changed if the user re-ran
		 * meanwhile - only start when it is still ours */
		if (state.wizard.domain != domain)
			return;
		probeStartCall([ domain ], 2, 6, function(msg) {
			state.wizard.error = msg;
			wizardRender();
		});
	});
}

function wizardCheckAgain() {
	var w = state.wizard;
	if (wizardStagedPending()) {
		/* the honest gate (rendered disabled too - this guards the
		 * enabled-by-staleness race) */
		w.error = _('Apply or discard the staged changes first - the check reads the committed configuration.');
		wizardRender();
		return;
	}
	w.error = null;
	if (!domainIsValid(w.domain)) {
		w.error = _('Enter a valid domain (for example example.org).');
		wizardRender();
		return;
	}
	if (probeRunning()) {
		w.error = _('A check is already running - wait for it or cancel it first.');
		wizardRender();
		return;
	}
	wizardExplain(w.domain).then(function() {
		if (state.wizard.domain != w.domain)
			return;
		probeStartCall([ w.domain ], 2, 6, function(msg) {
			state.wizard.error = msg;
			wizardRender();
		});
	});
}

/* the triage's result row: the wizard domain's row of the current report
 * (the fast poll keeps it fresh; the status verdicts are the fallback
 * when only the 10 s status document is around) */
function wizardResultRow() {
	var dom = state.wizard.domain;
	if (!dom)
		return null;
	var ps = state.tests.probe;
	var results = (ps.report != null && ps.report.results != null) ? ps.report.results : null;
	if (results == null) {
		var d = probeSurface().doc;
		if (d != null && d.verdicts != null)
			results = d.verdicts.map(function(v) {
				return { domain: v.domain, verdict: v.verdict, reason: v.reason,
					plain: null, desync: null, route: null };
			});
	}
	if (results == null)
		return null;
	for (var i = 0; i < results.length; i++)
		if (results[i].domain == dom && results[i].verdict != null)
			return results[i];
	return null;
}

/* the library candidates for the symptom: words-bearing entries whose
 * use_when names the symptom, ordered gentle -> aggressive (risk) */
function wizardCandidates() {
	var lib = state.profiles.library;
	if (!lib || lib.status != 'ok' || state.wizard.symptom == null)
		return { status: (lib && lib.status) ? lib.status : 'unavailable', entries: [] };
	var order = { low: 0, medium: 1, high: 2 };
	var entries = (lib.doc.strategies || []).filter(function(e) {
		return Array.isArray(e.words) && e.words.length &&
			Array.isArray(e.use_when) && e.use_when.indexOf(state.wizard.symptom) >= 0;
	});
	entries.sort(function(a, b) {
		var ra = (order[a.risk] != null) ? order[a.risk] : 3;
		var rb = (order[b.risk] != null) ? order[b.risk] : 3;
		return ra - rb;
	});
	return { status: 'ok', entries: entries };
}

/* the domain list that carries the domain for a profile/policy fix:
 * reuse a list that already contains it, else stage a new one (the same
 * staging verbs the Domain lists tab uses - never a direct write) */
function wizardFixListSid(domain) {
	var m = domainsModel();
	var hit = null;
	m.lists.forEach(function(l) {
		if (hit == null && (l.domains || []).indexOf(domain) >= 0)
			hit = l.sid;
	});
	if (hit != null)
		return hit;
	var label = _('Fix: %s').format(domain);
	var sid = domainsSlug(label);
	uci.add('wanguard-antidpi', 'domainlist', sid);
	uci.set('wanguard-antidpi', sid, 'name', label);
	uci.set('wanguard-antidpi', sid, 'domains', [ domain ]);
	domainsMarkDirty();
	return sid;
}

/* the profile protocol tokens from the entry words (the engine truth):
 * --filter-tcp= -> tcp, --filter-udp= -> quic (the POLICY_PROTOS tokens) */
function wizardProtoTokens(words) {
	var out = [];
	(words || []).forEach(function(w) {
		if (String(w).indexOf('--filter-tcp=') == 0 && out.indexOf('tcp') < 0)
			out.push('tcp');
		if (String(w).indexOf('--filter-udp=') == 0 && out.indexOf('quic') < 0)
			out.push('quic');
	});
	return out.sort();
}

/* the candidate fix: profile from the library entry + policy on a list
 * with the domain. Other domains keep their current strategy (a new
 * first-match block scoped to the new list). */
function wizardFixApply(entry) {
	var w = state.wizard;
	if (!entry || !Array.isArray(entry.words) || !entry.words.length || !w.domain)
		return;
	var listSid = wizardFixListSid(w.domain);
	var label = entry.label || entry.id;
	var polLabel = _('Fix: %s').format(w.domain);
	/* the priority BEFORE the add: a freshly added section carries no
	 * priority option yet and would read as the 100 default */
	var polPriority = String(policiesNextPriority(policiesModel()));
	var profSid = profilesSlug(label);
	uci.add('wanguard-antidpi', 'profile', profSid);
	uci.set('wanguard-antidpi', profSid, 'name', label);
	uci.set('wanguard-antidpi', profSid, 'strategy_words', entry.words.slice());
	var tokens = wizardProtoTokens(entry.words);
	if (tokens.length)
		uci.set('wanguard-antidpi', profSid, 'proto', tokens.join(' '));
	uci.set('wanguard-antidpi', profSid, 'enabled', '1');
	uci.set('wanguard-antidpi', profSid, 'preset', entry.id);
	uci.set('wanguard-antidpi', profSid, 'note', _('Created by the fix wizard'));
	var polSid = policiesSlug(polLabel);
	uci.add('wanguard-antidpi', 'policy', polSid);
	uci.set('wanguard-antidpi', polSid, 'name', polLabel);
	uci.set('wanguard-antidpi', polSid, 'priority', polPriority);
	uci.set('wanguard-antidpi', polSid, 'domainlist', listSid);
	uci.set('wanguard-antidpi', polSid, 'proto', tokens.length ? tokens.join(' ') : 'tcp');
	uci.set('wanguard-antidpi', polSid, 'action', 'strategy');
	uci.set('wanguard-antidpi', polSid, 'profile', profSid);
	uci.set('wanguard-antidpi', polSid, 'enabled', '1');
	profilesMarkDirty();
	policiesMarkDirty();
	state.wizard.staged = { kind: 'profile-policy',
		label: '%s + %s'.format(label, polLabel) };
	wizardRender();
}

/* the bypass fix: a list with the domain + a bypass policy (the domain
 * passes unmodified; everything else keeps the strategy) */
function wizardFixBypass() {
	var w = state.wizard;
	if (!w.domain)
		return;
	var listSid = wizardFixListSid(w.domain);
	var polLabel = _('Bypass: %s').format(w.domain);
	var polPriority = String(policiesNextPriority(policiesModel()));
	var polSid = policiesSlug(polLabel);
	uci.add('wanguard-antidpi', 'policy', polSid);
	uci.set('wanguard-antidpi', polSid, 'name', polLabel);
	uci.set('wanguard-antidpi', polSid, 'priority', polPriority);
	uci.set('wanguard-antidpi', polSid, 'domainlist', listSid);
	uci.set('wanguard-antidpi', polSid, 'proto', POLICY_PROTOS.slice().sort().join(' '));
	uci.set('wanguard-antidpi', polSid, 'action', 'bypass');
	uci.set('wanguard-antidpi', polSid, 'enabled', '1');
	policiesMarkDirty();
	state.wizard.staged = { kind: 'bypass', label: polLabel };
	wizardRender();
}

/* the not-in-scope fix: stage the domain into the chosen list (the
 * legacy whitelist or any domainlist - in whitelist mode the merged
 * hostlist reads them all, the #82 union) */
function wizardAddToList(sid) {
	var w = state.wizard;
	var domain = w.domain;
	if (!domain || !sid)
		return;
	if (sid == 'whitelist') {
		if (!uci.get('wanguard-antidpi', 'whitelist'))
			uci.add('wanguard-antidpi', 'whitelist', 'whitelist');
	}
	var next = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(
		uci.get('wanguard-antidpi', sid, 'domains'));
	if (next.indexOf(domain) < 0)
		next.push(domain);
	uci.set('wanguard-antidpi', sid, 'domains', next);
	domainsMarkDirty();
	var label = sid;
	domainsModel().lists.concat([ domainsModel().legacy ]).forEach(function(l) {
		if (l.sid == sid)
			label = l.label;
	});
	state.wizard.staged = { kind: 'list', label: '%s -> %s'.format(domain, label) };
	wizardRender();
}

/* the F2 precondition: the same staging as the Profiles tab's adopt
 * button, wizard-owned render (the tab button calls renderProfiles which
 * would wipe THIS tab's body - the drawer stages itself and re-renders) */
function wizardAdoptLegacy() {
	var m = profilesModel();
	if (!m.legacyWords.length || m.sections.length)
		return;
	var sid = profilesSlug(_('Adopted legacy'));
	uci.add('wanguard-antidpi', 'profile', sid);
	uci.set('wanguard-antidpi', sid, 'name', _('Adopted legacy'));
	uci.set('wanguard-antidpi', sid, 'strategy_words', m.legacyWords.slice());
	var proto = [];
	m.legacyWords.forEach(function(w) {
		if (w.indexOf('--filter-tcp=') == 0 && proto.indexOf('tcp') < 0)
			proto.push('tcp');
		if (w.indexOf('--filter-udp=') == 0 && proto.indexOf('quic') < 0)
			proto.push('quic');
	});
	if (proto.length)
		uci.set('wanguard-antidpi', sid, 'proto', proto.join(' '));
	uci.set('wanguard-antidpi', sid, 'enabled', '1');
	profilesMarkDirty();
	state.wizard.staged = { kind: 'adopt', label: _('Legacy strategy adopted into a profile') };
	wizardRender();
}

/* the "add to list" targets: the legacy whitelist (when enabled) plus
 * every domainlist - in whitelist mode the merged hostlist reads them
 * all, so any target makes the domain covered */
function wizardTargets() {
	var m = domainsModel();
	var out = [];
	if (m.enabled)
		out.push({ sid: 'whitelist', label: m.legacy.label });
	m.lists.forEach(function(l) {
		out.push({ sid: l.sid, label: l.label });
	});
	return out;
}

/* the triage block: finding -> explanation -> actions (the DESIGN 5.3
 * table over the probe verdict + the coverage precheck). Every "this is
 * not anti-DPI" outcome is honest about it and offers no fix here. */
function wizardTriage(row) {
	var w = state.wizard;
	var wrap = E('div', {});
	var verdict = row.verdict;
	var chip = chipEl({ cls: probeVerdictChipCls(verdict), label: probeVerdictLabel(verdict) });
	wrap.appendChild(E('div', { 'class': 'wg-ad-chips' }, [
		E('strong', {}, [ _('Finding') ]), chip
	]));
	var explain = (w.explainFor == w.domain) ? w.explain : null;
	var covered = (explain != null) ? explain.covered : null;
	var bypassOwned = (explain != null && explain.policy != null && explain.policy.action == 'bypass');

	if (verdict == 'helps') {
		wrap.appendChild(E('p', {}, [ _('The current strategy already gets through to this domain - nothing to fix here.') ]));
	}
	else if (verdict == 'not_needed') {
		wrap.appendChild(E('p', {}, [ _('The domain answers fine without the strategy - there is nothing for anti-DPI to fix.') ]));
	}
	else if (verdict == 'not_applicable') {
		var cls = (row.plain != null) ? row.plain.class : null;
		if (cls == 'dns_block')
			wrap.appendChild(E('p', {}, [
				_('The name is blocked at the DNS layer (it resolves to a blocked or null address) - this is not an anti-DPI question. DNS filtering is fixed in your DNS filter dashboard, not here.')
			]));
		else if (cls == 'tcp_unreachable')
			wrap.appendChild(E('p', {}, [
				_('The server does not answer at the address level (the path drops it before TLS) - an address-level block. Anti-DPI cannot help; such destinations need a tunnel or proxy exit.')
			]));
		else
			wrap.appendChild(E('p', {}, [
				_('The failure sits below the anti-DPI layer (%s) - not an anti-DPI question.').format(cls || '?')
			]));
	}
	else if (verdict == 'inconclusive') {
		wrap.appendChild(E('p', {}, [ _('The measurement could not answer: %s').format(row.reason || _('unknown reason')) ]));
	}
	else if (verdict == 'breaks') {
		wrap.appendChild(E('p', {}, [
			_('The domain works without the strategy but breaks with it - this domain must skip the desync.')
		]));
	}
	else if (verdict == 'no_effect') {
		if (bypassOwned) {
			wrap.appendChild(E('p', {}, [
				_('A bypass policy already passes this domain unmodified - the strategy never applies to it. Remove or reorder the bypass on the Policies tab to let the strategy try.')
			]));
		}
		else if (covered == false) {
			var hasStrategy = (profilesModel().sections.length > 0 ||
				profilesModel().legacyWords.length > 0);
			if (hasStrategy) {
				wrap.appendChild(E('p', {}, [
					_('The domain is outside the desync scope - the strategy never applies to it. Add it to a list and check again: the current strategy may already get through.')
				]));
			}
			else {
				wrap.appendChild(E('p', {}, [
					_('Blocked without the strategy, and no strategy is configured to get through - pick one from the library below.')
				]));
			}
		}
		else {
			wrap.appendChild(E('p', {}, [
				_('Blocked without the strategy and still blocked with it - the current strategy does not get through to this domain.')
			]));
		}
	}
	return wrap;
}

/* the fix actions for the triage (the actions row under the explanation):
 * only staging verbs + check again; honest per the verdict */
function wizardTriageActions(row) {
	var w = state.wizard;
	var wrap = E('div', {});
	var explain = (w.explainFor == w.domain) ? w.explain : null;
	var covered = (explain != null) ? explain.covered : null;
	var bypassOwned = (explain != null && explain.policy != null && explain.policy.action == 'bypass');
	var verdict = row.verdict;

	if (verdict == 'no_effect' && !bypassOwned && covered == false &&
		(profilesModel().sections.length > 0 || profilesModel().legacyWords.length > 0)) {
		/* the not-in-scope fix: target select + add */
		var targets = wizardTargets();
		if (targets.length) {
			var sel = E('select', {
				'class': 'wg-ad-search',
				'change': function(ev) { /* the pick rides the button */ }
			});
			targets.forEach(function(t) {
				var o = E('option', { 'value': t.sid }, [ t.label ]);
				sel.appendChild(o);
			});
			wrap.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
				sel,
				E('button', {
					'class': 'btn cbi-button cbi-button-action',
					'click': ui.createHandlerFn(null, function() {
						wizardAddToList(sel.value || (targets[0] ? targets[0].sid : null));
					})
				}, [ _('Add %s to the list').format(w.domain) ])
			]));
			wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
				_('The staged edit applies via the hostlist reload - then check again below.')
			]));
		}
	}

	if (verdict == 'no_effect' && !bypassOwned &&
		!(covered == false && (profilesModel().sections.length > 0 ||
			profilesModel().legacyWords.length > 0))) {
		/* the strategy candidates (covered, or nothing desyncs at all) */
		var cands = wizardCandidates();
		wrap.appendChild(E('h4', {}, [ _('Suggested fix') ]));
		wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Using a candidate creates a profile from the library entry and a policy for a list with %s. Other domains keep their current strategy.').format(w.domain)
		]));
		if (cands.status == 'loading') {
			wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading the strategy library…') ]));
		}
		else if (cands.status != 'ok') {
			wrap.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
				label: _('Library unavailable - update the package'),
				title: _('the presets surface did not answer with a catalog - pick a strategy on the Profiles tab') }));
		}
		else if (!cands.entries.length) {
			wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
				_('No library entries match this symptom - pick a strategy on the Profiles tab.')
			]));
		}
		else {
			cands.entries.forEach(function(entry) {
				var card = E('div', { 'class': 'wg-ad-panel wg-ad-libcard' });
				var head = E('div', { 'class': 'wg-ad-chips' }, [
					E('strong', {}, [ entry.title || entry.label ])
				]);
				head.appendChild(chipEl({ cls: 'wg-ad-chip-muted',
					label: (entry.proto == 'quic') ? 'QUIC' : 'TCP' }));
				head.appendChild(chipEl({
					cls: (entry.risk == 'low') ? 'wg-ad-chip-ok' : 'wg-ad-chip-warn',
					label: _('risk: %s').format(entry.risk || '?') }));
				card.appendChild(head);
				card.appendChild(E('p', {}, [ entry.summary || '' ]));
				var strip = E('div', { 'class': 'wg-ad-chips' });
				entry.words.forEach(function(word) {
					strip.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-word' }, [ word ]));
				});
				card.appendChild(strip);
				card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
					E('button', {
						'class': 'btn cbi-button cbi-button-action',
						'title': entry.words.join('\n'),
						'click': ui.createHandlerFn(null, function() { wizardFixApply(entry); })
					}, [ _('Use') ])
				]));
				wrap.appendChild(card);
			});
			wrap.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
				E('button', {
					'class': 'btn cbi-button',
					'title': _('The measurement says the plain path fails too - a bypass passes unmodified and would keep failing; use it only if the strategy interferes intermittently'),
					'click': ui.createHandlerFn(null, wizardFixBypass)
				}, [ _('Create a bypass policy instead') ])
			]));
		}
	}

	if (verdict == 'breaks') {
		wrap.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, wizardFixBypass)
			}, [ _('Create a bypass policy') ])
		]));
		wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Creates a list with %s and a bypass policy - the domain passes unmodified, everything else keeps the strategy.').format(w.domain)
		]));
	}

	/* check again (gated honestly while staging is unapplied) */
	var pending = wizardStagedPending();
	var again = E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, wizardCheckAgain),
			'disabled': pending ? '' : null
		}, [ _('Check again') ])
	]);
	wrap.appendChild(again);
	if (pending)
		wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Apply or discard the staged changes first - the check reads the committed configuration.')
		]));
	return wrap;
}

/* the drawer: the wizard panel (or the F2 adopt step in the legacy mode) */
function wizardPanel(loadError) {
	var w = state.wizard;
	var card = E('div', { 'class': 'wg-ad-editor' }, [
		E('h3', {}, [ _("What doesn't work?"), ' ',
			E('button', {
				'class': 'wg-ad-copy',
				'title': _('Close the fix wizard'),
				'click': ui.createHandlerFn(null, wizardClose)
			}, [ '\u00d7' ]) ])
	]);
	if (loadError != null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).')
				.format((loadError && loadError.message) || 'error') ])
		]));
		return card;
	}
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Pick a symptom and the domain - the check measures plain vs the current strategy and stages a fix; nothing is applied without Review & Apply.')
	]));

	/* F2: the legacy mode gates the whole wizard - the fixes manage
	 * strategies as profiles */
	var pm = profilesModel();
	if (pm.sections.length == 0 && pm.legacyWords.length > 0) {
		var adopt = E('div', {});
		adopt.appendChild(E('h4', {}, [ _('Legacy strategy detected') ]));
		adopt.appendChild(E('p', {}, [
			_('The current strategy is stored in the legacy format (engine.nfqws2_opt). The fix wizard manages strategies as profiles - adopt it first: the same words, no engine restart.')
		]));
		var arow = E('div', { 'class': 'wg-ad-actions' });
		arow.appendChild(E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, wizardAdoptLegacy)
		}, [ _('Adopt into a profile') ]));
		adopt.appendChild(arow);
		card.appendChild(adopt);
		var badge0 = wizardBadge();
		if (badge0 != null)
			card.appendChild(badge0);
		var foot0 = E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(null, wizardClose)
			}, [ _('Close') ])
		]);
		card.appendChild(foot0);
		return card;
	}

	/* step 1: symptom */
	card.appendChild(wizardSymptomSection());

	/* step 2: the domain input + run */
	var domInput = E('input', {
		'class': 'wg-ad-search', 'type': 'text', 'list': 'wg-ad-wizard-domains',
		'placeholder': _('Domain to fix'),
		'value': w.input,
		'disabled': probeRunning() ? '' : null,
		'input': function(ev) { w.input = ev.target.value; w.error = null; },
		'change': function(ev) { w.input = ev.target.value; w.error = null; }
	});
	card.appendChild(E('div', {}, [
		E('h4', {}, [ '2. ' + _('Domain') ]),
		E('div', { 'class': 'wg-ad-formrow' }, [
			domInput,
			E('datalist', { 'id': 'wg-ad-wizard-domains' },
				probeSuggestionDomains().map(function(dm) {
					return E('option', { 'value': dm });
				})),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, function() {
					try {
						wizardRunCheck();
					}
					catch (e) {
						state.wizard.error = 'start failed: ' +
							((e && e.message) ? e.message : String(e));
						wizardRender();
					}
				}),
				'disabled': probeRunning() ? '' : null
			}, [ _('Run check') ])
		])
	]));

	if (w.error != null)
		card.appendChild(E('p', { 'class': 'wg-ad-error' }, [ w.error ]));

	/* progress while the job runs */
	if (probeRunning()) {
		var p = (state.tests.probe.report != null &&
			state.tests.probe.report.state == 'running' &&
			state.tests.probe.report.results != null)
			? state.tests.probe.report.results.length : null;
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Running the check for %s%s - the report refreshes every 2 s while the job runs.')
				.format(w.domain || w.input, (p != null) ? ' (' + p + ' done)' : '')
		]));
	}

	/* step 3: the result + triage */
	var row = wizardResultRow();
	if (row != null) {
		card.appendChild(E('h4', {}, [ '3. ' + _('Result') ]));
		var table = E('table', { 'class': 'wg-ad-table' });
		table.appendChild(E('tr', {}, [
			E('th', {}, [ _('Domain') ]),
			E('th', {}, [ _('Without the strategy') ]),
			E('th', {}, [ _('With the current strategy') ]),
			E('th', {}, [ _('Route') ]),
			E('th', {}, [ _('Verdict') ])
		]));
		table.appendChild(E('tr', {}, [
			E('td', {}, [ row.domain ]),
			E('td', { 'class': 'wg-ad-check-muted',
				'title': (row.plain && row.plain.detail) || '' },
				[ probeLegLabel(row.plain) ]),
			E('td', { 'class': 'wg-ad-check-muted',
				'title': (row.desync && row.desync.detail) || '' },
				[ probeLegLabel(row.desync) ]),
			E('td', { 'title': (row.route && row.route.detail) || '' },
				[ probeRouteLabel(row.route) ]),
			E('td', { 'title': row.reason || '' }, [ probeVerdictLabel(row.verdict) ])
		]));
		card.appendChild(table);
		card.appendChild(wizardTriage(row));
		card.appendChild(wizardTriageActions(row));
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('The verdict is valid for the strategy that was live during the check.')
		]));
	}

	/* the staged summary + the honest badge */
	var badge = wizardBadge();
	if (badge != null) {
		var line = E('div', { 'class': 'wg-ad-chips' }, [ badge ]);
		if (w.staged != null)
			line.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: _('Staged: %s').format(w.staged.label) }));
		card.appendChild(line);
	}

	/* footer: apply through the shared pipeline (never a direct write) */
	var anyDirty = state.domains.dirty || state.profiles.dirty || state.policies.dirty;
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, function() { reviewApply(); }),
			'disabled': (!anyDirty || state.applyBusy) ? '' : null
		}, [ _('Apply fix') ]),
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, wizardClose)
		}, [ _('Close') ])
	]));
	if (anyDirty)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Review & Apply commits the staged fix through the shared pipeline.')
		]));
	return card;
}

/* ---------- overview: validation card (#81) ---------- */

/* tunnel exclusions row: derived from the status document (#76) - the CLI
 * check (#77) probes config/nft/mark/engine/hostlist and has no tunnel
 * probe of its own */
function tunnelCheck() {
	var t = state.status.tunnel;
	if (t == null)
		return { ok: null, detail: _('surface unavailable') };
	var hosts = (t.hosts && t.hosts.length) ? t.hosts.length : 0;
	if (!hosts)
		return { ok: null, detail: _('no tunnel hosts configured') };
	var entries = (t.entries || []).length;
	var cronOk = (t.cron != null && t.cron.ok);
	if (entries > 0 && cronOk)
		return { ok: true, detail: null };
	return {
		ok: false,
		detail: _('%d host(s) configured, %d resolved entries, cron %s')
			.format(hosts, entries, cronOk ? 'ok' : _('missing'))
	};
}

function hostlistDetail(h) {
	if (h == null)
		return null;
	if (!h.needed)
		return _('not consumed in this mode');
	return (h.exists) ? null : _('the hostlist file is missing');
}

/* The full row set ALWAYS renders: check rows stay muted (— / Not run yet)
 * until the first Run checks, the tunnel row is live from the status
 * document, and the Strategy effectiveness row is live from the status
 * probe key (#130: not tested / helps on N of M / stale strategy / not
 * testable - the honest states, driven by the #129 probe CLI). */
/* #160: Overview summary of the Validation surface (Tests & Logs owns the
 * table): "N of M checks ok" after a run, the effectiveness line, and the
 * same Run checks / fix-wizard entry points */
function buildChecksSummaryCard() {
	var card = E('div', { 'class': 'wg-ad-panel wg-ad-checks-summary' }, [
		E('h3', {}, [ _('Checks') ])
	]);
	var c = (state.checkDoc != null) ? (state.checkDoc.checks || {}) : null;
	var line;
	if (state.checkBusy)
		line = chipEl({ cls: 'wg-ad-chip-muted', label: _('Running checks…') });
	else if (c == null)
		line = chipEl({ cls: 'wg-ad-chip-muted', label: _('Not run yet') });
	else {
		var keys = Object.keys(c);
		var okN = keys.filter(function(k) { return c[k] != null && c[k].ok === true; }).length;
		var failN = keys.filter(function(k) { return c[k] != null && c[k].ok === false; }).length;
		line = chipEl({ cls: failN ? 'wg-ad-chip-warn' : 'wg-ad-chip-ok',
			label: failN ? _('%d check(s) failed').format(failN) : _('%d of %d checks ok').format(okN, keys.length) });
	}
	card.appendChild(line);
	if (state.checkError != null)
		card.appendChild(E('p', { 'class': 'wg-ad-error' }, [ _('The check run failed: %s').format(state.checkError) ]));
	var eff = probeEffectiveness();
	card.appendChild(kvRow(_('Strategy effectiveness'), [ eff.detail ]));
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, runChecks),
			'disabled': state.checkBusy ? '' : null
		}, [ _('Run checks') ]),
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, wizardHeaderOpen)
		}, [ _("What doesn't work?") ]),
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { switchTab('tests'); })
		}, [ _('Details in Tests & Logs') ])
	]));
	return card;
}

function buildValidationCard() {
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Validation') ])
	]);

	if (state.checkError != null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The check run failed: %s').format(state.checkError) ])
		]));
	}

	var c = (state.checkDoc != null) ? (state.checkDoc.checks || {}) : null;
	function ck(key) { return (c != null && c[key] != null) ? c[key].ok : null; }
	function det(key) { return (c != null && c[key] != null) ? c[key].detail : null; }

	var table = E('table', { 'class': 'wg-ad-table' });
	table.appendChild(checkRow(_('Configuration syntax'), ck('config'), det('config')));
	table.appendChild(checkRow(_('Traffic rules (nft)'), ck('nft'), det('nft')));
	table.appendChild(checkRow(_('Link to mihomo (routing mark)'), ck('mark'), det('mark')));
	table.appendChild(checkRow(_('Engine running'), ck('engine'), det('engine')));
	table.appendChild(checkRow(_('Hostlist'), ck('hostlist'), hostlistDetail(c != null ? c.hostlist : null)));
	var tc = tunnelCheck();
	table.appendChild(checkRow(_('Tunnel exclusions'), tc.ok, tc.detail));
	var pe = probeEffectiveness();
	table.appendChild(checkRow(_('Strategy effectiveness'), pe.ok, pe.detail));
	card.appendChild(table);

	/* the rendered-strategy warnings of the last check run (#130: the
	 * apply --check --json doc carries warnings[]; before the first run
	 * the live-argv chip in the header carries the same class) */
	var cw = (state.checkDoc != null) ? state.checkDoc.warnings : null;
	if (cw != null && cw.length)
		card.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Strategy warnings: %d').format(cw.length),
			title: cw.join('\n') }));

	if (state.checkDoc == null && state.checkError == null)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Not run yet. Press Run checks to test the setup; the dashes fill in with the results.') ]));

	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, wizardHeaderOpen)
		}, [ _("What doesn't work?") ]),
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, runChecks),
			'disabled': state.checkBusy ? '' : null
		}, [ _('Run checks') ])
	]));
	return card;
}

function runChecks() {
	state.busy = true;
	state.checkBusy = true;
	renderBody();
	return callCli(CLI, [ 'apply', '--check', '--json' ]).then(function(res) {
		var doc = null;
		if (res && typeof res.stdout == 'string' && res.stdout.length) {
			try {
				doc = JSON.parse(res.stdout);
			}
			catch (e) {}
		}
		if (doc != null && doc.checks != null) {
			state.checkDoc = doc;
			state.checkError = null;
		}
		else {
			/* keep a previous document visible; surface the failure */
			state.checkError = (res && typeof res.stderr == 'string' && res.stderr.length)
				? res.stderr.split('\n')[0].trim()
				: _('the output is not a check report');
		}
		state.checkBusy = false;
		state.busy = false;
		renderBody();
	}).catch(function() {
		state.checkBusy = false;
		state.busy = false;
		state.checkError = _('the check could not be executed');
		renderBody();
	});
}

/* ---------- overview: pending-change bar (#81) ---------- */

/* #144: the engine action of the staged whitelist edits on the bar. The
 * Domain lists editor knows its baseline (domainsEngineImpact); deltas
 * staged on the router by another session have none - the CLI reads the
 * committed config only, so the honest answer is "decided at apply". */
function pendingEngineChip(p) {
	if (state.domains.dirty && state.domains.loaded) {
		var imp = domainsEngineImpact(domainsModel());
		if (imp != null)
			return domainsImpactChip(imp);
	}
	var secs = Array.isArray(p.sections) ? p.sections : [];
	if (secs.some(function(s) { return s == 'whitelist' || /^list_/.test(s); }))
		return chipEl({ cls: 'wg-ad-chip-muted', label: _('Reload or restart - decided at apply'),
			title: _('List content changes reload via SIGHUP; a mode flip or the first/last domain or network restarts the engine') });
	return null;
}

function buildPendingBar(p) {
	var sections = (p.sections && p.sections.length) ? p.sections.join(', ') : null;
	var ec = pendingEngineChip(p);
	return E('div', { 'class': 'wg-ad-panel wg-ad-bar' }, [
		E('strong', {}, [ _('Review configuration before applying') ]),
		ec != null ? ec : E([]),
		E('p', {}, [ (sections != null)
			? _('%d staged change(s) in: %s').format(p.count, sections)
			: _('%d staged change(s)').format(p.count) ]),
		E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-negative',
				'click': ui.createHandlerFn(null, discardPending),
				'disabled': state.discardBusy ? '' : null
			}, [ _('Discard') ]),
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, function() { reviewApply(true); }),
				'disabled': state.applyBusy ? '' : null
			}, [ _('Review & Apply') ])
		])
	]);
}

/* Discard: clear the staged UCI deltas of THIS config only (rpcd uci revert,
 * config-scoped). Idempotent by construction (nothing staged = no-op). The
 * editor's client-side staged edits are dropped with the same intent - the
 * uci client's unload+reload re-reads the committed truth. */
function discardPending() {
	state.busy = true;
	state.discardBusy = true;
	renderBody();
	return callUciRevert('wanguard-antidpi').then(function() {
		state.discardBusy = false;
		state.busy = false;
		uci.unload('wanguard-antidpi');
		state.configChanged = true;
		domainsAfterConfigChange();
		sourcesAfterConfigChange();
		tunnelAfterConfigChange();
		profilesAfterConfigChange();
		policiesAfterConfigChange();
		testsAfterConfigChange();
		ui.changes.init();
		return refresh().then(update);
	}).catch(function(e) {
		state.discardBusy = false;
		state.busy = false;
		ui.addNotification(null, E('p', {}, _('Discarding the staged changes failed (%s).')
			.format((e && e.message) || 'error')), 'error');
		renderBody();
	});
}

/* Review & Apply: commit the staged UCI first (the ucode CLI reads COMMITTED
 * config only - proven in the container: a staged delta is invisible to the
 * render), then run the idempotent #77 apply. uci.apply(5) is the luci-app-
 * wanguard idiom (rollback window + client-driven confirm). */
/* #97: apply banners must not stack. The fresh apply notice drops the
 * previous one from the page first; notifications of other flows are
 * untouched. In the real LuCI DOM the passed node lives inside a
 * div.alert-message - walk up to it and remove it (defensive no-op when
 * the node is detached or the host lacks closest()). */
function dropPrevApplyNotice() {
	var prev = state.lastApplyNotice;
	state.lastApplyNotice = null;
	if (!prev || typeof prev.closest !== 'function') return;
	var box = prev.closest('.alert-message');
	if (box && box.parentNode) box.parentNode.removeChild(box);
}

function reviewApply(fromBar) {
	/* #97: no-op apply must not produce a vacuous banner. The tab apply
	 * blocks are disabled while clean (their staging is client-side), so
	 * only the pending-bar entry can run with nothing left on the router -
	 * the render-to-poll staleness window. The bar click passes fromBar;
	 * a zero count at click time means the deltas are gone: skip the
	 * save/apply/CLI pipeline silently and just re-sync the surface
	 * (the bar re-renders hidden). A null/degraded count proceeds. */
	if (fromBar && state.status != null && state.status.pending != null &&
			state.status.pending.count === 0) {
		ui.changes.init();
		return refresh().then(update);
	}
	state.busy = true;
	state.applyBusy = true;
	renderBody();
	return uci.save().then(function() {
		return uci.apply(5);
	}).then(function() {
		return callCli(CLI, [ 'apply', '--json' ]);
	}).then(function(res) {
		state.applyBusy = false;
		state.busy = false;
		dropPrevApplyNotice();
		state.lastApplyNotice = E('p', {}, [ applyNotice(res) ]);
		ui.addNotification(null, state.lastApplyNotice, applySeverity(res));
		ui.changes.init();
		state.configChanged = true;
		domainsAfterConfigChange();
		sourcesAfterConfigChange();
		tunnelAfterConfigChange();
		profilesAfterConfigChange();
		policiesAfterConfigChange();
		testsAfterConfigChange();
		return refresh().then(update);
	}).catch(function(e) {
		state.applyBusy = false;
		state.busy = false;
		dropPrevApplyNotice();
		state.lastApplyNotice = E('p', {}, _('Applying the configuration failed (%s).')
			.format((e && e.message) || 'error'));
		ui.addNotification(null, state.lastApplyNotice, 'error');
		return refresh().then(update);
	});
}

/* { ok, partial, steps } on exit 0/1/2; anything else = the output could
 * not be parsed (the honest error line) */
function applyNotice(res) {
	var doc = null;
	if (res && typeof res.stdout == 'string' && res.stdout.length) {
		try {
			doc = JSON.parse(res.stdout);
		}
		catch (e) {}
	}
	if (doc == null || doc.steps == null)
		return _('The apply output could not be parsed - check the system log.');
	/* #126: the engine-level preflight rejected the strategy - the engine's
	 * own reason line is the only useful part of the failure */
	if (doc.preflight != null && doc.preflight.ok == false)
		return _('Apply FAILED: the engine rejected the strategy (%s).')
			.format(doc.preflight.detail || 'rc != 0');
	var steps = [];
	for (var k in doc.steps)
		steps.push('%s:%s'.format(k, doc.steps[k]));
	if (doc.ok != true)
		return _('Apply FAILED (steps: %s).').format(steps.join(', '));
	if (doc.partial)
		return _('Apply PARTIAL (steps: %s).').format(steps.join(', '));
	return _('Configuration applied: %s.').format(steps.join(', '));
}

function applySeverity(res) {
	var doc = null;
	if (res && typeof res.stdout == 'string' && res.stdout.length) {
		try {
			doc = JSON.parse(res.stdout);
		}
		catch (e) {}
	}
	if (doc == null || doc.ok != true)
		return 'error';
	if (doc.partial)
		return 'warning';
	return 'info';
}

/* the concept's standing notice (#103): the scope line stays honest when
 * forward-source groups are rendered (the #102 status scope) - staged tab
 * edits never pretend to be live scope (only status marks count) */
function scopeActiveCount() {
	var sc = state.status.scope;
	var n = 0;
	if (sc != null && Array.isArray(sc.sources))
		sc.sources.forEach(function(g) {
			if (g != null && g.mark != null && g.enabled)
				n++;
		});
	return n;
}

function scopeNotice() {
	var n = (state.status != null) ? scopeActiveCount() : 0;
	return E('div', { 'class': 'alert-message' }, [
		E('p', {}, [ (n > 0)
			? _('Desync scope: mihomo DIRECT + %d LAN source group(s). Proxy tunnel and local destinations remain excluded.').format(n)
			: _('Only mihomo DIRECT traffic is eligible. Proxy tunnel and local destinations remain excluded.') ])
	]);
}

/* ---------- overview assembly (#81) ---------- */

function renderOverview() {
	var frag = E([]);

	/* defensive: LuCI always calls load() (the refresh) before render(), but
	 * a direct renderBody() before the first tick must not throw (#80 rule) */
	if (!state.status) {
		frag.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading status…') ]));
		return frag;
	}

	/* the standing scope notice (shared with the Policies tab) */
	frag.appendChild(scopeNotice());

	var p = state.status.pending;
	if (p != null && p.count != null && p.count > 0)
		frag.appendChild(buildPendingBar(p));

	frag.appendChild(buildStrategyCard());
	frag.appendChild(buildTunnelCard(true));
	/* #160: the full Validation table lives on Tests & Logs; the Overview
	 * carries the one-line result and the entry points */
	frag.appendChild(buildChecksSummaryCard());

	return frag;
}

/* ---------- domain lists tab (#82) ---------- */

/* strict-DNS validation - the exact mirror of the CLI's valid_hostname
 * (ucode): labels of letters/digits/hyphens, at least two labels, 253-octet
 * presentation limit. Invalid input NEVER reaches the staged config, so the
 * render-time loud fail of #70 stays unreachable from the UI. */
function domainIsValid(d) {
	if (typeof d != 'string' || d.length == 0 || d.length > 253)
		return false;
	return /^([A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)(\.[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/.test(d);
}

/* how many policies reference this list by section name (design §2). The
 * policy schema ships with its own stage (#87) - today this is always 0. */
function domainsPolicyUse(sid) {
	return (uci.sections('wanguard-antidpi', 'policy') || [])
		.filter(function(p) { return p.domainlist == sid; }).length;
}

/* the tab's view model: legacy whitelist.domains + every domainlist section
 * (the LuCI uci client merges committed values, router-staged deltas and
 * the client's own staged edits - the same staged-first contract the
 * pending bar applies) plus the merged effective count the CLI renders. */
function domainsModel() {
	var lists = (uci.sections('wanguard-antidpi', 'domainlist') || []).map(function(s) {
		return {
			sid: s['.name'],
			label: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
			domains: (Array.isArray(s.domains) ? s.domains : []).slice(),
			legacy: false,
			policies: domainsPolicyUse(s['.name'])
		};
	});
	var legacy = {
		sid: 'whitelist',
		/* #169: not legacy - whitelist.domains is the catch-all profile's
		 * scope in Whitelist mode (merged with every list, code #125) */
		label: _('Catch-all domains'),
		domains: (function(v) { return (Array.isArray(v) ? v : []).slice(); })(uci.get('wanguard-antidpi', 'whitelist', 'domains')),
		legacy: true,
		policies: 0
	};
	var seen = {}, mergedCount = 0;
	[ legacy ].concat(lists).forEach(function(l) {
		l.domains.forEach(function(d) {
			if (!seen[d]) { seen[d] = 1; mergedCount++; }
		});
	});
	var enabled = (uci.get('wanguard-antidpi', 'whitelist', 'enabled') == '1');
	return {
		enabled: enabled,
		enabledStaged: (state.domains.origEnabled != null && enabled != state.domains.origEnabled),
		legacy: legacy,
		lists: lists,
		mergedCount: mergedCount
	};
}

/* the whitelist section is soft (blanket = section absent); stage a named
 * create before mutating options on it (uci.set silently no-ops on a
 * section that is neither committed nor client-created) */
function domainsEnsureSection() {
	if (!uci.get('wanguard-antidpi', 'whitelist'))
		uci.add('wanguard-antidpi', 'whitelist', 'whitelist');
}

function domainsMarkDirty() {
	state.domains.dirty = true;
}

/* 'list_video_domains'-style stable section id derived from the label (the
 * design contract: refs go by section name, the label is editable) */
function domainsSlug(label) {
	var base = ('list_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')).replace(/^list_list/, 'list').slice(0, 48);
	var sid = base, n = 2;
	while (uci.get('wanguard-antidpi', sid) != null) {
		sid = base + '_' + n;
		n++;
	}
	return sid;
}

function domainsFindList(model, sid) {
	if (sid == 'whitelist')
		return model.legacy;
	return model.lists.filter(function(l) { return l.sid == sid; })[0] || null;
}

function domainsSetMode(on) {
	domainsEnsureSection();
	uci.set('wanguard-antidpi', 'whitelist', 'enabled', on ? '1' : '0');
	domainsMarkDirty();
	renderDomains();
}

function domainsAddDomain(sid) {
	var d = (state.domains.inputs[sid] || '').trim();
	var err = null;
	if (d.length == 0)
		err = _('Enter a domain name.');
	else if (!domainIsValid(d))
		err = _('Not a valid DNS hostname (no wildcards, commas or spaces; at least two labels).');
	else if (domainsFindList(domainsModel(), sid).domains.indexOf(d) >= 0)
		err = _('"%s" is already in this list.'.format(d));
	if (err != null) {
		state.domains.errors[sid] = err;
		renderDomains();
		return;
	}
	delete state.domains.errors[sid];
	if (sid == 'whitelist')
		domainsEnsureSection();
	var next = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(uci.get('wanguard-antidpi', sid, 'domains'));
	next.push(d);
	uci.set('wanguard-antidpi', sid, 'domains', next);
	state.domains.inputs[sid] = '';
	domainsMarkDirty();
	renderDomains();
}

function domainsRemoveDomain(sid, idx) {
	if (sid == 'whitelist')
		domainsEnsureSection();
	var next = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(uci.get('wanguard-antidpi', sid, 'domains'));
	if (idx < 0 || idx >= next.length)
		return;
	next.splice(idx, 1);
	uci.set('wanguard-antidpi', sid, 'domains', next);
	delete state.domains.errors[sid];
	domainsMarkDirty();
	renderDomains();
}

function domainsCreateList() {
	var label = (state.domains.newName || '').trim();
	if (label.length == 0) {
		state.domains.errors['__new'] = _('Enter a list name.');
		renderDomains();
		return;
	}
	delete state.domains.errors['__new'];
	var sid = domainsSlug(label);
	uci.add('wanguard-antidpi', 'domainlist', sid);
	uci.set('wanguard-antidpi', sid, 'name', label);
	uci.set('wanguard-antidpi', sid, 'domains', []);
	state.domains.newName = '';
	domainsMarkDirty();
	renderDomains();
}

function domainsDeleteList(sid) {
	/* policy-ref guard (#87): a delete must never orphan a policy - the
	 * render would die loudly at apply time (the #86 contract) */
	var used = domainsPolicyUse(sid);
	if (used > 0) {
		state.domains.errors[sid] = _('Referenced by %d policy(s) - unlink them first.').format(used);
		state.domains.deleteArm = null;
		renderDomains();
		return;
	}
	if (state.domains.deleteArm != sid) {
		state.domains.deleteArm = sid;
		renderDomains();
		return;
	}
	uci.remove('wanguard-antidpi', sid);
	state.domains.deleteArm = null;
	domainsMarkDirty();
	renderDomains();
}

/* drop the client-side staged edits without touching the router (the
 * pending bar's Discard covers the router-side deltas); unload+load is the
 * uci client's reset for one config */
function domainsDiscardEdits() {
	state.domains.dirty = false;
	state.domains.origEnabled = null;
	state.domains.base = null;
	state.domains.deleteArm = null;
	state.domains.errors = {};
	state.domains.inputs = {};
	state.domains.newName = '';
	uci.unload('wanguard-antidpi');
	renderDomains();
}

/* after the shared apply pipeline committed (or the router deltas were
 * reverted), the editor starts clean from the committed truth */
function domainsAfterConfigChange() {
	state.domains.dirty = false;
	state.domains.origEnabled = null;
	state.domains.base = null;
	state.domains.deleteArm = null;
	state.domains.errors = {};
	state.domains.inputs = {};
	state.domains.newName = '';
	if (state.activeTab == 'domains')
		renderDomains();
}

/* the shared pipeline with the editor's one client-side guard: a staged
 * whitelist mode with an empty merged set would die at render time (the
 * #70 loud fail) - block it here with an inline explanation instead */
function domainsApply() {
	var m = domainsModel();
	if (m.enabled && m.mergedCount == 0) {
		ui.addNotification(null, E('p', {},
			_('Whitelist mode needs at least one domain - add domains or switch back to blanket mode first.')), 'error');
		return;
	}
	reviewApply();
}

function domainsListPanel(model, l) {
	var panel = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ l.label, ' ',
			(l.legacy) ? chipEl({ cls: 'wg-ad-chip-muted', label: _('catch-all'),
				title: _('whitelist.domains - in Whitelist mode the catch-all profile desyncs these hosts plus every list below; policies match their own lists first') }) : E([]),
			' ',
			chipEl({ cls: 'wg-ad-chip-muted', label: '%d domain(s)'.format(l.domains.length) })
		])
	]);
	panel.appendChild(kvRow(_('Used by policies'), [
		(l.policies > 0) ? '%d'.format(l.policies) : _('—')
	]));

	if (l.domains.length == 0) {
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Empty list - contributes no domains.') ]));
	}
	l.domains.forEach(function(d, idx) {
		panel.appendChild(E('div', { 'class': 'wg-ad-domrow' }, [
			E('span', {}, [ d ]),
			E('button', {
				'class': 'wg-ad-domremove',
				'title': _('Remove from list'),
				'click': ui.createHandlerFn(null, function() { domainsRemoveDomain(l.sid, idx); })
			}, [ '✕' ])
		]));
	});

	var err = state.domains.errors[l.sid];
	if (err != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ err ]));
	var input = E('input', {
		'type': 'text',
		'placeholder': _('domain.example'),
		'input': function(ev) { state.domains.inputs[l.sid] = ev.target.value; }
	});
	input.value = state.domains.inputs[l.sid] || '';
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		input,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { domainsAddDomain(l.sid); })
		}, [ _('Add domain') ])
	]));

	if (!l.legacy) {
		var armed = (state.domains.deleteArm == l.sid);
		panel.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button' + (armed ? ' cbi-button-negative' : ''),
				'click': ui.createHandlerFn(null, function() { domainsDeleteList(l.sid); })
			}, [ armed ? _('Confirm delete') : _('Delete list') ])
		]));
	}
	return panel;
}

/* ---------- domain lists: file sources + network whitelist (#144) ---------- */

/* strict IPv4 / CIDR - the exact mirror of the CLI's valid_addr_entry:
 * four decimal octets <= 255 without leading zeros, optional /mask of
 * digits only with value <= 32. Entries land in a generated nft file, so
 * the UI never stages anything the render would reject. */
function netIsValid(e) {
	if (typeof e != 'string' || e.length == 0)
		return false;
	var host = e, sl = e.indexOf('/');
	if (sl >= 0) {
		var mask = e.slice(sl + 1);
		if (!/^[0-9]+$/.test(mask) || Number(mask) > 32)
			return false;
		host = e.slice(0, sl);
	}
	var parts = host.split('.');
	if (parts.length != 4)
		return false;
	return parts.every(function(p) {
		return /^(0|[1-9][0-9]{0,2})$/.test(p) && Number(p) <= 255;
	});
}

/* the file sources under lists.d from the polled status document (the
 * same counters `lists-status --json` prints). kind follows the CLI
 * contract by suffix: *.list = domains, *.nets = networks. null = the
 * installed CLI predates #136 (no sources key). */
function domainsFileSources() {
	var w = (state.status != null) ? state.status.whitelist : null;
	if (w == null || !Array.isArray(w.sources))
		return null;
	return w.sources.map(function(f) {
		var name = String(f.name || '');
		return {
			name: name,
			kind: /\.nets$/.test(name) ? 'networks' : 'domains',
			lines: f.lines, accepted: f.accepted, rejected: f.rejected,
			duplicates: f.duplicates, state: f.state, reason: f.reason,
			samples: Array.isArray(f.samples) ? f.samples : [],
			mtime: f.mtime
		};
	});
}

function domainsNetworks() {
	var v = uci.get('wanguard-antidpi', 'whitelist', 'networks');
	return (Array.isArray(v) ? v : []).slice();
}

/* the engine-relevant shape of the whitelist config (CLI engine_argv):
 * whitelist mode binds --hostlist when the merged domain set is non-empty
 * and --ipset when the merged network set is non-empty; accepted file
 * sources count into both sets */
function domainsWlShape(m) {
	var files = domainsFileSources() || [];
	var fileHas = function(kind) {
		return files.some(function(f) { return f.kind == kind && f.state == 'ok' && f.accepted > 0; });
	};
	var nets = domainsNetworks();
	return {
		enabled: m.enabled,
		hasDom: m.mergedCount > 0 || fileHas('domains'),
		hasNets: nets.length > 0 || fileHas('networks'),
		sig: JSON.stringify([ m.legacy.domains, m.lists.map(function(l) { return [ l.sid, l.domains ]; }),
			nets, uci.get('wanguard-antidpi', 'whitelist', 'max_reject_pct') || '' ])
	};
}

/* reload vs restart - the client-side mirror of apply_engine_decision for
 * whitelist edits. The CLI reads COMMITTED config only, so `apply --check`
 * cannot see staged edits; the decision is computed against the baseline
 * captured when the tab loaded the config:
 *   - mode flip -> restart (the list bindings are exec-time argv)
 *   - first domain / first network appears or the last one goes -> restart
 *   - list content changed in whitelist mode -> reload (SIGHUP)
 *   - content changed in blanket mode -> nothing (the lists are not read)
 * null = no baseline yet (the tab was not opened) or no edits. */
function domainsEngineImpact(m) {
	var b = state.domains.base;
	if (b == null)
		return null;
	var c = domainsWlShape(m);
	if (c.enabled != b.enabled)
		return { action: 'restart', reason: _('Whitelist mode flipped - the restart rebinds the list bindings') };
	if (c.enabled && c.hasNets != b.hasNets)
		return { action: 'restart', reason: _('The first network appears or the last one goes - the restart rebinds --ipset') };
	if (c.enabled && c.hasDom != b.hasDom)
		return { action: 'restart', reason: _('The first domain appears or the last one goes - the restart rebinds --hostlist') };
	if (c.sig != b.sig)
		return c.enabled
			? { action: 'reload', reason: _('SIGHUP re-reads the hostlist files without dropping the queue or connections') }
			: { action: 'none', reason: _('Blanket mode does not read the lists - the engine keeps running untouched') };
	return null;
}

function domainsImpactChip(imp) {
	if (imp.action == 'restart')
		return chipEl({ cls: 'wg-ad-chip-warn', label: _('Requires engine restart'), title: imp.reason });
	if (imp.action == 'reload')
		return chipEl({ cls: 'wg-ad-chip-ok', label: _('Applies via reload - live connections stay up'), title: imp.reason });
	return chipEl({ cls: 'wg-ad-chip-muted', label: _('No engine action'), title: imp.reason });
}

function domainsAddNetwork() {
	var e = (state.domains.inputs['__net'] || '').trim();
	var err = null;
	if (e.length == 0)
		err = _('Enter an IPv4 address or CIDR.');
	else if (!netIsValid(e))
		err = _('Not a strict IPv4 address or CIDR (a.b.c.d or a.b.c.d/nn, no leading zeros, mask <= 32).');
	else if (domainsNetworks().indexOf(e) >= 0)
		err = _('"%s" is already in the network whitelist.').format(e);
	if (err != null) {
		state.domains.errors['__net'] = err;
		renderDomains();
		return;
	}
	delete state.domains.errors['__net'];
	domainsEnsureSection();
	var next = domainsNetworks();
	next.push(e);
	uci.set('wanguard-antidpi', 'whitelist', 'networks', next);
	state.domains.inputs['__net'] = '';
	domainsMarkDirty();
	renderDomains();
}

function domainsRemoveNetwork(idx) {
	var next = domainsNetworks();
	if (idx < 0 || idx >= next.length)
		return;
	next.splice(idx, 1);
	domainsEnsureSection();
	uci.set('wanguard-antidpi', 'whitelist', 'networks', next.length ? next : null);
	delete state.domains.errors['__net'];
	domainsMarkDirty();
	renderDomains();
}

/* whitelist.max_reject_pct: 0..100 digits (the CLI falls back to 50 with a
 * warning on anything else - the UI refuses it instead); empty = default */
function domainsSetRejectPct() {
	var raw = state.domains.inputs['__pct'];
	if (raw == null) /* untouched input = the current value, not a clear */
		raw = uci.get('wanguard-antidpi', 'whitelist', 'max_reject_pct') || '';
	var v = String(raw).trim();
	if (v.length && (!/^[0-9]+$/.test(v) || Number(v) > 100)) {
		state.domains.errors['__pct'] = _('The threshold must be a whole number 0..100 (empty = default 50).');
		renderDomains();
		return;
	}
	delete state.domains.errors['__pct'];
	domainsEnsureSection();
	uci.set('wanguard-antidpi', 'whitelist', 'max_reject_pct', v.length ? String(Number(v)) : null);
	state.domains.inputs['__pct'] = null;
	domainsMarkDirty();
	renderDomains();
}

function domainsMtime(t) {
	if (t == null)
		return '—';
	var d = new Date(Number(t) * 1000);
	var p = function(n) { return (n < 10 ? '0' : '') + n; };
	return '%d-%s-%s %s:%s'.format(d.getFullYear(), p(d.getMonth() + 1), p(d.getDate()),
		p(d.getHours()), p(d.getMinutes()));
}

/* read-only by design (VERDICT-71): bulk lists are files, not UCI - the
 * panel shows what the CLI accepted, with the rejection reason inline */
function domainsFilesPanel() {
	var panel = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('File sources') ])
	]);
	var files = domainsFileSources();
	if (files == null) {
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('The installed wanguard-antidpi does not report file sources - update the package.') ]));
		return panel;
	}
	if (files.length == 0) {
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('No file sources. Drop *.list (domains) or *.nets (networks) files into lists.d and apply.') ]));
		return panel;
	}
	var table = E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [ _('Source'), _('Type'), _('Lines'), _('Accepted'), _('Rejected'),
			_('Duplicates'), _('State'), _('Modified') ].map(function(h) { return E('th', {}, [ h ]); }))
	]);
	files.forEach(function(f) {
		var bad = (f.state != 'ok');
		table.appendChild(E('tr', { 'class': bad ? 'wg-ad-src-rejected' : 'wg-ad-src-ok' }, [
			E('td', {}, [ f.name ]),
			E('td', {}, [ (f.kind == 'networks') ? _('networks') : _('domains') ]),
			E('td', {}, [ '%d'.format(f.lines || 0) ]),
			E('td', {}, [ '%d'.format(f.accepted || 0) ]),
			E('td', {}, [ '%d'.format(f.rejected || 0) ]),
			E('td', {}, [ '%d'.format(f.duplicates || 0) ]),
			E('td', {}, [ chipEl(bad
				? { cls: 'wg-ad-chip-warn', label: _('rejected') }
				: { cls: 'wg-ad-chip-ok', label: _('ok') }) ]),
			E('td', {}, [ domainsMtime(f.mtime) ])
		]));
		if (bad)
			table.appendChild(E('tr', { 'class': 'wg-ad-src-reason' }, [
				E('td', { 'colspan': '8' }, [ E('div', { 'class': 'wg-ad-error' }, [
					_('Not used: %s').format(f.reason || _('rejected')),
					f.samples.length ? E('div', {}, [ _('Rejected e.g.: %s').format(f.samples.join(' | ')) ]) : E([])
				]) ])
			]));
	});
	panel.appendChild(table);
	panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Read-only: edit the files on the router. A source over the reject threshold is skipped as a whole.') ]));
	return panel;
}

function domainsNetworksPanel() {
	var panel = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Network whitelist') ])
	]);
	var nets = domainsNetworks();
	panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Destinations matched by address (also SNI-less flows). Used in whitelist mode, together with accepted *.nets files.') ]));
	if (nets.length == 0)
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('No networks.') ]));
	nets.forEach(function(n, idx) {
		panel.appendChild(E('div', { 'class': 'wg-ad-domrow wg-ad-netrow' }, [
			E('span', {}, [ n ]),
			E('button', {
				'class': 'wg-ad-domremove',
				'title': _('Remove network'),
				'click': ui.createHandlerFn(null, function() { domainsRemoveNetwork(idx); })
			}, [ '✕' ])
		]));
	});
	if (state.domains.errors['__net'] != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.domains.errors['__net'] ]));
	var netInput = E('input', {
		'type': 'text',
		'placeholder': _('203.0.113.0/24'),
		'input': function(ev) { state.domains.inputs['__net'] = ev.target.value; }
	});
	netInput.value = state.domains.inputs['__net'] || '';
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		netInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, domainsAddNetwork)
		}, [ _('Add network') ])
	]));

	/* the reject threshold of the file sources */
	var cur = uci.get('wanguard-antidpi', 'whitelist', 'max_reject_pct');
	panel.appendChild(kvRow(_('Reject threshold'), [
		(cur != null && cur !== '') ? '%s%%'.format(cur) : _('50% (default)')
	]));
	if (state.domains.errors['__pct'] != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.domains.errors['__pct'] ]));
	var pctInput = E('input', {
		'type': 'text',
		'placeholder': _('0..100, empty = 50'),
		'input': function(ev) { state.domains.inputs['__pct'] = ev.target.value; }
	});
	pctInput.value = (state.domains.inputs['__pct'] != null) ? state.domains.inputs['__pct'] : (cur || '');
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		pctInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, domainsSetRejectPct)
		}, [ _('Set threshold') ])
	]));
	return panel;
}

function buildDomainsView() {
	var m = domainsModel();
	var frag = E([]);

	/* mode card */
	var modeCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Desync mode') ])
	]);
	modeCard.appendChild(chipEl((m.enabled)
		? { cls: 'wg-ad-chip-ok', label: _('Whitelist mode'), title: _('Desync is applied only to the listed hosts (SNI suffix match)') }
		: { cls: 'wg-ad-chip-muted', label: _('Blanket mode'), title: _('Desync for every queued target') }));
	if (m.enabledStaged)
		modeCard.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Mode change staged - requires engine restart'),
			title: _('SIGHUP re-reads list files only; adding or dropping the --hostlist binding needs a restart') }));
	modeCard.appendChild(kvRow(_('Effective hostlist'), [
		'%d'.format(m.mergedCount), ' ', _('unique domain(s)')
	]));
	if (m.enabled && m.mergedCount == 0)
		modeCard.appendChild(E('div', { 'class': 'wg-ad-error' }, [
			_('Whitelist mode with no domains fails at render time - add domains or switch back to blanket mode.')
		]));
	modeCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button' + (!m.enabled ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { domainsSetMode(false); })
		}, [ _('Blanket') ]),
		E('button', {
			'class': 'btn cbi-button' + (m.enabled ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { domainsSetMode(true); })
		}, [ _('Whitelist') ])
	]));
	frag.appendChild(modeCard);

	/* the lists: legacy first (compat display), then the named sections */
	frag.appendChild(domainsListPanel(m, m.legacy));
	m.lists.forEach(function(l) {
		frag.appendChild(domainsListPanel(m, l));
	});

	/* new list */
	var newCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('New domain list') ])
	]);
	if (state.domains.errors['__new'] != null)
		newCard.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.domains.errors['__new'] ]));
	var nameInput = E('input', {
		'type': 'text',
		'placeholder': _('List name (e.g. Video domains)'),
		'input': function(ev) { state.domains.newName = ev.target.value; }
	});
	nameInput.value = state.domains.newName || '';
	newCard.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		nameInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, domainsCreateList)
		}, [ _('Create list') ])
	]));
	frag.appendChild(newCard);

	/* #144: the network whitelist + threshold, then the read-only files */
	frag.appendChild(domainsNetworksPanel());
	frag.appendChild(domainsFilesPanel());

	/* apply block: the shared pipeline + the honest engine-action badge */
	var applyCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Apply') ])
	]);
	if (state.domains.dirty) {
		var imp = domainsEngineImpact(m);
		if (imp != null) {
			applyCard.appendChild(domainsImpactChip(imp));
			applyCard.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ imp.reason ]));
		}
		else
			applyCard.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('The edits cancel out - nothing changes for the engine.') ]));
	}
	else {
		applyCard.appendChild(E('p', { 'class': 'wg-ad-hint wg-ad-clean' }, [ _('No unsaved edits.') ]));
	}
	applyCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, domainsApply),
			'disabled': (!state.domains.dirty || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, domainsDiscardEdits),
			'disabled': (!state.domains.dirty) ? '' : null
		}, [ _('Discard edits') ])
	]));
	frag.appendChild(applyCard);

	return frag;
}

/* the tab body renders once per switch (and after applies) - NOT per poll
 * tick: a rebuild would blow away in-progress edits. The LuCI uci client is
 * read through a lazy load; a failure renders the honest warn card. */
function renderDomains() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', 'false');
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'domains' || !state.bodyNode)
			return;
		if (state.domains.origEnabled == null)
			state.domains.origEnabled = (uci.get('wanguard-antidpi', 'whitelist', 'enabled') == '1');
		/* #144: the reload-vs-restart baseline = the config as first loaded */
		if (state.domains.base == null)
			state.domains.base = domainsWlShape(domainsModel());
		state.domains.loaded = true;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(buildDomainsView());
	}).catch(function(e) {
		if (state.activeTab != 'domains' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).').format((e && e.message) || 'error') ])
		]));
	});
}

/* ---------- sources tab (#103, forward-source scope #102) ---------- */

/* the tab's view model: every `config source` section (the LuCI uci client
 * merges committed values, router-staged deltas and the client's own staged
 * edits) plus the COMMITTED truth from the status document (#102 scope key):
 * the group marks are auto-assigned by the CLI render, so a staged section
 * shows "after apply" instead of pretending to have a mark. `enabled`
 * mirrors the CLI's soft default (missing option = enabled). */
function sourcesModel() {
	var statusScope = (state.status != null) ? state.status.scope : null;
	var marks = {}, counters = {};
	if (statusScope != null && Array.isArray(statusScope.sources))
		statusScope.sources.forEach(function(g) {
			if (g != null && g.mark != null) {
				marks[g.id] = g.mark;
				counters[g.id] = g.counters;
			}
		});
	var lists = (uci.sections('wanguard-antidpi', 'source') || []).map(function(s) {
		return {
			sid: s['.name'],
			label: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
			networks: (Array.isArray(s.networks) ? s.networks : []).slice(),
			enabled: !(s.enabled === '0'),
			mark: marks[s['.name']] || null,
			counters: counters[s['.name']] || null
		};
	});
	return { lists: lists };
}

/* how many sections RENDER today (enabled + non-empty networks): the CLI's
 * group-mark nibble holds 15 - the 16th rendered section dies at apply */
function sourcesRenderedCount(model) {
	return model.lists.filter(function(l) {
		return l.enabled && l.networks.length > 0;
	}).length;
}

/* the blanket guard text - kept in one place so the add/create paths and the
 * tests quote the same named message (the #102 CLI mirror) */
function sourcesBlanketError() {
	return _('0.0.0.0/0 is rejected by design - a blanket source would desync every LAN service including the packet-modification-incompatible ones. List explicit CIDR groups only.');
}

/* 'lan_main'-style stable section id derived from the label (the #82/#85
 * design contract: the id names the nft set `src_<sid>` in the #102 render,
 * the label is editable). The CLI accepts [A-Za-z0-9_] only - everything
 * else is stripped here, never escaped. */
function sourcesSlug(label) {
	var base = label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '').slice(0, 48);
	if (base.length == 0)
		base = 'source';
	var sid = base, n = 2;
	while (uci.get('wanguard-antidpi', sid) != null) {
		sid = base + '_' + n;
		n++;
	}
	return sid;
}

function sourcesMarkDirty() {
	state.sources.dirty = true;
}

function sourcesAddNetwork(sid) {
	var m = sourcesModel();
	var l = m.lists.filter(function(x) { return x.sid == sid; })[0] || null;
	if (l == null)
		return;
	var e = (state.sources.inputs[sid] || '').trim();
	var err = null;
	if (e.length == 0)
		err = _('Enter a network (a.b.c.d or a.b.c.d/nn).');
	else if (!validAddrEntry(e))
		err = _('Not a canonical IPv4 address or CIDR (no leading zeros, mask 0-32).');
	else if (e == '0.0.0.0/0')
		err = sourcesBlanketError();
	else if (l.networks.indexOf(e) >= 0)
		err = _('"%s" is already in this group.'.format(e));
	else {
		/* the CLI mirror: a network claimed by another RENDERED section
		 * (enabled + non-empty) is an ambiguous first-match - rejected here
		 * with the claiming group named, never staged */
		var claim = null;
		m.lists.forEach(function(x) {
			if (x.sid != sid && x.enabled && x.networks.indexOf(e) >= 0)
				claim = x.sid;
		});
		if (claim != null)
			err = _('Network %s is already claimed by source "%s" (overlapping scope is ambiguous).').format(e, claim);
	}
	if (err != null) {
		state.sources.errors[sid] = err;
		renderSources();
		return;
	}
	delete state.sources.errors[sid];
	var next = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(uci.get('wanguard-antidpi', sid, 'networks'));
	next.push(e);
	uci.set('wanguard-antidpi', sid, 'networks', next);
	state.sources.inputs[sid] = '';
	sourcesMarkDirty();
	renderSources();
}

function sourcesRemoveNetwork(sid, idx) {
	var next = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(uci.get('wanguard-antidpi', sid, 'networks'));
	if (idx < 0 || idx >= next.length)
		return;
	next.splice(idx, 1);
	uci.set('wanguard-antidpi', sid, 'networks', next);
	delete state.sources.errors[sid];
	sourcesMarkDirty();
	renderSources();
}

function sourcesSetEnabled(sid, on) {
	var m = sourcesModel();
	/* the budget guard (the #102 CLI mirror): the 16th rendered source
	 * section fails the apply - block it here with the named reason */
	if (on && sourcesRenderedCount(m) >= 15) {
		var l0 = m.lists.filter(function(x) { return x.sid == sid; })[0];
		var empty = (l0 != null && l0.networks.length == 0);
		if (!empty) {
			state.sources.errors[sid] = _('The group-mark budget holds 15 rendered source groups - disable or merge one first.');
			renderSources();
			return;
		}
	}
	uci.set('wanguard-antidpi', sid, 'enabled', on ? '1' : '0');
	delete state.sources.errors[sid];
	sourcesMarkDirty();
	renderSources();
}

function sourcesCreate() {
	var label = (state.sources.newName || '').trim();
	if (label.length == 0) {
		state.sources.errors['__new'] = _('Enter a source group name.');
		renderSources();
		return;
	}
	delete state.sources.errors['__new'];
	var sid = sourcesSlug(label);
	uci.add('wanguard-antidpi', 'source', sid);
	uci.set('wanguard-antidpi', sid, 'name', label);
	uci.set('wanguard-antidpi', sid, 'enabled', '1');
	uci.set('wanguard-antidpi', sid, 'networks', []);
	state.sources.newName = '';
	sourcesMarkDirty();
	renderSources();
}

/* how many policies reference this group by section name (#104 refs) */
function sourcesPolicyUse(sid) {
	return (uci.sections('wanguard-antidpi', 'policy') || [])
		.filter(function(p) { return p.device_group == sid; }).length;
}

function sourcesDelete(sid) {
	/* two-step armed delete (the #82 pattern) + the policy-ref guard (#104):
	 * a delete must never orphan a policy - the render would die loudly at
	 * apply time (the #86 contract) */
	var used = sourcesPolicyUse(sid);
	if (used > 0) {
		state.sources.errors[sid] = _('Referenced by %d policy(s) - unlink them first.').format(used);
		state.sources.deleteArm = null;
		renderSources();
		return;
	}
	if (state.sources.deleteArm != sid) {
		state.sources.deleteArm = sid;
		renderSources();
		return;
	}
	uci.remove('wanguard-antidpi', sid);
	state.sources.deleteArm = null;
	sourcesMarkDirty();
	renderSources();
}

/* drop the client-side staged edits without touching the router (the
 * pending bar's Discard covers the router-side deltas); unload+load is the
 * uci client's reset for one config */
function sourcesDiscardEdits() {
	state.sources.dirty = false;
	state.sources.deleteArm = null;
	state.sources.errors = {};
	state.sources.inputs = {};
	state.sources.newName = '';
	uci.unload('wanguard-antidpi');
	renderSources();
}

/* after the shared apply pipeline committed (or the router deltas were
 * reverted), the editor starts clean from the committed truth */
function sourcesAfterConfigChange() {
	state.sources.dirty = false;
	state.sources.deleteArm = null;
	state.sources.errors = {};
	state.sources.inputs = {};
	state.sources.newName = '';
	if (state.activeTab == 'sources')
		renderSources();
}

function sourcesPanel(model, l) {
	var panel = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ l.label, ' ',
			chipEl((l.enabled)
				? { cls: 'wg-ad-chip-ok', label: _('Enabled'),
					title: _('The group renders into the nft table and its forward traffic enters the queue') }
				: { cls: 'wg-ad-chip-muted', label: _('Disabled'),
					title: _('The section is listed but renders nothing') }),
			' ',
			/* the group mark is auto-assigned by the #102 render - shown
			 * read-only from the committed status; a staged section honestly
			 * says "after apply" instead of inventing a mark */
			chipEl((l.mark != null)
				? { cls: 'wg-ad-chip-muted', label: _('Group mark %s').format(l.mark),
					title: _('Auto-assigned by enabled order (no user knob); stamped on the queue rule for future per-group strategies') }
				: { cls: 'wg-ad-chip-muted', label: _('Mark after apply'),
					title: _('Auto-assigned by enabled order when this section renders') }),
			' ',
			chipEl({ cls: 'wg-ad-chip-muted', label: '%d network(s)'.format(l.networks.length) })
		])
	]);
	var c = l.counters;
	var ctext = (c != null && c.tcp != null && c.udp != null)
		? '%d tcp / %d udp packet(s)'.format(c.tcp.packets, c.udp.packets)
		: _('—');
	panel.appendChild(kvRow(_('Queue counters'), [
		ctext, ' ',
		(c != null && c.tcp != null) ? E('span', { 'class': 'wg-ad-hint' },
			[ _('(live from the nft table)') ]) : E([]) ]));

	if (l.networks.length == 0)
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('No networks - this group is skipped by the render until you add at least one.') ]));
	l.networks.forEach(function(nw, idx) {
		panel.appendChild(E('div', { 'class': 'wg-ad-domrow' }, [
			E('span', {}, [ nw ]),
			E('button', {
				'class': 'wg-ad-domremove',
				'title': _('Remove from group'),
				'click': ui.createHandlerFn(null, function() { sourcesRemoveNetwork(l.sid, idx); })
			}, [ '✕' ])
		]));
	});

	var err = state.sources.errors[l.sid];
	if (err != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ err ]));
	var input = E('input', {
		'type': 'text',
		'placeholder': _('192.168.1.0/24'),
		'input': function(ev) { state.sources.inputs[l.sid] = ev.target.value; }
	});
	input.value = state.sources.inputs[l.sid] || '';
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		input,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { sourcesAddNetwork(l.sid); })
		}, [ _('Add network') ])
	]));

	panel.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { sourcesSetEnabled(l.sid, !l.enabled); })
		}, [ l.enabled ? _('Disable') : _('Enable') ]),
		E('button', {
			'class': 'btn cbi-button' + (state.sources.deleteArm == l.sid ? ' cbi-button-negative' : ''),
			'click': ui.createHandlerFn(null, function() { sourcesDelete(l.sid); })
		}, [ (state.sources.deleteArm == l.sid) ? _('Confirm delete') : _('Delete group') ])
	]));
	return panel;
}

function sourcesToggleLocal() {
	if (uci.get('wanguard-antidpi', 'engine') == null)
		return;
	var cur = uci.get('wanguard-antidpi', 'engine', 'local_output');
	uci.set('wanguard-antidpi', 'engine', 'local_output', (cur == '1') ? '0' : '1');
	sourcesMarkDirty();
	renderSources();
}

/* the router-local toggle card (#105): off by default (an absent option
 * reads as off - the load_config render contract) */
function sourcesLocalCard() {
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Router\'s own traffic') ])
	]);
	if (uci.get('wanguard-antidpi', 'engine') == null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The engine section is missing from the configuration - the toggle needs it.') ])
		]));
		return card;
	}
	var on = (uci.get('wanguard-antidpi', 'engine', 'local_output') == '1');
	if (on)
		card.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Router-local traffic is desynchronized'),
			title: _('The router\'s own HTTPS/QUIC on port 443 (apk, curl, wget) joins the queue') }));
	else
		card.appendChild(chipEl({ cls: 'wg-ad-chip-muted',
			label: _('Router-local traffic is not processed') }));
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, sourcesToggleLocal)
		}, [ on ? _('Stop processing router traffic') : _('Process router traffic') ])
	]));
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Covers connections the router opens itself on port 443: the first 20 TCP and 5 QUIC packets of each flow, with the same exclusions as the main chain. mihomo egress keeps its own chain, so nothing is processed twice. DNS, DNS-over-TLS and the WAN health checks are not touched. Enable only when a router-side download (package feed, list update) is blocked by DPI; keep it off otherwise.') ]));
	return card;
}

function buildSourcesView() {
	var m = sourcesModel();
	var frag = E([]);

	/* the honest application badge (#103): a scope edit never touches the
	 * engine argv (a device_group BINDING does - it rides in the argv as
	 * --filter-mark, #104 - and the Policies drawer badges it) */
	var badgeCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('How sources apply') ])
	]);
	badgeCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
		label: _('Applies as a table re-render - the engine is NOT restarted, live connections stay up'),
		title: _('A scope edit never changes the engine command line; apply re-applies the nft table only (verified to survive mid-transfer traffic)') }));
	badgeCard.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Groups WITHOUT a bound policy are desynchronized with the GLOBAL strategy. Bind one via the Policies tab device group select - that binding rides in the engine argv and restarts the engine. The group mark is auto-assigned by enabled order - up to 15 groups.') ]));
	badgeCard.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('0.0.0.0/0 is rejected by design: a blanket source would desync every LAN service including the packet-modification-incompatible ones (banking apps, some games). Use DHCP reservations for stable addresses.') ]));
	frag.appendChild(badgeCard);

	/* router-local traffic (#105): engine.local_output adds the local_out
	 * chain at hook output - the router's OWN 443 traffic (apk, curl, wget)
	 * joins the queue; mihomo-marked egress stays in its own chain. Like a
	 * scope edit it is a table re-render, the engine is not restarted. */
	frag.appendChild(sourcesLocalCard());

	/* the sections */
	m.lists.forEach(function(l) {
		frag.appendChild(sourcesPanel(m, l));
	});
	if (m.lists.length == 0)
		frag.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('No source groups - the desync scope is exactly mihomo DIRECT traffic.') ]));

	/* new group */
	var newCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('New source group') ])
	]);
	if (state.sources.errors['__new'] != null)
		newCard.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.sources.errors['__new'] ]));
	var nameInput = E('input', {
		'type': 'text',
		'placeholder': _('Group name (e.g. Main LAN)'),
		'input': function(ev) { state.sources.newName = ev.target.value; }
	});
	nameInput.value = state.sources.newName || '';
	newCard.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		nameInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, sourcesCreate)
		}, [ _('Create group') ])
	]));
	frag.appendChild(newCard);

	/* apply block: the shared pipeline + the static honest badge */
	var applyCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Apply') ])
	]);
	if (state.sources.dirty)
		applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
			label: _('Applies as a table re-render - the engine is NOT restarted, live connections stay up') }));
	else
		applyCard.appendChild(E('p', { 'class': 'wg-ad-hint wg-ad-clean' }, [ _('No unsaved edits.') ]));
	applyCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, reviewApply),
			'disabled': (!state.sources.dirty || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, sourcesDiscardEdits),
			'disabled': (!state.sources.dirty) ? '' : null
		}, [ _('Discard edits') ])
	]));
	frag.appendChild(applyCard);

	return frag;
}

/* the tab body renders once per switch (and after applies) - NOT per poll
 * tick: a rebuild would blow away in-progress edits. The LuCI uci client is
 * read through a lazy load; a failure renders the honest warn card. */
function renderSources() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', 'false');
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'sources' || !state.bodyNode)
			return;
		state.sources.loaded = true;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(buildSourcesView());
	}).catch(function(e) {
		if (state.activeTab != 'sources' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).').format((e && e.message) || 'error') ])
		]));
	});
}

/* ---------- tunnel protection tab (#83) ---------- */

/* strict 'a.b.c.d' or 'a.b.c.d/nn' - the exact mirror of the CLI's
 * valid_addr_entry (ucode): four decimal octets 0-255, no leading zeros
 * (keeps the nft render canonical), optional /0-32 mask. Pins land inside a
 * generated nft file and in the engine's --ipset-exclude-ip CSV, so
 * anything unusual must be rejected, not escaped. Invalid input NEVER
 * reaches the staged config (the #61 render contract stays unreachable
 * from the UI). */
function validAddrEntry(e) {
	if (typeof e != 'string' || e.length == 0)
		return false;
	var host = e;
	var sl = e.indexOf('/');
	if (sl >= 0) {
		var mask = e.slice(sl + 1);
		if (!/^[0-9]+$/.test(mask) || parseInt(mask, 10) > 32)
			return false;
		host = e.slice(0, sl);
	}
	var parts = host.split('.');
	if (parts.length != 4)
		return false;
	for (var i = 0; i < 4; i++) {
		var p = parts[i];
		if (!/^[0-9]+$/.test(p) || p.length > 3 || parseInt(p, 10) > 255)
			return false;
		if (p.length > 1 && p.charAt(0) == '0')
			return false;
	}
	return true;
}

function tunnelList(opt) {
	var v = uci.get('wanguard-antidpi', 'tunnel', opt);
	return (Array.isArray(v) ? v : []).slice();
}

/* the tab's view model: the staged UCI editor values (client-side) plus the
 * committed state document (#76 status) for the resolved-entries table */
function tunnelModel() {
	var t = (state.status != null) ? state.status.tunnel : null;
	var pins = tunnelList('proxy_servers');
	return {
		status: t,
		sectionExists: (uci.get('wanguard-antidpi', 'tunnel') != null),
		pins: pins,
		hosts: tunnelList('tunnel_hosts'),
		interval: uci.get('wanguard-antidpi', 'tunnel', 'update_interval'),
		expire: uci.get('wanguard-antidpi', 'tunnel', 'expire_hours'),
		pinsChanged: (state.tunnel.origPins != null &&
			pins.join(',') != state.tunnel.origPins.join(','))
	};
}

/* the tunnel section is soft (missing = no protection configured); stage a
 * named create before mutating options on it (the #82 rule: uci.set silently
 * no-ops on a section that is neither committed nor client-created) */
function tunnelEnsureSection() {
	if (!uci.get('wanguard-antidpi', 'tunnel'))
		uci.add('wanguard-antidpi', 'tunnel', 'tunnel');
}

function tunnelMarkDirty() {
	state.tunnel.dirty = true;
}

function tunnelAddPin() {
	var v = (state.tunnel.inputs.pin || '').trim();
	var err = null;
	if (v.length == 0)
		err = _('Enter an address or CIDR.');
	else if (!validAddrEntry(v))
		err = _('Not a valid IPv4 address or CIDR (four octets 0-255, no leading zeros, mask /0-32).');
	else if (tunnelList('proxy_servers').indexOf(v) >= 0)
		err = _('"%s" is already pinned.'.format(v));
	if (err != null) {
		state.tunnel.errors.pin = err;
		renderTunnel();
		return;
	}
	delete state.tunnel.errors.pin;
	tunnelEnsureSection();
	var next = tunnelList('proxy_servers');
	next.push(v);
	uci.set('wanguard-antidpi', 'tunnel', 'proxy_servers', next);
	state.tunnel.inputs.pin = '';
	tunnelMarkDirty();
	renderTunnel();
}

function tunnelRemovePin(idx) {
	var next = tunnelList('proxy_servers');
	if (idx < 0 || idx >= next.length)
		return;
	next.splice(idx, 1);
	tunnelEnsureSection();
	uci.set('wanguard-antidpi', 'tunnel', 'proxy_servers', next);
	tunnelMarkDirty();
	renderTunnel();
}

function tunnelAddHost() {
	var v = (state.tunnel.inputs.host || '').trim();
	var err = null;
	if (v.length == 0)
		err = _('Enter a hostname.');
	else if (!domainIsValid(v))
		err = _('Not a valid DNS hostname (labels of letters/digits/hyphens, at least two labels).');
	else if (tunnelList('tunnel_hosts').indexOf(v) >= 0)
		err = _('"%s" is already configured.'.format(v));
	if (err != null) {
		state.tunnel.errors.host = err;
		renderTunnel();
		return;
	}
	delete state.tunnel.errors.host;
	tunnelEnsureSection();
	var next = tunnelList('tunnel_hosts');
	next.push(v);
	uci.set('wanguard-antidpi', 'tunnel', 'tunnel_hosts', next);
	state.tunnel.inputs.host = '';
	tunnelMarkDirty();
	renderTunnel();
}

function tunnelRemoveHost(idx) {
	var next = tunnelList('tunnel_hosts');
	if (idx < 0 || idx >= next.length)
		return;
	next.splice(idx, 1);
	tunnelEnsureSection();
	uci.set('wanguard-antidpi', 'tunnel', 'tunnel_hosts', next);
	tunnelMarkDirty();
	renderTunnel();
}

/* numeric options with published defaults: update_interval >= 1 h (the cron
 * cadence), expire_hours >= 0 (0 = resolved entries never expire) */
function tunnelSetNum(opt, min) {
	var v = (state.tunnel.inputs[opt] || '').trim();
	var err = null;
	if (v.length == 0)
		err = _('Enter a number of hours.');
	else if (!/^[0-9]+$/.test(v) || parseInt(v, 10) < min)
		err = _('Whole hours, at least %d.'.format(min));
	if (err != null) {
		state.tunnel.errors[opt] = err;
		renderTunnel();
		return;
	}
	delete state.tunnel.errors[opt];
	tunnelEnsureSection();
	uci.set('wanguard-antidpi', 'tunnel', opt, v);
	tunnelMarkDirty();
	renderTunnel();
}

/* drop the client-side staged edits (committed truth untouched); the shared
 * pending-bar Discard covers the router-side deltas */
function tunnelDiscardEdits() {
	state.tunnel.dirty = false;
	state.tunnel.origPins = null;
	state.tunnel.errors = {};
	state.tunnel.inputs = {};
	uci.unload('wanguard-antidpi');
	renderTunnel();
}

/* after the shared pipeline committed (or the router deltas were reverted),
 * the editor starts clean from the committed truth */
function tunnelAfterConfigChange() {
	state.tunnel.dirty = false;
	state.tunnel.origPins = null;
	state.tunnel.errors = {};
	state.tunnel.inputs = {};
	if (state.activeTab == 'tunnel')
		renderTunnel();
}

function tunnelApply() {
	reviewApply();
}

function tunnelStatusCard(m) {
	var t = m.status;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Protection status') ])
	]);
	if (t == null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The tunnel protection surface is unavailable.') ])
		]));
		return card;
	}
	var hosts = (t.hosts && t.hosts.length) ? t.hosts.join(', ') : null;
	var entries = (t.entries || []).length;
	var cronOk = (t.cron != null && t.cron.ok);
	var badge;
	if (!hosts && !entries)
		badge = chipEl({ cls: 'wg-ad-chip-muted', label: _('Not configured') });
	else if (entries > 0 && cronOk)
		badge = chipEl({ cls: 'wg-ad-chip-ok', label: _('Protected'),
			title: (hosts && hosts.length > 60) ? hosts : '' });
	else
		badge = chipEl({ cls: 'wg-ad-chip-warn', label: _('Unprotected') });
	card.appendChild(badge);
	card.appendChild(kvRow(_('Hostname(s)'), [ hosts || _('—') ]));
	card.appendChild(kvRow(_('Mode'), [ _('Static pins + auto-resolved addresses') ]));
	var refreshTxt = (t.update_interval_h != null)
		? _('every %d h').format(t.update_interval_h) : _('unknown');
	refreshTxt += (cronOk) ? ' · ' + _('cron active') : ' · ' + _('cron MISSING');
	card.appendChild(kvRow(_('Refresh'), [ refreshTxt ]));
	card.appendChild(kvRow(_('Expire entries after'), [
		(t.expire_hours != null)
			? ((t.expire_hours > 0) ? _('%d h').format(t.expire_hours) : _('never'))
			: _('unknown')
	]));
	return card;
}

function tunnelSetCard(m) {
	var t = m.status;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Exclusion set') ]),
		E('p', { 'class': 'wg-ad-hint' }, [
			_('Committed state: pins and resolved addresses the engine and the nft table actually use. Staged edits appear here after Apply.')
		])
	]);
	if (t == null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The tunnel protection surface is unavailable.') ])
		]));
		return card;
	}
	card.appendChild(chipEl({ cls: 'wg-ad-chip-muted',
		label: '%d exclusion(s)'.format((t.entries || []).length) }));
	card.appendChild(buildExclusionsPanel(t));
	return card;
}

function tunnelEditorCard(m) {
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Configuration') ])
	]);

	/* static pins */
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Static pins stay in the exclusion set permanently; resolved addresses are managed by the updater.')
	]));
	if (m.pins.length == 0)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('No pins configured.') ]));
	m.pins.forEach(function(p, idx) {
		card.appendChild(E('div', { 'class': 'wg-ad-domrow' }, [
			E('span', {}, [ p ]),
			E('button', {
				'class': 'wg-ad-domremove',
				'title': _('Remove pin'),
				'click': ui.createHandlerFn(null, function() { tunnelRemovePin(idx); })
			}, [ '✕' ])
		]));
	});
	if (state.tunnel.errors.pin != null)
		card.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.tunnel.errors.pin ]));
	var pinInput = E('input', {
		'type': 'text',
		'placeholder': _('203.0.113.0/24'),
		'input': function(ev) { state.tunnel.inputs.pin = ev.target.value; }
	});
	pinInput.value = state.tunnel.inputs.pin || '';
	card.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		pinInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, tunnelAddPin)
		}, [ _('Add pin') ])
	]));

	/* tunnel hosts */
	var hostsTitle = E('h3', {}, [ _('Updater hosts') ]);
	card.appendChild(hostsTitle);
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('The updater resolves these hostnames on a schedule and keeps every observed address in the exclusion set.')
	]));
	if (m.hosts.length == 0)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('No hosts configured.') ]));
	m.hosts.forEach(function(h, idx) {
		card.appendChild(E('div', { 'class': 'wg-ad-domrow' }, [
			E('span', {}, [ h ]),
			E('button', {
				'class': 'wg-ad-domremove',
				'title': _('Remove host'),
				'click': ui.createHandlerFn(null, function() { tunnelRemoveHost(idx); })
			}, [ '✕' ])
		]));
	});
	if (state.tunnel.errors.host != null)
		card.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.tunnel.errors.host ]));
	var hostInput = E('input', {
		'type': 'text',
		'placeholder': _('cdn.example.net'),
		'input': function(ev) { state.tunnel.inputs.host = ev.target.value; }
	});
	hostInput.value = state.tunnel.inputs.host || '';
	card.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
		hostInput,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, tunnelAddHost)
		}, [ _('Add host') ])
	]));

	/* the two numeric options */
	var numErr = function(key) {
		return (state.tunnel.errors[key] != null)
			? E('div', { 'class': 'wg-ad-error' }, [ state.tunnel.errors[key] ]) : null;
	};
	var intervalInput = E('input', {
		'type': 'text',
		'placeholder': _('6'),
		'input': function(ev) { state.tunnel.inputs.update_interval = ev.target.value; }
	});
	intervalInput.value = state.tunnel.inputs.update_interval || '';
	var expireInput = E('input', {
		'type': 'text',
		'placeholder': _('24'),
		'input': function(ev) { state.tunnel.inputs.expire_hours = ev.target.value; }
	});
	expireInput.value = state.tunnel.inputs.expire_hours || '';
	card.appendChild(E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [
			E('td', {}, [ _('Refresh interval (h)'), intervalInput,
				numErr('update_interval') ]),
			E('td', {}, [ E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(null, function() { tunnelSetNum('update_interval', 1); })
			}, [ _('Set') ]) ]),
			E('td', {}, [ _('Expire entries after (h, 0 = never)'), expireInput,
				numErr('expire_hours') ]),
			E('td', {}, [ E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(null, function() { tunnelSetNum('expire_hours', 0); })
			}, [ _('Set') ]) ])
		])
	]));
	return card;
}

function buildTunnelView() {
	var m = tunnelModel();
	var frag = E([]);

	frag.appendChild(tunnelStatusCard(m));
	frag.appendChild(tunnelSetCard(m));
	frag.appendChild(tunnelEditorCard(m));

	/* apply block: the shared pipeline + the honest application badges */
	var applyCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Apply') ])
	]);
	if (state.tunnel.dirty) {
		if (m.pinsChanged)
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
				label: _('Exclusion set changed - apply re-renders the table and restarts the engine'),
				title: _('The pin set rides in the engine argv (--ipset-exclude-ip): any pin change needs a restart to take effect') }));
		else
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
				label: _('Applies via tunnel-update + nft reload - the engine restarts only if the set changes'),
				title: _('The updater refreshes the resolved addresses first; a hostname-only edit usually re-resolves into the same table') }));
	}
	else {
		applyCard.appendChild(E('p', { 'class': 'wg-ad-hint wg-ad-clean' }, [ _('No unsaved edits.') ]));
	}
	applyCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, tunnelApply),
			'disabled': (!state.tunnel.dirty || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, tunnelDiscardEdits),
			'disabled': (!state.tunnel.dirty) ? '' : null
		}, [ _('Discard edits') ])
	]));
	frag.appendChild(applyCard);
	return frag;
}

/* the tab body renders once per switch (and after applies) - NOT per poll
 * tick: a rebuild would blow away in-progress edits (the #82 rule). The
 * LuCI uci client is read through a lazy load; a failure renders the honest
 * warn card. */
function renderTunnel() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', 'false');
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'tunnel' || !state.bodyNode)
			return;
		if (state.tunnel.origPins == null)
			state.tunnel.origPins = tunnelList('proxy_servers');
		state.tunnel.loaded = true;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(buildTunnelView());
	}).catch(function(e) {
		if (state.activeTab != 'tunnel' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).').format((e && e.message) || 'error') ])
		]));
	});
}

/* ---------- profiles tab (#84/#85) ---------- */

/* named strategy profiles (config profile): one section = one nfqws2
 * profile block on the render, in section file order; the section id is
 * the stable ref target (policies #86 will reference it), the label is
 * editable. The editor stages client-side through the uci client (the
 * #82/#83 lifecycle) and applies through the shared save -> apply(5) ->
 * CLI apply pipeline; strategy/enabled edits drift the engine argv, so
 * the honest badge is a restart. The #85 concept adds the list view
 * (color dot, protocol badges, policy counter) and a New/Edit drawer
 * with generic presets. */

/* color palette (design contract: the dot, same keys as the wanguard
 * group colors; `option color` is pure UI identity metadata) */
var PROFILE_COLORS = {
	blue: '#2563EB',
	green: '#22C55E',
	purple: '#7C3AED',
	orange: '#EA580C',
	gray: '#6B7280'
};

/* generic strategy presets (#85): STARTING POINTS for the words editor,
 * not tuned strategies - each word is engine-valid and the combination
 * follows the README tuning section (the canonical --payload types and
 * a bare desync function). No provider-specific tuning lives here (the
 * private-strategy policy). tests/test-profiles.sh starts the engine on
 * BOTH presets byte-exactly, and tests/test-luci.sh pins the same words
 * in this file - the three stay in sync by construction. */
var PROFILE_PRESETS = [
	{
		id: 'tls-split',
		label: _('TLS over TCP (generic)'),
		proto: 'tcp',
		words: [ '--filter-tcp=443', '--payload=tls_client_hello',
			'--lua-desync=multisplit:pos=midsld' ]
	},
	{
		id: 'quic-fake',
		label: _('QUIC over UDP (generic)'),
		proto: 'quic',
		words: [ '--filter-udp=443', '--payload=quic_initial',
			'--lua-desync=fake:repeats=2' ]
	}
];

/* how many policy sections reference this profile (the #86 ref contract:
 * `option profile <sid>`; zero while no policies exist, but the guard
 * must be live from day one so a delete can never orphan a policy) */
/* #155: policies that actually render the profile (enabled, strategy) */
function profilesLivePolicyUse(sid) {
	var n = 0;
	(uci.sections('wanguard-antidpi', 'policy') || []).forEach(function(s) {
		if (s.profile == sid && s.enabled != '0' && (s.action || 'strategy') == 'strategy')
			n++;
	});
	return n;
}

function profilesPolicyUse(sid) {
	var n = 0;
	(uci.sections('wanguard-antidpi', 'policy') || []).forEach(function(s) {
		if (s.profile == sid)
			n++;
	});
	return n;
}

/* protocol badges are derived from the WORDS (the engine truth: the
 * --filter flags scope the desync), not from the proto metadata option
 * (design: the engine renders by words, proto is advisory) */
function profilesProtoOfWords(words) {
	var out = [];
	words.forEach(function(w) {
		if (w.indexOf('--filter-tcp=') == 0 && out.indexOf('TCP') < 0)
			out.push('TCP');
		if (w.indexOf('--filter-udp=') == 0 && out.indexOf('QUIC') < 0)
			out.push('QUIC');
	});
	return out;
}

function profilesModel() {
	var legacy = (function(v) { return (Array.isArray(v) ? v : []).slice(); })(
		uci.get('wanguard-antidpi', 'engine', 'nfqws2_opt'));
	var sections = (uci.sections('wanguard-antidpi', 'profile') || []).map(function(s) {
		return {
			sid: s['.name'],
			name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
			proto: (function(v) {
				var out = [];
				(typeof v == 'string' ? v.split(' ') : []).forEach(function(t) {
					if (t.length) out.push(t);
				});
				return out;
			})(s.proto),
			words: (Array.isArray(s.strategy_words) ? s.strategy_words : []).slice(),
			enabled: (s.enabled != null) ? (s.enabled == '1') : true,
			color: (typeof s.color == 'string' && PROFILE_COLORS[s.color]) ? s.color : 'gray',
			note: (typeof s.note == 'string') ? s.note : '',
			preset: (typeof s.preset == 'string') ? s.preset : '',
			policies: profilesPolicyUse(s['.name']),
			livePolicies: profilesLivePolicyUse(s['.name'])
		};
	});
	return {
		sections: sections,
		legacyWords: legacy,
		/* profiles replace the legacy opt while any section exists (#84):
		 * the UI must show that loudly, the CLI warns on every render */
		legacyIgnored: (sections.length > 0 && legacy.length > 0)
	};
}

/* the derived strategy key: enabled profiles with words, in section order,
 * joined with --new separators - the exact mirror of the CLI's
 * profile_strategy_words (an empty-word profile is skipped there too) */
function profilesStrategyKey(m) {
	var words = [];
	var any = false;
	m.sections.forEach(function(p) {
		if (!p.enabled || !p.words.length)
			return;
		if (any)
			words.push('--new');
		any = true;
		p.words.forEach(function(w) { words.push(w); });
	});
	return words.join('\u0001');
}

/* 'prof_balanced'-style stable section id derived from the label (same
 * contract as the domainlist slug: refs go by section name) */
function profilesSlug(label) {
	var base = ('prof_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')).replace(/^prof_prof/, 'prof').slice(0, 48);
	var sid = base, n = 2;
	while (uci.get('wanguard-antidpi', sid) != null) {
		sid = base + '_' + n;
		n++;
	}
	return sid;
}

function profilesMarkDirty() {
	state.profiles.dirty = true;
}

/* parse the words textarea: one strategy word per line; a word rides in
 * the engine argv, so whitespace inside it can never be staged (the CLI
 * dies loudly on it - the UI keeps that state unreachable) */
function profilesParseWords(text) {
	var words = [];
	var bad = [];
	(text || '').split(/\r?\n/).forEach(function(line) {
		var w = line.trim();
		if (!w.length)
			return;
		if (/\s/.test(w))
			bad.push(w);
		else
			words.push(w);
	});
	return { words: words, bad: bad };
}

/* structural lint (#126): a --lua-desync= word that has no --payload=
 * before it in the same profile block (blocks split on --new; the engine
 * binds a lua function to the packet type payload-declared earlier in its
 * block) never receives packets - the engine runs it inert. The CLI only
 * warns on such a render; the editor refuses to stage the words at all
 * (the same contract as the whitespace guard: invalid input is never
 * staged). */
function profilesLintWords(words) {
	var msg = null;
	var starved = [];
	var fed = false;
	var block = 1;
	var fmt = function(b, ds) {
		return _('Block %d: %s has no --payload= before it in the block - the engine would run it inert.')
			.format(b, ds.join(', '));
	};
	for (var i = 0; i < words.length; i++) {
		if (words[i] == '--new') {
			if (starved.length)
				msg = msg || fmt(block, starved);
			starved = [];
			fed = false;
			block++;
			continue;
		}
		if (words[i].indexOf('--payload=') === 0)
			fed = true;
		else if (!fed && words[i].indexOf('--lua-desync=') === 0)
			starved.push(words[i]);
	}
	if (starved.length)
		msg = msg || fmt(block, starved);
	return msg;
}

/* proto tokens ride in a single space-separated option (design contract;
 * policy matching #86 reads them) */
function profilesToggleProto(sid, token, on) {
	var cur = uci.get('wanguard-antidpi', sid, 'proto') || '';
	var toks = [];
	cur.split(' ').forEach(function(t) {
		if (t.length && toks.indexOf(t) < 0 && t != token)
			toks.push(t);
	});
	if (on)
		toks.push(token);
	toks.sort();
	uci.set('wanguard-antidpi', sid, 'proto', toks.join(' '));
	profilesMarkDirty();
	renderProfiles();
}

function profilesSetName(sid, text) {
	uci.set('wanguard-antidpi', sid, 'name', text);
	profilesMarkDirty();
	/* no re-render: the input keeps the focus while typing */
}

function profilesSetWords(sid) {
	var text = state.profiles.inputs[sid + '.words'] || '';
	var parsed = profilesParseWords(text);
	if (parsed.bad.length) {
		state.profiles.errors[sid] = _('Each strategy word must be a single argv word (no whitespace): %s').format(parsed.bad.join(', '));
		renderProfiles();
		return;
	}
	var lint = profilesLintWords(parsed.words);
	if (lint) {
		state.profiles.errors[sid] = lint;
		renderProfiles();
		return;
	}
	delete state.profiles.errors[sid];
	uci.set('wanguard-antidpi', sid, 'strategy_words', parsed.words);
	profilesMarkDirty();
	renderProfiles();
}

function profilesSetEnabled(sid, on) {
	uci.set('wanguard-antidpi', sid, 'enabled', on ? '1' : '0');
	profilesMarkDirty();
	renderProfiles();
}

/* the dot color (UI identity metadata - never enters the engine argv) */
function profilesSetColor(sid, color) {
	uci.set('wanguard-antidpi', sid, 'color', color);
	profilesMarkDirty();
	renderProfiles();
}

/* ---------- strategy library (#128) ---------- */

/* the shipped strategies.json catalog (#127) is pulled ON DEMAND through
 * `presets --json` when the drawer opens - one exec per drawer open while
 * it is unanswered, none while it keeps answering ('ok' is sticky for the
 * page session). An old CLI (usage error on stderr, empty stdout), a dead
 * exec, or a document that is not the #127 catalog degrade to
 * 'unavailable': the drawer shows the hint and the raw words editor keeps
 * working (the next open retries once). */
function profilesLibraryFetch() {
	var lib = state.profiles.library;
	if (lib && (lib.status == 'loading' || lib.status == 'ok'))
		return;
	state.profiles.library = { status: 'loading', doc: null, error: null };
	callCli(CLI, [ 'presets', '--json' ]).then(function(res) {
		var doc = null;
		if (res && res.code == 0 && typeof res.stdout == 'string' && res.stdout.length) {
			try { doc = JSON.parse(res.stdout); }
			catch (e) {}
		}
		if (doc && doc.schema == 1 && Array.isArray(doc.symptoms) && Array.isArray(doc.strategies))
			state.profiles.library = { status: 'ok', doc: doc, error: null };
		else
			state.profiles.library = { status: 'unavailable', doc: null, error:
				(res && typeof res.stderr == 'string' && res.stderr.length)
					? res.stderr.split('\n')[0].trim() : null };
	}).catch(function() {
		state.profiles.library = { status: 'unavailable', doc: null, error: null };
	}).then(function() {
		if (state.activeTab == 'profiles' && state.bodyNode)
			renderProfiles();
		/* the fix wizard (#131) reads the same catalog - patch its drawer
		 * instead of a full rebuild (the drawer inputs must survive) */
		else if (state.wizard != null && state.wizard.open &&
			state.activeTab == 'tests')
			wizardRender();
	});
}

/* one library entry by id: from the fetched catalog when it is alive,
 * else from the tier-0 PROFILE_PRESETS fallback (byte-exact the first two
 * catalog entries - the offline starting points on an old CLI). Entries
 * without words are description-only and never resolve here. */
function profilesLibraryEntry(pid) {
	var lib = state.profiles.library;
	if (lib && lib.status == 'ok' && Array.isArray(lib.doc.strategies)) {
		for (var i = 0; i < lib.doc.strategies.length; i++) {
			var e = lib.doc.strategies[i];
			if (e.id == pid && Array.isArray(e.words))
				return e;
		}
	}
	for (var j = 0; j < PROFILE_PRESETS.length; j++) {
		if (PROFILE_PRESETS[j].id == pid)
			return PROFILE_PRESETS[j];
	}
	return null;
}

/* the words origin (the #128 chip contract): a stored preset bookmark
 * compares against its library entry byte-exactly - "from library" while
 * the words match, "modified" once they diverge, "custom" without a
 * bookmark (or when the bookmarked entry cannot be compared - an old CLI
 * only carries the tier-0 entries). */
function profilesOriginOf(words, preset) {
	if (!words.length)
		return { key: 'empty', label: null };
	var entry = preset ? profilesLibraryEntry(preset) : null;
	if (entry && entry.words.join('\u0001') == words.join('\u0001'))
		return { key: 'library', label: entry.label };
	if (entry)
		return { key: 'modified', label: entry.label };
	return { key: 'custom', label: preset || null };
}

/* the note is UI metadata (never in the engine argv): staging is
 * metadata-only (no restart-badge drift), an empty note removes the
 * option (no `option note ''` noise in the config) */
function profilesSetNote(sid, text) {
	if (text.length)
		uci.set('wanguard-antidpi', sid, 'note', text);
	else
		uci.remove('wanguard-antidpi', sid, 'note');
	profilesMarkDirty();
	/* no re-render: the input keeps the focus while typing */
}

function profilesToggleAdvanced() {
	state.profiles.advancedOpen = !state.profiles.advancedOpen;
	renderProfiles();
}

function profilesLibrarySetFilter(key, value) {
	state.profiles.libFilter[key] = value;
	renderProfiles();
}

/* the header "+ New profile" (#128): switch to Profiles with the drawer
 * already open - the editor state is set first (profilesOpenEditor's own
 * render no-ops off-tab) so the tab render carries it: one rebuild, no
 * race */
function profilesNewFromHeader() {
	profilesOpenEditor('new');
	switchTab('profiles');
}

/* create a profile from the drawer draft (name required, words must pass
 * the one-word-per-line validation - invalid input is never staged) */
function profilesAddProfile() {
	var d = state.profiles.draft || {};
	var label = (d.name || '').trim();
	if (label.length == 0) {
		state.profiles.errors.editor = _('Enter a profile name.');
		renderProfiles();
		return;
	}
	var parsed = profilesParseWords(d.wordsText);
	if (parsed.bad.length) {
		state.profiles.errors.editor = _('Each strategy word must be a single argv word (no whitespace): %s').format(parsed.bad.join(', '));
		renderProfiles();
		return;
	}
	var lint = profilesLintWords(parsed.words);
	if (lint) {
		state.profiles.errors.editor = lint;
		renderProfiles();
		return;
	}
	delete state.profiles.errors.editor;
	var sid = profilesSlug(label);
	uci.add('wanguard-antidpi', 'profile', sid);
	uci.set('wanguard-antidpi', sid, 'name', label);
	uci.set('wanguard-antidpi', sid, 'strategy_words', parsed.words);
	uci.set('wanguard-antidpi', sid, 'enabled', '1');
	if (d.proto && d.proto.length)
		uci.set('wanguard-antidpi', sid, 'proto', d.proto.slice().sort().join(' '));
	if (d.color && PROFILE_COLORS[d.color])
		uci.set('wanguard-antidpi', sid, 'color', d.color);
	/* the #128 library metadata: the note rides the draft verbatim, the
	 * preset bookmark only stages when the entry is resolvable */
	if (d.note && d.note.length)
		uci.set('wanguard-antidpi', sid, 'note', d.note);
	if (d.preset && profilesLibraryEntry(d.preset))
		uci.set('wanguard-antidpi', sid, 'preset', d.preset);
	state.profiles.editor = null;
	state.profiles.draft = null;
	profilesMarkDirty();
	renderProfiles();
}

function profilesDeleteProfile(sid) {
	/* policy-ref guard (#85): a delete must never orphan a policy - the
	 * user unlinks the policies first (the #86 editor owns that flow) */
	var used = profilesPolicyUse(sid);
	if (used > 0) {
		state.profiles.errors[sid] = _('Referenced by %d policy(s) - unlink them first.').format(used);
		state.profiles.deleteArm = null;
		renderProfiles();
		return;
	}
	if (state.profiles.deleteArm != sid) {
		state.profiles.deleteArm = sid;
		renderProfiles();
		return;
	}
	uci.remove('wanguard-antidpi', sid);
	state.profiles.deleteArm = null;
	if (state.profiles.editor && state.profiles.editor.sid == sid)
		state.profiles.editor = null;
	profilesMarkDirty();
	renderProfiles();
}

/* ---------- profiles drawer (#85) ---------- */

function profilesOpenEditor(sid) {
	state.profiles.deleteArm = null;
	state.profiles.advancedOpen = false;
	if (sid == 'new')
		state.profiles.draft = { name: '', proto: [], wordsText: '', color: 'blue',
			note: '', preset: null };
	else {
		delete state.profiles.inputs[sid + '.words'];
		delete state.profiles.inputs[sid + '.note'];
	}
	state.profiles.editor = { sid: sid, presetArm: false };
	delete state.profiles.errors.editor;
	profilesLibraryFetch(); /* on demand (#128): the cards need the catalog */
	renderProfiles();
}

function profilesCloseEditor() {
	state.profiles.editor = null;
	state.profiles.draft = null;
	delete state.profiles.errors.editor;
	renderProfiles();
}

/* apply a library entry's words+proto onto the drawer target (#128: the
 * entry resolves through the fetched catalog, the tier-0 fallback covers
 * an old CLI). The preset bookmark stages with the words. In the
 * new-profile draft it just fills the form; on an existing profile it is
 * a two-step action when words are already staged (no silent overwrite):
 * the first click arms the exact entry, the second applies. */
function profilesApplyPreset(pid) {
	var preset = profilesLibraryEntry(pid);
	if (!preset)
		return;
	var ed = state.profiles.editor;
	if (!ed)
		return;
	if (ed.sid == 'new') {
		state.profiles.draft.wordsText = preset.words.join('\n');
		state.profiles.draft.proto = preset.proto.split(' ').slice();
		state.profiles.draft.preset = preset.id;
		renderProfiles();
		return;
	}
	var cur = uci.get('wanguard-antidpi', ed.sid, 'strategy_words');
	var hasWords = (Array.isArray(cur) && cur.length > 0);
	if (hasWords && ed.presetArm != pid) {
		ed.presetArm = pid;
		renderProfiles();
		return;
	}
	uci.set('wanguard-antidpi', ed.sid, 'strategy_words', preset.words.slice());
	uci.set('wanguard-antidpi', ed.sid, 'proto', preset.proto);
	uci.set('wanguard-antidpi', ed.sid, 'preset', preset.id);
	delete state.profiles.inputs[ed.sid + '.words'];
	ed.presetArm = false;
	profilesMarkDirty();
	renderProfiles();
}

/* section order = render order (first match wins semantics); the uci
 * client's move() stages an order delta (the save() pipeline sends it) */
function profilesMove(sid, dir) {
	var sids = profilesModel().sections.map(function(p) { return p.sid; });
	var i = sids.indexOf(sid);
	var j = i + dir;
	if (i < 0 || j < 0 || j >= sids.length)
		return;
	uci.move('wanguard-antidpi', sid, sids[j], dir > 0);
	profilesMarkDirty();
	renderProfiles();
}

/* adopt the legacy engine.nfqws2_opt into a fresh profile (the migration
 * path: profiles replace the legacy words on the next apply); the proto
 * tokens are derived from the words' filter flags */
function profilesAdoptLegacy() {
	var m = profilesModel();
	if (!m.legacyWords.length)
		return;
	var sid = profilesSlug(_('Adopted legacy'));
	uci.add('wanguard-antidpi', 'profile', sid);
	uci.set('wanguard-antidpi', sid, 'name', _('Adopted legacy'));
	uci.set('wanguard-antidpi', sid, 'strategy_words', m.legacyWords.slice());
	var proto = [];
	m.legacyWords.forEach(function(w) {
		if (w.indexOf('--filter-tcp=') == 0 && proto.indexOf('tcp') < 0)
			proto.push('tcp');
		if (w.indexOf('--filter-udp=') == 0 && proto.indexOf('quic') < 0)
			proto.push('quic');
	});
	if (proto.length)
		uci.set('wanguard-antidpi', sid, 'proto', proto.join(' '));
	uci.set('wanguard-antidpi', sid, 'enabled', '1');
	profilesMarkDirty();
	renderProfiles();
}

/* drop the client-side staged edits (committed truth untouched); the
 * shared pending-bar Discard covers the router-side deltas */
function profilesDiscardEdits() {
	state.profiles.dirty = false;
	state.profiles.origStrategy = null;
	state.profiles.deleteArm = null;
	state.profiles.editor = null;
	state.profiles.draft = null;
	state.profiles.errors = {};
	state.profiles.inputs = {};
	state.profiles.xfer.note = null;
	state.profiles.xfer.error = null;
	uci.unload('wanguard-antidpi');
	renderProfiles();
}

/* ---------- library export / import (#132) ---------- */

/* The user's own profile library (#132): export the staged-first sections
 * as a JSON document, import one back through the SAME staging pipeline
 * (uci.add/set - never a direct write, no ACL extension, no new CLI).
 * Privacy contract (#64): the document is generated in the browser and
 * downloaded straight to the user - nothing is published anywhere; source
 * groups (device addresses) never leave the config, so a policy whose
 * group is missing on the target stages WITHOUT the ref (with a warning),
 * never broken. Round trip: export -> wipe -> import restores the words
 * byte-exactly (the #132 acceptance criterion). */

/* the pure export builder: everything the import needs, only known
 * options, values as stored (staged-first view - uci.sections() already
 * carries the client's staged edits) */
function profilesExportDoc(includeLists, includePolicies) {
	var doc = {
		app: 'wanguard-antidpi',
		schema: 1,
		exported_at: new Date().toISOString(),
		profiles: []
	};
	(uci.sections('wanguard-antidpi', 'profile') || []).forEach(function(s) {
		doc.profiles.push({
			sid: s['.name'],
			name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
			words: (Array.isArray(s.strategy_words) ? s.strategy_words : []).slice(),
			enabled: (s.enabled != null) ? (s.enabled == '1') : true,
			proto: (typeof s.proto == 'string') ? s.proto : '',
			color: (typeof s.color == 'string') ? s.color : '',
			note: (typeof s.note == 'string') ? s.note : '',
			preset: (typeof s.preset == 'string') ? s.preset : ''
		});
	});
	if (includeLists) {
		doc.lists = [];
		(uci.sections('wanguard-antidpi', 'domainlist') || []).forEach(function(s) {
			doc.lists.push({
				sid: s['.name'],
				name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
				domains: (Array.isArray(s.domains) ? s.domains : []).slice()
			});
		});
	}
	if (includePolicies) {
		doc.policies = [];
		(uci.sections('wanguard-antidpi', 'policy') || []).forEach(function(s) {
			doc.policies.push({
				sid: s['.name'],
				name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
				priority: (typeof s.priority == 'string' && /^[0-9]+$/.test(s.priority))
					? s.priority : '100',
				domainlist: (typeof s.domainlist == 'string') ? s.domainlist : '',
				proto: (typeof s.proto == 'string') ? s.proto : '',
				action: (typeof s.action == 'string') ? s.action : '',
				profile: (typeof s.profile == 'string') ? s.profile : '',
				device_group: (typeof s.device_group == 'string') ? s.device_group : '',
				enabled: (s.enabled != null) ? (s.enabled == '1') : true
			});
		});
	}
	return doc;
}

/* the download: the doc never leaves the browser beyond the user's own
 * save dialog (the #64 honest caption lives on the card) */
function profilesExportDownload() {
	var xr = state.profiles.xfer;
	xr.error = null;
	var text = JSON.stringify(profilesExportDoc(xr.exportLists, xr.exportPolicies), null, '\t');
	try {
		var blob = new Blob([ text ], { type: 'application/json' });
		var url = URL.createObjectURL(blob);
		var a = document.createElement('a');
		a.href = url;
		a.download = 'wanguard-antidpi-library.json';
		document.body.appendChild(a);
		a.click();
		document.body.removeChild(a);
		URL.revokeObjectURL(url);
	}
	catch (e) {
		xr.error = _('The download did not start (%s).').format((e && e.message) || 'error');
	}
	renderProfiles();
}

/* the pure import consumer: validates the document, stages EVERYTHING
 * through the uci client (the same pipeline the Review & Apply button
 * covers), never a direct write. Collision-safe sids (an existing section
 * or one claimed by this import gets the _2/_3 suffix), every ref remaps
 * through the map; an entry that cannot stage honestly (whitespace words,
 * a starved lua desync, an unknown action, a dangling ref) is SKIPPED with
 * a named warning - partial success beats a broken apply. */
function profilesImportDoc(doc) {
	var out = { profiles: 0, lists: 0, policies: 0, warnings: [], error: null };
	var bad = function(msg) { out.error = msg; return out; };
	if (!doc || typeof doc != 'object' || Array.isArray(doc))
		return bad(_('Not a wanguard-antidpi library export.'));
	if (doc.app != 'wanguard-antidpi' || doc.schema != 1)
		return bad(_('Not a wanguard-antidpi library export (schema mismatch).'));
	if (!Array.isArray(doc.profiles))
		return bad(_('Not a wanguard-antidpi library export (no profile list).'));

	var taken = {};
	(uci.sections('wanguard-antidpi') || []).forEach(function(s) {
		taken[s['.name']] = true;
	});
	var sidMap = {};
	var uniqueSid = function(base) {
		var b = String(base || 'imp').replace(/[^a-zA-Z0-9_]/g, '_')
			.replace(/^[^a-zA-Z0-9]+/, '').slice(0, 48);
		if (!b.length)
			b = 'imp';
		var cand = b, n = 2;
		while (taken[cand]) {
			cand = b + '_' + n;
			n++;
		}
		taken[cand] = true;
		return cand;
	};
	/* a doc ref resolves to the import's remapped sid, else to an existing
	 * section (a partial export referencing local sections), else dangling */
	var resolveRef = function(ref) {
		if (!ref)
			return '';
		if (sidMap[ref] != null)
			return sidMap[ref];
		if (taken[ref])
			return ref;
		return null;
	};

	/* lists first (policies reference them), then profiles, then policies */
	(Array.isArray(doc.lists) ? doc.lists : []).forEach(function(l) {
		var orig = String(l.sid || '');
		var sid = uniqueSid(orig);
		sidMap[orig] = sid;
		uci.add('wanguard-antidpi', 'domainlist', sid);
		uci.set('wanguard-antidpi', sid, 'name',
			(typeof l.name == 'string' && l.name.length) ? l.name : sid);
		uci.set('wanguard-antidpi', sid, 'domains',
			(Array.isArray(l.domains) ? l.domains : [])
				.filter(function(d) { return typeof d == 'string' && d.length; }));
		out.lists++;
	});

	(Array.isArray(doc.profiles) ? doc.profiles : []).forEach(function(p) {
		var orig = String(p.sid || '');
		var label = (typeof p.name == 'string' && p.name.length) ? p.name : (orig || '?');
		var words = (Array.isArray(p.words) ? p.words : [])
			.filter(function(w) { return typeof w == 'string' && w.length; });
		/* the same guards as the editor (invalid input is never staged) */
		var spaced = words.filter(function(w) { return /\s/.test(w); });
		if (spaced.length) {
			out.warnings.push(_('Skipped profile "%s": a strategy word carries whitespace (%s).')
				.format(label, spaced.join(', ')));
			return;
		}
		var lint = profilesLintWords(words);
		if (lint) {
			out.warnings.push(_('Skipped profile "%s": %s').format(label, lint));
			return;
		}
		var sid = uniqueSid(orig);
		sidMap[orig] = sid;
		uci.add('wanguard-antidpi', 'profile', sid);
		uci.set('wanguard-antidpi', sid, 'name', label);
		if (words.length)
			uci.set('wanguard-antidpi', sid, 'strategy_words', words);
		uci.set('wanguard-antidpi', sid, 'enabled',
			(p.enabled === false || p.enabled == '0') ? '0' : '1');
		var proto = (typeof p.proto == 'string') ? p.proto.split(' ')
			.filter(function(t) { return [ 'tcp', 'udp', 'quic' ].indexOf(t) >= 0; }) : [];
		if (proto.length)
			uci.set('wanguard-antidpi', sid, 'proto', proto.join(' '));
		if (typeof p.color == 'string' && PROFILE_COLORS[p.color])
			uci.set('wanguard-antidpi', sid, 'color', p.color);
		if (typeof p.note == 'string' && p.note.length)
			uci.set('wanguard-antidpi', sid, 'note', p.note);
		if (typeof p.preset == 'string' && p.preset.length)
			uci.set('wanguard-antidpi', sid, 'preset', p.preset);
		out.profiles++;
	});

	(Array.isArray(doc.policies) ? doc.policies : []).forEach(function(p) {
		var orig = String(p.sid || '');
		var label = (typeof p.name == 'string' && p.name.length) ? p.name : (orig || '?');
		if (POLICY_ACTIONS.indexOf(p.action) < 0) {
			out.warnings.push(_('Skipped policy "%s": unknown action (%s).').format(label, String(p.action)));
			return;
		}
		var listRef = (typeof p.domainlist == 'string') ? p.domainlist : '';
		var listNew = resolveRef(listRef);
		if (listRef && listNew == null) {
			out.warnings.push(_('Skipped policy "%s": its domain list "%s" is not in the file and not on this router.')
				.format(label, listRef));
			return;
		}
		var profNew = '';
		if (p.action == 'strategy') {
			var profRef = (typeof p.profile == 'string') ? p.profile : '';
			profNew = resolveRef(profRef);
			if (profNew == null) {
				out.warnings.push(_('Skipped policy "%s": its strategy profile "%s" is not in the file and not on this router.')
					.format(label, profRef));
				return;
			}
		}
		var protos = (typeof p.proto == 'string') ? p.proto.split(' ')
			.filter(function(t) { return POLICY_PROTOS.indexOf(t) >= 0; }) : [];
		if (!protos.length) {
			out.warnings.push(_('Skipped policy "%s": no known protocol token.').format(label));
			return;
		}
		var dg = (typeof p.device_group == 'string') ? p.device_group : '';
		var dgNew = dg ? resolveRef(dg) : '';
		if (dg && dgNew == null) {
			out.warnings.push(_('Device group "%s" is not on this router - policy "%s" staged without it.')
				.format(dg, label));
			dgNew = '';
		}
		var sid = uniqueSid(orig);
		sidMap[orig] = sid;
		uci.add('wanguard-antidpi', 'policy', sid);
		uci.set('wanguard-antidpi', sid, 'name', label);
		uci.set('wanguard-antidpi', sid, 'priority',
			(typeof p.priority == 'string' && /^[0-9]+$/.test(p.priority)) ? p.priority : '100');
		uci.set('wanguard-antidpi', sid, 'domainlist', listNew);
		uci.set('wanguard-antidpi', sid, 'proto', protos.join(' '));
		uci.set('wanguard-antidpi', sid, 'action', p.action);
		if (p.action == 'strategy')
			uci.set('wanguard-antidpi', sid, 'profile', profNew);
		if (dgNew)
			uci.set('wanguard-antidpi', sid, 'device_group', dgNew);
		uci.set('wanguard-antidpi', sid, 'enabled',
			(p.enabled === false || p.enabled == '0') ? '0' : '1');
		out.policies++;
	});
	return out;
}

/* the file input path: read the chosen file in the browser, then hand the
 * text to the pure consumer; every failure is an honest inline error */
function profilesImportText(text) {
	var xr = state.profiles.xfer;
	xr.error = null;
	xr.note = null;
	var doc = null;
	try { doc = JSON.parse(text); }
	catch (e) {
		xr.error = _('The file is not valid JSON.');
		renderProfiles();
		return;
	}
	var res = profilesImportDoc(doc);
	if (res.error != null) {
		xr.error = res.error;
		renderProfiles();
		return;
	}
	xr.note = res;
	state.profiles.deleteArm = null;
	if (state.profiles.editor != null) {
		state.profiles.editor = null;
		state.profiles.draft = null;
		delete state.profiles.errors.editor;
	}
	profilesMarkDirty();
	renderProfiles();
}

function profilesImportFile(file) {
	var xr = state.profiles.xfer;
	if (typeof FileReader == 'undefined') {
		xr.error = _('This browser cannot read files - copy the JSON content manually.');
		renderProfiles();
		return;
	}
	var rd = new FileReader();
	rd.onload = function() { profilesImportText(String(rd.result)); };
	rd.onerror = function() {
		xr.error = _('The file could not be read.');
		renderProfiles();
	};
	try { rd.readAsText(file); }
	catch (e) {
		xr.error = _('The file could not be read.');
		renderProfiles();
	}
}

/* the per-row last-check statement (#132, from `status.probe`): the probe
 * measures DOMAINS under the whole strategy, so a row chip can honestly
 * claim only coverage - an enabled profile takes part in the measured
 * strategy while the report is strategy-current; anything else is the
 * honest "not tested" (the disabled rows carry their own saved/not-applied
 * phrasing directly on the row). An old CLI degrades to no chip at all -
 * the Strategy effectiveness row owns that degradation. */
function profilesCheckChip(p) {
	if (!p.enabled)
		return null;
	var s = probeSurface();
	if (!s.avail || s.doc == null)
		return null;
	var d = s.doc;
	if (d.state == 'running')
		return chipEl({ cls: 'wg-ad-chip-muted', label: _('check running'),
			title: _('A domain check is running - its result covers this strategy') });
	if (d.state == 'done' && Array.isArray(d.verdicts) && d.verdicts.length) {
		if (d.strategy_current === true)
			return chipEl({ cls: 'wg-ad-chip-muted', label: _('checked %s').format(probeTimeLabel(d.tested_at)),
				title: _('The last effectiveness check covered the current strategy (this profile takes part in it)') });
		return chipEl({ cls: 'wg-ad-chip-warn', label: _('strategy changed after the check'),
			title: _('The report predates the current strategy - run a fresh domain check (Tests & Logs)') });
	}
	return chipEl({ cls: 'wg-ad-chip-muted', label: _('not tested') });
}

/* the export / import card (#132): the honest #64 caption up front, the
 * export checkboxes (lists/policies optional, profiles always), the file
 * input, the last import summary/warnings */
function profilesXferCard() {
	var xr = state.profiles.xfer;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Library export / import') ]),
		E('p', { 'class': 'wg-ad-hint' }, [
			_('Stays on this router - nothing is published. The file only moves your own settings between your own installs.') ])
	]);
	var xrow = E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Export:') ])
	]);
	[ [ 'exportLists', _('include domain lists') ],
	  [ 'exportPolicies', _('include policies') ] ].forEach(function(t) {
		xrow.appendChild(E('span', { 'style': 'display:inline-flex;gap:.3em;align-items:center' }, [
			E('input', {
				'type': 'checkbox',
				'change': ui.createHandlerFn(null, function(ev) {
					xr[t[0]] = !!(ev && ev.target && ev.target.checked);
				})
			}),
			t[1]
		]));
	});
	xrow.appendChild(E('button', {
		'class': 'btn cbi-button',
		'click': ui.createHandlerFn(null, profilesExportDownload)
	}, [ _('Export JSON') ]));
	card.appendChild(xrow);

	card.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Import:') ]),
		E('input', {
			'type': 'file',
			'accept': 'application/json,.json',
			'change': ui.createHandlerFn(null, function(ev) {
				var f = (ev && ev.target && ev.target.files && ev.target.files[0]) || null;
				if (f)
					profilesImportFile(f);
			})
		})
	]));

	if (xr.error != null)
		card.appendChild(E('div', { 'class': 'wg-ad-error' }, [ xr.error ]));
	if (xr.note != null) {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Staged %d profile(s), %d list(s), %d policy(s) - review and apply.')
				.format(xr.note.profiles, xr.note.lists, xr.note.policies) ]));
		xr.note.warnings.forEach(function(w) {
			card.appendChild(E('div', { 'class': 'wg-ad-hint' }, [ '\u26a0 ' + w ]));
		});
	}
	return card;
}

/* after the shared pipeline committed (or the router deltas were reverted),
 * the editor starts clean from the committed truth */
function profilesAfterConfigChange() {
	state.profiles.dirty = false;
	state.profiles.origStrategy = null;
	state.profiles.deleteArm = null;
	state.profiles.editor = null;
	state.profiles.draft = null;
	state.profiles.errors = {};
	state.profiles.inputs = {};
	if (state.activeTab == 'profiles')
		renderProfiles();
}

function profilesApply() {
	reviewApply();
}

/* legacy strategy card: without profiles the legacy words ARE the
 * strategy (active); with profiles they are ignored (#84 render contract)
 * - the card must say which, and offer the adopt migration path */
function profilesLegacyCard(m) {
	if (!m.legacyWords.length)
		return null;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Legacy strategy (engine.nfqws2_opt)'), ' ',
			chipEl(m.sections.length
				? { cls: 'wg-ad-chip-warn', label: _('ignored while profiles exist'),
					title: _('Strategy profile sections replace the legacy words on the render') }
				: { cls: 'wg-ad-chip-ok', label: _('active') }) ]),
		E('p', { 'class': 'wg-ad-hint' }, [
			_('Pre-profile storage: one UCI list item per strategy word.')
		])
	]);
	var row = E('div', { 'class': 'wg-ad-chips' });
	m.legacyWords.forEach(function(w) {
		row.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-word' }, [ w ]));
	});
	card.appendChild(row);
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, profilesAdoptLegacy)
		}, [ _('Adopt into a profile') ])
	]));
	return card;
}

/* one list row (the #85 concept): color dot, name, protocol badges
 * derived from the words, word-count hint, policy counter, and the
 * row actions (order / edit / guarded delete) */
function profilesListRow(m, p, idx) {
	var armed = (state.profiles.deleteArm == p.sid);
	var protoBadges = profilesProtoOfWords(p.words);
	/* #155: enabled=0 only drops the profile from the catch-all chain - a
	 * policy that references it still renders it into the engine argv, so
	 * such a profile is live (policy-only), not a dormant library entry */
	var policyOnly = (!p.enabled && p.livePolicies > 0);
	var row = E('div', { 'class': 'wg-ad-profrow' + ((p.enabled || policyOnly) ? '' : ' wg-ad-profrow-off') });
	row.appendChild(E('span', {
		'class': 'wg-ad-dot wg-ad-dot-' + p.color,
		'title': _('Color: %s').format(p.color)
	}));
	row.appendChild(E('strong', {}, [ p.name ]));
	if (policyOnly)
		row.appendChild(chipEl({ cls: 'wg-ad-chip-ok', label: _('policy only'),
			title: _('Not in the catch-all chain; the engine runs it for the domains of its policies') }));
	else if (!p.enabled)
		row.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: _('disabled') }));
	protoBadges.forEach(function(b) {
		row.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: b }));
	});
	/* the words origin (#128) rides the list too (#132): the chip derives
	 * from the bookmark + the byte-exact comparison, never from a flag */
	row.appendChild(profilesOriginChip(p.words, p.preset));
	if (typeof p.note == 'string' && p.note.length)
		row.appendChild(E('span', { 'class': 'wg-ad-hint', 'title': p.note },
			[ '\u201c' + p.note + '\u201d' ]));
	if (policyOnly)
		row.appendChild(E('span', { 'class': 'wg-ad-hint' }, [ _('runs through its policy') ]));
	else if (!p.enabled)
		/* the library concept (#132): a disabled profile is a saved entry,
		 * not an applied one */
		row.appendChild(E('span', { 'class': 'wg-ad-hint' }, [ _('saved - not applied to the strategy') ]));
	else if (p.words.length == 0)
		row.appendChild(E('span', { 'class': 'wg-ad-hint' }, [ _('no words - contributes nothing to the strategy') ]));
	else {
		var chk = profilesCheckChip(p);
		if (chk != null)
			row.appendChild(chk);
	}
	if (p.policies > 0)
		row.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: '%d policy(s)'.format(p.policies) }));
	else
		row.appendChild(E('span', { 'class': 'wg-ad-hint' }, [ _('No policies') ]));
	var actions = E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'title': _('Move up'),
			'disabled': (idx == 0) ? '' : null,
			'click': ui.createHandlerFn(null, function() { profilesMove(p.sid, -1); })
		}, [ '↑' ]),
		E('button', {
			'class': 'btn cbi-button',
			'title': _('Move down'),
			'disabled': (idx == m.sections.length - 1) ? '' : null,
			'click': ui.createHandlerFn(null, function() { profilesMove(p.sid, 1); })
		}, [ '↓' ]),
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { profilesOpenEditor(p.sid); })
		}, [ _('Edit') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'title': (p.policies > 0) ? _('Unlink the policies first.') : null,
			'disabled': (p.policies > 0) ? '' : null,
			'click': ui.createHandlerFn(null, function() { profilesDeleteProfile(p.sid); })
		}, [ armed ? _('Confirm delete?') : _('Delete') ])
	]);
	row.appendChild(actions);
	var wrap = E('div', {}, [ row ]);
	if (state.profiles.errors[p.sid] != null) {
		wrap.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.profiles.errors[p.sid] ]));
		delete state.profiles.errors[p.sid];
	}
	return wrap;
}

/* color picker row (shared by the drawer modes): the palette keys render
 * as dots; the active key gets the active button style */
function profilesColorRow(current, onPick) {
	var row = E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Color dot:') ])
	]);
	Object.keys(PROFILE_COLORS).forEach(function(k) {
		row.appendChild(E('button', {
			'class': 'btn cbi-button' + ((current == k) ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { onPick(k); })
		}, [ E('span', { 'class': 'wg-ad-dot wg-ad-dot-' + k }), ' ' + k ]));
	});
	return row;
}

/* proto toggle row (shared): the tokens are UI metadata for the future
 * policy matching (#86); the badges on the list derive from the words */
function profilesProtoRowOf(current, onToggle) {
	var row = E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Protocols (UI metadata):') ])
	]);
	[ 'tcp', 'udp', 'quic' ].forEach(function(tok) {
		row.appendChild(E('button', {
			'class': 'btn cbi-button' + ((current.indexOf(tok) >= 0) ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { onToggle(tok); })
		}, [ tok.toUpperCase() ]));
	});
	return row;
}

function profilesPresetRow() {
	var edv = ed();
	var row = E('div', { 'class': 'wg-ad-presetrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Generic presets (starting points - tune in the words editor):') ])
	]);
	PROFILE_PRESETS.forEach(function(p) {
		var armed = (edv.presetArm == p.id);
		row.appendChild(E('button', {
			'class': 'btn cbi-button',
			'title': p.words.join('\n'),
			'click': ui.createHandlerFn(null, function() { profilesApplyPreset(p.id); })
		}, [ (armed && edv.sid != 'new')
			? _('Confirm: replace words with "%s"?').format(p.label)
			: p.label ]));
	});
	return row;
}

/* the origin chip (#128): from library / modified / custom / no words -
 * "modified" derives from a byte-exact words comparison against the
 * bookmarked library entry, never from a stored flag */
function profilesOriginChip(words, preset) {
	var o = profilesOriginOf(words, preset);
	if (o.key == 'library')
		return chipEl({ cls: 'wg-ad-chip-ok', label: _('from library: %s').format(o.label) });
	if (o.key == 'modified')
		return chipEl({ cls: 'wg-ad-chip-warn', label: _('modified'),
			title: _('The words differ from the library entry "%s" - the bookmark stays as the origin hint.').format(o.label || '') });
	if (o.key == 'custom')
		return chipEl({ cls: 'wg-ad-chip-muted', label: _('custom'),
			title: o.label ? _('A preset bookmark to "%s" stays stored.').format(o.label) : '' });
	return chipEl({ cls: 'wg-ad-chip-muted', label: _('no words') });
}

/* the same derivation, prose form - the origin line under the note */
function profilesOriginText(words, preset) {
	var o = profilesOriginOf(words, preset);
	if (o.key == 'library')
		return _('Origin: from library: %s').format(o.label);
	if (o.key == 'modified')
		return _('Origin: modified (bookmark: %s)').format(o.label || '-');
	if (o.key == 'custom')
		return o.label ? _('Origin: custom (bookmark: %s)').format(o.label) : _('Origin: custom');
	return _('Origin: no words');
}

/* the library filter row (#128): protocol toggle buttons + the symptom
 * select (the five catalog symptoms with their plain-language labels) */
function profilesLibraryFilterRow() {
	var f = state.profiles.libFilter;
	var row = E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Filter:') ])
	]);
	[ [ 'all', _('All') ], [ 'tcp', 'TCP' ], [ 'quic', 'QUIC' ] ].forEach(function(t) {
		row.appendChild(E('button', {
			'class': 'btn cbi-button' + ((f.proto == t[0]) ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() { profilesLibrarySetFilter('proto', t[0]); })
		}, [ t[1] ]));
	});
	var sel = E('select', {
		'change': function(ev) { profilesLibrarySetFilter('symptom', ev.target.value); }
	});
	sel.appendChild(E('option', { 'value': 'all' }, [ _('All symptoms') ]));
	(state.profiles.library.doc.symptoms || []).forEach(function(s) {
		sel.appendChild(E('option', { 'value': s.id }, [ s.label ]));
	});
	sel.value = f.symptom;
	row.appendChild(sel);
	return row;
}

/* one library card (#128): title, proto/risk/family chips, the use-when
 * symptoms in plain language, the summary, the words strip; "Use" applies
 * the entry onto the drawer target (two-step confirm on a profile with
 * staged words). Entries without words render description-only: the bare
 * engine functions carry no fooling, their usable forms need
 * expert-provided words in the Advanced editor. */
function profilesLibraryCard(entry) {
	var edv = ed();
	var symptoms = (state.profiles.library.doc && state.profiles.library.doc.symptoms) || [];
	var card = E('div', { 'class': 'wg-ad-panel wg-ad-libcard' });
	var head = E('div', { 'class': 'wg-ad-chips' }, [
		E('strong', {}, [ entry.title || entry.label ])
	]);
	head.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: (entry.proto == 'quic') ? 'QUIC' : 'TCP' }));
	head.appendChild(chipEl({
		cls: (entry.risk == 'low') ? 'wg-ad-chip-ok' : 'wg-ad-chip-warn',
		label: _('risk: %s').format(entry.risk || '?')
	}));
	if (entry.family)
		head.appendChild(chipEl({ cls: 'wg-ad-chip-muted', label: entry.family }));
	card.appendChild(head);
	var when = [];
	(entry.use_when || []).forEach(function(sid) {
		for (var i = 0; i < symptoms.length; i++) {
			if (symptoms[i].id == sid) {
				when.push(symptoms[i].label);
				return;
			}
		}
		when.push(sid);
	});
	if (when.length)
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Try when: %s').format(when.join('; ')) ]));
	card.appendChild(E('p', {}, [ entry.summary || '' ]));
	if (Array.isArray(entry.words)) {
		var strip = E('div', { 'class': 'wg-ad-chips' });
		entry.words.forEach(function(w) {
			strip.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-word' }, [ w ]));
		});
		card.appendChild(strip);
		card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'title': entry.words.join('\n'),
				'click': ui.createHandlerFn(null, function() { profilesApplyPreset(entry.id); })
			}, [ (edv.presetArm == entry.id && edv.sid != 'new')
				? _('Confirm: replace words with "%s"?').format(entry.label)
				: _('Use') ])
		]));
	}
	else {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Description only - the bare function carries no fooling; its usable forms need expert-provided words in Advanced.')
		]));
	}
	return card;
}

/* the drawer's library section (#128): the fetched cards with the filters
 * while the catalog answers; the loading hint or the unavailable warning
 * plus the tier-0 generic-preset row otherwise (the raw editor always
 * keeps working). */
function profilesLibrarySection() {
	var lib = state.profiles.library;
	var wrap = E('div', {});
	if (lib && lib.status == 'ok') {
		var doc = lib.doc;
		var entries = (doc.strategies || []).filter(function(e) {
			var okProto = (state.profiles.libFilter.proto == 'all') ||
				(e.proto == state.profiles.libFilter.proto);
			var okSymptom = (state.profiles.libFilter.symptom == 'all') ||
				(Array.isArray(e.use_when) && e.use_when.indexOf(state.profiles.libFilter.symptom) >= 0);
			return okProto && okSymptom;
		});
		wrap.appendChild(E('h4', {}, [ _('Strategy library') ]));
		wrap.appendChild(profilesLibraryFilterRow());
		if (!entries.length)
			wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('No library entries match the filters.') ]));
		entries.forEach(function(e) {
			wrap.appendChild(profilesLibraryCard(e));
		});
		return wrap;
	}
	if (lib && lib.status == 'loading')
		wrap.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading the strategy library…') ]));
	else
		wrap.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Library unavailable - update the package'),
			title: (lib && lib.error) || _('the presets surface did not answer with a catalog') }));
	wrap.appendChild(profilesPresetRow());
	return wrap;
}

/* the drawer target: either the new-profile draft or an existing section */
function ed() {
	return state.profiles.editor || {};
}

function profilesEditorPanel(m) {
	var edv = state.profiles.editor;
	var isNew = (edv.sid == 'new');
	var p = null;
	if (!isNew) {
		m.sections.forEach(function(s) {
			if (s.sid == edv.sid)
				p = s;
		});
		if (!p) /* the section vanished (deleted from another view) */
			return null;
	}

	var panel = E('div', { 'class': 'wg-ad-editor' }, [
		E('h3', {}, [ isNew ? _('New profile') : _('Edit profile: %s').format(p.name) ])
	]);

	/* name */
	var nameVal, onName;
	if (isNew) {
		nameVal = function() { return state.profiles.draft.name; };
		onName = function(v) { state.profiles.draft.name = v; };
	}
	else {
		nameVal = function() { return state.profiles.inputs[p.sid + '.name'] || p.name; };
		onName = function(v) {
			state.profiles.inputs[p.sid + '.name'] = v;
			profilesSetName(p.sid, v);
		};
	}
	var nameInput = E('input', {
		'type': 'text',
		'placeholder': _('Profile name'),
		'input': function(ev) { onName(ev.target.value); }
	});
	nameInput.value = nameVal();
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [ nameInput ]));

	/* note (#128): UI metadata for future you - never in the engine argv */
	var noteVal, onNote;
	if (isNew) {
		noteVal = function() { return state.profiles.draft.note || ''; };
		onNote = function(v) { state.profiles.draft.note = v; };
	}
	else {
		noteVal = function() {
			var t = state.profiles.inputs[p.sid + '.note'];
			return (t == null) ? (p.note || '') : t;
		};
		onNote = function(v) {
			state.profiles.inputs[p.sid + '.note'] = v;
			profilesSetNote(p.sid, v);
		};
	}
	var noteInput = E('input', {
		'type': 'text',
		'placeholder': _('Note (optional - a remark for future you)'),
		'input': function(ev) { onNote(ev.target.value); }
	});
	noteInput.value = noteVal();
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [ noteInput ]));

	/* the words origin (the same derivation drives the advanced chip):
	 * from the library while the words match the bookmark, modified /
	 * custom otherwise (#128) */
	var originWords = isNew
		? profilesParseWords(state.profiles.draft.wordsText).words
		: p.words;
	var originPreset = isNew ? state.profiles.draft.preset : p.preset;
	panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ profilesOriginText(originWords, originPreset) ]));

	/* proto */
	var protoVal = isNew
		? function() { return state.profiles.draft.proto; }
		: function() { return p.proto; };
	var protoToggle = isNew
		? function(tok) {
			var a = state.profiles.draft.proto;
			var i = a.indexOf(tok);
			if (i >= 0) a.splice(i, 1); else a.push(tok);
			renderProfiles();
		}
		: function(tok) { profilesToggleProto(p.sid, tok, p.proto.indexOf(tok) < 0); };
	panel.appendChild(profilesProtoRowOf(protoVal(), protoToggle));

	/* the strategy library (#128): the fetched catalog cards (filters +
	 * Use) while `presets --json` answers; the loading hint or the
	 * unavailable warning plus the tier-0 generic presets otherwise */
	panel.appendChild(profilesLibrarySection());

	/* words - the Advanced collapse (#128): collapsed by default (the
	 * library cards are the primary path), the header carries the word
	 * count and the origin chip; manual editing happens here */
	var wordsVal = isNew
		? function() { return state.profiles.draft.wordsText; }
		: function() {
			var t = state.profiles.inputs[p.sid + '.words'];
			return (t == null) ? p.words.join('\n') : t;
		};
	var advHead = E('div', { 'class': 'wg-ad-formrow' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, profilesToggleAdvanced)
		}, [ (state.profiles.advancedOpen ? '▾ ' : '▸ ') + _('Advanced: strategy words') ])
	]);
	advHead.appendChild(chipEl({ cls: 'wg-ad-chip-muted',
		label: '%d word(s)'.format(originWords.length) }));
	advHead.appendChild(profilesOriginChip(originWords, originPreset));
	panel.appendChild(advHead);
	if (state.profiles.advancedOpen) {
		var wordsInput = E('textarea', {
			'class': 'wg-ad-words',
			'spellcheck': 'false',
			'placeholder': _('--filter-tcp=443\n--payload=tls_client_hello\n--lua-desync=…'),
			'input': function(ev) {
				if (isNew)
					state.profiles.draft.wordsText = ev.target.value;
				else
					state.profiles.inputs[p.sid + '.words'] = ev.target.value;
			},
			'change': function(ev) {
				if (isNew) {
					state.profiles.draft.wordsText = ev.target.value;
					renderProfiles();
				}
				else {
					state.profiles.inputs[p.sid + '.words'] = ev.target.value;
					profilesSetWords(p.sid);
				}
			}
		});
		wordsInput.value = wordsVal();
		panel.appendChild(wordsInput);
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('One strategy word per line (the nfqws2 argv grammar - each line becomes one engine argument).')
		]));
	}

	/* color + enabled */
	var colorVal = isNew ? state.profiles.draft.color : p.color;
	var colorPick = isNew
		? function(k) { state.profiles.draft.color = k; renderProfiles(); }
		: function(k) { profilesSetColor(p.sid, k); };
	panel.appendChild(profilesColorRow(colorVal, colorPick));
	if (!isNew) {
		var enabledCheck = E('input', { 'type': 'checkbox' });
		enabledCheck.checked = p.enabled;
		enabledCheck.addEventListener('change', function(ev) {
			profilesSetEnabled(p.sid, ev.target.checked);
		});
		panel.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
			E('label', { 'class': 'wg-ad-hint' }, [ enabledCheck, ' ' + _('enabled') ])
		]));
	}

	if (state.profiles.errors.editor != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.profiles.errors.editor ]));

	/* footer actions */
	var footer = [];
	if (isNew) {
		footer.push(E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, profilesAddProfile)
		}, [ _('Create profile') ]));
	}
	footer.push(E('button', {
		'class': 'btn cbi-button',
		'click': ui.createHandlerFn(null, profilesCloseEditor)
	}, [ isNew ? _('Cancel') : _('Close') ]));
	panel.appendChild(E('div', { 'class': 'wg-ad-actions' }, footer));
	return panel;
}

function buildProfilesView() {
	var m = profilesModel();
	var frag = E([]);

	var legacyCard = profilesLegacyCard(m);
	if (legacyCard != null)
		frag.appendChild(legacyCard);

	/* the list panel (#85 concept): rows + New profile */
	var list = E('div', { 'class': 'wg-ad-panel' });
	var head = E('div', { 'class': 'wg-ad-head' }, [
		E('h3', {}, [ _('Strategy profiles') ]),
		E('div', { 'class': 'wg-ad-actions' }, [
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, function() { profilesOpenEditor('new'); })
			}, [ _('New profile') ])
		])
	]);
	list.appendChild(head);
	if (m.sections.length == 0)
		list.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('No profiles configured - the legacy strategy words drive the engine.')
		]));
	m.sections.forEach(function(p, idx) {
		list.appendChild(profilesListRow(m, p, idx));
	});
	frag.appendChild(list);

	/* the library export / import card (#132) */
	frag.appendChild(profilesXferCard());

	/* the drawer (New/Edit) */
	var panel = (state.profiles.editor != null) ? profilesEditorPanel(m) : null;
	if (panel != null)
		frag.appendChild(panel);

	/* apply block: the honest badges (strategy/enabled/order edits drift the
	 * engine argv -> restart; name/proto are metadata -> no restart) */
	var applyCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Apply') ])
	]);
	if (state.profiles.dirty) {
		var strategyChanged = (profilesStrategyKey(profilesModel()) != state.profiles.origStrategy);
		if (strategyChanged)
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
				label: _('Strategy changed - apply restarts the engine'),
				title: _('The strategy words ride in the engine argv: any word/enabled/order change needs a restart to take effect') }));
		else
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
				label: _('Metadata only - the engine stays untouched'),
				title: _('Name and protocol edits do not appear in the engine argv') }));
	}
	else {
		applyCard.appendChild(E('p', { 'class': 'wg-ad-hint wg-ad-clean' }, [ _('No unsaved edits.') ]));
	}
	applyCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, profilesApply),
			'disabled': (!state.profiles.dirty || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, profilesDiscardEdits),
			'disabled': (!state.profiles.dirty) ? '' : null
		}, [ _('Discard edits') ])
	]));
	frag.appendChild(applyCard);
	return frag;
}

/* the tab body renders once per switch (and after applies) - NOT per poll
 * tick: a rebuild would blow away in-progress edits (the #82 rule). */
function renderProfiles() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', 'false');
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'profiles' || !state.bodyNode)
			return;
		if (state.profiles.origStrategy == null)
			state.profiles.origStrategy = profilesStrategyKey(profilesModel());
		state.profiles.loaded = true;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(buildProfilesView());
	}).catch(function(e) {
		if (state.activeTab != 'profiles' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).').format((e && e.message) || 'error') ])
		]));
	});
}

/* ---------- policies tab (#87) ---------- */

/* ordered match -> action policies (config policy, the #86 render
 * contract): the sections render as the FIRST engine profile blocks,
 * ordered by `option priority` ascending (ties keep the section file
 * order), the global strategy catch-all last; first match wins. The
 * editor stages client-side through the uci client (the #82/#83/#85
 * lifecycle) and applies through the shared save -> apply(5) -> CLI apply
 * pipeline. Priority/order/action/protocol/ref/enabled AND device-group
 * edits drift the engine argv -> the honest badge is a restart; the name
 * is metadata (never in the argv). `device_group` (issue #104, spike-95
 * phase D) references a Sources-tab group: the block gains
 * --filter-mark=<group mark>/0x1F000000, so the policy applies ONLY to
 * that group's forward traffic - mihomo DIRECT stays with the catch-all. */

var POLICY_ACTIONS = [ 'strategy', 'bypass', 'none' ];
var POLICY_PROTOS = [ 'tcp', 'udp', 'quic' ];

function policiesMarkDirty() {
	state.policies.dirty = true;
}

/* the tab's view model: the staged UCI sections (client-side staging
 * included - the same staged-first contract as every editor) plus the
 * reference targets for the drawer (domain lists / profiles) and the
 * committed render count from the status document */
function policiesModel() {
	var lists = (uci.sections('wanguard-antidpi', 'domainlist') || []).map(function(s) {
		return {
			sid: s['.name'],
			label: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name']
		};
	});
	var profiles = (uci.sections('wanguard-antidpi', 'profile') || []).map(function(s) {
		return {
			sid: s['.name'],
			name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name']
		};
	});
	/* the device-group ref targets (#104): every source section with its
	 * renderability - a disabled or empty group can never render a mark,
	 * so it is not a legal ref target (the CLI dies named; the select
	 * shows the state and the staging path blocks it) */
	var sources = (uci.sections('wanguard-antidpi', 'source') || []).map(function(s) {
		var nets = (Array.isArray(s.networks) ? s.networks : []).length;
		var enabled = !(s.enabled === '0');
		return {
			sid: s['.name'],
			label: ((typeof s.name == 'string' && s.name.length) ? s.name : s['.name']) +
				(!enabled ? ' (disabled)' : (nets == 0 ? ' (no networks)' : '')),
			renderable: enabled && nets > 0
		};
	});
	var sections = (uci.sections('wanguard-antidpi', 'policy') || []).map(function(s) {
		return {
			sid: s['.name'],
			name: (typeof s.name == 'string' && s.name.length) ? s.name : s['.name'],
			priority: (typeof s.priority == 'string' && /^[0-9]+$/.test(s.priority))
				? s.priority : '100',
			domainlist: (typeof s.domainlist == 'string') ? s.domainlist : '',
			proto: (function(v) {
				var out = [];
				(typeof v == 'string' ? v.split(' ') : []).forEach(function(t) {
					if (t.length && POLICY_PROTOS.indexOf(t) >= 0 && out.indexOf(t) < 0)
						out.push(t);
				});
				return out;
			})(s.proto),
			device_group: (typeof s.device_group == 'string') ? s.device_group : '',
			action: (POLICY_ACTIONS.indexOf(s.action) >= 0) ? s.action : '',
			profile: (typeof s.profile == 'string') ? s.profile : '',
			enabled: (s.enabled != null) ? (s.enabled == '1') : true
		};
	});
	/* render order = priority ascending, ties keep the section file order -
	 * the exact mirror of the CLI's policy_render insertion sort */
	var ordered = sections.slice();
	for (var i = 1; i < ordered.length; i++) {
		var p = ordered[i];
		var j = i - 1;
		while (j >= 0 && parseInt(ordered[j].priority, 10) > parseInt(p.priority, 10)) {
			ordered[j + 1] = ordered[j];
			j--;
		}
		ordered[j + 1] = p;
	}
	var rendered = 0;
	if (state.status != null && state.status.engine != null &&
	    state.status.engine.policies != null)
		rendered = state.status.engine.policies;
	return {
		lists: lists,
		profiles: profiles,
		sources: sources,
		sections: sections,
		ordered: ordered,
		rendered: rendered
	};
}

/* the derived argv key: the ENABLED policies in priority order, each block
 * identified by [action, list-ref, protocol, profile-ref, device-group-ref]
 * - the exact mirror of what engine_argv renders (disabled policies render
 * nothing, the priority NUMBER itself is not in the argv, only the block
 * ORDER is; a same-content reorder therefore flips the key exactly like
 * the engine decision does. The device-group ref rides in the argv as
 * --filter-mark since #104 - a group change is argv drift = restart). */
function policiesArgvKey(m) {
	var parts = [];
	m.ordered.forEach(function(p) {
		if (!p.enabled)
			return;
		parts.push([ p.action, p.domainlist,
			p.proto.slice().sort().join(','), p.profile, p.device_group ].join('|'));
	});
	return parts.join('\u0001');
}

/* 'pol_media'-style stable section id derived from the label (the #82/#85
 * slug contract: refs go by section name) */
function policiesSlug(label) {
	var base = ('pol_' + label.toLowerCase().replace(/[^a-z0-9]+/g, '_')
		.replace(/^_+|_+$/g, '')).replace(/^pol_pol/, 'pol').slice(0, 48);
	var sid = base, n = 2;
	while (uci.get('wanguard-antidpi', sid) != null) {
		sid = base + '_' + n;
		n++;
	}
	return sid;
}

/* the drawer's ref validation - the exact mirror of the CLI's policy_render
 * checks, run BEFORE anything is staged (the issue criterion: a missing
 * list/profile is an inline error, never a staged ref) */
function policiesValidateDraft(d, m) {
	if (POLICY_ACTIONS.indexOf(d.action) < 0)
		return _('Choose an action (strategy, bypass or none).');
	if (!d.domainlist || !m.lists.some(function(l) { return l.sid == d.domainlist; }))
		return _('The domain list does not exist - pick one from the Domain lists tab.');
	if (!d.proto.length)
		return _('Pick at least one protocol (TCP/UDP/QUIC).');
	if (d.action == 'strategy') {
		if (!d.profile)
			return _('Strategy policies need a strategy profile.');
		if (!m.profiles.some(function(p) { return p.sid == d.profile; }))
			return _('The strategy profile does not exist - pick one from the Profiles tab.');
	}
	if (d.device_group && !m.sources.some(function(s) { return s.sid == d.device_group; }))
		return _('The source group does not exist - pick one from the Sources tab.');
	if (d.device_group && !m.sources.some(function(s) { return s.sid == d.device_group && s.renderable; }))
		return _('The source group cannot render (disabled or has no networks) - enable it on the Sources tab first.');
	return null;
}

/* one drawer field change on an existing policy: validated BEFORE staging
 * (refs must exist), otherwise an inline error and nothing staged */
function policiesSetField(sid, field, value) {
	var m = policiesModel();
	var p = m.sections.filter(function(s) { return s.sid == sid; })[0];
	if (!p)
		return;
	var err = null;
	if (field == 'action') {
		if (POLICY_ACTIONS.indexOf(value) < 0)
			err = _('Choose an action (strategy, bypass or none).');
	}
	else if (field == 'domainlist') {
		if (!m.lists.some(function(l) { return l.sid == value; }))
			err = _('The domain list does not exist - pick one from the Domain lists tab.');
	}
	else if (field == 'profile') {
		if (!m.profiles.some(function(x) { return x.sid == value; }))
			err = _('The strategy profile does not exist - pick one from the Profiles tab.');
	}
	else if (field == 'device_group') {
		if (value != '' && !m.sources.some(function(s) { return s.sid == value; }))
			err = _('The source group does not exist - pick one from the Sources tab.');
		else if (value != '' && !m.sources.some(function(s) { return s.sid == value && s.renderable; }))
			err = _('The source group cannot render (disabled or has no networks) - enable it on the Sources tab first.');
	}
	if (err != null) {
		state.policies.errors[sid] = err;
		renderPolicies();
		return;
	}
	delete state.policies.errors[sid];
	uci.set('wanguard-antidpi', sid, field, value);
	policiesMarkDirty();
	renderPolicies();
}

/* protocol toggles ride in one space-separated option (the same staging
 * contract as the profile proto); the last remaining protocol cannot be
 * unchecked (the render dies on an empty proto - keep it unreachable) */
function policiesToggleProto(sid, token) {
	var cur = uci.get('wanguard-antidpi', sid, 'proto') || '';
	var has = [];
	cur.split(' ').forEach(function(t) {
		if (t.length && POLICY_PROTOS.indexOf(t) >= 0 && has.indexOf(t) < 0)
			has.push(t);
	});
	var next = has.filter(function(t) { return t != token; });
	if (next.length == has.length)
		next.push(token);
	if (!next.length) {
		state.policies.errors[sid] = _('At least one protocol is required.');
		renderPolicies();
		return;
	}
	delete state.policies.errors[sid];
	next.sort();
	uci.set('wanguard-antidpi', sid, 'proto', next.join(' '));
	policiesMarkDirty();
	renderPolicies();
}

/* metadata fields stage silently (never in the argv); the priority is
 * numeric with the documented default fallback */
function policiesSetName(sid, text) {
	uci.set('wanguard-antidpi', sid, 'name', text);
	policiesMarkDirty();
	/* no re-render: the input keeps the focus while typing (the #85 rule) */
}

/* the device-group ref (issue #104): validated BEFORE staging (the target
 * must exist and be renderable - the CLI dies named otherwise), a group
 * change drifts the engine argv (--filter-mark) = a restart */
function policiesSetDeviceGroup(sid, value) {
	var m = policiesModel();
	var err = null;
	if (value != '' && !m.sources.some(function(s) { return s.sid == value; }))
		err = _('The source group does not exist - pick one from the Sources tab.');
	else if (value != '' && !m.sources.some(function(s) { return s.sid == value && s.renderable; }))
		err = _('The source group cannot render (disabled or has no networks) - enable it on the Sources tab first.');
	if (err != null) {
		state.policies.errors[sid] = err;
		renderPolicies();
		return;
	}
	delete state.policies.errors[sid];
	uci.set('wanguard-antidpi', sid, 'device_group', value);
	policiesMarkDirty();
	renderPolicies();
}

function policiesSetPriority(sid, text) {
	if (!/^[0-9]+$/.test(text)) {
		state.policies.errors[sid] = _('Priority must be a whole number.');
		renderPolicies();
		return;
	}
	delete state.policies.errors[sid];
	uci.set('wanguard-antidpi', sid, 'priority', text);
	policiesMarkDirty();
	renderPolicies();
}

/* enable/disable without deletion - a plain staged option flip (a disabled
 * policy renders no block, so the toggle drifts the argv exactly when the
 * policy was contributing one) */
function policiesSetEnabled(sid, on) {
	uci.set('wanguard-antidpi', sid, 'enabled', on ? '1' : '0');
	policiesMarkDirty();
	renderPolicies();
}

/* reorder plumbing: the ordered-table sequence is rebuilt and the
 * priorities are RENUMBERED in the step-10 convention (design §2: the
 * priority value is UI-owned; distinct values keep the render order
 * unambiguous). Both the up/down fallback buttons and the drag drop land
 * here. */
function policiesRenumber(sids) {
	sids.forEach(function(s, i) {
		uci.set('wanguard-antidpi', s, 'priority', String((i + 1) * 10));
	});
	policiesMarkDirty();
	renderPolicies();
}

function policiesReorder(sid, dir) {
	var sids = policiesModel().ordered.map(function(p) { return p.sid; });
	var i = sids.indexOf(sid);
	var j = i + dir;
	if (i < 0 || j < 0 || j >= sids.length)
		return;
	var t = sids[i];
	sids[i] = sids[j];
	sids[j] = t;
	policiesRenumber(sids);
}

/* HTML5 drag reorder: the dragged row lands BEFORE the drop target (the
 * same one-direction semantics as the up button) */
function policiesDrop(sid, targetSid) {
	var sids = policiesModel().ordered.map(function(p) { return p.sid; });
	var from = sids.indexOf(sid);
	var to = sids.indexOf(targetSid);
	if (from < 0 || to < 0 || from == to)
		return;
	sids.splice(from, 1);
	to = sids.indexOf(targetSid);
	sids.splice(to, 0, sid);
	policiesRenumber(sids);
}

function policiesNextPriority(m) {
	var max = 0;
	m.sections.forEach(function(p) {
		var v = parseInt(p.priority, 10);
		if (v > max)
			max = v;
	});
	return max + 10;
}

/* create a policy from the drawer draft (the full validation runs first -
 * invalid input is never staged, the #86 render contract stays reachable
 * only through hand-edited UCI) */
function policiesAddPolicy() {
	var d = state.policies.draft || {};
	var m = policiesModel();
	var label = (d.name || '').trim();
	if (label.length == 0) {
		state.policies.errors.editor = _('Enter a policy name.');
		renderPolicies();
		return;
	}
	var err = policiesValidateDraft(d, m);
	if (err != null) {
		state.policies.errors.editor = err;
		renderPolicies();
		return;
	}
	delete state.policies.errors.editor;
	var sid = policiesSlug(label);
	uci.add('wanguard-antidpi', 'policy', sid);
	uci.set('wanguard-antidpi', sid, 'name', label);
	uci.set('wanguard-antidpi', sid, 'priority', String(policiesNextPriority(m)));
	uci.set('wanguard-antidpi', sid, 'domainlist', d.domainlist);
	uci.set('wanguard-antidpi', sid, 'proto', d.proto.slice().sort().join(' '));
	uci.set('wanguard-antidpi', sid, 'action', d.action);
	if (d.action == 'strategy')
		uci.set('wanguard-antidpi', sid, 'profile', d.profile);
	if (typeof d.device_group == 'string' && d.device_group.length)
		uci.set('wanguard-antidpi', sid, 'device_group', d.device_group);
	uci.set('wanguard-antidpi', sid, 'enabled', (d.enabled === false) ? '0' : '1');
	state.policies.editor = null;
	state.policies.draft = null;
	policiesMarkDirty();
	renderPolicies();
}

function policiesDeletePolicy(sid) {
	if (state.policies.deleteArm != sid) {
		state.policies.deleteArm = sid;
		renderPolicies();
		return;
	}
	uci.remove('wanguard-antidpi', sid);
	state.policies.deleteArm = null;
	if (state.policies.menuOpen == sid)
		state.policies.menuOpen = null;
	if (state.policies.editor && state.policies.editor.sid == sid)
		state.policies.editor = null;
	policiesMarkDirty();
	renderPolicies();
}

/* ---------- policies drawer (#87) ---------- */

function policiesOpenEditor(sid) {
	state.policies.deleteArm = null;
	state.policies.menuOpen = null;
	if (sid == 'new')
		state.policies.draft = {
			name: '', device_group: '', domainlist: '',
			proto: [ 'tcp' ], action: 'bypass', profile: '', enabled: true
		};
	else
		delete state.policies.inputs[sid + '.priority'];
	state.policies.editor = { sid: sid, advanced: false };
	delete state.policies.errors.editor;
	renderPolicies();
}

function policiesCloseEditor() {
	state.policies.editor = null;
	state.policies.draft = null;
	delete state.policies.errors.editor;
	renderPolicies();
}

function policiesToggleAdvanced() {
	if (state.policies.editor)
		state.policies.editor.advanced = !state.policies.editor.advanced;
	renderPolicies();
}

/* ---------- policies apply ---------- */

/* the shared pipeline with the editor's one client-side guard: a staged
 * enabled policy with a broken ref/action/proto would die at render time
 * (the #86 loud fail) - block it here with a named explanation instead */
function policiesApply() {
	var m = policiesModel();
	var broken = null;
	m.sections.forEach(function(p) {
		if (!p.enabled || broken != null)
			return;
		if (POLICY_ACTIONS.indexOf(p.action) < 0)
			broken = _('Policy "%s": the action is not set.').format(p.name);
		else if (!p.domainlist || !m.lists.some(function(l) { return l.sid == p.domainlist; }))
			broken = _('Policy "%s": the domain list is missing.').format(p.name);
		else if (!p.proto.length)
			broken = _('Policy "%s": pick at least one protocol.').format(p.name);
		else if (p.action == 'strategy' &&
		    (!p.profile || !m.profiles.some(function(x) { return x.sid == p.profile; })))
			broken = _('Policy "%s": the strategy profile is missing.').format(p.name);
	});
	if (broken != null) {
		ui.addNotification(null, E('p', {}, broken), 'error');
		return;
	}
	reviewApply();
}

/* drop the client-side staged edits (committed truth untouched); the
 * shared pending-bar Discard covers the router-side deltas */
function policiesDiscardEdits() {
	state.policies.dirty = false;
	state.policies.origArgvKey = null;
	state.policies.deleteArm = null;
	state.policies.menuOpen = null;
	state.policies.editor = null;
	state.policies.draft = null;
	state.policies.dragSid = null;
	state.policies.errors = {};
	state.policies.inputs = {};
	state.policies.search = '';
	uci.unload('wanguard-antidpi');
	renderPolicies();
}

/* after the shared pipeline committed (or the router deltas were reverted),
 * the editor starts clean from the committed truth */
function policiesAfterConfigChange() {
	state.policies.dirty = false;
	state.policies.origArgvKey = null;
	state.policies.deleteArm = null;
	state.policies.menuOpen = null;
	state.policies.editor = null;
	state.policies.draft = null;
	state.policies.dragSid = null;
	state.policies.errors = {};
	state.policies.inputs = {};
	if (state.activeTab == 'policies')
		renderPolicies();
}

/* ---------- policies view (#87) ---------- */

/* the client-side table filter: name/id/action/refs/protocols against the
 * search box (case-insensitive substring) */
function policiesFilter(m) {
	var q = (state.policies.search || '').trim().toLowerCase();
	if (!q.length)
		return m.ordered;
	return m.ordered.filter(function(p) {
		return [ p.name, p.sid, p.action, p.domainlist, p.profile,
			p.proto.join(' ') ].join(' ').toLowerCase().indexOf(q) >= 0;
	});
}

function policiesSelectField(label, current, entries, onPick, allowEmpty, emptyLabel) {
	/* the drawer's select: validated staging happens in onPick; the value
	 * assignment keeps the rendered selection in sync across re-renders */
	var sel = E('select', {
		'change': function(ev) { onPick(ev.target.value); }
	});
	if (allowEmpty)
		sel.appendChild(E('option', { 'value': '' }, [ emptyLabel || _('—') ]));
	entries.forEach(function(e) {
		sel.appendChild(E('option', { 'value': e.sid }, [ e.label || e.name ]));
	});
	sel.value = current || '';
	return E('div', { 'class': 'wg-ad-addrow' }, [
		E('span', { 'class': 'wg-ad-kv-label' }, [ label ]),
		sel
	]);
}

function policiesStrategyCellText(p, m) {
	if (p.action == 'bypass')
		return _('pass unmodified');
	if (p.action == 'none')
		return _('—');
	if (p.action == 'strategy') {
		var prof = m.profiles.filter(function(x) { return x.sid == p.profile; })[0];
		return (prof != null) ? prof.name : _('missing profile');
	}
	return _('not set');
}

function policiesRow(m, p) {
	var menuOpen = (state.policies.menuOpen == p.sid);
	var armed = (state.policies.deleteArm == p.sid);
	var list = m.lists.filter(function(l) { return l.sid == p.domainlist; })[0];
	var wrap = E([]);
	var tr = E('tr', { 'class': 'wg-ad-polrow', 'draggable': 'true' });
	tr.addEventListener('dragstart', function() { state.policies.dragSid = p.sid; });
	tr.addEventListener('dragover', function(ev) {
		if (ev && ev.preventDefault)
			ev.preventDefault();
	});
	tr.addEventListener('drop', function() {
		if (state.policies.dragSid != null && state.policies.dragSid != p.sid)
			policiesDrop(state.policies.dragSid, p.sid);
		state.policies.dragSid = null;
	});
	tr.appendChild(E('td', {}, [
		E('span', { 'class': 'wg-ad-chip wg-ad-chip-muted' }, [ p.priority ])
	]));
	/* match: the policy name + the scoped list + the protocol badges (the
	 * block filters come from the policy proto - one filter source per
	 * block, #86) */
	var matchCell = E('td', {}, [
		E('strong', {}, [ p.name ]),
		' ',
		(list != null) ? list.label : _('missing list')
	]);
	p.proto.forEach(function(t) {
		matchCell.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-chip-muted' },
			[ t.toUpperCase() ]));
	});
	/* the device-group chip (#104): the block is filter-mark scoped to the
	 * group - visible straight from the table, not buried in the drawer */
	if (p.device_group)
		matchCell.appendChild(E('span', { 'class': 'wg-ad-chip wg-ad-chip-muted',
			title: _('Applies only to this source group forward traffic (--filter-mark)') },
			[ '@' + p.device_group ]));
	tr.appendChild(matchCell);
	tr.appendChild(E('td', {}, [ policiesStrategyCellText(p, m) ]));
	/* state: the honest enabled badge (staged flips show immediately) */
	tr.appendChild(E('td', {}, [ chipEl(p.enabled
		? { cls: 'wg-ad-chip-ok', label: _('Enabled') }
		: { cls: 'wg-ad-chip-muted', label: _('Disabled') }) ]));
	/* the «…» column: a per-row actions menu */
	tr.appendChild(E('td', {}, [
		E('button', {
			'class': 'btn cbi-button',
			'title': _('Row actions'),
			'click': ui.createHandlerFn(null, function() {
				state.policies.menuOpen = menuOpen ? null : p.sid;
				renderPolicies();
			})
		}, [ '⋯' ])
	]));
	wrap.appendChild(tr);
	if (menuOpen) {
		var menu = E('div', { 'class': 'wg-ad-rowmenu' });
		menu.appendChild(E('button', {
			'class': 'btn cbi-button',
			'title': _('Move up (drag fallback)'),
			'disabled': (m.ordered[0] && m.ordered[0].sid == p.sid) ? '' : null,
			'click': ui.createHandlerFn(null, function() { policiesReorder(p.sid, -1); })
		}, [ '↑ ' + _('Move up') ]));
		menu.appendChild(E('button', {
			'class': 'btn cbi-button',
			'title': _('Move down (drag fallback)'),
			'disabled': (m.ordered[m.ordered.length - 1] &&
				m.ordered[m.ordered.length - 1].sid == p.sid) ? '' : null,
			'click': ui.createHandlerFn(null, function() { policiesReorder(p.sid, 1); })
		}, [ '↓ ' + _('Move down') ]));
		menu.appendChild(E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() { policiesOpenEditor(p.sid); })
		}, [ _('Edit') ]));
		menu.appendChild(E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, function() {
				policiesSetEnabled(p.sid, !p.enabled);
			})
		}, [ p.enabled ? _('Disable') : _('Enable') ]));
		menu.appendChild(E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, function() { policiesDeletePolicy(p.sid); })
		}, [ armed ? _('Confirm delete?') : _('Delete') ]));
		wrap.appendChild(menu);
	}
	if (state.policies.errors[p.sid] != null) {
		wrap.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.policies.errors[p.sid] ]));
		delete state.policies.errors[p.sid];
	}
	return wrap;
}

function policiesEditorPanel(m) {
	var edv = state.policies.editor;
	var isNew = (edv.sid == 'new');
	var p = null;
	if (!isNew) {
		m.sections.forEach(function(s) {
			if (s.sid == edv.sid)
				p = s;
		});
		if (!p) /* the section vanished (deleted from another view) */
			return null;
	}
	var panel = E('div', { 'class': 'wg-ad-editor' }, [
		E('h3', {}, [ isNew ? _('New policy') : _('Edit policy: %s').format(p.name) ])
	]);

	/* name */
	var nameVal = isNew
		? function() { return state.policies.draft.name; }
		: function() { return state.policies.inputs[p.sid + '.name'] || p.name; };
	var nameInput = E('input', {
		'type': 'text',
		'placeholder': _('Policy name'),
		'input': function(ev) {
			if (isNew)
				state.policies.draft.name = ev.target.value;
			else {
				state.policies.inputs[p.sid + '.name'] = ev.target.value;
				policiesSetName(p.sid, ev.target.value);
			}
		}
	});
	nameInput.value = nameVal();
	panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [ nameInput ]));

	/* device group (issue #104, spike-95 phase D): a ref to a Sources-tab
	 * group - the block gains --filter-mark=<mark>/0x1F000000, so the edit
	 * drifts the engine argv = a restart (honestly badged). The select
	 * lists every section with its renderability; an unrenderable target
	 * never stages (the CLI mirror). */
	var dgVal = isNew
		? function() { return state.policies.draft.device_group; }
		: function() { return p.device_group; };
	var dgPick = isNew
		? function(v) { state.policies.draft.device_group = v; renderPolicies(); }
		: function(v) { policiesSetDeviceGroup(p.sid, v); };
	panel.appendChild(policiesSelectField(_('Device group (forward-source)'),
		dgVal(), m.sources, dgPick, true, _('No group (mihomo scope only)')));
	panel.appendChild(chipEl(dgVal()
		? { cls: 'wg-ad-chip-warn', label: _('Group targeted - apply restarts the engine'),
			title: _('The block gains --filter-mark: the policy applies only to that group forward traffic; mihomo DIRECT stays with the catch-all') }
		: { cls: 'wg-ad-chip-muted', label: _('No group - mihomo scope only'),
			title: _('The policy matches the mihomo DIRECT scope; pick a source group to target LAN-forward traffic') }));

	/* domain list select (the match scope) */
	var listPick = isNew
		? function(v) { state.policies.draft.domainlist = v; renderPolicies(); }
		: function(v) { policiesSetField(p.sid, 'domainlist', v); };
	panel.appendChild(policiesSelectField(_('Domain list'),
		isNew ? state.policies.draft.domainlist : p.domainlist,
		m.lists, listPick, true, _('Pick a list…')));

	/* protocol toggles */
	var protoRow = E('div', { 'class': 'wg-ad-formrow' }, [
		E('span', { 'class': 'wg-ad-hint' }, [ _('Protocols (block filters):') ])
	]);
	var protoCurrent = isNew ? state.policies.draft.proto : p.proto;
	POLICY_PROTOS.forEach(function(tok) {
		protoRow.appendChild(E('button', {
			'class': 'btn cbi-button' + ((protoCurrent.indexOf(tok) >= 0) ? ' wg-ad-modebtn-active' : ''),
			'click': ui.createHandlerFn(null, function() {
				if (isNew) {
					var a = state.policies.draft.proto;
					var i = a.indexOf(tok);
					if (i >= 0) {
						if (a.length == 1) {
							state.policies.errors.editor = _('At least one protocol is required.');
							renderPolicies();
							return;
						}
						a.splice(i, 1);
					}
					else
						a.push(tok);
					delete state.policies.errors.editor;
					renderPolicies();
				}
				else
					policiesToggleProto(p.sid, tok);
			})
		}, [ tok.toUpperCase() ]));
	});
	panel.appendChild(protoRow);

	/* action select */
	var actionPick = isNew
		? function(v) { state.policies.draft.action = v; renderPolicies(); }
		: function(v) { policiesSetField(p.sid, 'action', v); };
	panel.appendChild(policiesSelectField(_('Action'),
		isNew ? state.policies.draft.action : p.action,
		POLICY_ACTIONS.map(function(a) {
			return { sid: a, label: (a == 'strategy') ? _('strategy - desync with a profile')
				: (a == 'bypass') ? _('bypass - pass unmodified')
				: _('none - no block (fall through)') };
		}), actionPick, false));

	/* strategy profile select (visible for strategy actions only) */
	var actionCur = isNew ? state.policies.draft.action : p.action;
	if (actionCur == 'strategy') {
		var profPick = isNew
			? function(v) { state.policies.draft.profile = v; renderPolicies(); }
			: function(v) { policiesSetField(p.sid, 'profile', v); };
		var profCur = isNew ? state.policies.draft.profile : p.profile;
		panel.appendChild(policiesSelectField(_('Strategy profile'),
			profCur, m.profiles, profPick, true, _('Pick a profile…')));
		if (!profCur)
			panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [
				_('Strategy policies need a strategy profile.')
			]));
	}

	/* enable policy */
	var enabledCheck = E('input', { 'type': 'checkbox' });
	enabledCheck.checked = isNew ? state.policies.draft.enabled : p.enabled;
	enabledCheck.addEventListener('change', function(ev) {
		if (isNew)
			state.policies.draft.enabled = ev.target.checked;
		else
			policiesSetEnabled(p.sid, ev.target.checked);
	});
	panel.appendChild(E('div', { 'class': 'wg-ad-formrow' }, [
		E('label', { 'class': 'wg-ad-hint' }, [ enabledCheck, ' ' + _('Enable policy') ])
	]));

	/* advanced (collapse): the manual priority override - normal
	 * reordering happens through drag / the up-down fallback */
	panel.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, policiesToggleAdvanced)
		}, [ edv.advanced ? _('Hide advanced') : _('Advanced') ])
	]));
	if (edv.advanced && !isNew) {
		var prInput = E('input', {
			'type': 'text',
			'placeholder': _('Priority (lower = earlier)'),
			'input': function(ev) { state.policies.inputs[p.sid + '.priority'] = ev.target.value; }
		});
		prInput.value = state.policies.inputs[p.sid + '.priority'] || p.priority;
		panel.appendChild(E('div', { 'class': 'wg-ad-addrow' }, [
			prInput,
			E('button', {
				'class': 'btn cbi-button',
				'click': ui.createHandlerFn(null, function() {
					policiesSetPriority(p.sid, (state.policies.inputs[p.sid + '.priority'] != null)
						? state.policies.inputs[p.sid + '.priority'] : String(p.priority));
				})
			}, [ _('Set') ])
		]));
		panel.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('Manual priority override - normal reordering happens by dragging rows or with the row menu arrows.')
		]));
	}

	if (state.policies.errors.editor != null)
		panel.appendChild(E('div', { 'class': 'wg-ad-error' }, [ state.policies.errors.editor ]));

	/* footer actions */
	var footer = [];
	if (isNew) {
		footer.push(E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, policiesAddPolicy)
		}, [ _('Create policy') ]));
	}
	footer.push(E('button', {
		'class': 'btn cbi-button',
		'click': ui.createHandlerFn(null, policiesCloseEditor)
	}, [ isNew ? _('Cancel') : _('Close') ]));
	panel.appendChild(E('div', { 'class': 'wg-ad-actions' }, footer));
	return panel;
}

function buildPoliciesView() {
	var m = policiesModel();
	var frag = E([]);

	/* the standing scope notice (shared with the Overview tab) */
	frag.appendChild(scopeNotice());

	/* the processing table (concept: Priority / Match / Strategy / State /
	 * «…»): drag-priority with the up/down fallback in the row menu */
	var list = E('div', { 'class': 'wg-ad-panel' });
	var searchInput = E('input', {
		'type': 'text',
		'class': 'wg-ad-search',
		'placeholder': _('Search policies'),
		'input': function(ev) { state.policies.search = ev.target.value; },
		'change': function(ev) {
			state.policies.search = ev.target.value;
			renderPolicies();
		}
	});
	searchInput.value = state.policies.search || '';
	/* the whitelist binding rides the catch-all too (#125): in whitelist mode
	 * the green chip names both scopes - the rendered count alone would
	 * overstate the desync surface for hosts outside every list */
	var wlOn = (uci.get('wanguard-antidpi', 'whitelist', 'enabled') == '1');
	list.appendChild(E('div', { 'class': 'wg-ad-head' }, [
		E('h3', {}, [ _('Processing policies'), ' ',
			chipEl({ cls: 'wg-ad-chip-muted', label: '%d rendered'.format(m.rendered),
				title: _('Committed block count from the status document - first match wins, catch-all last') }),
			(m.rendered > 0) ? chipEl({ cls: 'wg-ad-chip-ok',
				label: wlOn ? _('Desync scoped by policies + the whitelist') : _('Desync scoped by policies'),
				title: wlOn
					? _('Policy blocks keep their own hostlists; the catch-all profile also carries the whitelist hostlist - hosts outside every list pass unmodified')
					: _('First match wins, catch-all last') }) : E([]) ]),
		E('div', { 'class': 'wg-ad-actions' }, [
			searchInput,
			E('button', {
				'class': 'btn cbi-button cbi-button-action',
				'click': ui.createHandlerFn(null, function() { policiesOpenEditor('new'); })
			}, [ _('Add policy') ])
		])
	]));
	var filtered = policiesFilter(m);
	var table = E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [
			E('th', {}, [ _('Priority') ]),
			E('th', {}, [ _('Match') ]),
			E('th', {}, [ _('Strategy') ]),
			E('th', {}, [ _('State') ]),
			E('th', {}, [ '⋯' ])
		])
	]);
	if (filtered.length == 0)
		table.appendChild(E('tr', {}, [
			E('td', { 'colspan': '5' }, [
				(m.sections.length == 0)
					? _('No policies configured - all eligible traffic follows the global strategy (the catch-all).')
					: _('No policies match the search.')
			])
		]));
	filtered.forEach(function(p) {
		table.appendChild(policiesRow(m, p));
	});
	list.appendChild(table);
	list.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('A device group targets the policy at one source group forward traffic (--filter-mark, the Sources tab); mihomo DIRECT traffic always stays with the catch-all.')
	]));
	list.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Order = priority (lower first); the first matching policy wins. Drag rows to reorder or use the row menu arrows. Order/action changes need an engine restart; domain list CONTENT edits apply via reload.')
	]));
	frag.appendChild(list);

	/* the drawer (New/Edit) */
	var panel = (state.policies.editor != null) ? policiesEditorPanel(m) : null;
	if (panel != null)
		frag.appendChild(panel);

	/* apply block: the honest badges (order/action/proto/ref/group/enabled
	 * edits drift the engine argv -> restart; the name is metadata;
	 * staged domain-list content edits from the Domain lists tab ride the
	 * same apply via reload) */
	var applyCard = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Apply') ])
	]);
	var argvChanged = (policiesArgvKey(m) != state.policies.origArgvKey);
	var anyDirty = state.policies.dirty || state.domains.dirty;
	if (state.policies.dirty) {
		if (argvChanged)
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
				label: _('Policy order or actions changed - apply restarts the engine'),
				title: _('Policy blocks ride in the engine argv: order/action/protocol/ref/group/enabled changes need a restart to take effect') }));
		else {
			applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
				label: _('Metadata only - the engine stays untouched'),
				title: _('Name-only edits do not appear in the engine argv') }));
			if (state.domains.dirty)
				applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
					label: _('Domain list edits apply via reload - live connections stay up'),
					title: _('SIGHUP re-reads the hostlist files without dropping the queue or connections') }));
		}
	}
	else if (state.domains.dirty) {
		applyCard.appendChild(chipEl({ cls: 'wg-ad-chip-ok',
			label: _('Domain list edits apply via reload - live connections stay up'),
			title: _('SIGHUP re-reads the hostlist files without dropping the queue or connections') }));
	}
	else {
		applyCard.appendChild(E('p', { 'class': 'wg-ad-hint wg-ad-clean' }, [ _('No unsaved edits.') ]));
	}
	applyCard.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, policiesApply),
			'disabled': (!anyDirty || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-negative',
			'click': ui.createHandlerFn(null, policiesDiscardEdits),
			'disabled': (!state.policies.dirty) ? '' : null
		}, [ _('Discard edits') ])
	]));
	frag.appendChild(applyCard);
	return frag;
}

/* the tab body renders once per switch (and after applies) - NOT per poll
 * tick: a rebuild would blow away in-progress edits (the #82 rule). The
 * LuCI uci client is read through a lazy load; a failure renders the
 * honest warn card. */
function renderPolicies() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', 'false');
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'policies' || !state.bodyNode)
			return;
		if (state.policies.origArgvKey == null)
			state.policies.origArgvKey = policiesArgvKey(policiesModel());
		state.policies.loaded = true;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(buildPoliciesView());
	}).catch(function(e) {
		if (state.activeTab != 'policies' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		state.bodyNode.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).').format((e && e.message) || 'error') ])
		]));
	});
}

/* ---------- tests & logs tab (#88) ---------- */

/* Observability of the engine: the queue counters with the per-tick delta
 * (the measurement window that backs the header's "Processing active"
 * chip), the domain check card (the #129 probe CLI with a 2 s report poll
 * while a job runs - #130), the full validation panel (the same Run checks
 * surface as the Overview - buildValidationCard is reused, the Strategy
 * effectiveness row is live from the status probe key, #130), the
 * engine.debug toggle (a staged UCI edit through the shared apply
 * pipeline - the flag rides the engine argv, so a flip is a restart;
 * nfqws2 accepts ONLY 0/1, the #70 fact) and the log viewer (an on-demand
 * `events --json` fetch - the filter and the tail bound run on the router,
 * the browser never pulls the raw ring). Per-tick only the counters card
 * is patched; the log snapshot, the debug editor and the check card's
 * inputs survive ticks. */

var LOG_FILTERS = [
	{ id: 'engine', label: 'Engine (nfqws2 + wanguard-antidpi)' },
	{ id: 'nfqws2', label: 'nfqws2 verdicts' },
	{ id: 'antidpi', label: 'wanguard-antidpi service' },
	{ id: 'mihomo', label: 'mihomo warnings' }
];
var LOG_TAIL = 50; /* the UI's tail request (the CLI clamps to [1, 200]) */

/* clipboard helper: navigator.clipboard is unavailable on the router's
 * http:// LuCI (no secure context) - the execCommand fallback keeps the
 * copy buttons alive (the luci-app-wanguard pattern); every failure path
 * degrades to a toast, never throws */
function copyText(text) {
	var done = function(okflag) {
		ui.addNotification(null, E('p', {},
			okflag ? _('Log copied to the clipboard') : _('Copy failed')),
			okflag ? 'info' : 'error');
	};
	try {
		if (typeof navigator != 'undefined' && navigator.clipboard &&
			typeof navigator.clipboard.writeText == 'function') {
			navigator.clipboard.writeText(text).then(function() { done(true); },
				function() { copyFallback(text, done); });
			return;
		}
	}
	catch (e) { /* fall through to the fallback */ }
	copyFallback(text, done);
}

function copyFallback(text, done) {
	var okflag = false;
	try {
		if (typeof document != 'undefined' && typeof document.createElement == 'function' &&
			document.body) {
			var ta = document.createElement('textarea');
			ta.value = text;
			ta.setAttribute('readonly', '');
			ta.style.position = 'fixed';
			ta.style.opacity = '0';
			document.body.appendChild(ta);
			ta.select();
			try { okflag = (document.execCommand('copy') === true); }
			catch (e) { okflag = false; }
			document.body.removeChild(ta);
		}
	}
	catch (e) { okflag = false; }
	done(okflag);
}

function counterVal(c, rule, field) {
	if (c == null || c[rule] == null || c[rule][field] == null)
		return null;
	return c[rule][field];
}

/* the counters card: the two queue-rule counters (TCP/UDP 443) with the
 * delta over the last tick window; first window renders muted deltas */
function testsCountersCard() {
	var st = state.status;
	var c = (st.nft && st.nft.counters) ? st.nft.counters : null;
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Queue counters'), ' ',
			((st.nft && st.nft.table_present) && c == null)
				? chipEl({ cls: 'wg-ad-chip-muted', label: _('no counters') }) : E([]) ])
	]);
	if (c == null) {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			(st.nft && st.nft.table_present)
				? _('The scope table reports no counter objects.')
				: _('The scope table is absent - it arrives with the service start (or `wanguard-antidpi nft-apply`).')
		]));
		return card;
	}
	var prev = state.prevCounters;
	var row = function(name, rule) {
		var p = counterVal(c, rule, 'packets');
		var b = counterVal(c, rule, 'bytes');
		var dP = null, dB = null;
		/* the delta needs a PREVIOUS-tick snapshot: the same object (the
		 * same status document, e.g. at tab open) means no window was
		 * measured yet - muted is the honest render */
		if (prev != null && prev !== c) {
			var op = counterVal(prev, rule, 'packets');
			var ob = counterVal(prev, rule, 'bytes');
			if (p != null && op != null)
				dP = p - op;
			if (b != null && ob != null)
				dB = b - ob;
		}
		return E('tr', {}, [
			E('td', {}, [ name ]),
			E('td', {}, [ (p != null) ? String(p) : '—' ]),
			E('td', {}, [ (dP != null) ? '+' + dP : '—' ]),
			E('td', {}, [ (b != null) ? String(b) : '—' ]),
			E('td', {}, [ (dB != null) ? '+' + dB : '—' ])
		]);
	};
	card.appendChild(E('table', { 'class': 'wg-ad-table' }, [
		E('tr', {}, [
			E('th', {}, [ _('Rule') ]),
			E('th', {}, [ _('Packets') ]),
			E('th', {}, [ _('Δ packets') ]),
			E('th', {}, [ _('Bytes') ]),
			E('th', {}, [ _('Δ bytes') ])
		]),
		row(_('TCP (443) queue'), 'tcp'),
		row(_('UDP (443) queue'), 'udp')
	]));
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Δ = between the last two polls - the same window the Processing chip reads.')
	]));
	return card;
}

/* the per-tick patch: rebuild ONLY the counters card - the log pre and the
 * debug editor keep their DOM (a rebuild would blow away the snapshot the
 * user is reading) */
function testsUpdateCounters() {
	if (state.activeTab != 'tests' || !state.bodyNode || !state.tests.countersHost)
		return;
	state.tests.countersHost.innerHTML = '';
	state.tests.countersHost.appendChild(testsCountersCard());
}

/* the on-demand log fetch: one `events --json` exec per Refresh click,
 * never in the poll tick */
function testsFetchLog() {
	if (state.tests.logBusy)
		return;
	state.tests.logBusy = true;
	state.tests.logError = null;
	renderTests();
	return callCli(CLI, [ 'events', '--json',
		'--filter=' + state.tests.logFilter, '--tail=' + LOG_TAIL
	]).then(function(res) {
		var doc = null;
		if (res && typeof res.stdout == 'string' && res.stdout.length) {
			try { doc = JSON.parse(res.stdout); } catch (e) {}
		}
		if (doc != null && doc.lines != null && doc.available != null) {
			state.tests.logLines = doc.lines;
			state.tests.logAvail = doc.available;
			state.tests.logError = null;
		}
		else {
			/* keep a previous snapshot visible; surface the failure */
			state.tests.logError = (res && typeof res.stderr == 'string' && res.stderr.length)
				? res.stderr.split('\n')[0].trim()
				: _('the output is not an events report');
		}
		state.tests.logBusy = false;
		renderTests();
	}).catch(function(e) {
		state.tests.logBusy = false;
		state.tests.logError = (e && e.message) || 'error';
		renderTests();
	});
}

function testsLogCard() {
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Syslog tail') ])
	]);
	if (state.tests.logError != null)
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The log fetch failed: %s').format(state.tests.logError) ])
		]));

	/* the filter select + Refresh (+ Copy when a snapshot exists) */
	var sel = E('select', {
		'change': function(ev) {
			state.tests.logFilter = ev.target.value;
			renderTests();
		}
	});
	LOG_FILTERS.forEach(function(f) {
		sel.appendChild(E('option', { 'value': f.id }, [ f.label ]));
	});
	sel.value = state.tests.logFilter;

	var actions = E('div', { 'class': 'wg-ad-actions' }, [
		E('span', { 'class': 'wg-ad-kv-label' }, [ _('Filter:') ]),
		sel,
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, testsFetchLog),
			'disabled': state.tests.logBusy ? '' : null
		}, [ state.tests.logBusy ? _('Fetching…') : _('Refresh') ])
	]);
	if (state.tests.logLines != null && state.tests.logLines.length)
		actions.appendChild(E('button', {
			'class': 'wg-ad-copy',
			'click': ui.createHandlerFn(null, function() {
				copyText(state.tests.logLines.join('\n'));
			})
		}, [ _('Copy') ]));
	card.appendChild(actions);
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('The filter and the %d-line bound run on the router; the browser never pulls the raw log.').format(LOG_TAIL)
	]));

	if (state.tests.logLines == null) {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Not fetched yet.') ]));
		return card;
	}
	if (!state.tests.logAvail) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('logread is unavailable on this system (no running syslogd).') ])
		]));
		return card;
	}
	if (!state.tests.logLines.length) {
		card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
			_('No matching lines in the syslog tail.')
		]));
		return card;
	}
	/* one text node - log lines are data, never HTML (the #80 discipline) */
	card.appendChild(E('pre', { 'class': 'wg-ad-log' },
		[ state.tests.logLines.join('\n') ]));
	return card;
}

function testsToggleDebug() {
	var cur = uci.get('wanguard-antidpi', 'engine', 'debug');
	if (cur == null)
		return;
	uci.set('wanguard-antidpi', 'engine', 'debug', (cur == '1') ? '0' : '1');
	renderTests();
}

/* the debug toggle card: a staged UCI edit through the shared pipeline.
 * The flip is honest about its cost (--debug rides the argv -> restart)
 * and about its nature: a diagnostic surface, not a resting state. */
function testsDebugCard(loadError) {
	var card = E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ _('Engine verbose logging') ])
	]);
	if (loadError != null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The configuration could not be read (%s).')
				.format((loadError && loadError.message) || 'error') ])
		]));
		return card;
	}
	var staged = uci.get('wanguard-antidpi', 'engine', 'debug');
	if (staged == null) {
		card.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The engine section is missing from the configuration - the toggle needs it.') ])
		]));
		return card;
	}
	var stagedOn = (staged == '1');
	if (stagedOn)
		card.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('Verbose logging is ON - turn it off when done'),
			title: _('nfqws2 logs every verdict: the syslog ring fills within minutes under load') }));
	else
		card.appendChild(chipEl({ cls: 'wg-ad-chip-muted',
			label: _('Verbose logging is off') }));
	if (state.tests.origDebug != null && staged != state.tests.origDebug)
		card.appendChild(chipEl({ cls: 'wg-ad-chip-warn',
			label: _('The debug flag rides the engine argv - apply restarts the engine'),
			title: _('nfqws2 --debug accepts only 0 or 1 (no levels); the restart re-reads the argv') }));
	card.appendChild(E('div', { 'class': 'wg-ad-actions' }, [
		E('button', {
			'class': 'btn cbi-button',
			'click': ui.createHandlerFn(null, testsToggleDebug)
		}, [ stagedOn ? _('Turn off verbose logging') : _('Turn on verbose logging') ]),
		E('button', {
			'class': 'btn cbi-button cbi-button-action',
			'click': ui.createHandlerFn(null, reviewApply),
			'disabled': (staged == state.tests.origDebug || state.applyBusy) ? '' : null
		}, [ _('Apply changes') ])
	]));
	card.appendChild(E('p', { 'class': 'wg-ad-hint' }, [
		_('Diagnostic surface, not a resting state: verbose logging fills the syslog ring quickly.')
	]));
	return card;
}

function buildTestsView(node, loadError) {
	/* the fix wizard drawer (#131): opened from the Strategy effectiveness
	 * row (the validation card on either tab). It lives HERE - this tab
	 * does not rebuild per poll tick, so the drawer inputs survive (the
	 * #82 rule); the probe poll patches its holder like the card's. */
	if (state.wizard.open) {
		wizardBaseline();
		var wizHost = E('div', { 'class': 'wg-ad-wizhost' }); /* #154: not a fragment */
		state.wizardHost = wizHost;
		wizHost.appendChild(wizardPanel(loadError));
		node.appendChild(wizHost);
	}
	else
		state.wizardHost = null;
	/* the counters holder - patched per tick (testsUpdateCounters) */
	/* #154: a real element - an E([]) fragment empties itself on insert, so
	 * every per-tick patch landed in a detached fragment (deltas stayed a dash) */
	var countersHost = E('div', { 'class': 'wg-ad-counters' });
	state.tests.countersHost = countersHost;
	countersHost.appendChild(testsCountersCard());
	node.appendChild(countersHost);
	/* the domain check card (#130): its holder is patched by the 2 s
	 * probe poll while a job runs (the log snapshot, the debug editor
	 * and the card's own inputs survive ticks via state) */
	var probeHost = E('div', { 'class': 'wg-ad-probehost' }); /* #154: not a fragment */
	state.tests.probeHost = probeHost;
	probeHost.appendChild(testsProbeCard(loadError));
	node.appendChild(probeHost);
	if (probeRunning()) {
		/* a job is in flight (started here or from the CLI): the fast
		 * poll resumes so the progress and the results stay live */
		probePollStart();
		probeTick(true);
	} else {
		probeSyncReport();
	}
	/* the validation panel: the Overview card reused verbatim (issue: a
	 * duplicate or a link - the duplicate keeps Run checks reachable from
	 * both tabs; the Strategy effectiveness row is live from the status
	 * probe key, #130) */
	node.appendChild(buildValidationCard());
	node.appendChild(testsDebugCard(loadError));
	node.appendChild(testsLogCard());
}

/* the tab body: uci.load covers the debug option only - a failure degrades
 * that card while the rest of the tab (counters/validation/log) stays
 * alive. The log snapshot and the debug editor survive poll ticks; only
 * the counters card is patched per tick. */
function renderTests() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.innerHTML = '';
	node.appendChild(E('p', { 'class': 'wg-ad-hint' }, [ _('Loading configuration…') ]));
	uci.load('wanguard-antidpi').then(function() {
		if (state.activeTab != 'tests' || !state.bodyNode)
			return;
		if (state.tests.origDebug == null)
			state.tests.origDebug = uci.get('wanguard-antidpi', 'engine', 'debug');
		state.bodyNode.innerHTML = '';
		buildTestsView(state.bodyNode);
	}).catch(function(e) {
		if (state.activeTab != 'tests' || !state.bodyNode)
			return;
		state.bodyNode.innerHTML = '';
		buildTestsView(state.bodyNode, e);
	});
}

/* after the shared pipeline committed (or the deltas were reverted), the
 * debug toggle restarts from the committed truth; the wizard drops its
 * staged-fix summary, the badge baseline AND the coverage precheck (the
 * committed configuration changed underneath it - a stale covered-flag
 * would point the triage the wrong way) */
function testsAfterConfigChange() {
	state.tests.origDebug = null;
	if (state.wizard != null) {
		state.wizard.staged = null;
		state.wizard.argvBefore = null;
		state.wizard.explain = null;
		state.wizard.explainFor = null;
	}
	state.tests.countersHost = null;
	state.tests.probeHost = null;
	state.wizardHost = null;
	if (state.activeTab == 'tests')
		renderTests();
}

/* ---------- tab frame (issue #80) ---------- */

function buildTabbar() {
	var bar = E('div', { 'class': 'wg-tabs' });
	TABS.forEach(function(id) {
		bar.appendChild(E('button', {
			'class': 'wg-tab' + (id == state.activeTab ? ' wg-tab-active' : ''),
			'data-tab': id,
			'click': function() { switchTab(id); }
		}, [ tabLabel(id) ]));
	});
	return bar;
}

function switchTab(id) {
	if (state.activeTab == id)
		return;
	state.activeTab = id;
	if (state.tabsNode) {
		state.tabsNode.querySelectorAll('.wg-tab').forEach(function(b) {
			b.classList[b.getAttribute('data-tab') == id ? 'add' : 'remove']('wg-tab-active');
		});
	}
	updateChips();   /* #160: the status headline is Overview-only */
	renderBody();
}

/* the tab body: the unavailable section (missing/pre-status CLI) or the
 * active tab's content. Overview rebuilds per tick (data-driven); the not
 * yet staged tabs stay placeholder panels. */
function renderBody() {
	var node = state.bodyNode;
	if (!node)
		return;
	node.setAttribute('data-unavail', String(!!state.unavailable));
	node.innerHTML = '';

	if (state.unavailable) {
		node.appendChild(E('div', { 'class': 'alert-message warning' }, [
			E('p', {}, [ _('The Anti-DPI status interface is unavailable: the installed wanguard-antidpi package is missing or predates the status command.') ]),
			E('p', {}, [ _('Update the package from the wanguard apk feed:') ]),
			E('p', {}, [ E('code', {}, [ 'apk update && apk upgrade wanguard-antidpi' ]) ])
		]));
		return;
	}

	if (state.activeTab == 'overview') {
		node.appendChild(renderOverview());
		return;
	}
	if (state.activeTab == 'profiles') {
		renderProfiles();
		return;
	}
	if (state.activeTab == 'policies') {
		renderPolicies();
		return;
	}
	if (state.activeTab == 'domains') {
		renderDomains();
		return;
	}
	if (state.activeTab == 'sources') {
		renderSources();
		return;
	}
	if (state.activeTab == 'tunnel') {
		renderTunnel();
		return;
	}
	if (state.activeTab == 'tests') {
		renderTests();
		return;
	}

	node.appendChild(E('div', { 'class': 'wg-ad-panel' }, [
		E('h3', {}, [ tabLabel(state.activeTab) ]),
		E('p', { 'class': 'wg-ad-hint' }, [ _('This section arrives in a later package update.') ])
	]));
}

/* poll tick: refetch the status document, refresh the chips, rebuild the
 * body on an availability flip, while the data-driven Overview is open, or
 * right after a config-change cycle (the after-config renders of the
 * editor tabs used the PRE-refresh status - one fresh rebuild is safe
 * there: the cycle already reset every editor). The Tests & Logs tab gets
 * the lighter touch: only its counters card is patched per tick. */
function update() {
	var wasUnavailable = (state.bodyNode != null &&
		state.bodyNode.getAttribute('data-unavail') == 'true');
	/* the Tests & Logs counters window is measured BEFORE updateChips
	 * advances the processing snapshot: the card's delta = the previous
	 * tick's counters vs the freshly fetched ones */
	testsUpdateCounters();
	updateChips();
	if (!state.bodyNode)
		return;
	var availChanged = ((!!state.unavailable) != wasUnavailable);
	var rebuild = availChanged || state.configChanged;
	state.configChanged = false;
	if (rebuild || state.activeTab == 'overview')
		renderBody();
}

/* The LuCI module loader requires every module factory to yield a CLASS
 * (Class.isSubclass check) and instantiates it: `require
 * wanguard-antidpi.core as ad` binds the INSTANCE - all logic lives in
 * closures above, so the instance is a stateless facade over `state`
 * (the luci-app-wanguard core pattern, reused for the #89 view tests). */
return L.Class.extend({
	__name__: 'LuCI.wanguard-antidpi.core',

	__init__() {},

	state: state,
	CLI: CLI,
	CSS: CSS,
	brandMark: brandMark,
	TABS: TABS,
	tabLabel: tabLabel,
	refresh: refresh,
	update: update,
	buildTabbar: buildTabbar,
	switchTab: switchTab,
	renderBody: renderBody,
	updateChips: updateChips,
	renderOverview: renderOverview,
	parseStrategy: parseStrategy,
	buildStrategyCard: buildStrategyCard,
	runChecks: runChecks,
	reviewApply: reviewApply,
	discardPending: discardPending,
	applyNotice: applyNotice,
	applySeverity: applySeverity,
	domainIsValid: domainIsValid,
	domainsModel: domainsModel,
	renderDomains: renderDomains,
	buildDomainsView: buildDomainsView,
	domainsAddDomain: domainsAddDomain,
	domainsSetMode: domainsSetMode,
	domainsAfterConfigChange: domainsAfterConfigChange,
	scopeActiveCount: scopeActiveCount,
	scopeNotice: scopeNotice,
	sourcesModel: sourcesModel,
	sourcesRenderedCount: sourcesRenderedCount,
	sourcesSlug: sourcesSlug,
	renderSources: renderSources,
	buildSourcesView: buildSourcesView,
	sourcesAddNetwork: sourcesAddNetwork,
	sourcesSetEnabled: sourcesSetEnabled,
	sourcesCreate: sourcesCreate,
	sourcesAfterConfigChange: sourcesAfterConfigChange,
	validAddrEntry: validAddrEntry,
	tunnelModel: tunnelModel,
	renderTunnel: renderTunnel,
	buildTunnelView: buildTunnelView,
	tunnelAddPin: tunnelAddPin,
	tunnelAddHost: tunnelAddHost,
	tunnelSetNum: tunnelSetNum,
	tunnelAfterConfigChange: tunnelAfterConfigChange,
	profilesModel: profilesModel,
	profilesStrategyKey: profilesStrategyKey,
	profilesPolicyUse: profilesPolicyUse,
	profilesProtoOfWords: profilesProtoOfWords,
	PROFILE_PRESETS: PROFILE_PRESETS,
	profilesLibraryFetch: profilesLibraryFetch,
	profilesLibraryEntry: profilesLibraryEntry,
	profilesOriginOf: profilesOriginOf,
	profilesNewFromHeader: profilesNewFromHeader,
	profilesToggleAdvanced: profilesToggleAdvanced,
	profilesLibrarySetFilter: profilesLibrarySetFilter,
	renderProfiles: renderProfiles,
	buildProfilesView: buildProfilesView,
	profilesOpenEditor: profilesOpenEditor,
	profilesCloseEditor: profilesCloseEditor,
	profilesApplyPreset: profilesApplyPreset,
	profilesAddProfile: profilesAddProfile,
	profilesSetEnabled: profilesSetEnabled,
	profilesSetColor: profilesSetColor,
	profilesSetWords: profilesSetWords,
	profilesMove: profilesMove,
	profilesAdoptLegacy: profilesAdoptLegacy,
	profilesAfterConfigChange: profilesAfterConfigChange,
	profilesExportDoc: profilesExportDoc,
	profilesExportDownload: profilesExportDownload,
	profilesImportDoc: profilesImportDoc,
	profilesImportText: profilesImportText,
	profilesXferCard: profilesXferCard,
	profilesCheckChip: profilesCheckChip,
	policiesModel: policiesModel,
	policiesArgvKey: policiesArgvKey,
	POLICY_ACTIONS: POLICY_ACTIONS,
	renderPolicies: renderPolicies,
	buildPoliciesView: buildPoliciesView,
	policiesOpenEditor: policiesOpenEditor,
	policiesCloseEditor: policiesCloseEditor,
	policiesAddPolicy: policiesAddPolicy,
	policiesSetEnabled: policiesSetEnabled,
	policiesSetField: policiesSetField,
	policiesToggleProto: policiesToggleProto,
	policiesReorder: policiesReorder,
	policiesDrop: policiesDrop,
	policiesApply: policiesApply,
	policiesValidateDraft: policiesValidateDraft,
	policiesAfterConfigChange: policiesAfterConfigChange,
	LOG_FILTERS: LOG_FILTERS,
	renderTests: renderTests,
	buildTestsView: buildTestsView,
	testsCountersCard: testsCountersCard,
	testsUpdateCounters: testsUpdateCounters,
	testsFetchLog: testsFetchLog,
	testsToggleDebug: testsToggleDebug,
	testsAfterConfigChange: testsAfterConfigChange,
	probeSurface: probeSurface,
	probeRunning: probeRunning,
	probeEffectiveness: probeEffectiveness,
	probePollStart: probePollStart,
	probePollStop: probePollStop,
	probeTick: probeTick,
	probeRenderProbeCard: probeRenderProbeCard,
	testsProbeCard: testsProbeCard,
	testsProbeStart: testsProbeStart,
	testsProbeCancel: testsProbeCancel,
	probeLastDomains: probeLastDomains,
	copyText: copyText
});
