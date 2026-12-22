// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyzeHtml } from './scan';
import { validateSchema } from './schema-validation';
import { ga4EventFindings, personalDataFindings, validateAgainstContainers } from './tracking-validation';
import type { GtmContainerSummary, SchemaItem } from './types';

const TODAY = '2026-10-14';
const item = (data: Record<string, unknown>, source = 'JSON-LD block 1', type: SchemaItem['type'] = 'json-ld'): SchemaItem => ({
    data: { '@context': 'https://schema.org', ...data },
    type,
    types: ([] as unknown[]).concat(data['@type'] ?? []).map(String),
    source,
});
const feature = (i: SchemaItem, name: string) => i.validation!.features.find((f) => f.feature === name);
const messages = (i: SchemaItem) =>
    [...i.validation!.features.flatMap((f) => f.findings), ...i.validation!.findings].map((f) => `${f.severity}: ${f.message}`).join('\n');

describe('schema validation', () => {
    it('follows @id references across a Yoast-style graph', () => {
        const items = [
            item({
                '@type': 'Article',
                '@id': '#article',
                headline: 'Hi',
                datePublished: '2026-10-01T09:00:00+01:00',
                dateModified: '2026-10-02T09:00:00+01:00',
                author: { '@id': '#jane' },
                image: { '@id': '#img' },
            }),
            item({ '@type': 'Person', '@id': '#jane', name: 'Jane Doe' }),
            item({ '@type': 'ImageObject', '@id': '#img', url: 'https://x.test/a.jpg' }),
        ];
        validateSchema(items, TODAY);
        expect(feature(items[0], 'Article')).toMatchObject({ status: 'eligible', findings: [] });
        expect(items[1].validation!.features).toEqual([]);
    });

    it('marks a complete product eligible for snippets and merchant listings', () => {
        const product = item({
            '@type': 'Product',
            name: 'Widget',
            image: 'https://x.test/w.jpg',
            description: 'A widget',
            sku: 'W-1',
            brand: { '@type': 'Brand', name: 'Acme' },
            offers: { '@type': 'Offer', price: '19.99', priceCurrency: 'GBP', availability: 'InStock', shippingDetails: {}, hasMerchantReturnPolicy: {} },
            aggregateRating: { '@type': 'AggregateRating', ratingValue: 4.5, reviewCount: 12 },
        });
        validateSchema([product], TODAY);
        expect(feature(product, 'Product snippet')?.status).toBe('eligible');
        expect(feature(product, 'Merchant listing')?.status).toBe('eligible');
        expect(product.validation!.findings).toEqual([]);
    });

    it('catches bad prices, currencies, enums, dates, ratings and URLs', () => {
        const product = item({
            '@type': 'Product',
            name: 'Widget',
            image: '/img/w.jpg',
            offers: { '@type': 'Offer', price: '£19.99', priceCurrency: 'gbp', availability: 'in stock', priceValidUntil: '2025-01-01' },
            aggregateRating: { '@type': 'AggregateRating', ratingValue: 6, ratingCount: 0 },
            review: { '@type': 'Review', reviewRating: { '@type': 'Rating', ratingValue: 4 } },
            releaseDate: 'whenever',
            datePublished: '14/10/2026',
            dateModified: '2026-10-14T09:00:00',
        });
        validateSchema([product], TODAY);
        const text = messages(product);
        expect(text).toMatch(/error: "£19.99" isn't a valid price/);
        expect(text).toMatch(/error: "gbp" isn't a three-letter ISO 4217/);
        expect(text).toMatch(/error: "in stock" isn't a valid ItemAvailability/);
        expect(text).toMatch(/warning: priceValidUntil \(2025-01-01\) is in the past/);
        expect(text).toMatch(/error: ratingValue 6 is outside the scale 1–5/);
        expect(text).toMatch(/error: ratingCount\/reviewCount must be a positive number/);
        expect(text).toMatch(/error: Review needs an author/);
        expect(text).toMatch(/error: "14\/10\/2026" isn't an ISO 8601 date/);
        expect(text).toMatch(/info: dateModified has a time but no timezone/);
        expect(text).toMatch(/warning: image "\/img\/w.jpg" isn't an absolute URL/);
    });

    it('treats an online shop as an organisation, not a local business', () => {
        const shop = item({ '@type': 'OnlineStore', name: 'Shop', url: 'https://shop.test/', logo: 'https://shop.test/l.png' });
        const corner = item({ '@type': 'ChocolateShop', name: 'Shop' });
        validateSchema([shop, corner], TODAY);
        expect(shop.validation!.features.map((f) => [f.feature, f.status])).toEqual([['Organization', 'eligible']]);
        expect(feature(corner, 'Local business')?.status).toBe('invalid');
    });

    it('matches relative and absolute forms of the same @id', async () => {
        const graph = (ref: string) =>
            `<script type="application/ld+json">${JSON.stringify({
                '@context': 'https://schema.org',
                '@graph': [
                    { '@type': 'Organization', '@id': 'https://shop.test/#org', name: 'Shop' },
                    { '@type': 'WebSite', name: 'Shop', url: 'https://shop.test/', publisher: { '@id': ref } },
                ],
            })}</script>`;
        const undefinedRefs = async (ref: string) =>
            (await analyzeHtml(graph(ref), 'https://shop.test/')).schema.issues.filter((i) => i.message.includes('not defined on this page')).length;
        expect(await undefinedRefs('#org')).toBe(0);
        expect(await undefinedRefs('#other')).toBe(1);
    });

    it('knows which rich results Google has retired', () => {
        const faq = item({ '@type': 'FAQPage', mainEntity: [] });
        const howTo = item({ '@type': 'HowTo', name: 'Fix it' });
        const car = item({ '@type': 'Car', name: 'Hatchback' });
        const carProduct = item({
            '@type': ['Product', 'Car'],
            name: 'Hatchback',
            aggregateRating: { '@type': 'AggregateRating', ratingValue: 4, ratingCount: 3 },
        });
        const issues = validateSchema([faq, howTo, car, carProduct], TODAY);
        expect(feature(faq, 'FAQ')).toMatchObject({ status: 'retired', note: expect.stringContaining('7 May 2026') });
        expect(feature(howTo, 'How-to')?.status).toBe('retired');
        expect(feature(car, 'Vehicle listing')?.status).toBe('retired');
        expect(feature(carProduct, 'Vehicle listing')).toBeUndefined();
        expect(feature(carProduct, 'Product snippet')?.status).toBe('eligible');
        expect(issues.some((i) => i.severity === 'info' && /FAQPage: FAQ rich results stopped/.test(i.message))).toBe(true);
    });

    it('checks events, breadcrumbs and reviews', () => {
        const online = item({
            '@type': 'Event',
            name: 'Webinar',
            startDate: '2026-11-01T18:00:00Z',
            endDate: '2026-10-01T18:00:00Z',
            location: { '@type': 'VirtualLocation', url: 'https://x.test/live' },
        });
        const crumbs = item({
            '@type': 'BreadcrumbList',
            itemListElement: [
                { '@type': 'ListItem', position: 1, name: 'Home', item: 'https://x.test/' },
                { '@type': 'ListItem', position: 2, name: 'Shoes' },
                { '@type': 'ListItem', position: 3, name: 'Trainers' },
            ],
        });
        const review = item({
            '@type': 'Review',
            author: { '@type': 'Person', name: 'A' },
            reviewRating: { '@type': 'Rating', ratingValue: 5 },
            itemReviewed: { '@type': 'Person', name: 'Bob' },
        });
        validateSchema([online, crumbs, review], TODAY);
        expect(feature(online, 'Event')?.status).toBe('invalid');
        expect(messages(online)).toMatch(/Online-only events aren't eligible/);
        expect(messages(online)).toMatch(/endDate is before startDate/);
        expect(feature(crumbs, 'Breadcrumb')?.findings).toEqual([
            {
                ruleId: 'schema/breadcrumb-url',
                severity: 'error',
                message: 'ListItem needs an item URL (only the last one may omit it).',
                path: 'itemListElement[1]',
            },
        ]);
        expect(messages(review)).toMatch(/Review snippets don't support reviews of Person/);
    });

    it('handles aggregator offers and page-level conflicts', () => {
        const aggregator = item({ '@type': 'Product', name: 'Anvil', offers: { '@type': 'AggregateOffer', lowPrice: 10, priceCurrency: 'USD' } });
        validateSchema([aggregator], TODAY);
        expect(feature(aggregator, 'Merchant listing')).toBeUndefined();
        expect(messages(aggregator)).toMatch(/AggregateOffer, which qualifies for product snippets but not merchant listings/);

        const jsonLd = item({
            '@type': 'Product',
            name: 'Widget',
            author: { '@id': 'https://x.test/#nobody' },
            offers: { '@type': 'Offer', price: 19.99, priceCurrency: 'GBP' },
        });
        const microdata = item(
            { '@type': 'Product', name: 'widget', offers: { '@type': 'Offer', price: '24.99', priceCurrency: 'GBP' } },
            'Microdata item 1 <div>',
            'microdata',
        );
        const issues = validateSchema([jsonLd, microdata], TODAY)
            .map((i) => i.message)
            .join('\n');
        expect(issues).toMatch(/marked up more than once with different prices \(19.99 GBP in JSON-LD block 1, 24.99 GBP in Microdata item 1 <div>\)/);
        expect(issues).toMatch(/"https:\/\/x.test\/#nobody" is referenced but not defined on this page/);
    });
});

const EVENTS_PAGE = `<html><head><script>
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('event', 'Add To Cart', { value: 5 });
gtag('event', 'purchase', { value: '19.99', currency: 'gbp', items: [{ id: 'W-1', name: 'Widget', price: '10' }] });
dataLayer.push({ ecommerce: null });
dataLayer.push({ event: 'view_item', ecommerce: { currency: 'GBP', value: 10, items: [{ item_id: 'A', price: 10, quantity: 1 }] } });
dataLayer.push({ event: 'add_to_cart', ecommerce: { currency: 'GBP', value: 25, items: [{ item_id: 'A', price: 10, quantity: 2 }] } });
dataLayer.push({ event: 'productDetail', ecommerce: { detail: { products: [{ id: 'A' }] } } });
dataLayer.push({ event: 'login', user: { email: 'jane.doe@example.com', firstName: 'Jane', emailHash: '${'a'.repeat(64)}', phone: window.user.phone } });
dataLayer.push({ event: 'addToCart' });
gtag('set', 'user_data', { email: 'jane.doe@example.com' });
</script></head><body></body></html>`;

describe('tracking validation', () => {
    it('checks GA4 names, ecommerce payloads, sequencing and personal data', async () => {
        const { tracking } = await analyzeHtml(EVENTS_PAGE, 'https://shop.test/basket?email=jane%40example.com');
        const find = (pred: (e: (typeof tracking.entries)[number]) => boolean) => tracking.entries.find(pred)!;
        const text = (e: (typeof tracking.entries)[number]) => (e.validation?.findings ?? []).map((f) => `${f.severity}: ${f.message}`).join('\n');

        expect(text(find((e) => e.label === "gtag('event', 'Add To Cart')"))).toMatch(/error: "Add To Cart" isn't a valid GA4 event name/);

        const purchase = text(find((e) => e.label === "gtag('event', 'purchase')"));
        expect(purchase).toMatch(/warning: value is the string "19.99"/);
        expect(purchase).toMatch(/error: currency "gbp" must be an uppercase ISO 4217 code/);
        expect(purchase).toMatch(/error: transaction_id is required for purchase/);
        expect(purchase).toMatch(/error: items\[0\] uses Universal Analytics keys \(id, name\)/);
        expect(purchase).toMatch(/warning: items\[0\] has price as a string/);

        const viewItem = find((e) => e.event === 'view_item');
        expect(viewItem.validation).toEqual({ checks: ['GA4 ecommerce: view_item'], findings: [] });

        const addToCart = text(find((e) => e.event === 'add_to_cart'));
        expect(addToCart).toMatch(/warning: Not preceded by dataLayer.push\(\{ ecommerce: null \}\)/);
        expect(addToCart).toMatch(/info: value \(25\) differs from the items total \(20\)/);

        expect(text(find((e) => e.event === 'productDetail'))).toMatch(/warning: Uses the Universal Analytics Enhanced Ecommerce format \(ecommerce.detail\)/);

        const login = find((e) => e.event === 'login').validation!.findings;
        expect(login.map((f) => [f.severity, f.path])).toEqual([
            ['error', 'user.email'],
            ['warning', 'user.firstName'],
            ['info', 'user.phone'],
        ]);
        expect(login[0].message).toContain('j***@example.com');

        expect(text(find((e) => e.event === 'addToCart'))).toMatch(/info: "addToCart" looks like GA4's recommended "add_to_cart"/);
        expect(text(find((e) => e.label === "gtag('set')"))).toMatch(/info: Includes user_data/);

        expect(tracking.issues.some((i) => /page URL has personal data in \?email=/.test(i.message))).toBe(true);
        expect(tracking.methods.find((m) => m.name === 'Event checks')?.details).toMatch(/checked, \d+ with problems/);
    });

    it('tells email addresses from file names', () => {
        const found = (value: string) => personalDataFindings({ value }).findings.length;
        for (const ok of ['https://cdn.test/logo@2x.png', 'icon@3x.min.css', 'lib@1.2.beta.js']) expect(found(ok), ok).toBe(0);
        for (const bad of ['jane@example.com', 'Mail jane.doe@mail.example.co.uk.', '/thanks?e=jane@example.com&x=1']) expect(found(bad), bad).toBe(1);
    });

    it('uses the longer limits for page parameters', () => {
        const flagged = (key: string, length: number) => ga4EventFindings('page_view', { [key]: 'x'.repeat(length) }).length;
        expect([
            flagged('page_title', 300),
            flagged('page_title', 301),
            flagged('page_location', 1000),
            flagged('page_location', 1001),
            flagged('colour', 101),
        ]).toEqual([0, 1, 0, 1, 1]);
    });

    it('checks GA4 tag names and unused dataLayer events against decoded containers', async () => {
        const { tracking } = await analyzeHtml(EVENTS_PAGE, 'https://shop.test/');
        const container: GtmContainerSummary = {
            containerId: 'GTM-TEST1',
            fetched: true,
            tags: [],
            customEvents: ['view_item', '/^add_.*$/', 'login'],
            ga4Events: ['Add-To-Cart', '{{Event}}'],
            triggerTypes: [],
            vendors: [],
            variableCount: 0,
            injectsJsonLd: false,
        };
        const issues = validateAgainstContainers(tracking, [container]).map((i) => i.message);
        expect(issues).toContain(
            'GTM-TEST1 GA4 Event tag "Add-To-Cart": "Add-To-Cart" isn\'t a valid GA4 event name. Start with a letter and use only letters, numbers and underscores.',
        );
        expect(
            issues
                .filter((m) => m.includes("doesn't match any trigger"))
                .map((m) => m.split('"')[1])
                .sort(),
        ).toEqual(['addToCart', 'productDetail']);
    });
});
