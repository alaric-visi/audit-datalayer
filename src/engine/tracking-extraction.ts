import type { DataLayerEntry, EntryTiming, GtmSnippet, Issue, Method, TagId, TagPlatform, TrackingResult } from './types';
import { isPlainObject, LineIndex, resolveUrl, truncate } from './html-utils';
import { astToValue, type JsNode, loadAcorn, parseScript, propertyName, walk } from './js-literal';
import { plural } from './format';

/* ------------------------------------------------------------------ */
/* Tag IDs                                                             */
/* ------------------------------------------------------------------ */

const ID_PATTERNS: Array<{ platform: TagPlatform; re: RegExp; valid?: (id: string) => boolean }> = [
    { platform: 'Google Tag Manager', re: /\bGTM-[A-Z0-9]{4,10}\b/g },
    // Require a digit to avoid matching words like "G-SHOCKING".
    { platform: 'Google Analytics 4', re: /\bG-[A-Z0-9]{6,12}\b/g, valid: (id) => /\d/.test(id) },
    { platform: 'Google tag', re: /\bGT-[A-Z0-9]{6,12}\b/g, valid: (id) => /\d/.test(id) },
    { platform: 'Universal Analytics', re: /\bUA-\d{4,10}-\d{1,4}\b/g },
    { platform: 'Google Ads', re: /\bAW-\d{6,12}\b/g },
    { platform: 'Floodlight', re: /\bDC-\d{5,10}\b/g },
];

const PLACEHOLDER_ID = /X{4,}|^(GTM|G|GT)-(0+|1234567890?|ABC123|ABCDEF[A-Z0-9]?)$/;

/** Finds Google tag IDs in a chunk of code and records where they were seen. */
export function collectIds(text: string, foundIn: string, into: Map<string, TagId>): void {
    for (const { platform, re, valid } of ID_PATTERNS) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
            const id = m[0];
            if (PLACEHOLDER_ID.test(id) || (valid && !valid(id))) continue;
            const existing = into.get(id);
            if (existing) {
                if (!existing.foundIn.includes(foundIn)) existing.foundIn.push(foundIn);
            } else {
                into.set(id, { id, platform, foundIn: [foundIn] });
            }
        }
    }
}

/* ------------------------------------------------------------------ */
/* Scripts                                                             */
/* ------------------------------------------------------------------ */

const JS_TYPES = new Set([
    '',
    'text/javascript',
    'application/javascript',
    'module',
    'text/ecmascript',
    'application/ecmascript',
    'application/x-javascript',
    'text/jscript',
]);

interface InlineScript {
    text: string;
    line?: number;
    /** Offset of the script body in the HTML, for ordering checks. */
    offset?: number;
    kind: 'js' | 'consent-gated' | 'data';
}

function classifyScript(el: HTMLScriptElement): InlineScript['kind'] | 'ld+json' {
    const type = (el.getAttribute('type') ?? '').split(';')[0].trim().toLowerCase();
    if (type === 'application/ld+json') return 'ld+json';
    if (JS_TYPES.has(type)) return 'js';
    // Consent platforms (Cookiebot, OneTrust, ...) neutralise scripts until opt-in by setting type="text/plain".
    if (type === 'text/plain') return 'consent-gated';
    return 'data';
}

/* ------------------------------------------------------------------ */
/* GTM snippets                                                        */
/* ------------------------------------------------------------------ */

// The arguments Google's snippet ends with. Minifiers drop or reorder the window/document arguments before them.
const SNIPPET_CALL = /['"`]script['"`]\s*,\s*['"`]([\w$]+)['"`]\s*,\s*['"`](GTM-[A-Z0-9]+)['"`]/g;
const CONTAINER_ID = /\bGTM-[A-Z0-9]{4,10}\b/g;

/** Container installs in an inline script: Google's snippet, or a rewritten one that still starts GTM. */
function findInstalls(text: string): Array<{ containerId: string; dataLayerName: string }> {
    const calls = [...text.matchAll(SNIPPET_CALL)].map((m) => ({ dataLayerName: m[1], containerId: m[2] }));
    if (calls.length || !/gtm\.start/.test(text)) return calls;
    // Rewritten snippets have the values inlined, so the ID is a literal in the script that pushes gtm.start.
    const dataLayerName = /[?&]l=([\w$]+)/.exec(text)?.[1] ?? 'dataLayer';
    return [...new Set(text.match(CONTAINER_ID) ?? [])].filter((id) => !PLACEHOLDER_ID.test(id)).map((containerId) => ({ containerId, dataLayerName }));
}
const GTM_LOADER_HOST = /(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\/[^'"\s]*?gtm[^'"\s]*?\?id=/i;
// Custom loaders (e.g. server-side tagging providers) rename gtm.js, so fall back to any URL ending in ?id=
const ANY_LOADER_HOST = /(?:https?:)?\/\/([a-z0-9.-]+\.[a-z]{2,})(?::\d+)?\/[^'"\s]*?\?id=/i;
const DEFAULT_GTM_HOST = 'www.googletagmanager.com';

function environmentParams(text: string): string {
    const auth = /gtm_auth=([\w-]+)/.exec(text)?.[1];
    const preview = /gtm_preview=(env-\d+)/.exec(text)?.[1];
    return auth && preview ? `&gtm_auth=${auth}&gtm_preview=${preview}&gtm_cookies_win=x` : '';
}

function snippetFromUrl(src: string, source: string): GtmSnippet | undefined {
    try {
        const url = new URL(src);
        const id = url.searchParams.get('id');
        if (!id || !/^GTM-[A-Z0-9]+$/.test(id)) return undefined;
        return {
            containerId: id,
            dataLayerName: url.searchParams.get('l') ?? 'dataLayer',
            host: url.hostname,
            firstParty: !url.hostname.endsWith('googletagmanager.com'),
            extraParams: environmentParams(url.search),
            source,
        };
    } catch {
        return undefined;
    }
}

/* ------------------------------------------------------------------ */
/* dataLayer / gtag calls                                              */
/* ------------------------------------------------------------------ */

const GLOBAL_OBJECTS = new Set(['window', 'self', 'globalThis', 'top', 'parent']);

function isDataLayerRef(node: JsNode, names: Set<string>): boolean {
    switch (node.type) {
        case 'Identifier':
            return names.has(node.name as string);
        case 'MemberExpression': {
            const object = node.object as JsNode;
            const name = propertyName(node);
            return object.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name as string) && !!name && names.has(name);
        }
        // (window.dataLayer = window.dataLayer || []).push(...)
        case 'AssignmentExpression':
            return isDataLayerRef(node.left as JsNode, names);
        // (window.dataLayer || []).push(...)
        case 'LogicalExpression':
            return isDataLayerRef(node.left as JsNode, names);
        default:
            return false;
    }
}

function isGtagCallee(node: JsNode): boolean {
    if (node.type === 'Identifier') return node.name === 'gtag';
    if (node.type === 'MemberExpression') {
        const object = node.object as JsNode;
        return object.type === 'Identifier' && GLOBAL_OBJECTS.has(object.name as string) && propertyName(node) === 'gtag';
    }
    return false;
}

function formatArg(value: unknown): string {
    return typeof value === 'string' ? `'${truncate(value, 40)}'` : isPlainObject(value) ? '{…}' : truncate(JSON.stringify(value) ?? 'undefined', 40);
}

interface AnalyseContext {
    names: Set<string>;
    entries: DataLayerEntry[];
    gtagShim: { found: boolean };
}

function analyseCode(program: JsNode, code: string, ctx: AnalyseContext, meta: { source: string; baseLine?: number; timing: EntryTiming }): void {
    const lineOf = (node: JsNode) => (meta.baseLine !== undefined && node.loc ? meta.baseLine + node.loc.start.line - 1 : undefined);
    const timingOf = (deferred: boolean): EntryTiming => (meta.timing === 'load' && deferred ? 'deferred' : meta.timing);

    walk(program, (node, deferred) => {
        if (node.type === 'CallExpression') {
            const callee = node.callee as JsNode;
            const args = node.arguments as JsNode[];

            if (callee.type === 'MemberExpression' && propertyName(callee) === 'push' && isDataLayerRef(callee.object as JsNode, ctx.names)) {
                for (const arg of args) {
                    // function gtag(){dataLayer.push(arguments);} is the gtag.js shim, not an event.
                    if (arg.type === 'Identifier' && arg.name === 'arguments') {
                        ctx.gtagShim.found = true;
                        continue;
                    }
                    const { value, dynamic } = astToValue(arg, code);
                    const event = isPlainObject(value) && typeof value.event === 'string' ? value.event : undefined;
                    ctx.entries.push({
                        kind: 'push',
                        label: `${truncate(code.slice((callee.object as JsNode).start, (callee.object as JsNode).end), 40)}.push`,
                        event,
                        data: value,
                        dynamic,
                        timing: timingOf(deferred),
                        source: meta.source,
                        line: lineOf(node),
                    });
                }
                return;
            }

            if (isGtagCallee(callee) && args.length > 0) {
                const values = args.map((a) => astToValue(a, code));
                const data = values.map((v) => v.value);
                const command = typeof data[0] === 'string' ? data[0] : undefined;
                const shownArgs = data.slice(0, command === 'event' || command === 'config' || command === 'consent' ? 2 : 1);
                ctx.entries.push({
                    kind: 'gtag',
                    label: `gtag(${shownArgs.map(formatArg).join(', ')})`,
                    event: command === 'event' && typeof data[1] === 'string' ? data[1] : undefined,
                    data,
                    dynamic: values.some((v) => v.dynamic),
                    timing: timingOf(deferred),
                    source: meta.source,
                    line: lineOf(node),
                });
            }
            return;
        }

        // dataLayer = [{...}]  /  window.dataLayer = [{...}]  /  var dataLayer = [{...}]
        let target: JsNode | undefined;
        let init: JsNode | undefined;
        if (node.type === 'AssignmentExpression' && node.operator === '=') {
            target = node.left as JsNode;
            init = node.right as JsNode;
        } else if (node.type === 'VariableDeclarator' && node.init) {
            target = node.id as JsNode;
            init = node.init as JsNode;
        }
        if (target && init?.type === 'ArrayExpression' && isDataLayerRef(target, ctx.names)) {
            for (const el of init.elements as (JsNode | null)[]) {
                if (!el || el.type === 'SpreadElement') continue;
                const { value, dynamic } = astToValue(el, code);
                ctx.entries.push({
                    kind: 'initial',
                    label: `${truncate(code.slice(target.start, target.end), 40)} = [...]`,
                    event: isPlainObject(value) && typeof value.event === 'string' ? value.event : undefined,
                    data: value,
                    dynamic,
                    timing: timingOf(deferred),
                    source: meta.source,
                    line: lineOf(el),
                });
            }
        }
    });
}

/* ------------------------------------------------------------------ */
/* Main entry                                                          */
/* ------------------------------------------------------------------ */

const MAX_SCRIPT_CHARS = 1_500_000;

/** Static analysis of tracking code in the page source. Never executes anything. */
export async function extractTracking(doc: Document, pageBaseUrl: string, lines: LineIndex): Promise<TrackingResult> {
    const issues: Issue[] = [];
    const ids = new Map<string, TagId>();
    const snippets: GtmSnippet[] = [];
    const snippetCounts = new Map<string, number>();

    /* 1. Inventory scripts and locate them in the source */
    lines.reset();
    const inline: InlineScript[] = [];
    for (const el of Array.from(doc.querySelectorAll('script'))) {
        const kind = classifyScript(el);
        const src = el.getAttribute('src');
        if (src) {
            const absolute = resolveUrl(src, pageBaseUrl);
            collectIds(absolute, 'script src', ids);
            if (/\/gtm\.js\?/.test(absolute)) {
                const snippet = snippetFromUrl(absolute, 'script tag');
                if (snippet) snippets.push(snippet);
            }
            continue;
        }
        const text = el.textContent ?? '';
        const offset = lines.locate(text);
        if (kind === 'ld+json') continue;
        if (!text.trim()) continue;
        inline.push({ text, offset, line: offset === undefined ? undefined : lines.lineAt(offset), kind });
    }

    for (const script of inline) {
        const where = script.line ? `${script.kind === 'data' ? 'JSON/data script' : 'inline script'} (line ${script.line})` : 'inline script';
        collectIds(script.text, where, ids);

        if (script.kind === 'data') continue;
        for (const { containerId, dataLayerName } of findInstalls(script.text)) {
            const host = GTM_LOADER_HOST.exec(script.text)?.[1] ?? ANY_LOADER_HOST.exec(script.text)?.[1] ?? DEFAULT_GTM_HOST;
            snippets.push({
                containerId,
                dataLayerName,
                host,
                firstParty: !host.endsWith('googletagmanager.com'),
                extraParams: environmentParams(script.text),
                source: script.kind === 'consent-gated' ? 'GTM snippet (blocked until consent)' : 'GTM snippet',
                line: script.line,
            });
            snippetCounts.set(containerId, (snippetCounts.get(containerId) ?? 0) + 1);
        }
    }

    for (const el of Array.from(doc.querySelectorAll('iframe[src], img[src], link[href]'))) {
        const value = resolveUrl(el.getAttribute('src') ?? el.getAttribute('href') ?? '', pageBaseUrl);
        const tag = el.tagName.toLowerCase();
        collectIds(value, tag === 'iframe' ? 'noscript iframe' : `<${tag}>`, ids);
        if (tag === 'iframe' && /googletagmanager\.com\/ns\.html/.test(value)) {
            const snippet = snippetFromUrl(value.replace('/ns.html', '/gtm.js'), 'noscript iframe');
            if (snippet && !snippets.some((s) => s.containerId === snippet.containerId)) snippets.push(snippet);
        }
    }

    /* 2. Parse inline JavaScript for dataLayer.push / gtag / dataLayer = [...] */
    const names = new Set(['dataLayer', ...snippets.map((s) => s.dataLayerName)]);
    const entries: DataLayerEntry[] = [];
    const ctx: AnalyseContext = { names, entries, gtagShim: { found: false } };
    const mentions = (text: string) => text.includes('gtag') || [...names].some((n) => text.includes(n));

    const candidates = inline.filter((s) => s.kind !== 'data' && mentions(s.text));
    const handlerElements = Array.from(doc.querySelectorAll('*')).filter((el) =>
        Array.from(el.attributes).some((a) => a.name.startsWith('on') && mentions(a.value)),
    );

    if (candidates.length || handlerElements.length) {
        const acorn = await loadAcorn();

        for (const script of candidates) {
            const source = 'inline script';
            const location = script.line ? `inline script, line ${script.line}` : source;
            if (script.text.length > MAX_SCRIPT_CHARS) {
                issues.push({
                    ruleId: 'tracking/script-skipped',
                    severity: 'info',
                    area: 'tracking',
                    message: 'Skipped a very large inline script.',
                    location,
                });
                continue;
            }
            const program = parseScript(acorn, script.text);
            if (!program) {
                issues.push({
                    ruleId: 'tracking/script-unparsable',
                    severity: 'info',
                    area: 'tracking',
                    message: "Couldn't parse an inline script that mentions the dataLayer, so any calls in it are missing from the results.",
                    location,
                    snippet: truncate(script.text, 120),
                });
                continue;
            }
            analyseCode(program, script.text, ctx, {
                source: script.kind === 'consent-gated' ? `${source} (blocked until consent)` : source,
                baseLine: script.line,
                timing: script.kind === 'consent-gated' ? 'consent-gated' : 'load',
            });
        }

        for (const el of handlerElements) {
            for (const attr of Array.from(el.attributes)) {
                if (!attr.name.startsWith('on') || !mentions(attr.value)) continue;
                const program = parseScript(acorn, attr.value);
                if (!program) continue;
                analyseCode(program, attr.value, ctx, {
                    source: `${attr.name} on <${el.tagName.toLowerCase()}>`,
                    timing: 'deferred',
                });
            }
        }
    }

    /* 3. Checks */
    for (const [id, count] of snippetCounts) {
        if (count > 1) {
            issues.push({
                ruleId: 'gtm/installed-twice',
                severity: 'warning',
                area: 'tracking',
                message: `${id} is installed ${count} times. Duplicate containers usually double-count events.`,
            });
        }
    }

    const configCalls = entries.filter((e) => e.kind === 'gtag' && Array.isArray(e.data) && e.data[0] === 'config');
    const configCounts = new Map<string, number>();
    for (const call of configCalls) {
        const target = (call.data as unknown[])[1];
        if (typeof target === 'string') configCounts.set(target, (configCounts.get(target) ?? 0) + 1);
    }
    for (const [id, count] of configCounts) {
        if (count > 1) {
            issues.push({
                ruleId: 'ga4/config-repeated',
                severity: 'warning',
                area: 'tracking',
                message: `gtag('config', '${id}') runs ${count} times, which usually sends duplicate page views.`,
            });
        }
    }

    for (const tag of ids.values()) {
        if (tag.platform === 'Universal Analytics') {
            issues.push({
                ruleId: 'tracking/universal-analytics',
                severity: 'warning',
                area: 'tracking',
                message: `${tag.id} is a Universal Analytics property. UA stopped processing data in July 2023 (July 2024 for UA 360), so this code does nothing and can be removed.`,
                location: tag.foundIn.join(', '),
            });
        }
    }

    issues.push(...consentChecks(entries, snippets));

    /* 4. Summary pills */
    const pushes = entries.filter((e) => e.kind !== 'gtag');
    const gtagCalls = entries.filter((e) => e.kind === 'gtag');
    const consentDefaults = gtagCalls.filter((e) => Array.isArray(e.data) && e.data[0] === 'consent' && e.data[1] === 'default');
    const hasV2 = consentDefaults.some((e) => {
        const params = (e.data as unknown[])[2];
        return isPlainObject(params) && 'ad_user_data' in params && 'ad_personalization' in params;
    });

    const methods: Method[] = [
        {
            name: 'GTM snippet',
            found: snippets.length > 0,
            details: snippets.length ? [...new Set(snippets.map((s) => s.containerId))].join(', ') : undefined,
        },
        {
            name: 'dataLayer pushes',
            found: pushes.length > 0,
            details: pushes.length ? `${pushes.length} in source${countDynamic(pushes)}` : undefined,
        },
        {
            name: 'gtag() calls',
            found: gtagCalls.length > 0,
            details: gtagCalls.length ? plural(gtagCalls.length, 'call') : undefined,
        },
        {
            name: 'Consent Mode',
            found: consentDefaults.length > 0,
            details: consentDefaults.length ? (hasV2 ? 'v2 defaults' : 'v1 defaults only') : undefined,
        },
    ];

    if (ctx.gtagShim.found && gtagCalls.length === 0) {
        issues.push({
            ruleId: 'tracking/gtag-unused',
            severity: 'info',
            area: 'tracking',
            message: 'The gtag() helper is defined but never called in the page source.',
        });
    }

    return {
        ids: [...ids.values()],
        snippets,
        entries,
        containers: [],
        dataLayerNames: [...names],
        methods,
        issues,
    };
}

function countDynamic(entries: DataLayerEntry[]): string {
    const n = entries.filter((e) => e.dynamic).length;
    return n ? `, ${n} with runtime values` : '';
}

function consentChecks(entries: DataLayerEntry[], snippets: GtmSnippet[]): Issue[] {
    const issues: Issue[] = [];
    const gtag = entries.filter((e) => e.kind === 'gtag' && Array.isArray(e.data));
    const defaults = gtag.filter((e) => (e.data as unknown[])[0] === 'consent' && (e.data as unknown[])[1] === 'default');
    const hasTags = snippets.length > 0 || gtag.some((e) => (e.data as unknown[])[0] === 'config');

    if (defaults.length === 0) {
        if (hasTags) {
            issues.push({
                ruleId: 'consent/no-default',
                severity: 'info',
                area: 'tracking',
                message:
                    "No Consent Mode default in the page source. It may be set by a consent platform's script or a GTM template, which this scan can't see.",
            });
        }
        return issues;
    }

    const keys = new Set<string>();
    for (const d of defaults) {
        const params = (d.data as unknown[])[2];
        if (isPlainObject(params)) Object.keys(params).forEach((k) => keys.add(k));
    }
    const location = defaults[0].line ? `line ${defaults[0].line}` : defaults[0].source;
    const missingV1 = ['ad_storage', 'analytics_storage'].filter((k) => !keys.has(k));
    const missingV2 = ['ad_user_data', 'ad_personalization'].filter((k) => !keys.has(k));
    if (missingV2.length) {
        issues.push({
            ruleId: 'consent/missing-v2',
            severity: 'warning',
            area: 'tracking',
            message: `Consent Mode default doesn't set ${missingV2.join(' or ')}. Google Ads needs these v2 signals for audience and conversion features with EEA and UK visitors.`,
            location,
        });
    }
    if (missingV1.length) {
        issues.push({
            ruleId: 'consent/missing-v1',
            severity: 'warning',
            area: 'tracking',
            message: `Consent Mode default doesn't set ${missingV1.join(' or ')}, so Google tags get no explicit default for ${missingV1.length === 1 ? 'it' : 'them'}.`,
            location,
        });
    }

    // Defaults must be set before any tag loads, or the first hits go out without consent state.
    const firstDefault = Math.min(...defaults.map((d) => d.line ?? Infinity));
    const firstConfig = gtag
        .filter((e) => (e.data as unknown[])[0] === 'config' && e.timing === 'load')
        .reduce((min, e) => Math.min(min, e.line ?? Infinity), Infinity);
    const firstSnippet = snippets.filter((s) => s.source === 'GTM snippet').reduce((min, s) => Math.min(min, s.line ?? Infinity), Infinity);
    const firstTag = Math.min(firstConfig, firstSnippet);
    if (Number.isFinite(firstDefault) && Number.isFinite(firstTag) && firstDefault > firstTag) {
        issues.push({
            ruleId: 'consent/default-too-late',
            severity: 'warning',
            area: 'tracking',
            message: `Consent Mode default is set on line ${firstDefault}, after ${
                firstSnippet <= firstConfig ? 'the GTM snippet' : "gtag('config')"
            } on line ${firstTag}. Set defaults before any tag loads.`,
        });
    }
    return issues;
}
