/** Decodes the requests tags send into vendor, IDs, events and consent state. */
import { isGa4Request, trackingVendor } from '../shared/vendors';
import type { CapturePhase, ConsentSignal, ConsentValue, HitEvent, TagHit } from './types';

type Obj = Record<string, unknown>;

const ITEM_KEYS: Record<string, string> = {
    id: 'item_id',
    nm: 'item_name',
    br: 'item_brand',
    ca: 'item_category',
    c2: 'item_category2',
    c3: 'item_category3',
    c4: 'item_category4',
    c5: 'item_category5',
    va: 'item_variant',
    pr: 'price',
    qt: 'quantity',
    cp: 'coupon',
    ds: 'discount',
    af: 'affiliation',
    lp: 'index',
    li: 'item_list_id',
    ln: 'item_list_name',
    lo: 'location_id',
    cn: 'creative_name',
    cs: 'creative_slot',
    pi: 'promotion_id',
    pn: 'promotion_name',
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

/** The order the signals appear in inside gcd. */
const GCD_SIGNALS: ConsentSignal[] = ['ad_storage', 'analytics_storage', 'ad_user_data', 'ad_personalization'];

/** gcd letters. Google doesn't document them; this is the meaning the analytics community has established. */
const GCD_LETTERS: Record<string, [ConsentValue, string]> = {
    p: ['denied', 'denied by default'],
    q: ['denied', 'denied by default, then denied'],
    r: ['granted', 'denied by default, then granted'],
    t: ['granted', 'granted by default'],
    u: ['denied', 'granted by default, then denied'],
    v: ['granted', 'granted by default, then granted'],
    m: ['denied', 'denied, with no default'],
    n: ['granted', 'granted, with no default'],
};

/**
 * Reads the consent state a Google tag attaches: gcs ("G101") has ad and analytics storage; gcd
 * ("13r3r3p3p5l1") has all four signals and how each got its value. "l" means the site never set it.
 */
export function decodeConsent(gcs: string | undefined, gcd: string | undefined): TagHit['consent'] {
    const consent: NonNullable<TagHit['consent']> = {};
    const history: Partial<Record<ConsentSignal, string>> = {};
    const letters = /^1\d([a-z])\d([a-z])\d([a-z])\d([a-z])\d/.exec(gcd ?? '')?.slice(1) ?? [];
    letters.forEach((letter, i) => {
        const known = GCD_LETTERS[letter];
        if (!known) return;
        consent[GCD_SIGNALS[i]] = known[0];
        history[GCD_SIGNALS[i]] = known[1];
    });
    const storage = /^G1([01-])([01-])/.exec(gcs ?? '');
    GCD_SIGNALS.slice(0, 2).forEach((signal, i) => {
        const digit = storage?.[i + 1];
        if (digit === '1' || digit === '0') consent[signal] = digit === '1' ? 'granted' : 'denied';
    });
    if (!Object.keys(consent).length && !gcs) return undefined;
    return { ...consent, ...(gcs && { gcs }), ...(gcd && { gcd }), ...(Object.keys(history).length && { history }) };
}

const consentOf = (p: Obj) => decodeConsent(text(p.gcs), text(p.gcd));

export const NO_EVENT_NAME = '(no event name)';

function decodeGa4(url: URL, body: string | undefined): Pick<TagHit, 'id' | 'events' | 'consent' | 'page'> {
    const common = Object.fromEntries(url.searchParams);
    const lines = (body ?? '')
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter(Boolean);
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
        return { name: row.en ?? NO_EVENT_NAME, params, findings: [] };
    });
    return { id: common.tid, events, consent: consentOf({ gcs: common.gcs ?? rows[0]?.gcs, gcd: common.gcd ?? rows[0]?.gcd }), page: common.dl ?? rows[0]?.dl };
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

const text = (value: unknown) => (typeof value === 'string' && value ? value : undefined);

/** Where vendors without their own decoder below put the event name. */
const EVENT_NAMES: Record<string, (params: Obj) => string | undefined> = {
    'LinkedIn Insight': (p) => (p.conversionId ? 'conversion' : 'page view'),
    'Microsoft UET': (p) => text(p.evt),
    'Pinterest Tag': (p) => text(p.event),
    'Microsoft Clarity': () => 'session data',
    'Google tag': (p) => text(p.en),
};

function jsonEventName(body: string | undefined): string | undefined {
    if (!body?.trim().startsWith('{')) return undefined;
    try {
        return text((JSON.parse(body) as Obj).event);
    } catch {
        return undefined;
    }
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

    if (/(^|\.)doubleclick\.net$/.test(host) && /\/collect$/.test(path)) {
        // Sent alongside GA4 hits when Google signals or ads features are on. It carries no event.
        const p = queryParams(url, hit.body);
        return {
            ...base,
            vendor: 'Google Analytics advertising features',
            google: true,
            id: typeof p.tid === 'string' ? p.tid : undefined,
            events: [{ name: 'audience signal', params: p, findings: [] }],
            consent: consentOf(p),
        };
    }
    if (isGa4Request(url)) {
        const firstParty = !/(^|\.)(google-analytics|analytics\.google|google)\.com$/.test(host);
        return { ...base, vendor: firstParty ? 'Google Analytics 4 (server-side)' : 'Google Analytics 4', google: true, ...decodeGa4(url, hit.body) };
    }
    if (/google-analytics\.com$/.test(host) && /\/collect$/.test(path)) {
        const p = queryParams(url, hit.body);
        return {
            ...base,
            vendor: 'Universal Analytics (retired)',
            google: true,
            id: String(p.tid ?? ''),
            events: [{ name: String(p.t ?? 'hit'), params: p, findings: [] }],
        };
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
    const ads = /\/(pagead\/(?:(?:viewthrough)?conversion|1p-conversion|1p-user-list)|rmkt\/collect|ccm\/form-data)\/(\d+)/.exec(path);
    if (ads) {
        const p = queryParams(url, hit.body);
        const params: Obj = {};
        for (const k of ['label', 'value', 'currency_code', 'oid']) if (p[k] !== undefined) params[k] = p[k];
        // "tv.1" on its own is just the version, with no customer details after it.
        if (typeof p.em === 'string' && /~e[a-z]\d*\./.test(p.em)) params.enhanced = true;
        return {
            ...base,
            vendor: 'Google Ads',
            google: true,
            id: `AW-${ads[2]}`,
            events: [
                {
                    name: /form-data/.test(ads[1]) ? 'user-provided data' : /viewthrough|user-list|rmkt/.test(ads[1]) ? 'remarketing' : 'conversion',
                    params,
                    findings: [],
                },
            ],
            consent: consentOf(p),
        };
    }
    if (/doubleclick\.net$/.test(host) && path.startsWith('/activity')) {
        const parts = Object.fromEntries(
            path
                .split(';')
                .slice(1)
                .map((kv) => kv.split('=') as [string, string]),
        );
        return {
            ...base,
            vendor: 'Floodlight',
            google: true,
            id: parts.src ? `DC-${parts.src}` : undefined,
            events: [{ name: `${parts.type ?? '?'}/${parts.cat ?? '?'}`, params: parts, findings: [] }],
        };
    }
    const vendor = trackingVendor(hit.url);
    const params = queryParams(url, hit.body);
    const consent = vendor?.google ? consentOf(params) : undefined;
    const name = EVENT_NAMES[vendor?.name ?? '']?.(params) ?? jsonEventName(hit.body) ?? path;
    return { ...base, vendor: vendor?.name ?? host, google: vendor?.google ?? false, events: [{ name, params, findings: [] }], ...(consent && { consent }) };
}
