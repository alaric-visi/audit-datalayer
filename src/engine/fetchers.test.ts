// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { allOrigins, type Fetcher, FetcherError, type FetchedPage, fetchWithFallback, netlifyProxy } from './fetchers';
import { inferPageUrl, scanHtml, scanUrl, validatePastedHtml } from './scan';

const page = (text: string, extra: Partial<FetchedPage> = {}): FetchedPage => ({
    text,
    status: 200,
    ok: true,
    redirects: [],
    truncated: false,
    via: 'stub',
    viaPublic: false,
    ...extra,
});

const stub = (label: string, impl: () => Promise<FetchedPage>, isPublic = false): Fetcher & { calls: number } => {
    const f = {
        label,
        isPublic,
        calls: 0,
        fetch: async () => {
            f.calls++;
            return impl();
        },
    };
    return f;
};

const request = { timeoutMs: 1000, userAgent: 'browser' as const };
const CHALLENGE = '<html><head><title>Just a moment...</title></head><body></body></html>';

describe('fetchWithFallback', () => {
    it('moves on after a retryable failure and records it', async () => {
        const logs: string[] = [];
        const a = stub('first', () => Promise.reject(new FetcherError('timed out')));
        const b = stub('second', () => Promise.resolve(page('<p>ok</p>', { via: 'second' })));
        const result = await fetchWithFallback('https://x.com', [a, b], { ...request, onLog: (m) => logs.push(m) });
        expect(result.via).toBe('second');
        expect(result.failedAttempts).toEqual(['first: timed out']);
        expect(logs[0]).toBe('First failed: timed out. Trying second.');
    });

    it('stops on a definitive error', async () => {
        const a = stub('first', () => Promise.reject(new FetcherError('private address', false)));
        const b = stub('second', () => Promise.resolve(page('ok')));
        await expect(fetchWithFallback('https://x.com', [a, b], request)).rejects.toThrow('Private address');
        expect(b.calls).toBe(0);
    });

    it('retries when a page is a bot challenge, and keeps the first if all are blocked', async () => {
        const retryIf = (p: FetchedPage) => (p.text.includes('Just a moment') ? 'challenge' : undefined);
        const a = stub('first', () => Promise.resolve(page(CHALLENGE, { via: 'first' })));
        const b = stub('second', () => Promise.resolve(page('<p>real</p>', { via: 'second' })));
        expect((await fetchWithFallback('https://x.com', [a, b], { ...request, retryIf })).via).toBe('second');

        const c = stub('third', () => Promise.resolve(page(CHALLENGE, { via: 'third' })));
        const both = await fetchWithFallback('https://x.com', [a, c], { ...request, retryIf });
        expect(both.via).toBe('first');
        expect(both.failedAttempts).toEqual(['first: challenge']);
    });

    it('lets cancellation through immediately', async () => {
        const a = stub('first', () => Promise.reject(new DOMException('Aborted', 'AbortError')));
        const b = stub('second', () => Promise.resolve(page('ok')));
        await expect(fetchWithFallback('https://x.com', [a, b], request)).rejects.toMatchObject({ name: 'AbortError' });
        expect(b.calls).toBe(0);
    });
});

describe('fetcher adapters', () => {
    afterEach(() => vi.unstubAllGlobals());
    const mockFetch = (body: string, status = 200) =>
        vi.stubGlobal(
            'fetch',
            vi.fn(async () => new Response(body, { status })),
        );

    it('parses the Netlify proxy response', async () => {
        mockFetch(
            JSON.stringify({
                status: 200,
                finalUrl: 'https://www.x.com/',
                redirects: [{ url: 'http://x.com/', status: 301 }],
                body: '<html></html>',
                truncated: false,
                fetchedAs: 'googlebot',
            }),
        );
        const result = await netlifyProxy().fetch('http://x.com/', { ...request, userAgent: 'googlebot' });
        expect(result).toMatchObject({ finalUrl: 'https://www.x.com/', fetchedAs: 'googlebot', viaPublic: false });
        expect((fetch as unknown as { mock: { calls: string[][] } }).mock.calls[0][0]).toBe('/api/fetch-page?url=http%3A%2F%2Fx.com%2F&ua=googlebot');
    });

    it('explains a missing function and treats blocked addresses as final', async () => {
        mockFetch('<html>Page not found</html>', 404);
        await expect(netlifyProxy().fetch('https://x.com', request)).rejects.toMatchObject({
            retryable: true,
            message: expect.stringContaining('netlify dev'),
        });
        mockFetch(JSON.stringify({ error: { code: 'blocked_address', message: 'private network' } }), 403);
        await expect(netlifyProxy().fetch('https://x.com', request)).rejects.toMatchObject({ retryable: false });
    });

    it('reads the upstream status from allorigins /get', async () => {
        mockFetch(JSON.stringify({ contents: '<h1>Gone</h1>', status: { url: 'https://x.com/', http_code: 410, content_type: 'text/html' } }));
        const result = await allOrigins().fetch('https://x.com', request);
        expect(result).toMatchObject({ status: 410, ok: false, viaPublic: true, text: '<h1>Gone</h1>' });
    });
});

describe('pasted HTML', () => {
    it('validates what was pasted', () => {
        expect(validatePastedHtml('  ')).toMatch(/Paste the page source/);
        expect(validatePastedHtml('https://example.com/page')).toMatch(/looks like a URL/);
        expect(validatePastedHtml('just some text')).toMatch(/doesn't look like HTML/);
        expect(validatePastedHtml('<html><body>hi</body></html>')).toBeUndefined();
    });

    it('infers the page URL from canonical or og:url', () => {
        expect(inferPageUrl('<link href="https://a.com/p" rel="canonical">')).toEqual({ url: 'https://a.com/p', source: 'canonical' });
        expect(inferPageUrl('<meta content="https://b.com/q" property="og:url">')).toEqual({ url: 'https://b.com/q', source: 'og:url' });
        expect(inferPageUrl('<link rel="canonical" href="/relative">')).toEqual({ url: '', source: 'none' });
    });

    it('scans pasted HTML, resolving links against the canonical URL', async () => {
        const html = `<html><head><link rel="canonical" href="https://shop.test/widget">
            <script>(function(w,d,s,l,i){})(window,document,'script','dataLayer','GTM-PASTE1');</script></head>
            <body><div itemscope itemtype="https://schema.org/Product"><img itemprop="image" src="/w.jpg"><span itemprop="name">W</span></div></body></html>`;
        const gtm = stub('gtm', () => Promise.resolve(page('var data = {"resource":{"version":"3","macros":[],"tags":[],"predicates":[],"rules":[]}};')));
        const result = await scanHtml(html, { fetchers: [], containerFetchers: [gtm] });
        expect(result.source).toBe('paste');
        expect(result.url).toBe('https://shop.test/widget');
        expect(result.paste?.urlSource).toBe('canonical');
        expect(result.schema.items[0].data.image).toBe('https://shop.test/w.jpg');
        expect(result.tracking.containers[0]).toMatchObject({ containerId: 'GTM-PASTE1', version: '3', fetched: true });
    });
});

describe('scanUrl fetch reporting', () => {
    it('reports redirects, the fetcher used and a public fallback', async () => {
        const own = stub('your proxy', () => Promise.reject(new FetcherError('timed out')));
        const pub = stub(
            'AllOrigins (public proxy)',
            () =>
                Promise.resolve(
                    page('<html><body>hi</body></html>', {
                        via: 'AllOrigins (public proxy)',
                        viaPublic: true,
                        finalUrl: 'https://www.site.test/',
                    }),
                ),
            true,
        );
        const result = await scanUrl('https://site.test/', { fetchers: [own, pub], userAgent: 'googlebot' });
        expect(result.fetch).toMatchObject({
            via: 'AllOrigins (public proxy)',
            viaPublic: true,
            finalUrl: 'https://www.site.test/',
            failedAttempts: ['your proxy: timed out'],
        });
        const messages = result.issues.map((i) => i.message).join('\n');
        expect(messages).toMatch(/Redirected to https:\/\/www\.site\.test\//);
        expect(messages).toMatch(/can't send the Googlebot user agent/);
        expect(messages).toMatch(/after: your proxy: timed out/);
    });

    it('describes a redirect chain from the proxy', async () => {
        const own = stub('your proxy', () =>
            Promise.resolve(
                page('<html></html>', {
                    via: 'your proxy',
                    finalUrl: 'https://www.site.test/en/',
                    redirects: [
                        { url: 'http://site.test/', status: 301 },
                        { url: 'https://site.test/', status: 301 },
                        { url: 'https://www.site.test/', status: 302 },
                    ],
                    fetchedAs: 'browser',
                }),
            ),
        );
        const result = await scanUrl('http://site.test/', { fetchers: [own] });
        const redirect = result.issues.find((i) => i.area === 'fetch' && i.message.startsWith('Long redirect chain'));
        expect(redirect?.severity).toBe('warning');
        expect(redirect?.message).toContain('http://site.test/ (301) → https://site.test/ (301) → https://www.site.test/ (302) → https://www.site.test/en/');
    });
});
