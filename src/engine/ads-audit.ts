/** Google Ads conversions, from the page source, the GTM containers and the requests the browser captured. */
import { isPlainObject } from './html-utils';
import type { RuleId } from './rules';
import type { AdsConversion, AdsSetup, Finding, GtmContainerSummary, Issue, RuntimeResult, Severity, TrackingResult } from './types';

const text = (v: unknown) => (v === undefined || v === null || v === '' ? undefined : String(v));
const keyOf = (c: Pick<AdsConversion, 'id' | 'label'>) => `${c.id}/${c.label ?? ''}`;

/** gtag('event', …, { send_to: 'AW-123/label', value, currency, transaction_id }) */
function fromPage(tracking: TrackingResult): AdsConversion[] {
    return tracking.entries.flatMap((entry) => {
        const args = entry.data;
        if (entry.kind !== 'gtag' || !Array.isArray(args) || args[0] !== 'event' || !isPlainObject(args[2])) return [];
        const params = args[2];
        const targets = (Array.isArray(params.send_to) ? params.send_to : [params.send_to]).filter((t): t is string => typeof t === 'string');
        return targets
            .filter((t) => /^AW-\d+/.test(t))
            .map((target) => {
                const [id, label] = target.split('/');
                return {
                    id,
                    label,
                    source: `Page source${entry.line ? `, line ${entry.line}` : ''}`,
                    value: text(params.value),
                    currency: text(params.currency),
                    transactionId: text(params.transaction_id),
                };
            });
    });
}

const fromContainers = (containers: GtmContainerSummary[]): AdsConversion[] =>
    containers.flatMap((c) => c.tags.filter((t) => t.conversion && !t.paused).map((t) => ({ ...t.conversion!, source: c.containerId })));

/** Requests that report a conversion. One conversion goes to several Google hosts, so repeats are counted per host. */
function fromRequests(runtime: RuntimeResult): { conversions: AdsConversion[]; repeated: string[] } {
    const conversions = new Map<string, AdsConversion>();
    const seen = new Map<string, number>();
    for (const hit of runtime.hits) {
        for (const event of hit.events) {
            if (hit.vendor !== 'Google Ads' || event.name !== 'conversion') continue;
            const p = event.params;
            const conversion: AdsConversion = {
                id: hit.id ?? '',
                label: text(p.label),
                source: 'Sent in the browser',
                value: text(p.value),
                currency: text(p.currency_code),
                transactionId: text(p.oid),
                enhanced: p.enhanced === true,
            };
            const key = keyOf(conversion);
            conversions.set(key, conversions.get(key) ?? conversion);
            const url = new URL(hit.url);
            const place = `${key}|${conversion.transactionId ?? ''}|${hit.method}|${url.hostname}${url.pathname}`;
            seen.set(place, (seen.get(place) ?? 0) + 1);
        }
    }
    return { conversions: [...conversions.values()], repeated: [...new Set([...seen].filter(([, n]) => n > 1).map(([place]) => place.split('|')[0]))] };
}

/** One finding per problem and source, because a container can hold dozens of conversion tags. */
function conversionFindings(conversions: AdsConversion[]): Finding[] {
    const checks: Array<{ ruleId: RuleId; severity: Severity; fails: (c: AdsConversion) => boolean; text: string }> = [
        { ruleId: 'ads/label-missing', severity: 'error', fails: (c) => !c.label, text: "No conversion label, so Google Ads can't record it" },
        {
            ruleId: 'ads/currency-missing',
            severity: 'warning',
            fails: (c) => c.value !== undefined && !c.currency,
            text: "Value sent without a currency, so Google Ads assumes your account's",
        },
        {
            ruleId: 'ads/transaction-id-missing',
            severity: 'info',
            fails: (c) => c.value !== undefined && !c.transactionId,
            text: 'Value sent without a transaction ID. If this is a sale, reloading the confirmation page counts it again',
        },
        {
            ruleId: 'ads/value-missing',
            severity: 'info',
            fails: (c) => c.value === undefined,
            text: 'No value sent, which is fine if you set a fixed one in Google Ads',
        },
    ];
    const sources = [...new Set(conversions.map((c) => c.source))];
    return checks.flatMap(({ ruleId, severity, fails, text: problem }) =>
        sources.flatMap((source) => {
            const names = [...new Set(conversions.filter((c) => c.source === source && fails(c)).map(keyOf))];
            const list = names.length > 5 ? `${names.slice(0, 5).join(', ')} and ${names.length - 5} more` : names.join(', ');
            return names.length ? [{ ruleId, severity, message: `${problem}: ${list} (${source}).` }] : [];
        }),
    );
}

export function readAdsSetup(tracking: TrackingResult): AdsSetup {
    const containers = tracking.containers.filter((c) => c.fetched && !c.error);
    const live = containers.flatMap((c) => c.tags.filter((t) => !t.paused).map((t) => t.fn));
    return {
        conversions: [...fromPage(tracking), ...fromContainers(containers)],
        // Google's tag stores click IDs itself, so a Conversion Linker is only needed without one.
        clickStorage: live.includes('__gclidw')
            ? 'Conversion Linker'
            : live.includes('__googtag') ||
                live.includes('__gaawc') ||
                tracking.ids.some((t) => /^(AW|G|GT)-/.test(t.id) && t.foundIn.some((f) => !f.startsWith('GTM container')))
              ? 'Google tag'
              : undefined,
    };
}

/** `complete` is false when a container couldn't be read, so nothing can be called missing. */
export function adsIssues(ads: AdsSetup, complete: boolean): Issue[] {
    const issues: Issue[] = [];
    const add = (f: Finding) => issues.push({ ruleId: f.ruleId, severity: f.severity, area: 'tracking', message: f.message });
    conversionFindings(ads.conversions).forEach(add);
    const inPage = new Set(ads.conversions.filter((c) => c.source.startsWith('Page')).map(keyOf));
    for (const c of ads.conversions) {
        if (!c.source.startsWith('Page') && c.label && inPage.has(keyOf(c)))
            add({
                ruleId: 'ads/configured-twice',
                severity: 'warning',
                message: `${keyOf(c)} is set up both in the page and in ${c.source}, so it may be counted twice.`,
            });
    }
    if (complete && ads.conversions.length && !ads.clickStorage)
        add({
            ruleId: 'ads/no-click-storage',
            severity: 'error',
            message: 'Nothing on the page saves Google Ads click IDs: there is no Google tag and no Conversion Linker, so conversions on later pages are lost.',
        });
    return issues;
}

/** Adds what the browser saw to the setup, and returns problems only visible there. */
export function runtimeAdsIssues(ads: AdsSetup, runtime: RuntimeResult): Issue[] {
    const { conversions, repeated } = fromRequests(runtime);
    if (!conversions.length) return [];
    ads.conversions = [...ads.conversions, ...conversions];
    const known = new Set(ads.conversions.filter((c) => c.source !== 'Sent in the browser').map(keyOf));
    const issues: Issue[] = [];
    const add = (f: Finding) => issues.push({ ruleId: f.ruleId, severity: f.severity, area: 'runtime', message: f.message });
    conversionFindings(conversions.filter((c) => !known.has(keyOf(c)))).forEach(add);
    for (const key of repeated) add({ ruleId: 'ads/duplicate-conversion', severity: 'error', message: `${key} was sent more than once in one page view.` });
    if (!conversions.some((c) => c.enhanced))
        add({
            ruleId: 'ads/enhanced-conversions-off',
            severity: 'info',
            message: 'No conversion carried hashed customer details, so enhanced conversions look off for this page.',
        });
    return issues;
}
