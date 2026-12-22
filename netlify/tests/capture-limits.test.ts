// @vitest-environment node
import fs from 'node:fs';
import http from 'node:http';
import net, { type AddressInfo } from 'node:net';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';
import { afterAll, beforeAll, describe, it } from 'vitest';
import type { Browser } from 'puppeteer-core';
import { capturePage, type CaptureOptions, DEFAULT_CHROMIUM_VERSION, startGuardProxy } from '../lib/browser-capture';

const PAGES: Record<string, string> = {
    '/': `<script>window.dataLayer = [{ event: 'parent' }]</script>
        <div id="cookie-banner"><button onclick="dataLayer.push({ event: 'accepted' })">Accept all</button></div>
        <iframe src="/frame"></iframe>`,
    '/frame': `<script>window.dataLayer = [{ event: 'from_iframe' }]</script>`,
    '/tags': `<div id="cookie-banner"><button id="onetrust-accept-btn-handler">Accept</button><button id="onetrust-reject-all-handler">Reject</button></div>
        <script>
            history.replaceState(null, '', location.pathname);
            const choose = (c) => () => { document.cookie = 'choice=' + c; document.cookie = '_fbp=' + c; };
            document.getElementById('onetrust-accept-btn-handler').onclick = choose('yes');
            document.getElementById('onetrust-reject-all-handler').onclick = choose('no');
            const choice = /choice=(yes|no)/.exec(document.cookie);
            if (choice) { document.getElementById('cookie-banner').remove(); new Image().src = 'https://www.facebook.com/tr?id=1&ev=' + choice[1]; }
        </script>`,
    '/accept-only': `<div class="cookie-notice"><button>Accept all</button><button>Settings</button></div>`,
    '/text-reject': `<div class="cookie-notice"><button>Accept all</button><button onclick="dataLayer.push({ event: 'refused' })">Only necessary cookies</button></div>
        <script>window.dataLayer = []</script>`,
    '/busy': `<script>window.dataLayer = [{ event: 'before_hang' }]; setTimeout(() => { for (;;) {} }, 300)</script>`,
    '/json-hit': `<script>
        fetch('https://api.segment.io/v1/t', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{"event":"Order Completed"}' });
        navigator.sendBeacon('https://unknown-vendor.example/beacon', 'x');
    </script>`,
};

describe.concurrent('browser capture limits', () => {
    const outDir = path.resolve('node_modules/.cache/audit-datalayer-test');
    let server: http.Server;
    let port: string;
    const options = (over: CaptureOptions = {}): CaptureOptions => ({
        budgetMs: 15_000,
        isAddressAllowed: (ip) => ip === '127.0.0.1',
        allowedPorts: [port],
        ...over,
    });
    const url = (page: string) => `http://127.0.0.1:${port}${page}`;
    const events = (pushes: Array<{ data: unknown }>) => pushes.map((p) => (p.data as { event: string }).event);

    beforeAll(async () => {
        server = http.createServer((req, res) => void res.writeHead(200, { 'Content-Type': 'text/html' }).end(PAGES[(req.url ?? '').split('?')[0]] ?? ''));
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        port = String((server.address() as AddressInfo).port);
    });
    afterAll(() => {
        server.closeAllConnections();
        server.close();
        fs.rmSync(outDir, { recursive: true, force: true });
    });

    for (const choice of ['accept', 'reject'] as const) {
        it(`remembers "${choice}" on the next page view, with cookies either side`, async ({ expect }) => {
            const result = await capturePage(url('/tags?gclid=x'), options({ consent: choice, reload: true, budgetMs: 25_000 }));
            const value = choice === 'accept' ? 'yes' : 'no';
            expect(result.consent).toMatchObject({ clicked: true, banner: true, choice, cmp: 'OneTrust' });
            expect(result.hits.map((h) => `${h.phase} ${new URL(h.url).searchParams.get('ev')}`)).toEqual([`next-page ${value}`]);
            expect(result.cookies?.before).toEqual([]);
            expect(result.cookies?.after).toContainEqual({ name: '_fbp', domain: '127.0.0.1', value });
            // The page strips the query string itself, so only the landing address keeps it.
            expect([result.landedUrl, result.finalUrl]).toEqual([url('/tags?gclid=x'), url('/tags')]);
        }, 40_000);
    }

    it('finds a reject button by its text, and says when a banner has none', async ({ expect }) => {
        const [text, none] = await Promise.all(['/text-reject', '/accept-only'].map((page) => capturePage(url(page), options({ consent: 'reject' }))));
        expect(text.consent).toMatchObject({ clicked: true, label: 'Only necessary cookies' });
        expect(events(text.pushes)).toEqual(['refused']);
        expect(none.consent).toMatchObject({ clicked: false, banner: true });
    }, 40_000);

    // Bundlers that keep function names add a helper the page doesn't have. This once silently broke
    // both the dataLayer hook and the consent click in production.
    it('works from a bundle that keeps function names, and ignores iframes', async ({ expect }) => {
        const outfile = path.join(outDir, 'api.mjs');
        await build({
            entryPoints: ['netlify/lib/server-api.ts'],
            bundle: true,
            platform: 'node',
            format: 'esm',
            packages: 'external',
            keepNames: true,
            outfile,
        });
        expect(fs.readFileSync(outfile, 'utf8')).toContain('__name(');
        const bundled = (await import(/* @vite-ignore */ pathToFileURL(outfile).href)) as { capturePage: typeof capturePage };

        const result = await bundled.capturePage(url('/'), options({ consent: 'accept' }));
        expect(events(result.pushes)).toEqual(['parent', 'accepted']);
        expect(result.consent.clicked).toBe(true);
    }, 40_000);

    it('returns what it has when a page never yields, and closes the browser', async ({ expect }) => {
        const { default: puppeteer } = await import('puppeteer-core');
        const { findLocalChrome } = await import('../lib/browser-capture');
        let browser: Browser | undefined;
        const started = Date.now();
        const result = await capturePage(
            url('/busy'),
            options({ budgetMs: 6_000, launch: async (args) => (browser = await puppeteer.launch({ executablePath: findLocalChrome(), args })) }),
        );
        expect(Date.now() - started).toBeLessThan(9_500);
        expect(result.timedOut).toBe(true);
        expect(events(result.pushes)).toEqual(['before_hang']);
        await expect.poll(() => browser!.connected, { timeout: 2_000 }).toBe(false);
    }, 40_000);

    it('closes the browser when the scan is cancelled', async ({ expect }) => {
        const { default: puppeteer } = await import('puppeteer-core');
        const { findLocalChrome } = await import('../lib/browser-capture');
        let browser: Browser | undefined;
        const cancel = new AbortController();
        const launch = async (args: string[]) => {
            browser = await puppeteer.launch({ executablePath: findLocalChrome(), args });
            setTimeout(() => cancel.abort(), 300);
            return browser;
        };
        await expect(capturePage(url('/'), options({ launch, signal: cancel.signal }))).rejects.toMatchObject({ code: 'cancelled' });
        await expect.poll(() => browser!.connected, { timeout: 2_000 }).toBe(false);
    }, 40_000);

    it('only reaches web ports', async ({ expect }) => {
        const proxy = await startGuardProxy(() => true, [port]);
        const connect = (target: string) =>
            new Promise<string>((resolve) => {
                const socket = net.connect(proxy.port, '127.0.0.1', () => socket.write(`CONNECT ${target} HTTP/1.1\r\n\r\n`));
                socket.once('data', (data) => (resolve(String(data).split('\r\n')[0]), socket.destroy()));
            });
        expect(await connect(`127.0.0.1:${port}`)).toContain('200');
        expect(await connect('127.0.0.1:22')).toContain('403');
        expect(proxy.blocked()).toBe(1);
        await proxy.close();
    });

    it('survives a refused connection being reset', async ({ expect }) => {
        const proxy = await startGuardProxy(() => true, [port]);
        const uncaught: unknown[] = [];
        const record = (error: unknown) => void uncaught.push(error);
        process.on('uncaughtExceptionMonitor', record);
        for (let i = 0; i < 20; i++) {
            await new Promise<void>((resolve) => {
                const socket = net.connect(proxy.port, '127.0.0.1', () => {
                    socket.write('CONNECT 127.0.0.1:22 HTTP/1.1\r\n\r\n');
                    setTimeout(() => socket.resetAndDestroy(), i % 4);
                });
                socket.on('error', () => {});
                socket.on('close', () => resolve());
            });
        }
        await new Promise((r) => setTimeout(r, 50));
        process.off('uncaughtExceptionMonitor', record);
        expect(uncaught).toEqual([]);
        await proxy.close();
    });

    it('downloads the Chromium that matches the installed package', async ({ expect }) => {
        const { version } = JSON.parse(fs.readFileSync('node_modules/@sparticuz/chromium-min/package.json', 'utf8'));
        expect(DEFAULT_CHROMIUM_VERSION).toBe(version);
    });

    it('captures hits sent as JSON and holds back unknown beacons without listing them', async ({ expect }) => {
        const result = await capturePage(url('/json-hit'), options());
        expect(result.hits.map((h) => [new URL(h.url).hostname, h.method, h.body])).toEqual([['api.segment.io', 'POST', '{"event":"Order Completed"}']]);
    }, 40_000);
});
