/**
 * Checks dataLayer and gtag calls against GA4's event rules and recommended ecommerce format,
 * and looks for personal data. Values computed at runtime (shown as ⟨…⟩) can't be checked
 * from the source, so they're treated as present but unknown.
 *
 * Sources: GA4 recommended events reference and event collection limits (Google Analytics docs).
 */
import type { RuleId } from './rules';
import type { DataLayerEntry, Finding, GtmContainerSummary, Issue, Method, TrackingResult } from './types';
import { isPlainObject, truncate } from './html-utils';

type Obj = Record<string, unknown>;
const set = (...names: string[]) => new Set(names);

const ITEM_EVENTS = set(
    'view_item',
    'view_item_list',
    'select_item',
    'add_to_cart',
    'remove_from_cart',
    'view_cart',
    'begin_checkout',
    'add_shipping_info',
    'add_payment_info',
    'add_to_wishlist',
    'purchase',
);
export const ECOMMERCE_EVENTS = new Set([...ITEM_EVENTS, 'refund', 'view_promotion', 'select_promotion']);
const TRANSACTION_EVENTS = set('purchase', 'refund');
const OTHER_RECOMMENDED = set('login', 'sign_up', 'generate_lead', 'search', 'share', 'select_content', 'view_search_results', 'page_view');
const RESERVED_EVENTS = set(
    'ad_activeview',
    'ad_click',
    'ad_exposure',
    'ad_query',
    'ad_reward',
    'adunit_exposure',
    'app_background',
    'app_clear_data',
    'app_exception',
    'app_remove',
    'app_store_refund',
    'app_store_subscription_cancel',
    'app_store_subscription_convert',
    'app_store_subscription_renew',
    'app_update',
    'app_upgrade',
    'dynamic_link_app_open',
    'dynamic_link_app_update',
    'dynamic_link_first_open',
    'error',
    'firebase_campaign',
    'first_open',
    'first_visit',
    'in_app_purchase',
    'notification_dismiss',
    'notification_foreground',
    'notification_open',
    'notification_receive',
    'os_update',
    'session_start',
    'session_start_with_rollout',
    'user_engagement',
);
const RESERVED_PREFIXES = ['_', 'firebase_', 'ga_', 'google_', 'gtag.'];
const STANDARD_ITEM_PARAMS = set(
    'item_id',
    'item_name',
    'affiliation',
    'coupon',
    'discount',
    'index',
    'item_brand',
    'item_category',
    'item_category2',
    'item_category3',
    'item_category4',
    'item_category5',
    'item_list_id',
    'item_list_name',
    'item_variant',
    'location_id',
    'price',
    'quantity',
    'promotion_id',
    'promotion_name',
    'creative_name',
    'creative_slot',
    'currency',
);
/** Parameters with their own, longer limits. */
const LONG_VALUES: Record<string, number> = { page_title: 300, page_referrer: 420, page_location: 1000 };
const UA_ECOMMERCE_KEYS = ['impressions', 'detail', 'click', 'add', 'remove', 'checkout', 'checkout_option', 'purchase', 'refund', 'promoView', 'promoClick'];

const MAX_PARAMS = 25;
const MAX_NAME = 40;
const MAX_VALUE = 100;
const MAX_ITEMS = 200;
const MAX_CUSTOM_ITEM_PARAMS = 27;

export const isRuntime = (v: unknown) => typeof v === 'string' && v.startsWith('⟨') && v.endsWith('⟩');
const present = (v: unknown) => v !== undefined && v !== null && !(typeof v === 'string' && v.trim() === '');
const normalise = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
const RECOMMENDED_BY_NORMALISED = new Map([...ECOMMERCE_EVENTS, ...OTHER_RECOMMENDED].map((n) => [normalise(n), n]));

/* ------------------------------------------------------------------ */
/* Event names                                                         */
/* ------------------------------------------------------------------ */

export function eventNameFindings(name: string): Finding[] {
    const findings: Finding[] = [];
    if (name.length > MAX_NAME)
        findings.push({
            ruleId: 'ga4/event-name-length',
            severity: 'error',
            message: `Event name is ${name.length} characters. GA4 drops names over ${MAX_NAME}.`,
        });
    if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name)) {
        findings.push({
            ruleId: 'ga4/event-name-format',
            severity: 'error',
            message: `"${truncate(name, 40)}" isn't a valid GA4 event name. Start with a letter and use only letters, numbers and underscores.`,
        });
    }
    if (RESERVED_EVENTS.has(name))
        findings.push({ ruleId: 'ga4/event-name-reserved', severity: 'error', message: `"${name}" is reserved by GA4 and will be ignored.` });
    const prefix = RESERVED_PREFIXES.find((p) => name.startsWith(p));
    if (prefix)
        findings.push({ ruleId: 'ga4/event-name-prefix', severity: 'error', message: `Event names can't start with "${prefix}"; GA4 reserves that prefix.` });
    return findings;
}

function didYouMean(name: string): Finding[] {
    const match = RECOMMENDED_BY_NORMALISED.get(normalise(name));
    return match && match !== name
        ? [
              {
                  ruleId: 'ga4/event-name-similar',
                  severity: 'info',
                  message: `"${name}" looks like GA4's recommended "${match}". Reports only recognise the exact name, if this name is sent to GA4.`,
              },
          ]
        : [];
}

/* ------------------------------------------------------------------ */
/* Ecommerce                                                           */
/* ------------------------------------------------------------------ */

function numberFinding(key: string, value: unknown, path: string): Finding | undefined {
    if (isRuntime(value) || typeof value === 'number') return undefined;
    if (typeof value === 'string' && /^-?\d+(\.\d+)?$/.test(value.trim())) {
        return {
            ruleId: 'ga4/number-as-string',
            severity: 'warning',
            message: `${key} is the string "${value}". Send a number (${value.trim()}) so GA4 treats it as revenue.`,
            path,
        };
    }
    return { ruleId: 'ga4/not-a-number', severity: 'error', message: `${key} "${truncate(String(value), 30)}" isn't a number.`, path };
}

function itemFindings(items: unknown[], base: string): Finding[] {
    // Group identical problems so 40 bad items produce one line, not 40.
    const groups = new Map<string, Pick<Finding, 'ruleId' | 'severity'> & { indexes: number[] }>();
    const add = (ruleId: RuleId, severity: Finding['severity'], message: string, i: number) => {
        const g = groups.get(message) ?? { ruleId, severity, indexes: [] };
        g.indexes.push(i);
        groups.set(message, g);
    };

    items.forEach((item, i) => {
        if (isRuntime(item)) return;
        if (!isPlainObject(item)) return add('ga4/item-format', 'error', "isn't an object", i);
        if (!present(item.item_id) && !present(item.item_name)) {
            if (present(item.id) || present(item.name))
                add('ga4/item-id-missing', 'error', 'uses Universal Analytics keys (id, name). GA4 needs item_id or item_name', i);
            else add('ga4/item-id-missing', 'error', 'needs item_id or item_name', i);
        }
        if (item.price !== undefined) {
            const f = numberFinding('price', item.price, '');
            if (f) add('ga4/item-price', f.severity, f.severity === 'warning' ? 'has price as a string; send a number' : "has a price that isn't a number", i);
        }
        if (item.quantity !== undefined && !isRuntime(item.quantity) && !(Number.isInteger(Number(item.quantity)) && Number(item.quantity) >= 1)) {
            add('ga4/item-quantity', 'warning', 'has a quantity that isn’t a whole number of 1 or more', i);
        }
        const custom = Object.keys(item).filter((k) => !STANDARD_ITEM_PARAMS.has(k));
        if (custom.length > MAX_CUSTOM_ITEM_PARAMS)
            add('ga4/item-parameters', 'warning', `has ${custom.length} custom parameters; GA4 keeps ${MAX_CUSTOM_ITEM_PARAMS}`, i);
    });

    return [...groups.entries()].map(([message, { ruleId, severity, indexes }]) => {
        const which =
            indexes.length === 1
                ? `${base}[${indexes[0]}]`
                : `${indexes.length} items (${indexes
                      .slice(0, 5)
                      .map((i) => `[${i}]`)
                      .join(', ')}${indexes.length > 5 ? ', …' : ''})`;
        return { ruleId, severity, message: `${which} ${message}.`, path: base };
    });
}

function ecommerceFindings(name: string, params: Obj, base: string): Finding[] {
    const findings: Finding[] = [];
    const at = (key: string) => (base ? `${base}.${key}` : key);

    const items = params.items;
    if (items === undefined) {
        if (ITEM_EVENTS.has(name))
            findings.push({ ruleId: 'ga4/items-missing', severity: 'error', message: `items is required for ${name}.`, path: at('items') });
    } else if (!isRuntime(items)) {
        if (!Array.isArray(items)) findings.push({ ruleId: 'ga4/items-format', severity: 'error', message: 'items must be an array.', path: at('items') });
        else {
            if (!items.length && ITEM_EVENTS.has(name))
                findings.push({ ruleId: 'ga4/items-empty', severity: 'warning', message: 'items is empty.', path: at('items') });
            if (items.length > MAX_ITEMS)
                findings.push({
                    ruleId: 'ga4/items-too-many',
                    severity: 'warning',
                    message: `items has ${items.length} entries; GA4 keeps ${MAX_ITEMS}.`,
                    path: at('items'),
                });
            findings.push(...itemFindings(items, at('items')));
        }
    }

    const value = params.value;
    if (value !== undefined) {
        const f = numberFinding('value', value, at('value'));
        if (f) findings.push(f);
        if (params.currency === undefined) {
            findings.push({
                ruleId: 'ga4/currency-missing',
                severity: 'error',
                message: 'currency is required when value is set, or revenue won’t be calculated.',
                path: at('currency'),
            });
        }
    } else if (TRANSACTION_EVENTS.has(name)) {
        findings.push({
            ruleId: 'ga4/value-missing',
            severity: 'warning',
            message: `value is missing, so this ${name} adds no revenue in GA4.`,
            path: at('value'),
        });
    }
    const currency = params.currency;
    if (currency !== undefined && !isRuntime(currency) && !/^[A-Z]{3}$/.test(String(currency))) {
        findings.push({
            ruleId: 'ga4/currency-format',
            severity: 'error',
            message: `currency "${truncate(String(currency), 20)}" must be an uppercase ISO 4217 code like GBP.`,
            path: at('currency'),
        });
    }
    if (TRANSACTION_EVENTS.has(name) && !present(params.transaction_id)) {
        findings.push({
            ruleId: 'ga4/transaction-id-missing',
            severity: 'error',
            message: `transaction_id is required for ${name}; without it GA4 can't de-duplicate transactions.`,
            path: at('transaction_id'),
        });
    }

    // value should equal sum(price × quantity), without shipping or tax.
    if (typeof value === 'number' && Array.isArray(items) && items.length) {
        const lines = items.map((it) =>
            isPlainObject(it) && typeof it.price === 'number' ? it.price * (typeof it.quantity === 'number' ? it.quantity : 1) : NaN,
        );
        if (lines.every(Number.isFinite)) {
            const total = Math.round(lines.reduce((a, b) => a + b, 0) * 100) / 100;
            if (Math.abs(total - value) > 0.01) {
                findings.push({
                    ruleId: 'ga4/value-mismatch',
                    severity: 'info',
                    message: `value (${value}) differs from the items total (${total}). Google recommends value = sum of price × quantity, without shipping or tax.`,
                    path: at('value'),
                });
            }
        }
    }
    return findings;
}

function parameterLimitFindings(params: Obj, base: string): Finding[] {
    const findings: Finding[] = [];
    const keys = Object.keys(params).filter((k) => k !== 'items');
    if (keys.length > MAX_PARAMS)
        findings.push({
            ruleId: 'ga4/too-many-parameters',
            severity: 'warning',
            message: `${keys.length} event parameters; GA4 keeps the first ${MAX_PARAMS}.`,
            path: base || undefined,
        });
    for (const key of keys) {
        const p = base ? `${base}.${key}` : key;
        if (key.length > MAX_NAME)
            findings.push({
                ruleId: 'ga4/parameter-name-length',
                severity: 'warning',
                message: `Parameter name "${truncate(key, 50)}" is over ${MAX_NAME} characters and will be dropped.`,
                path: p,
            });
        const v = params[key];
        const max = LONG_VALUES[key] ?? MAX_VALUE;
        if (typeof v === 'string' && !isRuntime(v) && v.length > max) {
            findings.push({
                ruleId: 'ga4/parameter-value-length',
                severity: 'warning',
                message: `${key} is ${v.length} characters; GA4 truncates it at ${max}.`,
                path: p,
            });
        }
    }
    return findings;
}

/* ------------------------------------------------------------------ */
/* Personal data                                                       */
/* ------------------------------------------------------------------ */

// The last part must end the domain and not be a file extension, so "logo@2x.png" isn't an email address.
const EMAIL = /[A-Z0-9._%+-]+@(?:[A-Z0-9-]+\.)+(?!(?:png|jpe?g|gif|svg|webp|avif|ico|bmp|css|m?js|json|woff2?)\b)[A-Z]{2,}(?![A-Z0-9-]|\.[A-Z0-9])/i;
const HASHED = /^([a-f0-9]{32}|[a-f0-9]{40}|[a-f0-9]{64})$/i;
const PII_KEYS = set(
    'email',
    'emailaddress',
    'useremail',
    'customeremail',
    'phone',
    'phonenumber',
    'telephone',
    'tel',
    'mobile',
    'mobilenumber',
    'firstname',
    'lastname',
    'fullname',
    'surname',
    'forename',
    'street',
    'streetaddress',
    'address',
    'addressline1',
    'addressline2',
    'postcode',
    'postalcode',
    'zip',
    'zipcode',
    'dateofbirth',
    'dob',
    'birthdate',
);
const USER_DATA_KEYS = set('user_data', 'enhanced_conversion_data');

const maskEmail = (text: string) => text.replace(EMAIL, (m) => `${m[0]}***@${m.split('@')[1]}`);

export function personalDataFindings(data: unknown): { findings: Finding[]; userData: boolean } {
    // gtag('set', 'user_data', {...}) is the supported way to pass personal data for enhanced conversions.
    if (Array.isArray(data) && data[0] === 'set' && typeof data[1] === 'string' && USER_DATA_KEYS.has(data[1])) {
        return { findings: [], userData: true };
    }
    const findings: Finding[] = [];
    let userData = false;
    const walk = (v: unknown, path: string, key: string, depth: number) => {
        if (depth > 10) return;
        if (USER_DATA_KEYS.has(key)) {
            userData = true;
            return;
        }
        if (Array.isArray(v)) return v.forEach((x, i) => walk(x, `${path}[${i}]`, key, depth + 1));
        if (isPlainObject(v)) return Object.entries(v).forEach(([k, x]) => walk(x, path ? `${path}.${k}` : k, k, depth + 1));
        if (typeof v !== 'string' || HASHED.test(v.trim())) return;
        const piiKey = PII_KEYS.has(normalise(key));
        if (isRuntime(v)) {
            if (piiKey)
                findings.push({
                    ruleId: 'privacy/runtime-personal-data',
                    severity: 'info',
                    message: `${key} is filled in at runtime and probably holds personal data. Make sure it never reaches Google Analytics unhashed.`,
                    path,
                });
        } else if (EMAIL.test(v)) {
            findings.push({
                ruleId: 'privacy/email',
                severity: 'error',
                message: `Contains an email address (${truncate(maskEmail(v), 40)}). Sending personal data to Google Analytics breaks its terms.`,
                path,
            });
        } else if (piiKey && v.trim()) {
            findings.push({
                ruleId: 'privacy/personal-data',
                severity: 'warning',
                message: `${key} looks like personal data. Don't send it to analytics tags.`,
                path,
            });
        }
    };
    walk(data, '', '', 0);
    return { findings, userData };
}

export function urlPersonalDataFindings(pageUrl: string, severity: Finding['severity'] = 'warning'): Finding[] {
    let url: URL;
    try {
        url = new URL(pageUrl);
    } catch {
        return [];
    }
    const findings: Finding[] = [];
    for (const [key, value] of url.searchParams) {
        if (EMAIL.test(value) || (PII_KEYS.has(normalise(key)) && value.trim())) {
            findings.push({
                ruleId: 'privacy/personal-data-in-url',
                severity,
                message: `The page URL has personal data in ?${key}=. GA4 records the full URL as page_location, so redact it before tags fire.`,
            });
        }
    }
    return findings;
}

const urlPersonalData = (pageUrl: string): Issue[] =>
    urlPersonalDataFindings(pageUrl).map((f) => ({ ruleId: f.ruleId, severity: f.severity, area: 'tracking', message: f.message }));

/** Reserved names that Google's own tag sends, so seeing them in a request is normal. */
const SENT_BY_GOOGLE_TAG = set('user_engagement', 'session_start', 'first_visit');

/** Checks one GA4 event as it was sent: name, ecommerce payload, parameter limits. */
export function ga4EventFindings(name: string, params: Obj): Finding[] {
    return [
        ...(SENT_BY_GOOGLE_TAG.has(name) ? [] : eventNameFindings(name)),
        ...(ECOMMERCE_EVENTS.has(name) ? ecommerceFindings(name, params, '') : []),
        ...parameterLimitFindings(params, ''),
    ];
}

/* ------------------------------------------------------------------ */
/* Per entry                                                           */
/* ------------------------------------------------------------------ */

function validateEntry(entry: DataLayerEntry): { checks: string[]; findings: Finding[] } {
    const checks: string[] = [];
    const findings: Finding[] = [];
    const runtimeNote = (what: string) =>
        findings.push({
            ruleId: 'tracking/runtime-values',
            severity: 'info',
            message: `${what} is built at runtime (⟨…⟩), so it can't be checked from the source.`,
        });

    if (entry.kind === 'gtag' && Array.isArray(entry.data) && entry.data[0] === 'event' && typeof entry.data[1] === 'string') {
        const name = entry.data[1];
        const params = entry.data[2];
        checks.push('GA4 event name');
        findings.push(...eventNameFindings(name), ...didYouMean(name));
        if (isPlainObject(params)) findings.push(...parameterLimitFindings(params, ''));
        if (ECOMMERCE_EVENTS.has(name)) {
            checks.push(`GA4 ecommerce: ${name}`);
            if (isRuntime(params)) runtimeNote('The event data');
            else findings.push(...ecommerceFindings(name, isPlainObject(params) ? params : {}, ''));
        }
    }

    if (entry.kind !== 'gtag' && isPlainObject(entry.data)) {
        const data = entry.data;
        const name = typeof data.event === 'string' ? data.event : undefined;
        const ecommerce = data.ecommerce;

        if (isPlainObject(ecommerce)) {
            const legacy = UA_ECOMMERCE_KEYS.filter((k) => k in ecommerce);
            if (legacy.length) {
                checks.push('Ecommerce format');
                findings.push({
                    ruleId: 'ga4/legacy-ecommerce',
                    severity: 'warning',
                    message: `Uses the Universal Analytics Enhanced Ecommerce format (ecommerce.${legacy.join(', ecommerce.')}). GA4 tags can translate some of it but not every event; switch to GA4 events with ecommerce.items.`,
                    path: 'ecommerce',
                });
            }
        }

        if (name && !name.startsWith('gtm.')) findings.push(...didYouMean(name));

        if (name && ECOMMERCE_EVENTS.has(name)) {
            checks.push(`GA4 ecommerce: ${name}`);
            const topLevel = ['items', 'value', 'currency', 'transaction_id'].some((k) => k in data);
            if (isPlainObject(ecommerce)) {
                findings.push(...ecommerceFindings(name, ecommerce, 'ecommerce'), ...parameterLimitFindings(ecommerce, 'ecommerce'));
            } else if (isRuntime(ecommerce)) {
                runtimeNote('ecommerce');
            } else if (topLevel) {
                findings.push({
                    ruleId: 'ga4/ecommerce-top-level',
                    severity: 'warning',
                    message: "Ecommerce data is at the top level. GTM's GA4 'Send Ecommerce data' option reads it from an ecommerce object.",
                    path: 'ecommerce',
                });
                findings.push(...ecommerceFindings(name, data, ''));
            } else {
                findings.push({ ruleId: 'ga4/ecommerce-missing', severity: 'error', message: `No ecommerce data with this ${name} event.`, path: 'ecommerce' });
            }
        }
    }

    const pii = personalDataFindings(entry.data);
    if (pii.findings.length || pii.userData) checks.push('Personal data');
    findings.push(...pii.findings);
    if (pii.userData) {
        findings.push({
            ruleId: 'privacy/user-data',
            severity: 'info',
            message:
                'Includes user_data for enhanced conversions or user-provided data collection. That is the supported route for personal data, and it needs the visitor’s consent.',
            path: 'user_data',
        });
    }
    return { checks, findings };
}

/** The common GTM bug: ecommerce objects merge, so stale items leak between events unless cleared. */
function clearingFindings(entries: DataLayerEntry[]): Map<DataLayerEntry, Finding> {
    const result = new Map<DataLayerEntry, Finding>();
    const pushes = entries.filter((e) => e.kind !== 'gtag');
    const withEcommerce = pushes.filter((e) => isPlainObject(e.data) && isPlainObject((e.data as Obj).ecommerce));
    for (const entry of withEcommerce) {
        if (entry.sequence) {
            // Captured live: any clear since this dataLayer's previous ecommerce push counts, whatever came between.
            const earlier = pushes
                .slice(0, pushes.indexOf(entry))
                .filter((e) => e.sequence === entry.sequence && isPlainObject(e.data) && 'ecommerce' in (e.data as Obj));
            const last = earlier[earlier.length - 1];
            if (last && (last.data as Obj).ecommerce === null) continue;
        }
        const prev = pushes[pushes.indexOf(entry) - 1];
        const cleared =
            !entry.sequence &&
            prev &&
            prev.source === entry.source &&
            isPlainObject(prev.data) &&
            (prev.data as Obj).ecommerce === null &&
            (prev.line === undefined || entry.line === undefined || (entry.line - prev.line >= 0 && entry.line - prev.line <= 10));
        if (!cleared) {
            result.set(entry, {
                ruleId: 'ga4/ecommerce-not-cleared',
                severity: withEcommerce.length > 1 ? 'warning' : 'info',
                message:
                    'Not preceded by dataLayer.push({ ecommerce: null }). GTM merges ecommerce objects, so items from an earlier ecommerce event can leak into this one.',
                path: 'ecommerce',
            });
        }
    }
    return result;
}

/** Validates entries in place (entry.validation) and returns Issues plus a summary pill. */
export function validateTracking(tracking: TrackingResult, pageUrl: string): { issues: Issue[]; method: Method } {
    const { issues, checked, withProblems } = validateEntries(tracking.entries, 'tracking');
    issues.push(...urlPersonalData(pageUrl));
    return {
        issues,
        method: {
            name: 'Event checks',
            found: checked > 0,
            details: checked ? `${checked} checked, ${withProblems} with problems` : undefined,
        },
    };
}

/** Validates any list of dataLayer/gtag entries (from the source or captured at runtime). */
export function validateEntries(entries: DataLayerEntry[], area: Issue['area']): { issues: Issue[]; checked: number; withProblems: number } {
    const issues: Issue[] = [];
    const clearing = clearingFindings(entries);
    let checked = 0;
    let withProblems = 0;

    for (const entry of entries) {
        const { checks, findings } = validateEntry(entry);
        const clear = clearing.get(entry);
        if (clear) {
            findings.push(clear);
            if (!checks.includes('Ecommerce sequence')) checks.push('Ecommerce sequence');
        }
        if (!checks.length && !findings.length) continue;
        entry.validation = { checks, findings };
        checked++;
        if (findings.some((f) => f.severity !== 'info')) withProblems++;

        const where = entry.line ? `${entry.source}, line ${entry.line}` : entry.source;
        const label = entry.event ? `"${entry.event}"` : entry.label;
        for (const f of findings) {
            issues.push({ ruleId: f.ruleId, severity: f.severity, area, message: `${label}: ${f.message}`, location: f.path ? `${where} › ${f.path}` : where });
        }
    }
    return { issues, checked, withProblems };
}

/** Checks that need decoded containers: GA4 tag names and dataLayer events no trigger listens for. */
export function validateAgainstContainers(tracking: TrackingResult, containers: GtmContainerSummary[]): Issue[] {
    const issues: Issue[] = [];
    const decoded = containers.filter((c) => c.fetched && !c.error);
    if (!decoded.length) return issues;

    for (const c of decoded) {
        for (const name of c.ga4Events) {
            if (name.includes('{{')) continue; // set from a variable at runtime
            for (const f of eventNameFindings(name)) {
                issues.push({ ruleId: f.ruleId, severity: f.severity, area: 'tracking', message: `${c.containerId} GA4 Event tag "${name}": ${f.message}` });
            }
        }
    }

    const listeners = decoded.flatMap((c) =>
        c.customEvents.map((e) => {
            if (e.startsWith('/') && e.endsWith('/') && e.length > 2) {
                try {
                    const re = new RegExp(e.slice(1, -1));
                    return (name: string) => re.test(name);
                } catch {
                    return () => false;
                }
            }
            return (name: string) => name === e;
        }),
    );
    const events = new Set(tracking.entries.filter((e) => e.kind !== 'gtag' && e.event && !e.event.startsWith('gtm.')).map((e) => e.event!));
    for (const name of events) {
        if (!listeners.some((matches) => matches(name))) {
            issues.push({
                ruleId: 'gtm/event-without-trigger',
                severity: 'info',
                area: 'tracking',
                message: `dataLayer event "${name}" doesn't match any trigger in ${decoded.map((c) => c.containerId).join(', ')}, so it does nothing in GTM unless another tool reads it.`,
            });
        }
    }
    return issues;
}
