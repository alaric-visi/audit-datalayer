// @vitest-environment node
import crypto from 'node:crypto';
import http from 'node:http';
import zlib from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { decodeBody, fetchPage, guardedLookup, handleProxyRequest, isPublicAddress, ProxyError, validateTarget } from '../lib/page-proxy';

describe('address policy', () => {
    it('blocks private, loopback, link-local and reserved ranges', () => {
        for (const ip of [
            '127.0.0.1',
            '10.1.2.3',
            '169.254.169.254',
            '172.31.255.255',
            '192.168.1.1',
            '100.64.0.1',
            '0.0.0.0',
            '::1',
            '::',
            '::ffff:127.0.0.1',
            '::ffff:7f00:1',
            '::ffff:a00:1',
            'fd12::1',
            'fe80::1',
            '64:ff9b::a00:1',
            'example.com',
        ]) {
            expect(isPublicAddress(ip), ip).toBe(false);
        }
        for (const ip of ['8.8.8.8', '172.32.0.1', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8']) {
            expect(isPublicAddress(ip), ip).toBe(true);
        }
    });

    it('validates URLs before connecting', () => {
        const code = (url: string) => {
            try {
                validateTarget(url);
                return 'ok';
            } catch (e) {
                return (e as ProxyError).code;
            }
        };
        expect(code('https://example.com/page')).toBe('ok');
        expect(code('http://example.com:80/')).toBe('ok');
        expect(code('ftp://example.com/')).toBe('invalid_url');
        expect(code('https://user:pass@example.com/')).toBe('invalid_url');
        expect(code('https://example.com:8443/')).toBe('invalid_url');
        expect(code('http://127.0.0.1/')).toBe('blocked_address');
        expect(code('http://2130706433/')).toBe('blocked_address'); // decimal form of 127.0.0.1
        expect(code('http://0x7f.1/')).toBe('blocked_address');
        expect(code('http://[::1]/')).toBe('blocked_address');
        expect(code('http://[::ffff:169.254.169.254]/')).toBe('blocked_address');
        expect(code('http://localhost/')).toBe('blocked_address');
        expect(code('http://printer.local/')).toBe('blocked_address');
        expect(code('http://intranet/')).toBe('blocked_address');
        expect(code('not a url')).toBe('invalid_url');
    });

    it('refuses hostnames that resolve to private addresses at connect time', async () => {
        const lookup = guardedLookup();
        const error = await new Promise<unknown>((resolve) => lookup('localhost', {}, (err) => resolve(err)));
        expect((error as ProxyError).code).toBe('blocked_address');
    });
});

describe('decodeBody', () => {
    it('uses the header charset, then <meta charset>, then UTF-8', () => {
        const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in windows-1252
        expect(decodeBody(latin1, 'text/html; charset=windows-1252').text).toBe('café');
        const sniffed = Buffer.concat([Buffer.from('<meta charset="iso-8859-1">'), latin1]);
        expect(decodeBody(sniffed, 'text/html').text).toContain('café');
        expect(decodeBody(Buffer.from('café'), 'text/html').text).toBe('café');
        expect(decodeBody(Buffer.from('x'), 'text/html; charset=made-up').charset).toBe('utf-8');
    });
});

describe('fetchPage against a local server', () => {
    let server: http.Server;
    let base: string;
    let port: string;
    const local = () => ({
        isAddressAllowed: (ip: string) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(ip),
        allowedPorts: ['', port],
    });

    beforeAll(async () => {
        server = http.createServer((req, res) => {
            const path = req.url ?? '/';
            if (path === '/redirect') return res.writeHead(301, { Location: '/final' }).end();
            if (path === '/final') {
                const html = Buffer.concat([
                    Buffer.from('<html><head><meta charset="windows-1252"></head><body>caf'),
                    Buffer.from([0xe9]),
                    Buffer.from('</body></html>'),
                ]);
                return res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }).end(zlib.gzipSync(html));
            }
            if (path === '/bomb') {
                return res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' }).end(zlib.gzipSync(Buffer.alloc(10 * 1024 * 1024, 'a')));
            }
            if (path === '/brotli') {
                return res
                    .writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Content-Encoding': 'br' })
                    .end(zlib.brotliCompressSync('<p>brotli ✓</p>'));
            }
            if (path === '/cut-off') {
                const gz = zlib.gzipSync(crypto.randomBytes(200_000).toString('hex'));
                res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
                res.write(gz.subarray(0, 50_000));
                return void setTimeout(() => res.destroy(), 50);
            }
            if (path === '/stalled') {
                res.writeHead(200, { 'Content-Type': 'text/html', 'Content-Encoding': 'gzip' });
                return void res.write(zlib.gzipSync('x'.repeat(5_000)).subarray(0, 20));
            }
            if (path === '/large') return res.writeHead(200, { 'Content-Type': 'text/html' }).end('a'.repeat(3 * 1024 * 1024));
            if (path === '/image') return res.writeHead(200, { 'Content-Type': 'image/png' }).end(Buffer.alloc(100));
            if (path === '/loop') return res.writeHead(302, { Location: '/loop' }).end();
            if (path === '/to-private') return res.writeHead(302, { Location: 'http://10.0.0.1/admin' }).end();
            if (path === '/slow') return; // never responds
            if (path === '/missing') return res.writeHead(404, { 'Content-Type': 'text/html' }).end('<h1>Not found</h1>');
            res.writeHead(200, { 'Content-Type': 'text/html' }).end('<html>ok</html>');
        });
        await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
        port = String((server.address() as AddressInfo).port);
        base = `http://127.0.0.1:${port}`;
    });
    afterAll(() => {
        server.closeAllConnections();
        server.close();
    });

    it('follows redirects, decompresses and decodes the charset', async () => {
        const page = await fetchPage(`${base}/redirect`, local());
        expect(page.finalUrl).toBe(`${base}/final`);
        expect(page.redirects).toEqual([{ url: `${base}/redirect`, status: 301 }]);
        expect(page.body).toContain('café');
        expect(page.charset).toBe('windows-1252');
        expect(page.truncated).toBe(false);
    });

    it('handles brotli', async () => {
        expect((await fetchPage(`${base}/brotli`, local())).body).toBe('<p>brotli ✓</p>');
    });

    it('caps the decompressed size', async () => {
        const page = await fetchPage(`${base}/bomb`, { ...local(), maxBytes: 1024 * 1024 });
        expect(page.truncated).toBe(true);
        expect(page.bytes).toBe(1024 * 1024);
    });

    it('returns real upstream errors as data, not proxy failures', async () => {
        const page = await fetchPage(`${base}/missing`, local());
        expect(page.status).toBe(404);
        expect(page.body).toContain('Not found');
    });

    it('rejects non-text content, redirect loops, private redirect targets and slow sites', async () => {
        const codeOf = (p: Promise<unknown>) =>
            p.then(
                () => 'ok',
                (e: ProxyError) => e.code,
            );
        expect(await codeOf(fetchPage(`${base}/image`, local()))).toBe('unsupported_content');
        expect(await codeOf(fetchPage(`${base}/loop`, local()))).toBe('too_many_redirects');
        expect(await codeOf(fetchPage(`${base}/to-private`, local()))).toBe('blocked_address');
        expect(await codeOf(fetchPage(`${base}/slow`, { ...local(), timeoutMs: 300 }))).toBe('timeout');
    });

    it('fails promptly when a compressed response is cut off or stalls', async () => {
        const codeOf = (p: Promise<unknown>) =>
            p.then(
                () => 'ok',
                (e: ProxyError) => e.code,
            );
        expect(await codeOf(fetchPage(`${base}/cut-off`, { ...local(), timeoutMs: 2_000 }))).toBe('upstream_error');
        expect(await codeOf(fetchPage(`${base}/stalled`, { ...local(), timeoutMs: 300 }))).toBe('timeout');
    });

    it('returns a 3 MB page whole', async () => {
        const res = await handleProxyRequest(new Request(`https://site.test/api/fetch-page?url=${encodeURIComponent(`${base}/large`)}`), local());
        const page = (await res.json()) as { body: string; truncated: boolean };
        expect(page.truncated).toBe(false);
        expect(page.body.length).toBe(3 * 1024 * 1024);
    });

    it('blocks the same server under the production policy', async () => {
        const result = await fetchPage(`${base}/`, { allowedPorts: [port] }).catch((e: ProxyError) => e.code);
        expect(result).toBe('blocked_address');
    });

    it('serves JSON through the HTTP handler', async () => {
        const ok = await handleProxyRequest(new Request(`https://site.test/api/fetch-page?url=${encodeURIComponent(`${base}/`)}&ua=googlebot`), local());
        expect(ok.status).toBe(200);
        expect(ok.headers.get('access-control-allow-origin')).toBeNull();
        const body = await ok.json();
        expect(body).toMatchObject({ status: 200, fetchedAs: 'googlebot', body: '<html>ok</html>' });

        const post = await handleProxyRequest(new Request('https://site.test/api/fetch-page?url=x', { method: 'POST' }));
        expect(post.status).toBe(405);
        const missing = await handleProxyRequest(new Request('https://site.test/api/fetch-page'));
        expect(((await missing.json()) as { error: { code: string } }).error.code).toBe('invalid_url');
        const crossSite = await handleProxyRequest(
            new Request('https://site.test/api/fetch-page?url=https://example.com', { headers: { 'Sec-Fetch-Site': 'cross-site' } }),
        );
        expect(crossSite.status).toBe(403);
        const blocked = await handleProxyRequest(new Request('https://site.test/api/fetch-page?url=http://169.254.169.254/latest/meta-data/'));
        expect(blocked.status).toBe(403);
    });
});
