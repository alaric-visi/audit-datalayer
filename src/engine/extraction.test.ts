// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { analyzeHtml } from './scan';
import { parseJsonLenient } from './schema-extraction';
import { decodeGtmContainer } from './gtm-container';
import { detectBlockPage, normalizeUrl } from './html-utils';
import { loadAcorn } from './js-literal';
import type { TagId } from './types';

const PAGE = 'https://shop.example.com/products/widget';

const SCHEMA_PAGE = `<!doctype html>
<html><head>
<script type="application/ld+json">
{"@context":"https://schema.org","@graph":[
  {"@type":"WebSite","@id":"https://shop.example.com/#website","name":"Shop"},
  {"@type":"Organization","@id":"https://shop.example.com/#org","name":"Shop Ltd"},
  {"@type":["WebPage","ItemPage"],"@id":"${PAGE}#webpage"},
  {"@type":"BreadcrumbList","itemListElement":[{"@type":"ListItem","position":1,"name":"Home"}]}
]}
</script>
<script type=application/ld+json>
{
  // CMS comment
  "@context": "https://schema.org",
  "@type": "Product",
  "name": "Widget",
  "description": "Line one
line two",
  "offers": {"@type": "Offer", "price": "19.99",},
}
</script>
<script type="application/ld+json">null</script>
<script type="application/ld+json">//<![CDATA[
{"@context":"https://schema.org","@type":"Article","headline":"Hi"}
//]]></script>
<script type="application/ld+json">{ "@type": "Thing" "name": "broken" }</script>
<script type="application/ld+json">   </script>
<script type="application/ld+json">{"@type":"Event","name":"No context"}</script>
</head>
<body>
<div itemscope itemtype="https://schema.org/Product" itemref="extra">
  <h1 itemprop="name">Widget <small>v2</small></h1>
  <img itemprop="image" src="/img/widget.jpg">
  <div itemprop="offers" itemscope itemtype="https://schema.org/Offer">
    <span itemprop="price" content="19.99">£19.99</span>
    <meta itemprop="priceCurrency" content="GBP">
    <link itemprop="availability" href="https://schema.org/InStock">
  </div>
</div>
<p id="extra"><span itemprop="brand">Acme</span></p>
<div itemscope itemtype="http://data-vocabulary.org/Breadcrumb"><span itemprop="title">Old</span></div>

<div vocab="https://schema.org/" typeof="Person">
  <span property="name">Jane</span>
  <div property="address" typeof="PostalAddress"><span property="addressLocality">Leeds</span></div>
</div>
<article typeof="sioc:Item foaf:Document"><span property="dc:title">Drupal node</span></article>
</body></html>`;

const TRACKING_PAGE = `<!doctype html>
<html><head>
<script>
window.dataLayer = window.dataLayer || [];
function gtag(){dataLayer.push(arguments);}
gtag('js', new Date());
gtag('config', 'G-ABC123DEF4');
gtag('config', 'G-ABC123DEF4');
</script>
<!-- Google Tag Manager -->
<script>(function(w,d,s,l,i){w[l]=w[l]||[];w[l].push({'gtm.start':
new Date().getTime(),event:'gtm.js'});var f=d.getElementsByTagName(s)[0],
j=d.createElement(s),dl=l!='dataLayer'?'&l='+l:'';j.async=true;j.src=
'https://sgtm.shop.example.com/gtm.js?id='+i+dl;f.parentNode.insertBefore(j,f);
})(window,document,'script','shopDL','GTM-W1D2G3T');</script>
<script>
gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', wait_for_update: 500 });
var dataLayer = [{ pageType: 'product', loggedIn: !1 }];
shopDL.push({ event: 'view_item', ecommerce: { currency: 'GBP', value: 19.99, items: [{ item_id: 'W-1', item_name: document.title }] } });
(function () { window.shopDL.push({ event: 'iife_push' }); })();
document.addEventListener('DOMContentLoaded', function () { dataLayer.push({ event: 'dom_ready_push' }); });
document.querySelector('#buy').addEventListener('click', function () {
  dataLayer.push({ event: 'add_to_cart', value: 19.99 });
});
ga('create', 'UA-1234567-1', 'auto');
</script>
<script type="text/plain" data-cookieconsent="marketing">
dataLayer.push({ event: 'marketing_consented' });
</script>
<script async src="https://www.googletagmanager.com/gtag/js?id=G-ABC123DEF4"></script>
<script id="__NEXT_DATA__" type="application/json">{"props":{"gtmId":"GTM-NEXT123"}}</script>
</head><body>
<noscript><iframe src="https://www.googletagmanager.com/ns.html?id=GTM-W1D2G3T" height="0" width="0"></iframe></noscript>
<a href="/signup" onclick="dataLayer.push({event:'signup_click', method: 'header'})">Sign up</a>
<p>Our docs mention GTM-XXXXXX as an example.</p>
</body></html>`;

describe('normalizeUrl', () => {
    it('adds https and rejects non-web schemes', () => {
        expect(normalizeUrl('example.com/page')).toEqual({ url: 'https://example.com/page' });
        expect(normalizeUrl('example.com:8080/x')).toEqual({ url: 'https://example.com:8080/x' });
        expect('error' in normalizeUrl('javascript:alert(1)')).toBe(true);
        expect('error' in normalizeUrl('ftp://example.com')).toBe(true);
        expect('error' in normalizeUrl('localhost')).toBe(true);
        expect('error' in normalizeUrl('   ')).toBe(true);
    });
});

describe('parseJsonLenient', () => {
    it('repairs common breakage and reports it', () => {
        const r = parseJsonLenient('{"a": 1,}\n{"b": 2}');
        expect(r.value).toEqual([{ a: 1 }, { b: 2 }]);
        expect(r.invalid).toBe(true);
        expect(r.repairs.join(' ')).toMatch(/trailing commas/);
        expect(r.repairs.join(' ')).toMatch(/several top-level/);
    });
    it('keeps commas and slashes inside strings', () => {
        const r = parseJsonLenient('{"url": "https://a.com/x,y", "t": "a, }"}');
        expect(r.value).toEqual({ url: 'https://a.com/x,y', t: 'a, }' });
        expect(r.invalid).toBe(false);
    });
});

describe('schema extraction', () => {
    it('flattens @graph, repairs bad blocks and reports issues', async () => {
        const { schema } = await analyzeHtml(SCHEMA_PAGE, PAGE);
        const jsonLd = schema.items.filter((i) => i.type === 'json-ld');
        expect(jsonLd.map((i) => i.types.join('+'))).toEqual(['WebSite', 'Organization', 'WebPage+ItemPage', 'BreadcrumbList', 'Product', 'Article', 'Event']);
        expect(jsonLd[0].data['@context']).toBe('https://schema.org');
        expect(jsonLd[0].line).toBe(3);
        expect(jsonLd[4].data.description).toBe('Line one\nline two');

        const messages = schema.issues.map((i) => `${i.severity}: ${i.message}`).join('\n');
        expect(messages).toMatch(/error: JSON-LD block isn't valid JSON\. Google Search Console/); // product block repaired
        expect(messages).toMatch(/error: .*couldn't be repaired/); // broken block
        expect(messages).toMatch(/warning: JSON-LD contains a null value/);
        expect(messages).toMatch(/warning: JSON-LD block needed cleanup/); // CDATA
        expect(messages).toMatch(/warning: Empty JSON-LD block/);
        expect(messages).toMatch(/No @context/);
        expect(schema.methods[0].details).toBe('7 entities in 7 blocks, 2 unparsable');
    });

    it('extracts microdata properties, nested items, itemref and absolute URLs', async () => {
        const { schema } = await analyzeHtml(SCHEMA_PAGE, PAGE);
        const product = schema.items.find((i) => i.type === 'microdata' && i.types[0] === 'Product')!;
        expect(product.data).toEqual({
            '@context': 'https://schema.org',
            '@type': 'Product',
            name: 'Widget v2',
            image: 'https://shop.example.com/img/widget.jpg',
            offers: {
                '@type': 'Offer',
                price: '19.99',
                priceCurrency: 'GBP',
                availability: 'https://schema.org/InStock',
            },
            brand: 'Acme',
        });
        expect(schema.issues.some((i) => /data-vocabulary/.test(i.message))).toBe(true);
    });

    it('extracts schema.org RDFa and ignores other vocabularies', async () => {
        const { schema } = await analyzeHtml(SCHEMA_PAGE, PAGE);
        const rdfa = schema.items.filter((i) => i.type === 'rdfa');
        expect(rdfa).toHaveLength(1);
        expect(rdfa[0].data).toEqual({
            '@context': 'https://schema.org',
            '@type': 'Person',
            name: 'Jane',
            address: { '@type': 'PostalAddress', addressLocality: 'Leeds' },
        });
        expect(schema.issues.some((i) => /other vocabularies \(sioc, foaf\)/.test(i.message))).toBe(true);
    });
});

describe('tracking extraction', () => {
    it('finds snippets, IDs, calls and consent problems', async () => {
        const { tracking } = await analyzeHtml(TRACKING_PAGE, PAGE);

        expect(tracking.snippets[0]).toMatchObject({
            containerId: 'GTM-W1D2G3T',
            dataLayerName: 'shopDL',
            host: 'sgtm.shop.example.com',
            firstParty: true,
            source: 'GTM snippet',
        });
        expect(tracking.dataLayerNames).toEqual(['dataLayer', 'shopDL']);

        const ids = Object.fromEntries(tracking.ids.map((t) => [t.id, t.platform]));
        expect(ids).toMatchObject({
            'G-ABC123DEF4': 'Google Analytics 4',
            'GTM-W1D2G3T': 'Google Tag Manager',
            'GTM-NEXT123': 'Google Tag Manager',
            'UA-1234567-1': 'Universal Analytics',
        });
        expect(ids['GTM-XXXXXX']).toBeUndefined(); // placeholder in visible text

        const byEvent = (e: string) => tracking.entries.find((x) => x.event === e);
        expect(byEvent('view_item')).toMatchObject({ timing: 'load', dynamic: true });
        expect(byEvent('view_item')!.data).toMatchObject({ ecommerce: { items: [{ item_name: '⟨document.title⟩' }] } });
        expect(byEvent('iife_push')?.timing).toBe('load');
        expect(byEvent('dom_ready_push')?.timing).toBe('load');
        expect(byEvent('add_to_cart')?.timing).toBe('deferred');
        expect(byEvent('marketing_consented')?.timing).toBe('consent-gated');
        expect(byEvent('signup_click')).toMatchObject({ timing: 'deferred', source: 'onclick on <a>' });

        const initial = tracking.entries.find((e) => e.kind === 'initial')!;
        expect(initial.data).toEqual({ pageType: 'product', loggedIn: false });

        const configs = tracking.entries.filter((e) => e.label === "gtag('config', 'G-ABC123DEF4')");
        expect(configs).toHaveLength(2);
        expect(configs[0].line).toBe(7);

        const messages = tracking.issues.map((i) => i.message).join('\n');
        expect(messages).toMatch(/runs 2 times/);
        expect(messages).toMatch(/UA-1234567-1 is a Universal Analytics property/);
        expect(messages).toMatch(/doesn't set ad_user_data or ad_personalization/);
        expect(messages).toMatch(/Consent Mode default is set on line 17, after gtag\('config'\) on line 7/);
        // The gtag shim's push(arguments) is not reported as an event.
        expect(tracking.entries.some((e) => e.label.includes('push') && Array.isArray(e.data))).toBe(false);
    });
});

describe('GTM snippet variants', () => {
    const snippetsIn = async (script: string) =>
        (await analyzeHtml(`<script>${script}</script>`, 'https://shop.test/')).tracking.snippets.map((s) => [s.containerId, s.dataLayerName, s.host]);

    it('finds minified and rewritten snippets', async () => {
        const minified = `(function(e,t,n,s){window[n]=window[n]||[],window[n].push({"gtm.start":(new Date).getTime(),event:"gtm.js"});var i=e.getElementsByTagName(t)[0],o=e.createElement(t);o.async=!0,o.src="https://sgtm.shop.test/gtm.js?id="+s,i.parentNode.insertBefore(o,i)})(document,"script","dataLayer","GTM-PZ7GMV9")`;
        expect(await snippetsIn(minified)).toEqual([['GTM-PZ7GMV9', 'dataLayer', 'sgtm.shop.test']]);

        const inlined =
            'window.dl=window.dl||[];dl.push({"gtm.start":Date.now(),event:"gtm.js"});var s=document.createElement("script");s.src="https://www.googletagmanager.com/gtm.js?id=GTM-AB12CD3&l=dl";document.head.append(s)';
        expect(await snippetsIn(inlined)).toEqual([['GTM-AB12CD3', 'dl', 'www.googletagmanager.com']]);
    });

    it("doesn't treat a mention of a container as an install", async () => {
        expect(await snippetsIn('var config = { gtm: "GTM-AB12CD3" };')).toEqual([]);
    });
});

describe('block detection', () => {
    it('recognises a Cloudflare challenge but not a normal Cloudflare page', () => {
        const challenge = '<html><head><title>Just a moment...</title></head><body><script>window._cf_chl_opt={}</script></body></html>';
        expect(detectBlockPage(challenge, 403)?.vendor).toBe('Cloudflare');
        const normal = '<html><head><title>Shop</title><script src="/cdn-cgi/challenge-platform/scripts/jsd/main.js"></script></head></html>';
        expect(detectBlockPage(normal, 200)).toBeUndefined();
    });
});

describe('GTM container decoding', () => {
    const GTM_JS = `// Copyright 2012 Google Inc. All rights reserved.
(function(){
var data = {
"resource": {
  "version":"42",
  "macros":[{"function":"__e"},{"function":"__c","vtp_value":"G-ABC123DEF4"},{"function":"__v","vtp_name":"ecommerce.value","vtp_dataLayerVersion":2},{"function":"__u","vtp_component":"PATH"},{"function":"__c","vtp_value":true}],
  "tags":[
    {"function":"__googtag","metadata":["map"],"once_per_event":true,"vtp_tagId":["macro",1],"tag_id":1},
    {"function":"__gaawe","metadata":["map"],"once_per_event":true,"vtp_eventName":"purchase","vtp_measurementIdOverride":["macro",1],"vtp_sendEcommerceData":true,"tag_id":2},
    {"function":"__html","metadata":["map"],"once_per_event":true,"vtp_html":["template","\\u003Cscript\\u003Efbq('init','1234567890');\\u003C\\/script\\u003E\\u003Cscript type=\\"application\\/ld+json\\"\\u003E{}\\u003C\\/script\\u003E"],"tag_id":3},
    {"function":"__paused","vtp_originalTagType":"html","tag_id":4},
    {"function":"__lcl","vtp_waitForTags":false,"tag_id":5},
    {"function":"__ua","vtp_trackingId":"UA-99999-1","vtp_trackType":"TRACK_PAGEVIEW","tag_id":6}
  ],
  "predicates":[{"function":"_eq","arg0":["macro",0],"arg1":"gtm.js"},{"function":"_eq","arg0":["macro",0],"arg1":"purchase"},{"function":"_cn","arg0":["macro",3],"arg1":"/checkout"},{"function":"_re","arg0":["macro",0],"arg1":"^(add|remove)_cart$"},{"function":"_eq","arg0":["macro",4],"arg1":true}],
  "rules":[[["if",0],["add",0,2,5]],[["if",1,2],["add",1]],[["if",3],["unless",2],["add",3]],[["if",4],["add",4]]]
},
"runtime":[[50,"__e",[46,"a"],[36,[13,[41,"$0"],[3,"$0",["require","internal.getEventData"]],["$0","event"]]]]]
};
})();`;

    it('lists tags, triggers, events and vendors', async () => {
        const acorn = await loadAcorn();
        const ids = new Map<string, TagId>();
        const c = decodeGtmContainer(GTM_JS, 'GTM-W1D2G3T', acorn, ids);

        expect(c.error).toBeUndefined();
        expect(c.version).toBe('42');
        expect(c.tags.map((t) => t.kind)).toEqual(['Google tag', 'GA4 Event', 'Custom HTML', 'Custom HTML', 'Universal Analytics (retired)']);
        expect(c.tags[0]).toMatchObject({ detail: 'G-ABC123DEF4', firesOn: ['Page view (container loaded)'] });
        expect(c.tags[1]).toMatchObject({
            detail: 'purchase → G-ABC123DEF4 (sends ecommerce)',
            firesOn: ['{{Event}} equals "purchase" and {{Page path}} contains "/checkout"'],
        });
        expect(c.tags[2].detail).toBe('Meta Pixel, injects JSON-LD');
        expect(c.tags[3]).toMatchObject({
            paused: true,
            firesOn: ['{{Event}} matches regex "^(add|remove)_cart$" and {{Page path}} does not contain "/checkout"'],
        });
        expect(c.customEvents).toEqual(['purchase', '/^(add|remove)_cart$/']);
        expect(c.ga4Events).toEqual(['purchase']);
        expect(c.triggerTypes).toEqual(['Link clicks']);
        expect(c.vendors).toEqual(['Meta Pixel']);
        expect(c.injectsJsonLd).toBe(true);
        expect([...ids.keys()].sort()).toEqual(['G-ABC123DEF4', 'UA-99999-1']);
    });

    it('reports exception triggers', async () => {
        const js = GTM_JS.replace('[["if",4],["add",4]]', '[["if",3],["block",0]]');
        const c = decodeGtmContainer(js, 'GTM-W1D2G3T', await loadAcorn(), new Map());
        expect(c.tags[0]).toMatchObject({ firesOn: ['Page view (container loaded)'], blockedBy: ['{{Event}} matches regex "^(add|remove)_cart$"'] });
        expect(c.tags[1].blockedBy).toEqual([]);
    });

    it('fails gracefully on an unexpected format', async () => {
        const c = decodeGtmContainer('console.log("nope")', 'GTM-ABCD12', await loadAcorn(), new Map());
        expect(c.error).toMatch(/Couldn't find the container config/);
    });
});
