/** Puts three visits side by side: no choice made, cookies accepted, cookies rejected. */
import type { CaptureResult, CapturedRequest } from '../shared/api-types';
import { consentPlatformsLoaded, cookieVendor } from '../shared/vendors';
import { plural } from './format';
import { decodeHit } from './hit-decoding';
import type { ConsentCell, ConsentColumn, ConsentComparison, Finding, TagHit } from './types';

const isGranted = (h: TagHit) => h.consent?.analytics_storage === 'granted' || h.consent?.ad_storage === 'granted';
const isDenied = (h: TagHit) => h.consent?.analytics_storage === 'denied' && h.consent.ad_storage === 'denied';

function stateOf(hits: TagHit[]): ConsentCell['consent'] {
    if (!hits.some((h) => h.google)) return undefined;
    if (hits.every((h) => !h.consent)) return 'none';
    if (hits.some(isGranted)) return hits.every(isGranted) ? 'granted' : 'mixed';
    return hits.every((h) => !h.consent || isDenied(h)) ? 'denied' : 'mixed';
}

function groupByVendor(requests: CapturedRequest[]): Map<string, TagHit[]> {
    const groups = new Map<string, TagHit[]>();
    for (const hit of requests.map(decodeHit)) groups.set(hit.vendor, [...(groups.get(hit.vendor) ?? []), hit]);
    return groups;
}

const trackingCookies = (cookies: Array<{ name: string }> | undefined) => [...new Set((cookies ?? []).map((c) => c.name))].filter(cookieVendor).sort();
const listCookies = (names: string[]) => names.map((n) => `${n} (${cookieVendor(n)})`).join(', ');

/** The requests made once a choice was in place, on this page and the next one. */
const afterChoice = (capture: CaptureResult) => capture.hits.filter((h) => h.phase === 'after-consent' || h.phase === 'next-page');

function choiceColumn(state: 'accept' | 'reject', capture: CaptureResult | undefined, failure?: string): ConsentColumn {
    const name = state === 'accept' ? 'accept' : 'reject';
    if (!capture) return { state, ran: false, note: failure ?? 'This visit failed.', cookies: [] };
    const platform = capture.consent.cmp ?? consentPlatformsLoaded(capture.scripts)[0];
    if (!capture.consent.clicked) {
        const note = capture.consent.banner
            ? `The banner had no ${name} button on its first screen.`
            : platform
              ? `${platform} loaded, but its ${name} button couldn't be found.`
              : 'No cookie banner was found.';
        return { state, ran: false, note, cookies: [] };
    }
    const reloaded = capture.hits.some((h) => h.phase === 'next-page') || capture.pushes.some((p) => p.phase === 'next-page');
    return {
        state,
        ran: true,
        note: reloaded ? undefined : 'Only this page view was seen, so tags that wait for the next page may be missing.',
        cookies: trackingCookies(capture.cookies?.after),
    };
}

/** `accept` also supplies the "no choice" column: everything it recorded before the click. */
export function compareConsent(
    accept: CaptureResult,
    reject: CaptureResult | undefined,
    rejectFailure?: string,
): { comparison: ConsentComparison; findings: Finding[] } {
    const none = groupByVendor(accept.hits.filter((h) => h.phase === 'before-consent' || h.phase === 'load'));
    const accepted = groupByVendor(afterChoice(accept));
    const rejected = groupByVendor(reject ? afterChoice(reject) : []);
    const cookiesBefore = trackingCookies(accept.cookies?.before);
    const columns: ConsentColumn[] = [
        { state: 'none', ran: true, cookies: cookiesBefore },
        choiceColumn('accept', accept),
        choiceColumn('reject', reject, rejectFailure),
    ];
    const cell = (hits: TagHit[] | undefined): ConsentCell => ({ requests: hits?.length ?? 0, consent: hits && stateOf(hits) });
    const vendors = [...new Set([...none.keys(), ...accepted.keys(), ...rejected.keys()])].sort();
    const rows = vendors.map((vendor) => {
        const any = none.get(vendor) ?? accepted.get(vendor) ?? rejected.get(vendor)!;
        return {
            vendor,
            google: any[0].google,
            cells: { none: cell(none.get(vendor)), accept: cell(accepted.get(vendor)), reject: cell(rejected.get(vendor)) },
        };
    });

    const findings: Finding[] = [];
    const banner = accept.consent.banner || reject?.consent.banner || consentPlatformsLoaded(accept.scripts).length > 0;
    if (banner && cookiesBefore.length) {
        findings.push({
            ruleId: 'consent/cookies-before-choice',
            severity: 'warning',
            message: `Tracking cookies set before the visitor chose: ${listCookies(cookiesBefore)}.`,
        });
    }
    const [, , rejectColumn] = columns;
    if (reject && rejectColumn.ran) {
        for (const { vendor, google, cells } of rows) {
            const { requests, consent } = cells.reject;
            if (!requests) continue;
            const sent = `${vendor} sent ${plural(requests, 'request')} after the visitor rejected cookies`;
            if (!google) findings.push({ ruleId: 'consent/vendor-after-reject', severity: 'error', message: `${sent}.` });
            else if (consent === 'granted' || consent === 'mixed')
                findings.push({ ruleId: 'consent/granted-after-reject', severity: 'error', message: `${sent}, and claimed consent was granted.` });
            else if (consent === 'none')
                findings.push({
                    ruleId: 'consent/no-state-after-reject',
                    severity: 'error',
                    message: `${sent}, without telling Google that consent was refused.`,
                });
        }
        if (rejectColumn.cookies.length) {
            findings.push({
                ruleId: 'consent/cookies-after-reject',
                severity: 'error',
                message: `Tracking cookies still present after rejecting: ${listCookies(rejectColumn.cookies)}.`,
            });
        }
        if (!findings.some((f) => f.ruleId.endsWith('after-reject'))) {
            findings.push({
                ruleId: 'consent/reject-respected',
                severity: 'info',
                message: 'No tracking was seen that ignores a visitor who rejects cookies.',
            });
        }
    } else if (reject?.consent.banner) {
        findings.push({
            ruleId: 'consent/no-reject-button',
            severity: 'warning',
            message: "The cookie banner's first screen has no reject button this audit recognises, so refusing takes more effort than accepting.",
        });
    } else {
        findings.push({ ruleId: 'consent/reject-not-tested', severity: 'info', message: `Rejecting cookies wasn't tested. ${rejectColumn.note ?? ''}`.trim() });
    }
    return { comparison: { columns, rows }, findings };
}
