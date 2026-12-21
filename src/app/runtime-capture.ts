/**
 * Runtime capture in the browser bundle:
 *  - fetchBrowserCapture(): asks the capture function to run the page in headless Chromium
 *  - analyzeRuntime(): decodes tag requests, validates events, audits consent, diffs structured data
 */
import type {
    CapturePhase,
    ConsentValue,
    DataLayerEntry,
    Finding,
    HitEvent,
    Issue,
    Method,
    RuntimePush,
    RuntimeResult,
    ScanResult,
    SchemaItem,
    TagHit,
    UserAgentChoice,
} from './types';
import { fetchText, isPlainObject, truncate } from './html-utils';
import { FetcherError } from './fetchers';
import { ga4EventFindings, personalDataFindings, urlPersonalDataFindings, validateEntries } from './tracking-validation';
import { plural } from './schema-extraction';

type Obj = Record<string, unknown>;

/* ------------------------------------------------------------------ */
/* Inputs                                                              */
/* ------------------------------------------------------------------ */

/** JSON returned by the capture function (see browser-capture.ts). */
export interface BrowserCapture {
    requestedUrl: string;
    finalUrl: string;
    status?: number;
    fetchedAs: UserAgentChoice;
    elapsedMs: number;
    pushes: Array<{ t: number; phase: CapturePhase; name: string; kind: 'push' | 'gtag' | 'initial'; data: unknown }>;
    hits: Array<{ t: number; phase: CapturePhase; url: string; method: string; type: string; body?: string }>;
    scripts: string[];
    consent: { requested: boolean; clicked: boolean; cmp?: string; label?: string };
    runtimeIds: string[];
    renderedHtml: string;
    htmlTruncated: boolean;
    blockedRequests: number;
    timedOut: boolean;
    errors: string[];
}



export async function fetchBrowserCapture(
    endpoint: string,
    url: string,
    options: { userAgent: UserAgentChoice; acceptConsent: boolean; dataLayerNames: string[]; signal?: AbortSignal; timeoutMs?: number }
): Promise<BrowserCapture> {
    const params = new URLSearchParams({
        url,
        ua: options.userAgent,
        consent: options.acceptConsent ? '1' : '0',
        names: options.dataLayerNames.join(','),
    });
    const res = await fetchText(`${endpoint}?${params}`, { signal: options.signal, timeoutMs: options.timeoutMs ?? 45_000 });
    let data: unknown;
    try {
        data = JSON.parse(res.text);
    } catch {
        if (res.status === 404) throw new FetcherError(`no capture function at ${endpoint} (deploy it, or run "netlify dev" locally)`);
        if (res.status === 429) throw new FetcherError('rate limit reached, wait a minute');
        if (res.status === 502 || res.status === 504) throw new FetcherError('the capture function timed out or crashed (Chromium may need more memory or time)');
        throw new FetcherError(`HTTP ${res.status} without a JSON body`);
    }
    if (isPlainObject(data) && isPlainObject(data.error)) throw new FetcherError(String(data.error.message ?? 'capture failed'), true, String(data.error.code ?? ''));
    if (!isPlainObject(data) || !Array.isArray(data.pushes) || !Array.isArray(data.hits)) throw new FetcherError('unexpected response shape');
    return data as unknown as BrowserCapture;
}



/* ------------------------------------------------------------------ */
/* Tag request decoding                                                */
/* ------------------------------------------------------------------ */

const ITEM_KEYS: Record<string, string> = {
    id: 'item_id', nm: 'item_name', br: 'item_brand', ca: 'item_category', c2: 'item_category2', c3: 'item_category3',
    c4: 'item_category4', c5: 'item_category5', va: 'item_variant', pr: 'price', qt: 'quantity', cp: 'coupon', ds: 'discount',
    af: 'affiliation', lp: 'index', li: 'item_list_id', ln: 'item_list_name', lo: 'location_id', cn: 'creative_name',
    cs: 'creative_slot', pi: 'promotion_id', pn: 'promotion_name',
};
const NUMERIC_ITEM_KEYS = new Set(['price', 'quantity', 'discount', 'index']);

/** GA4 encodes items as "idSKU1~nmWidget~pr10~qt1"; custom parameters as k0name~v0value. */
export function decodeGa4Item(encoded: string): Obj {
    const item: Obj = {};
    const custom: Record<string, { key?: string; value?: string }> = {};
    for (const token of encoded.split('~')) {
        const key = token.slice(0, 2);
        const value = token.slice(2);
        const customMatch = /^([kv])(\d)$/.exec(key);
        if (customMatch) {
            const slot = (custom[customMatch[2]] ??= {});
            if (customMatch[1] === 'k') slot.key = value;
            else slot.value = value;
        } else if (ITEM_KEYS[key]) {
            const name = ITEM_KEYS[key];
            item[name] = NUMERIC_ITEM_KEYS.has(name) && value !== '' && !Number.isNaN(Number(value)) ? Number(value) : value;
        }
    }
    for (const slot of Object.values(custom)) if (slot.key) item[slot.key] = slot.value ?? '';
    return item;
}

function gcsConsent(gcs: string | undefined): TagHit['consent'] {
    const m = gcs ? /^G1([01-])([01-])/.exec(gcs) : null;
    const toValue = (c: string): ConsentValue | undefined => (c === '1' ? 'granted' : c === '0' ? 'denied' : undefined);
    return m ? { ad_storage: toValue(m[1]), analytics_storage: toValue(m[2]), gcs } : gcs ? { gcs } : undefined;
}


function decodeGa4(url: URL, body: string | undefined): Pick<TagHit, 'id' | 'events' | 'consent' | 'page'> {
    const common = Object.fromEntries(url.searchParams);
    const lines = (body ?? '').split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const rows = lines.length ? lines.map((l) => ({ ...common, ...Object.fromEntries(new URLSearchParams(l)) })) : [common];
    const events: HitEvent[] = rows.map((row) => {
        const params: Obj = {};
        for (const [key, value] of Object.entries(row)) {
            if (key.startsWith('ep.')) params[key.slice(3)] = value;
            else if (key.startsWith('epn.')) params[key.slice(4)] = Number(value);
        }
        if (row.cu) params.currency = row.cu;
        const items = Object.keys(row)
            .filter((k) => /^pr\d+$/.test(k))
            .sort((a, b) => Number(a.slice(2)) - Number(b.slice(2)))
            .map((k) => decodeGa4Item(row[k]));
        if (items.length) params.items = items;
        return { name: row.en ?? '(no event name)', params, findings: [] };
    });
    return { id: common.tid, events, consent: gcsConsent(common.gcs ?? rows[0]?.gcs), page: common.dl ?? rows[0]?.dl };
}

function queryParams(url: URL, body?: string): Obj {
    const out: Obj = Object.fromEntries(url.searchParams);
    if (body && !body.trim().startsWith('{')) {
        try {
            Object.assign(out, Object.fromEntries(new URLSearchParams(body)));
        } catch {
            /* not form data */
        }
    }
    return out;
}

/** Turns a captured request into vendor, IDs, events and consent state. */
export function decodeHit(hit: { url: string; method: string; body?: string; t?: number; phase: CapturePhase }): TagHit {
    let url: URL;
    try {
        url = new URL(hit.url);
    } catch {
        return { ...hit, vendor: 'Unknown', google: false, events: [] };
    }
    const base = { t: hit.t, phase: hit.phase, url: hit.url, method: hit.method };
    const host = url.hostname;
    const path = url.pathname;

    if (/\/g\/collect$/.test(path)) {
        const firstParty = !/(google-analytics|analytics\.google|doubleclick)\.com$/.test(host);
        return { ...base, vendor: firstParty ? 'Google Analytics 4 (server-side)' : 'Google Analytics 4', google: true, ...decodeGa4(url, hit.body) };
    }
    if (/google-analytics\.com$/.test(host) && /\/collect$/.test(path)) {
        const p = queryParams(url, hit.body);
        return { ...base, vendor: 'Universal Analytics (retired)', google: true, id: String(p.tid ?? ''), events: [{ name: String(p.t ?? 'hit'), params: p, findings: [] }] };
    }
    if (/(^|\.)facebook\.com$/.test(host) && path.startsWith('/tr')) {
        const p = queryParams(url, hit.body);
        const params: Obj = {};
        for (const [k, v] of Object.entries(p)) {
            const m = /^cd\[(.+)\]$/.exec(k);
            if (m) params[m[1]] = v;
        }
        return { ...base, vendor: 'Meta Pixel', google: false, id: String(p.id ?? ''), events: [{ name: String(p.ev ?? 'event'), params, findings: [] }] };
    }
    const ads = /\/pagead\/(viewthrough)?conversion\/(\d+)|\/pagead\/1p-conversion\/(\d+)/.exec(path);
    if (ads) {
        const p = queryParams(url, hit.body);
        const params: Obj = {};
        for (const k of ['label', 'value', 'currency_code', 'oid']) if (p[k] !== undefined) params[k] = p[k];
        return {
            ...base,
            vendor: 'Google Ads',
            google: true,
            id: `AW-${ads[2] ?? ads[3]}`,
            events: [{ name: ads[1] ? 'remarketing' : 'conversion', params, findings: [] }],
            consent: gcsConsent(typeof p.gcs === 'string' ? p.gcs : undefined),
        };
    }
    if (/doubleclick\.net$/.test(host) && path.startsWith('/activity')) {
        const parts = Object.fromEntries(path.split(';').slice(1).map((kv) => kv.split('=') as [string, string]));
        return { ...base, vendor: 'Floodlight', google: true, id: parts.src ? `DC-${parts.src}` : undefined, events: [{ name: `${parts.type ?? '?'}/${parts.cat ?? '?'}`, params: parts, findings: [] }] };
    }
    const simple: Array<[RegExp, string, (p: Obj) => string | undefined, boolean]> = [
        [/analytics\.tiktok\.com$/, 'TikTok Pixel', () => undefined, false],
        [/px\.ads\.linkedin\.com$/, 'LinkedIn Insight', (p) => (p.conversionId ? 'conversion' : 'page view'), false],
        [/bat\.bing\.com$/, 'Microsoft UET', (p) => (p.evt as string) ?? undefined, false],
        [/ct\.pinterest\.com$/, 'Pinterest Tag', (p) => (p.event as string) ?? undefined, false],
        [/tr\.snapchat\.com$/, 'Snap Pixel', () => undefined, false],
        [/clarity\.ms$/, 'Microsoft Clarity', () => 'session data', false],
        [/(^|\.)google\.[a-z.]+$/, 'Google tag', (p) => (p.en as string) ?? undefined, true],
    ];
    for (const [re, vendor, nameOf, google] of simple) {
        if (re.test(host)) {
            const p = queryParams(url, hit.body);
            let name = nameOf(p);
            if (!name && hit.body?.trim().startsWith('{')) {
                try {
                    const json = JSON.parse(hit.body) as Obj;
                    name = typeof json.event === 'string' ? json.event : undefined;
                } catch {
                    /* ignore */
                }
            }
            return { ...base, vendor, google, events: [{ name: name ?? path, params: p, findings: [] }] };
        }
    }
    return { ...base, vendor: host, google: false, events: [{ name: path, params: queryParams(url, hit.body), findings: [] }] };
}

/* ------------------------------------------------------------------ */
/* Vendors and consent platforms                                       */
/* ------------------------------------------------------------------ */

const CONSENT_PLATFORMS: Array<[RegExp, string]> = [
    [/cookielaw\.org|onetrust\.com/, 'OneTrust'],
    [/cookiebot\.com/, 'Cookiebot'],
    [/privacy-center\.org/, 'Didomi'],
    [/usercentrics\.eu/, 'Usercentrics'],
    [/quantcast\.com\/choice|cmp\.quantcast\.com/, 'Quantcast Choice'],
    [/trustarc\.com/, 'TrustArc'],
    [/cookieyes\.com/, 'CookieYes'],
    [/iubenda\.com/, 'iubenda'],
    [/osano\.com/, 'Osano'],
    [/termly\.io/, 'Termly'],
    [/axept\.io/, 'Axeptio'],
    [/consentmanager\.net/, 'consentmanager'],
    [/sourcepoint|privacy-mgmt\.com/, 'Sourcepoint'],
    [/complianz/, 'Complianz'],
];

const VENDORS: Array<[RegExp, string]> = [
    [/googletagmanager\.com\/gtm\.js/, 'Google Tag Manager'],
    [/googletagmanager\.com\/gtag\/js/, 'Google tag (gtag.js)'],
    [/googleadservices\.com|doubleclick\.net/, 'Google Ads / Marketing Platform'],
    [/connect\.facebook\.net/, 'Meta Pixel'],
    [/analytics\.tiktok\.com/, 'TikTok Pixel'],
    [/snap\.licdn\.com/, 'LinkedIn Insight'],
    [/bat\.bing\.com/, 'Microsoft UET'],
    [/clarity\.ms/, 'Microsoft Clarity'],
    [/hotjar\.(com|io)/, 'Hotjar'],
    [/s\.pinimg\.com/, 'Pinterest Tag'],
    [/sc-static\.net/, 'Snap Pixel'],
    [/js\.hs-scripts\.com|js\.hs-analytics\.net/, 'HubSpot'],
    [/static\.klaviyo\.com/, 'Klaviyo'],
    [/cdn\.segment\.com/, 'Segment'],
    [/assets\.adobedtm\.com/, 'Adobe Experience Platform Tags'],
    [/tags\.tiqcdn\.com/, 'Tealium'],
    [/matomo/, 'Matomo'],
    [/widget\.intercom\.io/, 'Intercom'],
    [/criteo\.(com|net)/, 'Criteo'],
];

const matchAll = (urls: string[], table: Array<[RegExp, string]>) => [...new Set(urls.flatMap((u) => table.filter(([re]) => re.test(u)).map(([, name]) => name)))];

/* ------------------------------------------------------------------ */
/* Analysis                                                            */
/* ------------------------------------------------------------------ */

interface RuntimeInput {
    source: RuntimeResult['source'];
    url: string;
    finalUrl?: string;
    capturedAt: string;
    elapsedMs?: number;
    fetchedAs?: UserAgentChoice;
    pushes: Array<{ t?: number; phase: CapturePhase; name: string; kind: 'push' | 'gtag' | 'initial'; data: unknown }>;
    hits: Array<{ t?: number; phase: CapturePhase; url: string; method: string; body?: string }>;
    consent?: RuntimeResult['consent'];
    runtimeIds: string[];
    scripts: string[];
    renderedHtml?: string;
    notes: string[];
}

export { fmtTime };

export function fromBrowserCapture(c: BrowserCapture): RuntimeInput {
    const notes = [...c.errors];
    if (c.timedOut) notes.push('The capture hit its time limit, so slow tags may be missing.');
    if (c.htmlTruncated) notes.push('The rendered page was too large and was cut off.');
    if (c.blockedRequests) notes.push(`${plural(c.blockedRequests, 'request')} to private or reserved addresses ${c.blockedRequests === 1 ? 'was' : 'were'} blocked.`);
    return {
        source: 'browser',
        url: c.requestedUrl,
        finalUrl: c.finalUrl,
        capturedAt: new Date().toISOString(),
        elapsedMs: c.elapsedMs,
        fetchedAs: c.fetchedAs,
        pushes: c.pushes,
        hits: c.hits,
        consent: c.consent,
        runtimeIds: c.runtimeIds,
        scripts: c.scripts,
        renderedHtml: c.renderedHtml,
        notes,
    };
}


const fmtTime = (t: number) => (t < 1000 ? `${Math.round(t)} ms` : `${(t / 1000).toFixed(1)} s`);

const PHASE_LABEL: Record<CapturePhase, string> = {
    load: 'page load',
    'before-consent': 'before consent',
    'after-consent': 'after consent',
    snapshot: 'live page',
};

function toEntry(p: RuntimeInput['pushes'][number]): DataLayerEntry {
    const source = `runtime, ${PHASE_LABEL[p.phase]}${p.t !== undefined ? ` (+${fmtTime(p.t)})` : ''}`;
    if (p.kind === 'gtag' && Array.isArray(p.data)) {
        const args = p.data;
        const command = typeof args[0] === 'string' ? args[0] : '?';
        const shown = args.slice(0, command === 'event' || command === 'config' || command === 'consent' ? 2 : 1).map((a) => (typeof a === 'string' ? `'${truncate(a, 40)}'` : '{…}'));
        return {
            kind: 'gtag',
            label: `gtag(${shown.join(', ')})`,
            event: command === 'event' && typeof args[1] === 'string' ? args[1] : undefined,
            data: args,
            dynamic: false,
            timing: 'load',
            source,
        };
    }
    return {
        kind: p.kind === 'initial' ? 'initial' : 'push',
        label: `${p.name}.push`,
        event: isPlainObject(p.data) && typeof p.data.event === 'string' ? p.data.event : undefined,
        data: p.data,
        dynamic: false,
        timing: 'load',
        source,
    };
}

function consentAudit(input: RuntimeInput, hits: TagHit[], pushes: RuntimePush[], platforms: string[]): Finding[] {
    const findings: Finding[] = [];
    const google = hits.filter((h) => h.google);

    // Consent Mode defaults must be in place before Google tags send anything.
    const firstDefault = pushes.find((p) => Array.isArray(p.entry.data) && p.entry.data[0] === 'consent' && p.entry.data[1] === 'default');
    const firstGoogleHit = google.find((h) => h.t !== undefined);
    if (firstDefault?.t !== undefined && firstGoogleHit?.t !== undefined && firstGoogleHit.t < firstDefault.t) {
        findings.push({ severity: 'error', message: `${firstGoogleHit.vendor} sent data at +${fmtTime(firstGoogleHit.t)}, before the Consent Mode default at +${fmtTime(firstDefault.t)}.` });
    }
    if (google.length && google.every((h) => !h.consent)) {
        findings.push({ severity: 'warning', message: 'Google tag requests carry no Consent Mode state (gcs), so Consent Mode looks inactive.' });
    }

    if (!input.consent?.requested) return findings;
    const before = hits.filter((h) => h.phase === 'before-consent');
    const after = hits.filter((h) => h.phase === 'after-consent');

    if (!input.consent.clicked) {
        findings.push({
            severity: 'info',
            message: platforms.length
                ? `${platforms.join(', ')} loaded, but its accept button couldn't be clicked (it may sit in an iframe). Everything here ran before any consent choice.`
                : 'No consent banner was found, so everything here ran without a consent choice.',
        });
        if (platforms.length) {
            for (const [vendor, count] of countBy(before.filter((h) => !h.google))) {
                findings.push({ severity: 'warning', message: `${vendor} sent ${plural(count, 'request')} while the consent banner was unanswered.` });
            }
        }
        return findings;
    }

    for (const [vendor, count] of countBy(before.filter((h) => !h.google))) {
        findings.push({ severity: 'warning', message: `${vendor} sent ${plural(count, 'request')} before the visitor accepted cookies.` });
    }
    const googleBefore = before.filter((h) => h.google);
    const granted = googleBefore.filter((h) => h.consent?.analytics_storage === 'granted' || h.consent?.ad_storage === 'granted');
    const denied = googleBefore.filter((h) => h.consent && h.consent.analytics_storage === 'denied' && h.consent.ad_storage === 'denied');
    const unsignalled = googleBefore.filter((h) => !h.consent);
    if (granted.length) findings.push({ severity: 'warning', message: `${plural(granted.length, 'Google tag request')} claimed consent was granted before the visitor chose.` });
    if (unsignalled.length) findings.push({ severity: 'warning', message: `${plural(unsignalled.length, 'Google tag request')} went out before consent with no Consent Mode state.` });
    if (denied.length) {
        findings.push({
            severity: 'info',
            message: `${plural(denied.length, 'Google tag request')} went out before consent with storage denied. That's Consent Mode's cookieless pings, expected in advanced mode.`,
        });
    }

    const update = pushes.some((p) => p.phase === 'after-consent' && Array.isArray(p.entry.data) && p.entry.data[0] === 'consent' && p.entry.data[1] === 'update');
    const consentInHits = after.some((h) => h.consent?.analytics_storage === 'granted' || h.consent?.ad_storage === 'granted');
    if (google.length && !update && !consentInHits) {
        findings.push({ severity: 'warning', message: 'No Consent Mode update followed the click, so Google tags may keep running as if consent were denied.' });
    }
    if (!after.length && !pushes.some((p) => p.phase === 'after-consent')) {
        findings.push({ severity: 'info', message: 'Nothing new happened after accepting. Tags may wait for the next page view, or the click didn’t register.' });
    } else if (after.length) {
        findings.push({ severity: 'info', message: `After accepting: ${[...countBy(after)].map(([v, n]) => `${v} (${n})`).join(', ')}.` });
    }
    return findings;
}

function countBy(hits: TagHit[]): Map<string, number> {
    const m = new Map<string, number>();
    for (const h of hits) m.set(h.vendor, (m.get(h.vendor) ?? 0) + 1);
    return m;
}

const schemaKey = (item: SchemaItem) =>
    `${item.types.join('/')}|${String(item.data['@id'] ?? item.data.name ?? item.data.headline ?? JSON.stringify(item.data).slice(0, 200))}`;

/**
 * Builds the Runtime tab. `analyze` is analyzeHtml (passed in to avoid a circular import).
 * When a static scan of the same URL exists, the rendered DOM is diffed against it.
 */
export async function analyzeRuntime(
    input: RuntimeInput,
    staticResult: ScanResult | undefined,
    analyze?: (html: string, url: string) => Promise<{ schema: { items: SchemaItem[] } }>
): Promise<RuntimeResult> {
    const issues: Issue[] = [];
    const where = (phase: CapturePhase, t?: number) => `runtime, ${PHASE_LABEL[phase]}${t !== undefined ? ` (+${fmtTime(t)})` : ''}`;

    /* dataLayer pushes */
    const pushes: RuntimePush[] = input.pushes.map((p) => ({ t: p.t, phase: p.phase, dataLayer: p.name, entry: toEntry(p) }));
    const validated = validateEntries(pushes.map((p) => p.entry), 'runtime');
    issues.push(...validated.issues);

    /* tag requests */
    const hits = input.hits.map(decodeHit);
    for (const hit of hits) {
        for (const event of hit.events) {
            if (hit.vendor.startsWith('Google Analytics 4')) event.findings.push(...ga4EventFindings(event.name, event.params));
            event.findings.push(...personalDataFindings(event.params).findings);
        }
        if (hit.page) {
            const pagePii = urlPersonalDataFindings(hit.page, 'error');
            if (pagePii.length && hit.events[0]) hit.events[0].findings.push(...pagePii);
        }
        for (const event of hit.events) {
            for (const f of event.findings) {
                issues.push({ severity: f.severity, area: 'runtime', message: `${hit.vendor} "${event.name}": ${f.message}`, location: where(hit.phase, hit.t) });
            }
        }
    }

    /* tools and consent */
    const allUrls = [...input.scripts, ...input.hits.map((h) => h.url)];
    const consentPlatforms = matchAll(allUrls, CONSENT_PLATFORMS);
    if (input.consent?.cmp && input.consent.cmp !== 'Unrecognised banner' && !consentPlatforms.includes(input.consent.cmp)) consentPlatforms.push(input.consent.cmp);
    const vendors = [...new Set([...matchAll(allUrls, VENDORS), ...hits.map((h) => h.vendor)])];
    const consentFindings = consentAudit(input, hits, pushes, consentPlatforms);
    for (const f of consentFindings) issues.push({ severity: f.severity, area: 'runtime', message: f.message, location: 'Consent' });

    /* tags loaded vs page source */
    if (staticResult) {
        const staticIds = new Set(staticResult.tracking.ids.map((t) => t.id));
        const extra = input.runtimeIds.filter((id) => !staticIds.has(id));
        if (extra.length) {
            issues.push({ severity: 'info', area: 'runtime', message: `Loaded at runtime but not in the page source: ${extra.join(', ')}. Another tag or script added ${extra.length === 1 ? 'it' : 'them'}.` });
        }
        const loaded = new Set(input.runtimeIds);
        const missing = [...staticIds].filter((id) => /^(GTM|G|GT)-/.test(id) && !loaded.has(id));
        if (input.source === 'browser' && missing.length && input.runtimeIds.length) {
            issues.push({ severity: 'info', area: 'runtime', message: `In the page source but never loaded in the browser: ${missing.join(', ')}. They may be blocked until consent, conditional or broken.` });
        }
    }

    /* structured data added by JavaScript */
    let schemaAddedByJs: SchemaItem[] = [];
    if (staticResult && input.renderedHtml && analyze) {
        const rendered = await analyze(input.renderedHtml, input.finalUrl ?? input.url);
        const existing = new Set(staticResult.schema.items.map(schemaKey));
        schemaAddedByJs = rendered.schema.items.filter((item) => !existing.has(schemaKey(item)));
        if (schemaAddedByJs.length) {
            issues.push({
                severity: 'warning',
                area: 'runtime',
                message: `${plural(schemaAddedByJs.length, 'structured data entity', 'structured data entities')} only exist${schemaAddedByJs.length === 1 ? 's' : ''} after JavaScript runs (${schemaAddedByJs.map((i) => i.types.join('/') || 'untyped').join(', ')}). Google can render JavaScript, but markup in the initial HTML is picked up faster and more reliably.`,
            });
        }
    }

    for (const note of input.notes) issues.push({ severity: 'info', area: 'runtime', message: note });

    const methods: Method[] = [
        { name: 'Runtime pushes', found: pushes.length > 0, details: pushes.length ? String(pushes.length) : undefined },
        ...(input.source === 'browser'
            ? [{ name: 'Tag requests', found: hits.length > 0, details: hits.length ? `${hits.length} from ${plural(countBy(hits).size, 'vendor')}` : undefined }]
            : []),
        ...(input.consent?.requested
            ? [{ name: 'Consent banner', found: input.consent.clicked, details: input.consent.clicked ? `${input.consent.cmp ?? 'found'}, accepted` : 'not clicked' }]
            : []),
        { name: 'Tags loaded', found: input.runtimeIds.length > 0, details: input.runtimeIds.length ? input.runtimeIds.join(', ') : undefined },
    ];

    return {
        source: input.source,
        url: input.url,
        finalUrl: input.finalUrl,
        capturedAt: input.capturedAt,
        elapsedMs: input.elapsedMs,
        fetchedAs: input.fetchedAs,
        pushes,
        hits,
        consent: input.consent,
        consentPlatforms,
        runtimeIds: input.runtimeIds,
        vendors,
        schemaAddedByJs,
        consentFindings,
        methods,
        issues,
        notes: input.notes,
    };
}
