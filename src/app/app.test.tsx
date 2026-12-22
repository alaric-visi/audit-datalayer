// @vitest-environment jsdom
import axe from 'axe-core';
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CaptureResult, ProxyPage } from '../shared/api-types';
import { DatalayerExplorer } from './DatalayerExplorer';

const HTML = `<!doctype html><html><head>
<script type="application/ld+json">{"@context":"https://schema.org","@type":"Product","name":"Shoe","offers":{"@type":"Offer","price":"£10"}}</script>
<script>dataLayer = [{ event: 'purchase', ecommerce: { value: '10' } }]; for (const a of []) a; ${"dataLayer.push({ event: 'step' });".repeat(40)}</script>
</head><body></body></html>`;

const proxyPage = (over: Partial<ProxyPage> = {}): Partial<ProxyPage> => ({
    ok: true,
    status: 200,
    body: HTML,
    finalUrl: 'https://shop.test/',
    redirects: [],
    truncated: false,
    ...over,
});
const capture: CaptureResult = {
    requestedUrl: 'https://shop.test/',
    finalUrl: 'https://shop.test/',
    fetchedAs: 'browser',
    elapsedMs: 1200,
    pushes: [{ t: 10, phase: 'before-consent', name: 'dataLayer', kind: 'push', data: { event: 'view' } }],
    hits: [{ t: 20, phase: 'before-consent', url: 'https://www.facebook.com/tr?id=1&ev=PageView', method: 'GET', type: 'image' }],
    scripts: [],
    consent: { requested: true, clicked: true, cmp: 'OneTrust' },
    runtimeIds: [],
    renderedHtml: HTML,
    htmlTruncated: false,
    blockedRequests: 0,
    timedOut: false,
    errors: [],
};

const requests: string[] = [];
let reply: (url: string, signal?: AbortSignal) => Promise<unknown>;

beforeEach(() => {
    requests.length = 0;
    reply = async (url) => (url.startsWith('/api/capture-page') ? capture : proxyPage());
    vi.stubGlobal('scrollTo', () => {});
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
        requests.push(url);
        return new Response(JSON.stringify(await reply(url, init?.signal ?? undefined)));
    });
});
afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
});

// Colour contrast needs real layout, so it is not covered here.
const accessibilityProblems = async () =>
    (await axe.run(document.body, { rules: { 'color-contrast': { enabled: false } } })).violations.map((v) => `${v.id}: ${v.nodes[0]?.html}`);

async function scan(url = 'shop.test') {
    const user = userEvent.setup();
    render(<DatalayerExplorer />);
    await user.type(screen.getByLabelText(/page url/i), url);
    await user.click(screen.getByRole('button', { name: 'Scan page' }));
    return user;
}

describe('the app', () => {
    it('scans a URL and explains each issue', async () => {
        const user = await scan();
        expect(await screen.findByRole('tab', { name: /structured data/i })).toHaveProperty('ariaSelected', 'true');
        await user.click(screen.getByRole('tab', { name: /issues/i }));
        const panel = within(screen.getByRole('tabpanel'));
        expect(panel.getByText(/"£10" isn't a valid price/)).toBeTruthy();
        expect(panel.getAllByText(/Add the properties listed/).length).toBeGreaterThan(0);
        expect(panel.getAllByRole('link', { name: /Google's documentation/ }).length).toBeGreaterThan(0);
        expect(requests.every((r) => r.startsWith('/api/'))).toBe(true);
    });

    it('shortens long lists until asked', async () => {
        const user = await scan();
        await user.click(await screen.findByRole('tab', { name: /tracking/i }));
        const panel = within(screen.getByRole('tabpanel'));
        expect(panel.getAllByText('event: step')).toHaveLength(24);
        await user.click(panel.getByRole('button', { name: 'Show all 41 calls' }));
        expect(panel.getAllByText('event: step')).toHaveLength(40);
    });

    it('moves between tabs with the arrow keys', async () => {
        const user = await scan();
        (await screen.findByRole('tab', { name: /structured data/i })).focus();
        await user.keyboard('{ArrowRight}');
        expect(document.activeElement?.id).toBe('tab-tracking');
        await user.keyboard('{ArrowLeft}{ArrowLeft}');
        expect(document.activeElement?.id).toBe('tab-report');
    });

    it('opens the runtime tab after a browser scan', async () => {
        const user = userEvent.setup();
        render(<DatalayerExplorer />);
        await user.type(screen.getByLabelText(/page url/i), 'shop.test');
        await user.click(screen.getByRole('checkbox', { name: /real browser/i }));
        await user.click(screen.getByRole('button', { name: 'Scan page' }));
        expect((await screen.findByRole('tab', { name: /runtime/i })).ariaSelected).toBe('true');
        expect(screen.getAllByText('Meta Pixel').length).toBeGreaterThan(0);
        expect(new URLSearchParams(requests.at(-1)!.split('?')[1]).get('consent')).toBe('accept');
        expect(await accessibilityProblems()).toEqual([]);
    });

    it('only uses the public proxy when it is ticked', async () => {
        reply = async (url) =>
            url.startsWith('/api/')
                ? { error: { code: 'upstream_error', message: 'refused' } }
                : { contents: HTML, status: { http_code: 200, url: 'https://shop.test/' } };
        const user = await scan();
        expect((await screen.findByRole('alert')).textContent).toMatch(/Couldn't fetch the page/);
        expect(requests.some((r) => r.includes('allorigins'))).toBe(false);
        await user.click(screen.getByRole('checkbox', { name: /public proxy/i }));
        await user.click(screen.getByRole('button', { name: 'Scan page' }));
        await screen.findByRole('tab', { name: /issues/i });
        expect(requests.some((r) => r.includes('allorigins'))).toBe(true);
    });

    it('compares cookie choices and exports the report', async () => {
        const saved: Array<{ name: string; blob: Blob }> = [];
        let latest: Blob;
        vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: (b: Blob) => ((latest = b), 'blob:x'), revokeObjectURL: () => {} }));
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
            saved.push({ name: this.download, blob: latest });
        });
        const visit = (choice: 'accept' | 'reject'): CaptureResult => ({
            ...capture,
            consent: { requested: true, clicked: true, banner: true, choice, cmp: 'OneTrust' },
            hits: [...capture.hits, { ...capture.hits[0], phase: 'next-page' }],
            cookies: { before: [], after: [{ name: '_fbp', domain: 'shop.test', value: 'x' }] },
        });
        reply = async (url) => (url.startsWith('/api/capture-page') ? visit(url.includes('consent=reject') ? 'reject' : 'accept') : proxyPage());
        const user = userEvent.setup();
        render(<DatalayerExplorer />);
        await user.type(screen.getByLabelText(/page url/i), 'shop.test');
        await user.click(screen.getByRole('checkbox', { name: /real browser/i }));
        await user.selectOptions(screen.getByLabelText('Cookie banner'), 'compare');
        await user.click(screen.getByRole('button', { name: 'Scan page' }));

        await screen.findByRole('tab', { name: /runtime/i });
        expect(screen.getByRole('heading', { name: 'Cookie banner test' })).toBeTruthy();
        expect(await accessibilityProblems()).toEqual([]);
        await user.click(screen.getByRole('button', { name: 'Open client report' }));
        await user.type(screen.getByLabelText(/client name/i), 'A & <b>Co</b>');
        const report = within(screen.getByRole('article', { name: 'Client report' }));
        expect(report.getByText('Tags ignore a rejection.')).toBeTruthy();
        expect(await accessibilityProblems()).toEqual([]);

        for (const name of ['Web page', 'CSV', 'Markdown', 'JSON']) await user.click(screen.getByRole('button', { name }));
        expect(saved.map((s) => s.name.replace(/\d{4}-\d\d-\d\d/, 'DATE'))).toEqual(['html', 'csv', 'md', 'json'].map((x) => `audit-shop.test-DATE.${x}`));
        const page = await saved[0].blob.text();
        expect(page).toContain('Page audit for A &amp; &lt;b&gt;Co&lt;/b&gt;');
        expect(page).not.toMatch(/<script|<b>Co/);
    });

    it('cancels a scan', async () => {
        reply = (_url, signal) => new Promise((_resolve, reject) => signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))));
        const user = await scan();
        await user.click(await screen.findByRole('button', { name: 'Cancel' }));
        expect(await screen.findByText('Scan cancelled')).toBeTruthy();
        expect(screen.getByRole('button', { name: 'Scan page' })).toHaveProperty('disabled', false);
        expect(screen.queryByRole('alert')).toBeNull();
    });

    it('offers Paste HTML when the site blocks the scan', async () => {
        reply = async () => proxyPage({ status: 403, body: '<title>Just a moment...</title>' });
        const user = await scan();
        await user.click(await screen.findByRole('button', { name: /paste the page source instead/i }));
        await user.click(screen.getByLabelText('Page source'));
        await user.paste(HTML);
        await user.click(screen.getByRole('button', { name: 'Analyse HTML' }));
        expect(await screen.findByText('Pasted HTML')).toBeTruthy();
    });

    it('reports form mistakes next to the field', async () => {
        await scan('javascript:alert(1)');
        expect(screen.getByRole('alert').textContent).toBe('Only http and https URLs can be scanned.');
        expect(requests).toEqual([]);
    });

    it('has no detectable accessibility problems on any tab', async () => {
        render(<DatalayerExplorer />);
        expect(await accessibilityProblems()).toEqual([]);
        cleanup();
        const user = await scan();
        for (const name of [/structured data/i, /tracking/i, /search/i, /issues/i, /report/i]) {
            await user.click(await screen.findByRole('tab', { name }));
            expect(await accessibilityProblems(), String(name)).toEqual([]);
        }
    });
});
