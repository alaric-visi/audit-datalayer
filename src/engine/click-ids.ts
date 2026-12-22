/** Checks that ad click IDs survive redirects and scripts, and reach the cookies that link sales back to ads. */
import type { CaptureResult } from '../shared/api-types';
import { vendorsLoaded } from '../shared/vendors';
import type { ClickIdCheck, Finding } from './types';

interface TestParameter {
    name: string;
    value: string;
    /** First-party cookie the vendor's script copies it into, and how to tell that script is on the page. */
    cookie?: { pattern: RegExp; label: string; vendor: string; expected: (capture: CaptureResult, ids: string[]) => boolean };
}

const googleAds = (capture: CaptureResult, ids: string[]) =>
    [...ids, ...capture.runtimeIds].some((id) => id.startsWith('AW-')) || capture.hits.some((h) => /\/pagead\/|googleadservices\.com/.test(h.url));
const loads = (vendor: string) => (capture: CaptureResult) => vendorsLoaded(capture.scripts).includes(vendor);

const TEST_PARAMETERS: TestParameter[] = [
    { name: 'gclid', value: 'audit-test-gclid-1', cookie: { pattern: /^_gcl_aw$/, label: '_gcl_aw', vendor: 'Google Ads', expected: googleAds } },
    { name: 'gbraid', value: 'audit-test-gbraid-1' },
    { name: 'wbraid', value: 'audit-test-wbraid-1' },
    {
        name: 'msclkid',
        value: 'audit-test-msclkid-1',
        cookie: { pattern: /^_uetmsclkid$/, label: '_uetmsclkid', vendor: 'Microsoft UET', expected: loads('Microsoft UET') },
    },
    { name: 'fbclid', value: 'audit-test-fbclid-1', cookie: { pattern: /^_fbc$/, label: '_fbc', vendor: 'Meta Pixel', expected: loads('Meta Pixel') } },
    { name: 'utm_source', value: 'audit-test' },
    { name: 'utm_medium', value: 'cpc' },
    { name: 'utm_campaign', value: 'audit-test' },
];

export function addClickIds(url: string): string {
    const u = new URL(url);
    for (const { name, value } of TEST_PARAMETERS) u.searchParams.set(name, value);
    return u.href;
}

/** Takes the test parameters back out of what the tags recorded, so they can't cause findings of their own, such as an address that is too long. */
export function withoutClickIds(capture: CaptureResult): CaptureResult {
    const names = TEST_PARAMETERS.map(({ name, value }) => `${name}(?:=|%3D)${value}`).join('|');
    const pattern = new RegExp(`(?:[?&]|%3F|%26)(?:${names})(?![\\w-])`, 'gi');
    const clean = <T>(value: T): T => JSON.parse(JSON.stringify(value).replace(pattern, '')) as T;
    return { ...capture, finalUrl: clean(capture.finalUrl), pushes: clean(capture.pushes), hits: clean(capture.hits) };
}

const carries = (url: string, { name, value }: TestParameter) => {
    try {
        return new URL(url).searchParams.get(name) === value;
    } catch {
        return false;
    }
};

export function checkClickIds(capture: CaptureResult, tagIds: string[]): { checks: ClickIdCheck[]; findings: Finding[] } {
    if (!capture.landedUrl) return { checks: [], findings: [] };
    const landed = capture.landedUrl;
    const cookies = capture.cookies?.after ?? capture.cookies?.before ?? [];
    // Without a click on the banner, a well-behaved tag won't store anything, so nothing can be concluded.
    const mayStore = capture.consent.clicked || !capture.consent.banner;
    const checks = TEST_PARAMETERS.map((p): ClickIdCheck => {
        const stored = p.cookie && cookies.some((c) => p.cookie!.pattern.test(c.name) && c.value.includes(p.value));
        const expected = p.cookie?.expected(capture, tagIds) ?? false;
        return {
            parameter: p.name,
            landed: carries(landed, p),
            kept: carries(capture.finalUrl, p),
            cookie: p.cookie && (stored || expected) ? { name: p.cookie.label, vendor: p.cookie.vendor, stored: !!stored, tested: mayStore } : undefined,
        };
    });

    const findings: Finding[] = [];
    const names = (list: ClickIdCheck[]) => list.map((c) => c.parameter).join(', ');
    const lost = checks.filter((c) => !c.landed);
    if (lost.length) {
        findings.push({
            ruleId: 'clickid/lost-in-redirect',
            severity: 'error',
            message: `A redirect drops ${names(lost)} from the address, so ad clicks that arrive here can't be matched to sales.`,
        });
    }
    const removed = checks.filter((c) => c.landed && !c.kept);
    if (removed.length) {
        findings.push({
            ruleId: 'clickid/removed-by-script',
            severity: 'info',
            message: `A script removes ${names(removed)} from the address after the page loads. Tags that start later won't see ${removed.length === 1 ? 'it' : 'them'}.`,
        });
    }
    for (const { parameter, landed: arrived, cookie } of checks) {
        if (!arrived || !cookie || cookie.stored || !cookie.tested) continue;
        findings.push({
            ruleId: 'clickid/not-stored',
            severity: 'warning',
            message: `${cookie.vendor} is on the page but didn't save ${parameter} in its ${cookie.name} cookie, so sales on later pages may not be credited to the ad.`,
        });
    }
    return { checks, findings };
}
