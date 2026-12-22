/**
 * Decodes a published GTM container (gtm.js) without running it.
 *
 * gtm.js embeds the container config as a JSON-like object:
 *   var data = { "resource": { "version": "12", "macros": [...], "tags": [...],
 *                              "predicates": [...], "rules": [[["if",0],["add",3]], ...] }, ... }
 * Macros are variables, predicates are trigger conditions, and rules link predicates to tags.
 * The format is undocumented and Google can change it, so every step here is defensive.
 */
import type { GtmContainerSummary, GtmTagSummary, TagId } from './types';
import { isPlainObject, truncate } from './html-utils';
import { astToValue, type JsNode, parseExpression } from './js-literal';
import { collectIds } from './tracking-extraction';
import { vendorsInCode } from '../shared/vendors';

type Acorn = typeof import('acorn');
type Obj = Record<string, unknown>;

const TAG_TYPES: Record<string, string> = {
    __googtag: 'Google tag',
    __gaawc: 'GA4 Configuration (legacy)',
    __gaawe: 'GA4 Event',
    __ua: 'Universal Analytics (retired)',
    __awct: 'Google Ads Conversion',
    __sp: 'Google Ads Remarketing',
    __gclidw: 'Conversion Linker',
    __flc: 'Floodlight Counter',
    __fls: 'Floodlight Sales',
    __html: 'Custom HTML',
    __img: 'Custom Image',
    __bzi: 'LinkedIn Insight',
    __baut: 'Microsoft Advertising UET',
    __hjtc: 'Hotjar',
};

/** Auto-event listener "tags" that GTM adds for trigger types. Reported as trigger types, not tags. */
const LISTENERS: Record<string, string> = {
    __lcl: 'Link clicks',
    __cl: 'All element clicks',
    __fsl: 'Form submissions',
    __hl: 'History changes',
    __sdl: 'Scroll depth',
    __ytl: 'YouTube video',
    __evl: 'Element visibility',
    __tl: 'Timer',
    __jel: 'JavaScript errors',
    __tg: 'Trigger groups',
};

const BUILT_IN_EVENTS: Record<string, string> = {
    'gtm.js': 'Page view (container loaded)',
    'gtm.dom': 'DOM ready',
    'gtm.load': 'Window loaded',
    'gtm.init': 'Initialization',
    'gtm.init_consent': 'Consent initialization',
    'gtm.click': 'Click',
    'gtm.linkClick': 'Link click',
    'gtm.formSubmit': 'Form submission',
    'gtm.historyChange': 'History change',
    'gtm.historyChange-v2': 'History change',
    'gtm.scrollDepth': 'Scroll depth',
    'gtm.video': 'YouTube video',
    'gtm.elementVisibility': 'Element visibility',
    'gtm.timer': 'Timer',
    'gtm.triggerGroup': 'Trigger group',
    'gtag.config': 'Google tag config',
};

const OPERATORS: Record<string, [string, string]> = {
    _eq: ['equals', 'does not equal'],
    _re: ['matches regex', 'does not match regex'],
    _sw: ['starts with', 'does not start with'],
    _ew: ['ends with', 'does not end with'],
    _cn: ['contains', 'does not contain'],
    _css: ['matches CSS selector', 'does not match CSS selector'],
    _lt: ['<', '≥'],
    _le: ['≤', '>'],
    _gt: ['>', '≤'],
    _ge: ['≥', '<'],
    _lc: ['is in list', 'is not in list'],
};

/** Finds the `"resource": { ... }` object in gtm.js and returns its source text. */
export function extractResourceText(js: string): string | undefined {
    const keyIndex = js.search(/["']resource["']\s*:\s*\{/);
    if (keyIndex === -1) return undefined;
    const start = js.indexOf('{', keyIndex);
    let depth = 0;
    let quote: string | null = null;
    let escaped = false;
    for (let i = start; i < js.length; i++) {
        const ch = js[i];
        if (quote) {
            if (escaped) escaped = false;
            else if (ch === '\\') escaped = true;
            else if (ch === quote) quote = null;
            continue;
        }
        if (ch === '"' || ch === "'") quote = ch;
        else if (ch === '{') depth++;
        else if (ch === '}' && --depth === 0) return js.slice(start, i + 1);
    }
    return undefined;
}

function parseResource(text: string, acorn: Acorn): Obj | undefined {
    try {
        const value = JSON.parse(text);
        return isPlainObject(value) ? value : undefined;
    } catch {
        const node = parseExpression(acorn, text);
        if (!node) return undefined;
        const { value } = astToValue(node as JsNode, text);
        return isPlainObject(value) ? value : undefined;
    }
}

const asArray = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);

export function emptyContainer(containerId: string, error?: string): GtmContainerSummary {
    return {
        containerId,
        fetched: false,
        tags: [],
        customEvents: [],
        ga4Events: [],
        triggerTypes: [],
        vendors: [],
        variableCount: 0,
        injectsJsonLd: false,
        error,
    };
}

export function decodeGtmContainer(js: string, containerId: string, acorn: Acorn, ids: Map<string, TagId>): GtmContainerSummary {
    const resourceText = extractResourceText(js);
    const resource = resourceText ? parseResource(resourceText, acorn) : undefined;
    if (!resource) {
        return {
            ...emptyContainer(containerId, "Couldn't find the container config in gtm.js. Google may have changed the format."),
            fetched: true,
        };
    }

    collectIds(resourceText!, `GTM container ${containerId}`, ids);

    const macros = asArray(resource.macros);
    const tags = asArray(resource.tags);
    const predicates = asArray(resource.predicates);
    const rules = asArray(resource.rules);
    const eventMacros = new Set(macros.flatMap((m, i) => (isPlainObject(m) && m.function === '__e' ? [i] : [])));

    /* Values and variables */

    const macroIndex = (v: unknown): number | undefined => (Array.isArray(v) && v[0] === 'macro' && typeof v[1] === 'number' ? v[1] : undefined);

    const macroLabel = (i: number): string => {
        const m = macros[i];
        if (!isPlainObject(m)) return `{{variable ${i}}}`;
        const fn = String(m.function);
        const name = (key: string) => String(resolve(m[key]) ?? '');
        switch (fn) {
            case '__e':
                return '{{Event}}';
            case '__v':
                return `{{dataLayer: ${name('vtp_name')}}}`;
            case '__u':
                return `{{Page ${name('vtp_component').toLowerCase() || 'URL'}}}`;
            case '__k':
                return `{{Cookie: ${name('vtp_name')}}}`;
            case '__j':
                return `{{JS variable: ${name('vtp_name')}}}`;
            case '__jsm':
                return '{{Custom JavaScript}}';
            case '__aev':
                return `{{Click/element ${name('vtp_varType').toLowerCase()}}}`;
            case '__f':
                return '{{Referrer}}';
            case '__smm':
                return '{{Lookup table}}';
            case '__remm':
                return '{{Regex table}}';
            case '__c':
                return JSON.stringify(m.vtp_value);
            default:
                return `{{${fn.replace(/^__/, '')}}}`;
        }
    };

    function resolve(v: unknown, depth = 0): unknown {
        if (depth > 6 || !Array.isArray(v)) return v;
        const [kind, ...rest] = v;
        switch (kind) {
            case 'macro': {
                const i = macroIndex(v);
                if (i === undefined) return '{{?}}';
                const m = macros[i];
                return isPlainObject(m) && m.function === '__c' ? resolve(m.vtp_value, depth + 1) : macroLabel(i);
            }
            case 'template':
                return rest.map((p) => (typeof p === 'string' ? p : String(resolve(p, depth + 1)))).join('');
            case 'escape':
                return resolve(rest[0], depth + 1);
            case 'list':
                return rest.map((p) => resolve(p, depth + 1));
            case 'map': {
                const out: Obj = {};
                for (let i = 0; i + 1 < rest.length; i += 2) out[String(rest[i])] = resolve(rest[i + 1], depth + 1);
                return out;
            }
            default:
                return v;
        }
    }

    const str = (v: unknown): string => {
        const r = resolve(v);
        return r === undefined || r === null ? '' : typeof r === 'string' ? r : JSON.stringify(r);
    };

    /* Trigger conditions */

    const describePredicate = (index: number, negate: boolean): string | undefined => {
        const p = predicates[index];
        if (!isPlainObject(p)) return undefined;
        const op = String(p.function);
        const left = macroIndex(p.arg0);
        // Predicates on constants are GTM internals (e.g. "true equals true").
        if (left !== undefined && isPlainObject(macros[left]) && (macros[left] as Obj).function === '__c') return undefined;
        const right = str(p.arg1);
        const negated = negate !== (p.negate === true);

        if (left !== undefined && eventMacros.has(left) && op === '_eq' && BUILT_IN_EVENTS[right]) {
            return `${negated ? 'Not ' : ''}${BUILT_IN_EVENTS[right]}`;
        }
        const leftLabel = left !== undefined ? macroLabel(left) : str(p.arg0);
        const operator = OPERATORS[op]?.[negated ? 1 : 0] ?? `${negated ? 'not ' : ''}${op}`;
        return `${leftLabel} ${operator} ${truncate(JSON.stringify(right), 60)}`;
    };

    const firesOn = new Map<number, string[]>();
    const blockedBy = new Map<number, string[]>();
    for (const rule of rules) {
        if (!Array.isArray(rule)) continue;
        const conditions: string[] = [];
        const added: number[] = [];
        const blocked: number[] = [];
        for (const clause of rule) {
            if (!Array.isArray(clause)) continue;
            const [kind, ...indexes] = clause;
            for (const i of indexes) {
                if (typeof i !== 'number') continue;
                if (kind === 'if' || kind === 'unless') {
                    const text = describePredicate(i, kind === 'unless');
                    if (text) conditions.push(text);
                } else if (kind === 'add') {
                    added.push(i);
                } else if (kind === 'block') {
                    blocked.push(i);
                }
            }
        }
        const description = conditions.length ? conditions.join(' and ') : 'Always';
        for (const [targets, into] of [
            [added, firesOn],
            [blocked, blockedBy],
        ] as const) {
            for (const t of targets) {
                const list = into.get(t) ?? [];
                if (!list.includes(description)) list.push(description);
                into.set(t, list);
            }
        }
    }

    const customEvents = new Set<string>();
    for (const p of predicates) {
        if (!isPlainObject(p)) continue;
        const left = macroIndex(p.arg0);
        if (left === undefined || !eventMacros.has(left)) continue;
        const value = str(p.arg1);
        if (!value || value.startsWith('gtm.') || value.startsWith('gtag.')) continue;
        customEvents.add(p.function === '_re' ? `/${value}/` : value);
    }

    /* Tags */

    const summaries: GtmTagSummary[] = [];
    const triggerTypes = new Set<string>();
    const ga4Events = new Set<string>();
    const vendors = new Set<string>();
    let injectsJsonLd = false;

    tags.forEach((tag, index) => {
        if (!isPlainObject(tag)) return;
        const rawFn = String(tag.function ?? '');
        if (LISTENERS[rawFn]) {
            triggerTypes.add(LISTENERS[rawFn]);
            return;
        }
        const paused = rawFn === '__paused';
        const original = paused ? str(tag.vtp_originalTagType) : '';
        const fn = paused ? (original.startsWith('__') ? original : `__${original}`) : rawFn;
        const kind = TAG_TYPES[fn] ?? (fn.startsWith('__cvt_') ? 'Custom template' : `Other (${fn})`);

        let detail: string | undefined;
        switch (fn) {
            case '__googtag':
                detail = str(tag.vtp_tagId);
                break;
            case '__gaawc':
                detail = str(tag.vtp_measurementId);
                break;
            case '__gaawe': {
                const name = str(tag.vtp_eventName);
                if (name) ga4Events.add(name);
                const target = str(tag.vtp_measurementIdOverride) || str(tag.vtp_measurementId);
                detail = `${name || '(no event name)'}${target ? ` → ${target}` : ''}${tag.vtp_sendEcommerceData === true ? ' (sends ecommerce)' : ''}`;
                break;
            }
            case '__ua': {
                const type = str(tag.vtp_trackType)
                    .replace(/^TRACK_/, '')
                    .toLowerCase();
                detail = `${str(tag.vtp_trackingId)}${type ? ` (${type})` : ''}`;
                break;
            }
            case '__awct':
                detail = `AW-${str(tag.vtp_conversionId)}${tag.vtp_conversionLabel ? `/${str(tag.vtp_conversionLabel)}` : ''}`;
                break;
            case '__sp':
                detail = `AW-${str(tag.vtp_conversionId)}`;
                break;
            case '__flc':
            case '__fls':
                detail = `DC-${str(tag.vtp_advertiserId)} ${str(tag.vtp_groupTag)}/${str(tag.vtp_activityTag)}`.trim();
                break;
            case '__html': {
                const html = str(tag.vtp_html);
                const found = vendorsInCode(html);
                found.forEach((v) => vendors.add(v));
                const hasJsonLd = /application\/ld\+json/i.test(html);
                if (hasJsonLd) injectsJsonLd = true;
                detail =
                    [...found, hasJsonLd ? 'injects JSON-LD' : ''].filter(Boolean).join(', ') ||
                    (html ? `${html.length.toLocaleString()} characters of custom code` : undefined);
                break;
            }
            case '__img': {
                const url = str(tag.vtp_url);
                try {
                    detail = new URL(url).hostname;
                } catch {
                    detail = truncate(url, 60);
                }
                break;
            }
        }

        const consent = resolve(tag.consent);
        const conversion =
            fn === '__awct'
                ? {
                      id: `AW-${str(tag.vtp_conversionId).replace(/^AW-/, '') || '(not set)'}`,
                      label: str(tag.vtp_conversionLabel) || undefined,
                      value: str(tag.vtp_conversionValue) || undefined,
                      currency: str(tag.vtp_currencyCode) || undefined,
                      transactionId: str(tag.vtp_orderId) || undefined,
                  }
                : undefined;
        summaries.push({
            kind,
            fn,
            detail: detail || undefined,
            firesOn: firesOn.get(index) ?? [],
            blockedBy: blockedBy.get(index) ?? [],
            paused,
            consent: Array.isArray(consent) ? consent.filter((c): c is string => typeof c === 'string') : [],
            conversion,
        });
    });

    return {
        containerId,
        fetched: true,
        version: resource.version === undefined ? undefined : String(resource.version),
        tags: summaries,
        customEvents: [...customEvents],
        ga4Events: [...ga4Events],
        triggerTypes: [...triggerTypes],
        vendors: [...vendors],
        variableCount: macros.length,
        injectsJsonLd,
    };
}
