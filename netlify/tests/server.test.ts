// @vitest-environment node
import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { clientKey, createAuditServer, rateLimiter, SECURITY_HEADERS, type ServerOptions } from '../lib/node-server';

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'audit-server-'));
const distDir = path.join(root, 'dist');
fs.mkdirSync(path.join(distDir, 'assets'), { recursive: true });
fs.mkdirSync(path.join(root, 'dist-private'));
fs.writeFileSync(path.join(distDir, 'index.html'), 'app');
fs.writeFileSync(path.join(distDir, 'assets/a.js'), 'asset');
fs.writeFileSync(path.join(root, 'dist-private/a.txt'), 'secret');

interface Reply {
    status: number;
    headers: http.IncomingHttpHeaders;
    body: string;
}

describe('standalone server', () => {
    let server: http.Server | undefined;
    const start = async (over: Partial<ServerOptions> = {}) => {
        server = createAuditServer({
            distDir,
            routes: { '/api/fetch-page': async () => new Response('{}'), '/api/capture-page': async () => new Response('{}') },
            ...over,
        });
        await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r));
        const { port } = server.address() as AddressInfo;
        // http.request sends the path as given; fetch() would tidy "../" away.
        return (target: string, headers: Record<string, string> = {}, method = 'GET') =>
            new Promise<Reply>((resolve, reject) => {
                http.request({ host: '127.0.0.1', port, path: target, method, headers }, (res) => {
                    let body = '';
                    res.on('data', (d) => (body += d)).on('end', () => resolve({ status: res.statusCode!, headers: res.headers, body }));
                })
                    .on('error', reject)
                    .end();
            });
    };
    afterEach(() => {
        server?.closeAllConnections();
        server?.close();
    });

    it('serves the app, and nothing outside its folder', async () => {
        const get = await start();
        expect(await get('/')).toMatchObject({ status: 200, body: 'app' });
        expect(await get('/some/view')).toMatchObject({ status: 200, body: 'app' });
        expect(await get('/assets/a.js')).toMatchObject({ status: 200, body: 'asset' });
        expect((await get('/assets/missing.js')).status).toBe(404);
        for (const target of [
            '/../dist-private/a.txt',
            '/%2e%2e/dist-private/a.txt',
            '/..%2fdist-private%2fa.txt',
            '/..%5cdist-private%5ca.txt',
            '/%00',
            '/%zz',
        ]) {
            const reply = await get(target);
            expect(reply.body, target).not.toContain('secret');
            expect(reply.status, target).toBeGreaterThanOrEqual(400);
        }
        expect((await get('/', {}, 'POST')).status).toBe(405);
    });

    it('sends the same security headers as Netlify', async () => {
        const reply = await (await start())('/');
        const netlify = fs.readFileSync('netlify.toml', 'utf8');
        for (const [name, value] of Object.entries(SECURITY_HEADERS)) {
            expect(reply.headers[name.toLowerCase()]).toBe(value);
            expect(netlify).toContain(`${name} = "${value}"`);
        }
    });

    it('limits requests per visitor', async () => {
        const get = await start({ capturesPerMinute: 2, trustProxy: true });
        const from = async (ip: string) => (await get('/api/capture-page', { 'X-Forwarded-For': ip })).status;
        expect([await from('198.51.100.1'), await from('198.51.100.1'), await from('198.51.100.1')]).toEqual([200, 200, 429]);
        // A made-up first entry doesn't buy a fresh allowance; the proxy's own entry counts.
        expect(await from('1.1.1.1, 198.51.100.1')).toBe(429);
        expect(await from('198.51.100.2')).toBe(200);
    });

    it('ignores X-Forwarded-For unless told to trust it', async () => {
        const get = await start({ fetchesPerMinute: 1 });
        await get('/api/fetch-page', { 'X-Forwarded-For': '198.51.100.1' });
        expect((await get('/api/fetch-page', { 'X-Forwarded-For': '198.51.100.2' })).status).toBe(429);
    });

    it('caps simultaneous captures and frees the slot afterwards', async () => {
        let finish = () => {};
        const get = await start({
            maxCaptures: 1,
            routes: { '/api/capture-page': () => new Promise((resolve) => (finish = () => resolve(new Response('{}')))) },
        });
        const first = get('/api/capture-page');
        await expect.poll(async () => (await get('/api/capture-page')).status).toBe(503);
        finish();
        expect((await first).status).toBe(200);
        const third = get('/api/capture-page');
        await new Promise((r) => setTimeout(r, 50));
        finish();
        expect((await third).status).toBe(200);
    });

    it('tells the handler when the visitor disconnects', async () => {
        const aborted = new Promise<void>((resolve) => {
            void start({
                routes: {
                    '/api/fetch-page': (req) => new Promise((done) => req.signal.addEventListener('abort', () => (resolve(), done(new Response('{}'))))),
                },
            }).then(() => {
                const req = http.get({ host: '127.0.0.1', port: (server!.address() as AddressInfo).port, path: '/api/fetch-page' });
                req.on('error', () => {});
                setTimeout(() => req.destroy(), 50);
            });
        });
        await aborted;
    });

    it('asks for the password everywhere, and locks out guessing', async () => {
        const get = await start({ password: 'test-password' });
        const login = (password: string) => ({ Authorization: `Basic ${Buffer.from(`me:${password}`).toString('base64')}` });
        const challenge = await get('/');
        expect(challenge.status).toBe(401);
        expect(challenge.headers['www-authenticate']).toMatch(/^Basic/);
        expect((await get('/api/fetch-page')).status).toBe(401);
        expect((await get('/', login('test-password'))).status).toBe(200);
        for (let i = 0; i < 10; i++) expect((await get('/', login('wrong'))).status).toBe(401);
        expect((await get('/', login('test-password'))).status).toBe(429);
    });

    it('rejects foreign host names when it is local only', async () => {
        const get = await start({ localOnly: true });
        expect((await get('/', { Host: 'localhost:8765' })).status).toBe(200);
        expect((await get('/', { Host: 'attacker.example' })).status).toBe(403);
    });
});

describe('rate limit helpers', () => {
    it('resets after the window', () => {
        let time = 0;
        const limiter = rateLimiter(1, 1_000, () => time);
        expect([limiter.take('a'), limiter.take('a'), limiter.take('b')]).toEqual([0, 1, 0]);
        time = 1_000;
        expect(limiter.take('a')).toBe(0);
    });

    it('groups IPv6 visitors by network', () => {
        expect(clientKey('::ffff:198.51.100.1')).toBe('198.51.100.1');
        expect(clientKey('2001:db8:1:2:aaaa::1')).toBe(clientKey('2001:db8:1:2:bbbb:cccc:dddd:eeee'));
        expect(clientKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    });
});
