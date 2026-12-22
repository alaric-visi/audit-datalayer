// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import type { FetchedPage, Fetcher } from './fetchers';
import { compareEssentials, parseRobotsHeader, renderedChangeIssues } from './page-essentials';
import { checkRobotsTxt } from './robots-txt';
import { analyzeHtml, scanUrl } from './scan';
import type { ScanResult } from './types';

const URL_ = 'https://shop.test/shoe';
const GOOD_HEAD = `<title>Blue shoe | Shop</title><meta name="description" content="A blue shoe.">
<link rel="canonical" href="${URL_}"><meta name="viewport" content="width=device-width">
<meta property="og:title" content="Blue shoe"><meta property="og:image" content="https://shop.test/shoe.jpg">`;
const html = (head: string, body = '<h1>Blue shoe</h1>') => `<!doctype html><html lang="en"><head>${head}</head><body>${body}</body></html>`;

const fetcher = (pages: Record<string, Partial<FetchedPage>>): Fetcher => ({
    label: 'test',
    isPublic: false,
    fetch: async (url, { userAgent }) => {
        const page = pages[`${userAgent} ${url}`] ?? pages[url];
        if (!page) throw new Error('not found');
        return { text: '', status: 200, ok: true, redirects: [], truncated: false, via: 'test', viaPublic: false, fetchedAs: userAgent, ...page };
    },
});
const scan = (page: string, headers?: Record<string, string>, robots: Partial<FetchedPage> = { status: 404, ok: false, text: 'Not found' }) =>
    scanUrl(URL_, { fetchers: [fetcher({ [URL_]: { text: page, headers }, 'https://shop.test/robots.txt': robots })] });
const seo = (r: ScanResult) => r.issues.filter((i) => i.area === 'seo').map((i) => i.ruleId);

describe('page essentials', () => {
    it('finds nothing wrong with a complete page', async () => {
        expect(seo(await scan(html(GOOD_HEAD)))).toEqual([]);
    });

    it('finds missing basics', async () => {
        const ids = seo(await scan('<html><head></head><body><svg><title>Icon</title></svg></body></html>'));
        expect(ids).toEqual(
            expect.arrayContaining([
                'seo/title-missing',
                'seo/description-missing',
                'seo/canonical-missing',
                'seo/h1-missing',
                'seo/viewport-missing',
                'seo/lang-missing',
            ]),
        );
    });

    it('reads robots rules meant for Google from the header', async () => {
        expect(parseRobotsHeader('bingbot: noindex, nofollow')).toEqual([]);
        expect(parseRobotsHeader('max-snippet: 20, googlebot: noindex')).toEqual(['max-snippet: 20', 'noindex']);
        expect(seo(await scan(html(GOOD_HEAD), { 'x-robots-tag': 'none' }))).toEqual(['seo/noindex']);
    });

    it.each([
        ['<link rel="canonical" href="https://shop.test/a"><link rel="canonical" href="https://shop.test/b">', 'seo/canonical-conflict'],
        ['<link rel="canonical" href="https://shop.test/other">', 'seo/canonical-elsewhere'],
        ['<link rel="canonical" href="/shoe">', 'seo/canonical-relative'],
        [`<div>oops</div><link rel="canonical" href="${URL_}">`, 'seo/canonical-in-body'],
    ])('checks the canonical link: %s', async (tag, rule) => {
        expect(seo(await scan(html(GOOD_HEAD.replace(/<link[^>]*>/, '') + tag)))).toContain(rule);
    });

    it('accepts a canonical that only drops tracking parameters', async () => {
        const page = `${URL_}?utm_source=x`;
        const result = await scanUrl(page, { fetchers: [fetcher({ [page]: { text: html(GOOD_HEAD) } })] });
        expect(seo(result)).toEqual([]);
    });

    it('checks hreflang', async () => {
        const link = (lang: string, href: string) => `<link rel="alternate" hreflang="${lang}" href="${href}">`;
        expect(
            seo(await scan(html(GOOD_HEAD + link('en-GB', URL_) + link('x-default', 'https://shop.test/') + link('zh-Hant-TW', 'https://shop.test/tw')))),
        ).toEqual([]);
        expect(seo(await scan(html(GOOD_HEAD + link('en-UK', 'https://shop.test/uk') + link('de', '/de') + link('de', 'https://shop.test/de2'))))).toEqual(
            expect.arrayContaining(['seo/hreflang-invalid', 'seo/hreflang-relative', 'seo/hreflang-self', 'seo/hreflang-conflict']),
        );
    });

    it('reports what JavaScript changes', async () => {
        const read = async (page: string) => (await analyzeHtml(page, URL_)).essentials;
        const source = await read(html(GOOD_HEAD));
        const rendered = await read(html(`${GOOD_HEAD.replace('Blue shoe | Shop', 'Red shoe')}<meta name="robots" content="noindex">`));
        expect(compareEssentials(source, source)).toEqual([]);
        expect(renderedChangeIssues(source, rendered).map((i) => i.ruleId)).toEqual(['seo/noindex-by-javascript', 'seo/changed-by-javascript']);
    });

    it('compares Googlebot with a visitor, without trusting a block page', async () => {
        const pages = (googlebot: Partial<FetchedPage>) => ({ [`browser ${URL_}`]: { text: html(GOOD_HEAD) }, [`googlebot ${URL_}`]: googlebot });
        const compare = async (googlebot: Partial<FetchedPage>) => scanUrl(URL_, { fetchers: [fetcher(pages(googlebot))], compareGooglebot: true });
        expect((await compare({ text: html(GOOD_HEAD) })).googlebot).toEqual({ differences: [] });
        expect((await compare({ text: html(GOOD_HEAD.replace('Blue shoe | Shop', 'Cheap pills')) })).googlebot?.differences).toEqual([
            { label: 'Title', visitor: 'Blue shoe | Shop', googlebot: 'Cheap pills' },
        ]);
        const refused = await compare({ status: 403, ok: false, text: '<title>Just a moment...</title>' });
        expect(refused.googlebot?.differences).toEqual([]);
        expect(refused.googlebot?.failure).toMatch(/claim to be Googlebot/);
    });
});

describe('robots.txt', () => {
    const check = (text: string, path = '/shop/shoe?size=9') => checkRobotsTxt(text, 200, `https://shop.test${path}`);

    it('uses the most specific group and the longest rule', () => {
        expect(check('User-agent: *\nDisallow: /').googlebot).toBe(false);
        expect(check('User-agent: *\nDisallow: /\nUser-agent: Googlebot\nDisallow:').googlebot).toBe(true);
        expect(check('User-agent: *\nDisallow: /shop\nAllow: /shop/shoe').googlebot).toBe(true);
        expect(check('User-agent: a\nUser-agent: googlebot # both\nDisallow: /shop')).toMatchObject({ googlebot: false, googlebotRule: 'Disallow: /shop' });
    });

    it('understands wildcards and end anchors', () => {
        const blocked = (rule: string, path?: string) => !check(`User-agent: *\nDisallow: ${rule}`, path).googlebot;
        expect(blocked('/*?size=')).toBe(true);
        expect(blocked('/*.pdf$', '/a.pdf')).toBe(true);
        expect(blocked('/*.pdf$', '/a.pdf?x=1')).toBe(false);
        expect(blocked('/shop$')).toBe(false);
        expect(blocked('/caf%C3%A9', '/caf%c3%a9')).toBe(true);
        // A pattern like this would hang a naive regular expression.
        expect(blocked(`${'/*a'.repeat(200)}$`, `/${'a'.repeat(5_000)}b`)).toBe(false);
    });

    it('only counts AdsBot rules that name it', () => {
        expect(check('User-agent: *\nDisallow: /').adsbot).toBe(true);
        expect(check('User-agent: AdsBot-Google\nDisallow: /').adsbot).toBe(false);
    });

    it('treats a missing file as open and a broken one as a problem', async () => {
        expect(checkRobotsTxt('User-agent: *\nDisallow: /', 404, URL_)).toMatchObject({ status: 'missing', googlebot: true });
        expect(seo(await scan(html(GOOD_HEAD), undefined, { status: 503, ok: false }))).toEqual(['seo/robots-unavailable']);
        const refused = await scan(html(GOOD_HEAD), undefined, { status: 429, ok: false });
        expect(refused.issues.find((i) => i.ruleId === 'seo/robots-unavailable')?.severity).toBe('info');
    });

    it('explains that a blocked page hides its own noindex', async () => {
        const result = await scan(html(`${GOOD_HEAD}<meta name="robots" content="noindex">`), undefined, { text: 'User-agent: *\nDisallow: /shoe' });
        expect(result.issues.find((i) => i.ruleId === 'seo/blocked-by-robots')?.message).toMatch(/can't see the page's noindex/);
    });
});

describe('suggested structured data', () => {
    const jsonLd = (data: unknown) => `<script type="application/ld+json">${JSON.stringify(data)}</script>`;

    it('corrects values, fills gaps from the page and marks the rest', async () => {
        const facts = '<meta property="product:price:currency" content="GBP">';
        const product = { '@context': 'https://schema.org', '@type': 'Product', name: 'Shoe', offers: { '@type': 'Offer', price: '£1,299.00' } };
        const { schema } = await analyzeHtml(html(GOOD_HEAD + facts + jsonLd(product)), URL_);
        const { jsonLd: fixed, changes } = schema.items[0].suggestion!;
        expect(fixed).toMatchObject({
            '@context': 'https://schema.org',
            image: 'https://shop.test/shoe.jpg',
            description: 'A blue shoe.',
            offers: { price: 1299, priceCurrency: 'GBP', availability: 'REPLACE: availability' },
        });
        expect(changes).toContainEqual({ path: 'offers.price', from: 'corrected' });
        expect(JSON.stringify(fixed)).not.toMatch(/rating|review/i);
        // The original is left as it was found.
        expect(schema.items[0].data.offers).toMatchObject({ price: '£1,299.00' });
    });

    it("doesn't describe an organisation, or one of several products, with the page's title", async () => {
        const { schema } = await analyzeHtml(
            html(
                GOOD_HEAD +
                    jsonLd({ '@context': 'https://schema.org', '@type': 'Organization', url: '/' }) +
                    jsonLd([1, 2].map((n) => ({ '@context': 'https://schema.org', '@type': 'Product', sku: n }))),
            ),
            URL_,
        );
        expect(schema.items.map((i) => i.suggestion?.jsonLd.name)).toEqual(['REPLACE: name', 'REPLACE: name', 'REPLACE: name']);
    });

    it('offers a starting point on a product page without any', async () => {
        const { schema } = await analyzeHtml(
            html(`${GOOD_HEAD}<meta property="og:type" content="product"><meta property="product:price:amount" content="10">`),
            URL_,
        );
        expect(schema.starter?.jsonLd).toMatchObject({ '@type': 'Product', name: 'Blue shoe', offers: { '@type': 'Offer', price: 10 } });
        expect((await analyzeHtml(html(GOOD_HEAD), URL_)).schema.starter).toBeUndefined();
    });
});
