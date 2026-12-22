// @vitest-environment jsdom
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';
import type { CapturedRequest, CaptureResult, ConsentChoice } from '../shared/api-types';
import { adsIssues, readAdsSetup, runtimeAdsIssues } from './ads-audit';
import { addClickIds, checkClickIds, withoutClickIds } from './click-ids';
import { compareConsent } from './consent-comparison';
import type { Fetcher } from './fetchers';
import { emptyContainer } from './gtm-container';
import { decodeConsent, decodeHit } from './hit-decoding';
import { buildReport, toCsv, toJson, toMarkdown } from './report';
import { IMPACTS, impactOf, type RuleId, RULES } from './rules';
import { analyzeHtml, scanHtml, scanUrlWithBrowser } from './scan';
import type { RuntimeResult } from './types';

const GA4 = 'https://region1.google-analytics.com/g/collect?v=2&tid=G-1&en=page_view';
const META = 'https://www.facebook.com/tr?id=1&ev=PageView';
const hit = (phase: CapturedRequest['phase'], url: string): CapturedRequest => ({ t: 1, phase, url, method: 'GET', type: 'image' });
const cookie = (name: string, value = 'x') => ({ name, value, domain: 'shop.test' });

const visit = (choice: ConsentChoice, over: Partial<CaptureResult> = {}): CaptureResult => ({
    requestedUrl: 'https://shop.test/',
    landedUrl: 'https://shop.test/',
    finalUrl: 'https://shop.test/',
    fetchedAs: 'browser',
    elapsedMs: 1000,
    pushes: [],
    hits: [],
    scripts: [],
    consent: { requested: true, clicked: true, banner: true, choice, cmp: 'OneTrust' },
    cookies: { before: [], after: [] },
    runtimeIds: [],
    renderedHtml: '',
    htmlTruncated: false,
    blockedRequests: 0,
    timedOut: false,
    errors: [],
    ...over,
});
const ids = (findings: Array<{ ruleId: string }>) => findings.map((f) => f.ruleId);

describe('consent test', () => {
    const accept = visit('accept', {
        hits: [hit('before-consent', `${GA4}&gcs=G100`), hit('after-consent', `${GA4}&gcs=G111`), hit('next-page', META)],
        cookies: { before: [], after: [cookie('_ga'), cookie('session')] },
    });

    it('approves a site that respects a rejection', () => {
        const { comparison, findings } = compareConsent(accept, visit('reject', { hits: [hit('before-consent', META), hit('next-page', `${GA4}&gcs=G100`)] }));
        expect(ids(findings)).toEqual(['consent/reject-respected']);
        expect(comparison.rows.find((r) => r.vendor === 'Google Analytics 4')?.cells).toEqual({
            none: { requests: 1, consent: 'denied' },
            accept: { requests: 1, consent: 'granted' },
            reject: { requests: 1, consent: 'denied' },
        });
        expect(comparison.columns[1].cookies).toEqual(['_ga']);
    });

    it('catches tags and cookies that ignore it', () => {
        const reject = visit('reject', {
            hits: [hit('after-consent', META), hit('next-page', `${GA4}&gcs=G111`)],
            cookies: { before: [], after: [cookie('_fbp'), cookie('OptanonConsent')] },
        });
        const { findings } = compareConsent({ ...accept, cookies: { before: [cookie('_ga')], after: [] } }, reject);
        expect(ids(findings)).toEqual([
            'consent/cookies-before-choice',
            'consent/granted-after-reject',
            'consent/vendor-after-reject',
            'consent/cookies-after-reject',
        ]);
    });

    it("never calls a rejection respected when it wasn't tested", () => {
        const noButton = visit('reject', { consent: { requested: true, clicked: false, banner: true, choice: 'reject' } });
        expect(ids(compareConsent(accept, noButton).findings)).toEqual(['consent/no-reject-button']);
        const failed = compareConsent(accept, undefined, 'The visit failed: busy.');
        expect(ids(failed.findings)).toEqual(['consent/reject-not-tested']);
        expect(failed.comparison.columns[2]).toMatchObject({ ran: false, note: 'The visit failed: busy.' });
    });
});

describe('Consent Mode state', () => {
    it('reads all four signals and how they were set', () => {
        expect(decodeConsent('G100', '13r3q3p3l5l1')).toMatchObject({
            ad_storage: 'denied',
            analytics_storage: 'denied',
            ad_user_data: 'denied',
            history: { ad_storage: 'denied by default, then granted', ad_user_data: 'denied by default' },
        });
        expect(decodeConsent('G1--', '13l3l3l3l1l1')).toMatchObject({ gcs: 'G1--' });
        expect(decodeConsent(undefined, '13l3l3l3l1l1')).toBeUndefined();
        expect(decodeConsent(undefined, 'unexpected')).toBeUndefined();
    });
});

describe('ad click IDs', () => {
    const landed = addClickIds('https://shop.test/?a=1');

    it('are kept through the visit and saved by each vendor', () => {
        const good = visit('accept', {
            landedUrl: landed,
            finalUrl: landed,
            cookies: { before: [], after: [cookie('_gcl_aw', 'GCL.1.audit-test-gclid-1')] },
        });
        const { checks, findings } = checkClickIds(good, ['AW-1']);
        expect(findings).toEqual([]);
        expect(checks[0]).toEqual({
            parameter: 'gclid',
            landed: true,
            kept: true,
            cookie: { name: '_gcl_aw', vendor: 'Google Ads', stored: true, tested: true },
        });
    });

    it('are taken out of what the tags recorded', () => {
        const page = `https://region1.google-analytics.com/g/collect?v=2&dl=${encodeURIComponent(landed)}&en=page_view`;
        const pushes: CaptureResult['pushes'] = [
            { t: 1, phase: 'load', name: 'dataLayer', kind: 'push', data: { url: landed, bare: addClickIds('https://shop.test/') } },
        ];
        const clean = withoutClickIds(visit('accept', { finalUrl: landed, hits: [hit('load', page)], pushes }));
        expect(clean.finalUrl).toBe('https://shop.test/?a=1');
        expect(clean.hits[0].url).toBe(`https://region1.google-analytics.com/g/collect?v=2&dl=${encodeURIComponent('https://shop.test/?a=1')}&en=page_view`);
        expect(clean.pushes[0].data).toEqual({ url: 'https://shop.test/?a=1', bare: 'https://shop.test/' });
    });

    it('are reported when lost, removed or not saved', () => {
        expect(ids(checkClickIds(visit('accept'), []).findings)).toEqual(['clickid/lost-in-redirect']);
        expect(ids(checkClickIds(visit('accept', { landedUrl: landed }), ['AW-1']).findings)).toEqual(['clickid/removed-by-script', 'clickid/not-stored']);
        const unanswered = visit('accept', { landedUrl: landed, finalUrl: landed, consent: { requested: false, clicked: false, banner: true } });
        expect(checkClickIds(unanswered, ['AW-1']).findings).toEqual([]);
    });
});

describe('Google Ads conversions', () => {
    const setup = async (code: string, extraTag = '') => {
        const { tracking } = await analyzeHtml(`<html><head><script>${code}</script>${extraTag}</head></html>`, 'https://shop.test/');
        return { tracking, ads: readAdsSetup(tracking) };
    };

    it('checks labels, currency, transaction IDs and duplicates', async () => {
        const { tracking } = await setup(`gtag('event','conversion',{send_to:'AW-1/abc',value:10}); gtag('event','conversion',{send_to:'AW-2'});`);
        tracking.containers = [
            {
                ...emptyContainer('GTM-1'),
                fetched: true,
                error: undefined,
                tags: [
                    {
                        kind: 'Google Ads',
                        fn: '__awct',
                        firesOn: [],
                        blockedBy: [],
                        paused: false,
                        consent: [],
                        conversion: { id: 'AW-1', label: 'abc', value: '1', currency: 'GBP', transactionId: 'x' },
                    },
                ],
            },
        ];
        const ads = readAdsSetup(tracking);
        expect(ids(adsIssues(ads, true))).toEqual(
            expect.arrayContaining(['ads/label-missing', 'ads/currency-missing', 'ads/transaction-id-missing', 'ads/value-missing', 'ads/configured-twice']),
        );
    });

    it('only calls click storage missing when everything could be read', async () => {
        const conversion = { conversions: [{ id: 'AW-1', label: 'a', source: 'GTM-1' }] };
        expect(ids(adsIssues(conversion, true))).toContain('ads/no-click-storage');
        expect(ids(adsIssues(conversion, false))).not.toContain('ads/no-click-storage');
        expect(ids(adsIssues({ ...conversion, clickStorage: 'Conversion Linker' }, true))).not.toContain('ads/no-click-storage');
    });

    it('spots a conversion sent twice, but not one sent to two Google hosts', () => {
        const at = (host: string) => decodeHit(hit('load', `https://${host}/pagead/conversion/1/?label=a&value=5&currency_code=GBP&oid=9&em=tv.1~em.abc`));
        const run = (hosts: string[]) => ids(runtimeAdsIssues({ conversions: [] }, { hits: hosts.map(at) } as RuntimeResult));
        expect(run(['www.googleadservices.com', 'googleads.g.doubleclick.net'])).not.toContain('ads/duplicate-conversion');
        expect(run(['www.googleadservices.com', 'www.googleadservices.com'])).toContain('ads/duplicate-conversion');
    });
});

describe('a scan that compares choices', () => {
    const PAGE = '<html><head><title>T</title></head><body>x</body></html>';
    const own: Fetcher = {
        label: 'test',
        isPublic: false,
        fetch: async (url) => ({
            text: url.endsWith('robots.txt') ? '' : PAGE,
            status: 200,
            ok: true,
            redirects: [],
            truncated: false,
            via: 'test',
            viaPublic: false,
        }),
    };
    let calls: string[];
    let busyOnce: boolean;
    beforeEach(() => {
        calls = [];
        busyOnce = false;
        vi.stubGlobal('fetch', async (url: string) => {
            const choice = new URLSearchParams(url.split('?')[1]).get('consent') as ConsentChoice;
            calls.push(choice);
            if (choice === 'reject' && busyOnce) {
                busyOnce = false;
                return Response.json({ ok: false, error: { code: 'busy', message: 'Busy.' } }, { status: 503 });
            }
            return Response.json(visit(choice, { hits: [hit('next-page', META)], renderedHtml: PAGE }));
        });
    });
    afterEach(() => vi.unstubAllGlobals());
    const run = () => scanUrlWithBrowser('https://shop.test/', { fetchers: [own], captureEndpoint: '/api/capture-page', consentTest: 'compare' });

    it('keeps the second page view out of the timeline', async () => {
        const result = await run();
        expect(result.runtime?.hits).toEqual([]);
        expect(result.runtime?.comparison?.rows[0]).toMatchObject({ vendor: 'Meta Pixel', cells: { none: { requests: 0 }, reject: { requests: 1 } } });
        expect(ids(result.issues)).toContain('consent/vendor-after-reject');
    });

    it('waits its turn on a server that allows one browser at a time', async () => {
        busyOnce = true;
        const result = await run();
        expect(calls).toEqual(['accept', 'reject', 'reject']);
        expect(result.runtime?.comparison?.columns[2].ran).toBe(true);
    });
});

describe('the report', () => {
    const HTML = `<html><head><title>=HYPERLINK("http://evil.test")</title><meta name="robots" content="noindex">
        <script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"x","offers":{"@type":"Offer","price":"=1+1|<b>[a](javascript:x)"}}</script></head></html>`;
    const report = async () => buildReport(await scanHtml(HTML, { fetchers: [], pageUrl: 'https://www.shop.test/' }));

    it('puts the costliest problem first and says what was not tested', async () => {
        const r = await report();
        expect(r.fixFirst[0]).toMatchObject({ ruleId: 'seo/noindex', why: IMPACTS.indexing.text });
        expect(r.headline).toMatch(/^This page has \d+ problems to fix/);
        expect(r.themes.find((t) => t.theme === 'consent')?.status).toBe('unchecked');
        expect(r.notChecked.join()).toMatch(/cookie banner/);
        expect(r.findings.every((f) => f.severity !== 'info')).toBe(true);
    });

    it('makes page text harmless in spreadsheets and Markdown', async () => {
        const r = await report();
        r.findings[0].examples = [{ message: '=cmd|"x"', locations: ['+1'] }];
        const csv = toCsv(r);
        expect(csv).toContain(`"'=cmd|""x"""`);
        expect(csv).toContain(`"'+1"`);
        expect(csv.trim().split('\r\n').length).toBeGreaterThan(2);
        expect(toMarkdown(r)).not.toMatch(/[^\\]<b>|[^\\]\[a\]\(javascript/);
        expect((JSON.parse(toJson(r)) as { formatVersion: number }).formatVersion).toBe(1);
    });

    it('gives every rule a reason that matters', () => {
        for (const id of Object.keys(RULES) as RuleId[]) expect(IMPACTS[impactOf(id)], id).toBeDefined();
    });
});
