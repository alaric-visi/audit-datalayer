// @vitest-environment node
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { capturePage, findLocalChrome, isTrackingHit } from '../lib/browser-capture';
import type { CaptureResult } from '../../src/shared/api-types';
import type { ProxyError } from '../lib/page-proxy';

// Uses an installed Chrome when there is one, otherwise @sparticuz/chromium-min.
async function launchLocal(extraArgs: string[]): Promise<Browser> {
    const puppeteer = (await import('puppeteer-core')).default;
    const localChrome = findLocalChrome();
    if (localChrome) {
        return puppeteer.launch({ executablePath: localChrome, headless: true, args: extraArgs });
    }
    const chromium = (await import('@sparticuz/chromium-min')).default;
    const args = chromium.args.filter(
        (a: string) => !['--disable-web-security', '--allow-running-insecure-content', '--disable-site-isolation-trials'].includes(a),
    );
    return puppeteer.launch({
        args: await puppeteer.defaultArgs({ args: [...args, ...extraArgs], headless: 'shell' }),
        executablePath: await chromium.executablePath(),
        headless: 'shell',
    });
}

const PAGE = `<!doctype html><html><head>
<script>
  window.dataLayer = window.dataLayer || [];
  function gtag(){dataLayer.push(arguments);}
  gtag('consent', 'default', { ad_storage: 'denied', analytics_storage: 'denied', ad_user_data: 'denied', ad_personalization: 'denied' });
  dataLayer.push({ event: 'page_meta', pageType: 'product', element: document.documentElement });
</script>
<script src="/fake-gtm.js" defer></script>
</head><body>
<div id="cookie-banner"><button id="onetrust-accept-btn-handler">Accept all</button></div>
</body></html>`;

const FAKE_GTM = `(function () {
  var dl = window.dataLayer, orig = dl.push;
  // Like GTM: replace push with a function that calls the previous one.
  dl.push = function () { var r = orig.apply(dl, arguments); return r; };
  navigator.sendBeacon('https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST12345&gcs=G100&en=page_view');
  new Image().src = 'https://www.facebook.com/tr?id=123456&ev=PageView';
  dl.push({ event: 'gtm.dom' });
  var s = document.createElement('script'); s.type = 'application/ld+json';
  s.text = JSON.stringify({ '@context': 'https://schema.org', '@type': 'Organization', name: 'Injected Org' });
  document.head.appendChild(s);
  window.google_tag_manager = { 'GTM-FAKE123': {}, 'G-TEST12345': {} };
  document.getElementById('onetrust-accept-btn-handler').addEventListener('click', function () {
    gtag('consent', 'update', { ad_storage: 'granted', analytics_storage: 'granted' });
    dl.push({ event: 'consent_accepted' });
    fetch('https://region1.google-analytics.com/g/collect?v=2&tid=G-TEST12345&gcs=G111', { method: 'POST', keepalive: true,
      body: 'en=view_item&cu=GBP&epn.value=10&pr1=idSKU1~nmWidget~pr10~qt1\\nen=scroll&epn.percent_scrolled=90' });
  });
  fetch('http://169.254.169.254/latest/meta-data/').catch(function () {});
  fetch('http://10.0.0.1/admin').catch(function () {});
  try { new WebSocket('ws://127.0.0.1:1/'); } catch (e) { dl.push({ event: 'ws_blocked' }); }
})();`;

describe('browser capture', () => {
    let server: http.Server;
    let base: string;
    let port: string;
    let result: CaptureResult;

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            if (req.url === '/fake-gtm.js') return res.writeHead(200, { 'Content-Type': 'text/javascript' }).end(FAKE_GTM);
            res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGE);
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        port = String((server.address() as AddressInfo).port);
        base = `http://127.0.0.1:${port}/`;
        result = await capturePage(base, {
            consent: 'accept',
            budgetMs: 40_000,
            launch: launchLocal,
            isAddressAllowed: (ip) => ip === '127.0.0.1',
            allowedPorts: [port],
        });
    }, 90_000);

    afterAll(() => {
        server.closeAllConnections();
        server.close();
    });

    it('records every dataLayer push once, including after GTM replaces push', () => {
        const summary = result.pushes.map((p) => {
            const d = p.data as Record<string, unknown> | unknown[];
            return `${p.phase}|${p.kind}|${Array.isArray(d) ? d.slice(0, 2).join(',') : d.event}`;
        });
        expect(summary).toEqual([
            'before-consent|gtag|consent,default',
            'before-consent|push|page_meta',
            'before-consent|push|gtm.dom',
            'before-consent|push|ws_blocked',
            'after-consent|gtag|consent,update',
            'after-consent|push|consent_accepted',
        ]);
        // DOM nodes are described, not serialised.
        expect((result.pushes[1].data as Record<string, unknown>).element).toBe('⟨html⟩');
    });

    it('captures tag requests without sending them, split by consent phase', () => {
        const hits = result.hits.map((h) => `${h.phase}|${new URL(h.url).hostname}|${h.method}`);
        expect(hits).toContain('before-consent|region1.google-analytics.com|POST');
        expect(hits).toContain('before-consent|www.facebook.com|GET');
        const after = result.hits.find((h) => h.phase === 'after-consent');
        expect(after?.body).toContain('en=view_item');
        expect(result.consent).toEqual({ requested: true, clicked: true, choice: 'accept', banner: true, cmp: 'OneTrust' });
    });

    it('reports runtime tag IDs, rendered markup and blocked private requests', () => {
        expect(result.runtimeIds).toEqual(expect.arrayContaining(['GTM-FAKE123', 'G-TEST12345']));
        expect(result.renderedHtml).toContain('Injected Org');
        expect(result.blockedRequests).toBeGreaterThanOrEqual(2);
        expect(result.status).toBe(200);
        expect(result.scripts.some((s) => s.endsWith('/fake-gtm.js'))).toBe(true);
    });

    it('refuses private targets under the production policy', async () => {
        const code = await capturePage(base, { launch: launchLocal, allowedPorts: [port] }).then(
            () => 'ok',
            (e: ProxyError) => e.code,
        );
        expect(code).toBe('blocked_address');
    });

    it('recognises tag hit URLs', () => {
        expect(isTrackingHit('https://region1.google-analytics.com/g/collect?v=2')).toBe(true);
        expect(isTrackingHit('https://sgtm.shop.example/g/collect?v=2&tid=G-1')).toBe(true);
        expect(isTrackingHit('https://www.googletagmanager.com/gtm.js?id=GTM-1')).toBe(false);
    });
});
