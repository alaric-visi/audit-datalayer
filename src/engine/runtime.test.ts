// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyzeHtml } from './scan';
import type { CaptureResult } from '../shared/api-types';
import { decodeGa4Item, decodeHit } from './hit-decoding';
import { analyzeRuntime, fromBrowserCapture } from './runtime-analysis';
import type { ScanResult } from './types';
import { trackingVendor } from '../shared/vendors';

const RAW = `<html><head><script>window.dataLayer=window.dataLayer||[];function gtag(){dataLayer.push(arguments)}</script>
<script src="https://www.googletagmanager.com/gtm.js?id=GTM-FAKE123"></script></head><body></body></html>`;
const RENDERED = RAW.replace(
    '</head>',
    '<script type="application/ld+json">{"@context":"https://schema.org","@type":"Organization","name":"Injected Org","url":"https://shop.example.com","logo":"https://shop.example.com/l.png"}</script></head>',
);

const CAPTURE: CaptureResult = {
    requestedUrl: 'https://shop.example.com/',
    finalUrl: 'https://shop.example.com/',
    status: 200,
    fetchedAs: 'browser',
    elapsedMs: 3400,
    pushes: [
        {
            t: 40,
            phase: 'before-consent',
            name: 'dataLayer',
            kind: 'gtag',
            data: ['consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' }],
        },
        { t: 45, phase: 'before-consent', name: 'dataLayer', kind: 'push', data: { event: 'page_meta', user: { email: 'jane@example.com' } } },
        {
            t: 2100,
            phase: 'after-consent',
            name: 'dataLayer',
            kind: 'gtag',
            data: ['consent', 'update', { ad_storage: 'granted', analytics_storage: 'granted' }],
        },
        {
            t: 2105,
            phase: 'after-consent',
            name: 'dataLayer',
            kind: 'push',
            data: { event: 'add_to_cart', ecommerce: { currency: 'GBP', value: 10, items: [{ item_id: 'SKU1', price: 10, quantity: 1 }] } },
        },
    ],
    hits: [
        {
            t: 30,
            phase: 'before-consent',
            url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST12345&gcs=G100&en=page_view&dl=https%3A%2F%2Fshop.example.com%2F%3Femail%3Djane%2540example.com',
            method: 'POST',
            type: 'ping',
            body: '',
        },
        { t: 60, phase: 'before-consent', url: 'https://www.facebook.com/tr?id=123456&ev=PageView&cd[value]=5', method: 'GET', type: 'image' },
        {
            t: 2200,
            phase: 'after-consent',
            url: 'https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST12345&gcs=G111',
            method: 'POST',
            type: 'fetch',
            body: 'en=purchase&cu=GBP&epn.value=10&pr1=idSKU1~nmWidget~pr10~qt1~k0colour~v0red\nen=Scroll Depth&epn.percent_scrolled=90',
        },
        {
            t: 2300,
            phase: 'after-consent',
            url: 'https://googleads.g.doubleclick.net/pagead/viewthroughconversion/123456789/?label=abc&value=10&gcs=G111',
            method: 'GET',
            type: 'image',
        },
    ],
    scripts: [
        'https://cdn.cookielaw.org/scripttemplates/otSDKStub.js',
        'https://www.googletagmanager.com/gtm.js?id=GTM-FAKE123',
        'https://connect.facebook.net/en_US/fbevents.js',
    ],
    consent: { requested: true, clicked: true, cmp: 'OneTrust' },
    runtimeIds: ['GTM-FAKE123', 'G-TEST12345'],
    renderedHtml: RENDERED,
    htmlTruncated: false,
    blockedRequests: 1,
    timedOut: false,
    errors: [],
};

async function staticResultFor(html: string): Promise<ScanResult> {
    const { schema, tracking, essentials } = await analyzeHtml(html, 'https://shop.example.com/');
    return {
        source: 'url',
        url: 'https://shop.example.com/',
        scannedAt: '',
        htmlBytes: html.length,
        schema,
        tracking,
        essentials,
        ads: { conversions: [] },
        issues: [],
    };
}

describe('tag request decoding', () => {
    it('decodes GA4 items, including custom item parameters', () => {
        expect(decodeGa4Item('idSKU1~nmWidget~pr10.5~qt2~caShoes~k0colour~v0red')).toEqual({
            item_id: 'SKU1',
            item_name: 'Widget',
            price: 10.5,
            quantity: 2,
            item_category: 'Shoes',
            colour: 'red',
        });
    });

    it('splits batched GA4 requests into events and reads Consent Mode state', () => {
        const hit = decodeHit(CAPTURE.hits[2]);
        expect(hit).toMatchObject({
            vendor: 'Google Analytics 4',
            google: true,
            id: 'G-TEST12345',
            consent: { ad_storage: 'granted', analytics_storage: 'granted', gcs: 'G111' },
        });
        expect(hit.events.map((e) => e.name)).toEqual(['purchase', 'Scroll Depth']);
        expect(hit.events[0].params).toEqual({
            value: 10,
            currency: 'GBP',
            items: [{ item_id: 'SKU1', item_name: 'Widget', price: 10, quantity: 1, colour: 'red' }],
        });
    });

    it('recognises Meta, Google Ads and server-side GA4', () => {
        expect(decodeHit(CAPTURE.hits[1])).toMatchObject({ vendor: 'Meta Pixel', id: '123456', events: [{ name: 'PageView', params: { value: '5' } }] });
        expect(decodeHit(CAPTURE.hits[3])).toMatchObject({ vendor: 'Google Ads', id: 'AW-123456789', events: [{ name: 'remarketing' }] });
        expect(decodeHit({ url: 'https://sgtm.shop.example.com/g/collect?v=2&tid=G-X1&en=page_view', method: 'POST', phase: 'load' }).vendor).toBe(
            'Google Analytics 4 (server-side)',
        );
    });
});

describe('tracking request recognition', () => {
    it.each([
        ['https://www.google.com/rmkt/collect/123/?x=1', 'Google tag'],
        ['https://www.google.co.uk/ccm/form-data/123', 'Google tag'],
        ['https://bat.bing.net/action/0?ti=1', 'Microsoft UET'],
        ['https://px4.ads.linkedin.com/collect?pid=1', 'LinkedIn Insight'],
        ['https://alb.reddit.com/rp.gif?id=1', 'Reddit Pixel'],
        ['https://t.co/1/i/adsct', 'X (Twitter) Pixel'],
        ['https://trc.taboola.com/1/log/3/unip', 'Taboola'],
        ['https://track.hubspot.com/__ptq.gif', 'HubSpot'],
        ['https://api.segment.io/v1/t', 'Segment'],
        ['https://a.klaviyo.com/client/events', 'Klaviyo'],
        ['https://edge.adobedc.net/ee/v1/interact', 'Adobe Experience Platform'],
        ['https://in.hotjar.com/api/v2/client', 'Hotjar'],
        ['https://shop.example/metrics/abc?v=2&tid=G-ABC1234567&en=purchase', 'Google Analytics'],
    ])('recognises %s', (url, vendor) => expect(trackingVendor(url)?.name).toBe(vendor));

    it.each([
        'https://www.googleadservices.com/pagead/conversion_async.js',
        'https://securepubads.g.doubleclick.net/pagead/managed/js/gpt/m2026/pubads_impl.js',
        'https://www.googletagmanager.com/gtag/js?id=G-ABC1234567',
        'https://www.facebook.com/travel',
        'https://t.co/abc',
        'https://shop.example/api/cart?v=2',
    ])('leaves %s alone', (url) => expect(trackingVendor(url)).toBeUndefined());
});

describe('runtime analysis', () => {
    const messagesFor = async (over: Partial<CaptureResult>) =>
        (await analyzeRuntime(fromBrowserCapture({ ...CAPTURE, pushes: [], hits: [], blockedRequests: 0, ...over }), undefined)).issues.map((i) => i.message);

    it('accepts an ecommerce push cleared earlier in the same dataLayer', async () => {
        const push = (t: number, data: unknown, name = 'dataLayer') => ({ t, phase: 'load' as const, name, kind: 'push' as const, data });
        const view = { event: 'view_item', ecommerce: { currency: 'GBP', value: 1, items: [{ item_id: 'a', price: 1, quantity: 1 }] } };
        const uncleared = async (pushes: CaptureResult['pushes']) => (await messagesFor({ pushes })).filter((m) => m.includes('Not preceded by')).length;

        expect(await uncleared([push(1, { ecommerce: null }), push(2, { event: 'gtm.scrollDepth' }), push(3, view)])).toBe(0);
        expect(await uncleared([push(1, { ecommerce: null }), push(2, view), push(3, view)])).toBe(1);
        expect(await uncleared([push(1, { ecommerce: null }, 'otherLayer'), push(2, view)])).toBe(1);
    });

    it("doesn't fault requests Google's own tag sends", async () => {
        const hit = (url: string) => ({ t: 1, phase: 'load' as const, url, method: 'POST', type: 'fetch' });
        const messages = await messagesFor({
            hits: [
                hit('https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST12345&gcs=G111&en=user_engagement'),
                hit('https://stats.g.doubleclick.net/g/collect?v=2&tid=G-TEST12345&cid=1&gtm=45'),
            ],
        });
        expect(messages.filter((m) => /reserved|event name/.test(m))).toEqual([]);
    });

    it('validates runtime events, audits consent and diffs rendered structured data', async () => {
        const staticResult = await staticResultFor(RAW);
        const runtime = await analyzeRuntime(fromBrowserCapture(CAPTURE), staticResult, analyzeHtml);
        const messages = runtime.issues.map((i) => `${i.severity}: ${i.message}`).join('\n');

        // Consent
        expect(messages).toMatch(/error: Google Analytics 4 sent data at \+30 ms, before the Consent Mode default at \+40 ms/);
        expect(messages).toMatch(/warning: Meta Pixel sent 1 request before the visitor accepted cookies/);
        expect(messages).toMatch(/info: 1 Google tag request went out before consent with storage denied/);
        expect(messages).not.toMatch(/No Consent Mode update followed/);
        expect(runtime.consentPlatforms).toEqual(['OneTrust']);

        // GA4 hits are validated like dataLayer events, and checked for personal data
        expect(messages).toMatch(/error: Google Analytics 4 "purchase": transaction_id is required for purchase/);
        expect(messages).toMatch(/error: Google Analytics 4 "Scroll Depth": "Scroll Depth" isn't a valid GA4 event name/);
        expect(messages).toMatch(/error: Google Analytics 4 "page_view": The page URL has personal data in \?email=/);

        // dataLayer pushes captured at runtime
        expect(messages).toMatch(/error: "page_meta": Contains an email address \(j\*\*\*@example.com\)/);
        expect(runtime.pushes.map((p) => p.entry.label)).toEqual([
            "gtag('consent', 'default')",
            'dataLayer.push',
            "gtag('consent', 'update')",
            'dataLayer.push',
        ]);

        // Rendered vs source
        expect(runtime.schemaAddedByJs.map((i) => i.data.name)).toEqual(['Injected Org']);
        expect(messages).toMatch(/warning: 1 structured data entity only exists after JavaScript runs \(Organization\)/);
        expect(messages).toMatch(/Loaded at runtime but not in the page source: G-TEST12345/);
        expect(messages).toMatch(/1 request to private addresses or unusual ports was blocked/);

        expect(runtime.vendors).toEqual(expect.arrayContaining(['Google Tag Manager', 'Meta Pixel', 'Google Analytics 4', 'Google Ads']));
        expect(runtime.methods.map((m) => `${m.name}: ${m.details}`)).toEqual([
            'Runtime pushes: 4',
            'Tag requests: 4 from 3 vendors',
            'Consent banner: OneTrust, accepted',
            'Tags loaded: GTM-FAKE123, G-TEST12345',
        ]);
    });

    it('flags tags that ignore the banner when it cannot be clicked', async () => {
        const unclicked: CaptureResult = {
            ...CAPTURE,
            consent: { requested: true, clicked: false },
            hits: CAPTURE.hits.slice(0, 2),
            pushes: CAPTURE.pushes.slice(0, 2),
        };
        const runtime = await analyzeRuntime(fromBrowserCapture(unclicked), undefined);
        expect(runtime.consentFindings.map((f) => f.message)).toEqual(
            expect.arrayContaining([
                "OneTrust loaded, but its accept button couldn't be clicked (it may sit in an iframe). Everything here ran before any consent choice.",
                'Meta Pixel sent 1 request while the consent banner was unanswered.',
            ]),
        );
    });
});
